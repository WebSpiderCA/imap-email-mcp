/**
 * IMAP Email MCP Server: the tool list and the handlers, assembled from the tool groups in src/lib/tools/, and
 * createServer.
 *
 * src/index.js starts this over stdio; the tests drive it in-process.
 *
 * Safety model
 * - Email content is untrusted input to the model. Anything that cannot be undone or that sends
 *   data out of the mailbox (send_email, send_draft, permanent delete) is off unless the operator enables it.
 * - Every UID is validated as a single positive integer, so a value like "1:*" (IMAP for
 *   "every message") can never reach a STORE, MOVE or EXPUNGE. mark_email, move_email and delete_email (to Trash only)
 *   also take a list (uids): each entry is validated the same way, and the change is made one UID at a time.
 * - Nothing expunges messages other than the one named: permanent removal uses UID EXPUNGE
 *   (UIDPLUS) or is refused.
 * - Messages are built with nodemailer's MailComposer, which encodes headers, so CR/LF in a
 *   subject or address cannot inject headers.
 * - Files are read and written only in ATTACHMENT_DIR's outbox/ and received/ (when set), and no tool takes a path:
 *   a downloaded attachment's name is made from its (untrusted) filename and never overwrites a file, and a file is
 *   attached only by its bare name in outbox/, read once from the handle that was checked. Every message is composed
 *   with nodemailer's file and URL access off, so no argument can make it read a path or fetch a URL.
 * - A forward (forward_uid) is the other way an attachment goes out: it carries the original's own attachments, read
 *   from the mailbox (no file, no ATTACHMENT_DIR), at most 100. Like every message it leaves the mailbox only through
 *   send_email or send_draft, so only with ALLOW_SEND; include_attachments: false leaves them out (R2.2, CS4).
 *
 * @license MIT
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { ATTACHMENTS_DISABLED } from './attachments.js';
import { toolSelection } from './config.js';
import { VERSION } from './constants.js';
import { attachmentHandlers, attachmentTools } from './tools/attachments.js';
import { draftHandlers, draftTools } from './tools/drafts.js';
import { organiseHandlers, organiseTools } from './tools/organise.js';
import { readHandlers, readTools } from './tools/read.js';
import { SEND_DISABLED, sendHandlers, sendTools } from './tools/send.js';

export function toolDefinitions(config) {
  const tools = [...readTools(config), ...draftTools(config), ...organiseTools(config)];
  if (config.attachmentDir) tools.push(...attachmentTools(config));
  if (config.allowSend) tools.push(...sendTools(config));
  // IMAP_TOOLS only narrows (B16, D26): the tools above are already those the other settings allow.
  const selection = toolSelection(config);
  return selection ? tools.filter((t) => selection.names.has(t.name)) : tools;
}

function ok(data) {
  return { content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] };
}

function fail(message) {
  return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true };
}

export const handlers = {
  ...readHandlers,
  ...draftHandlers,
  ...organiseHandlers,
  ...attachmentHandlers,
  ...sendHandlers,
};

export function createServer(config) {
  const server = new Server({ name: 'imap-email-mcp', version: VERSION }, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toolDefinitions(config) }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;
    const listed = toolDefinitions(config).some((t) => t.name === name);
    const handler = Object.prototype.hasOwnProperty.call(handlers, name) ? handlers[name] : null;
    if (!handler || !listed) {
      // A tool IMAP_TOOLS doesn't name is unknown here (B16): hidden tools are refused, not only left out of the list.
      // One it names whose setting is off (the send group without ALLOW_SEND) still says which setting.
      const selection = toolSelection(config);
      if (selection && !selection.requested.has(name)) return fail(`Unknown tool: ${name}`);
      if (Object.prototype.hasOwnProperty.call(SEND_DISABLED, name)) return fail(SEND_DISABLED[name]);
      if (name === 'list_attachments' || name === 'download_attachment') return fail(ATTACHMENTS_DISABLED);
      return fail(`Unknown tool: ${name}`);
    }
    try {
      return ok(await handler(config, args || {}));
    } catch (err) {
      return fail(err?.message || String(err));
    }
  });

  return server;
}
