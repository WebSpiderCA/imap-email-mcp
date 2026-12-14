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
import { accountName, accountsOf, toolSelection, toolView } from './config.js';
import { VERSION } from './constants.js';
import { attachmentHandlers, attachmentTools } from './tools/attachments.js';
import { draftHandlers, draftTools } from './tools/drafts.js';
import { organiseHandlers, organiseTools } from './tools/organise.js';
import { readHandlers, readTools } from './tools/read.js';
import { SEND_DISABLED, sendHandlers, sendTools } from './tools/send.js';

/**
 * The tool list. With several accounts (B21, D41) a tool is listed when at least one account allows it (toolView),
 * and every tool takes `account`, required, one of the names. With one account the list is exactly the single
 * account's (no `account` in it: the argument is still accepted, but only the account's own name).
 */
export function toolDefinitions(config) {
  const view = toolView(config);
  const tools = [...readTools(view), ...draftTools(view), ...organiseTools(view)];
  if (view.attachmentDir) tools.push(...attachmentTools(view));
  if (view.allowSend) tools.push(...sendTools(view));
  // IMAP_TOOLS only narrows (B16, D26): the tools above are already those the other settings allow.
  const selection = toolSelection(config);
  const listed = selection ? tools.filter((t) => selection.names.has(t.name)) : tools;
  const accounts = accountsOf(config);
  if (accounts.length < 2) return listed;
  const prop = accountProp(accounts);
  return listed.map((t) => ({
    ...t,
    inputSchema: { ...t.inputSchema, properties: { account: prop, ...t.inputSchema.properties }, required: ['account', ...(t.inputSchema.required || [])] },
  }));
}

/** The `account` parameter with several accounts: its names, and which allow sending, permanent delete and attachments. */
function accountProp(accounts) {
  const names = accounts.map(accountName);
  const which = (key) => accounts.filter((a) => a[key]).map(accountName).join(', ') || 'none';
  return {
    type: 'string',
    enum: names,
    description:
      `The account (mailbox) to use: ${names.join(', ')}. Required: this server has several accounts, and a call acts on ` +
      `the one named only. Sending (ALLOW_SEND): ${which('allowSend')}. Permanent delete (ALLOW_PERMANENT_DELETE): ` +
      `${which('allowPermanentDelete')}. Attachments (ATTACHMENT_DIR): ${which('attachmentDir')}. A call that needs one ` +
      "of these for an account without it is refused, nothing done. Every successful result has account, the account's " +
      "name (list_folders' list is in folders, any other list in result); an error does not.",
  };
}

/** The tools each per-account switch gates, for the refusal with several accounts (the single account's tools aren't listed without it). */
const SEND_TOOLS = ['send_email', 'send_draft'];
const ATTACHMENT_TOOLS = ['list_attachments', 'download_attachment'];
const ATTACHING_TOOLS = ['create_draft', 'update_draft', 'send_email'];

/**
 * With several accounts: why this call is refused for this account, before anything is done (B21, D41), or null. A
 * tool is listed when any account allows it, so the account's own switch is checked here; the handler checks it again.
 */
function accountRefusal(name, account, args, accounts) {
  const others = (key) => accounts.filter((a) => a[key]).map(accountName).join(', ') || 'none';
  const who = `account "${accountName(account)}"`;
  if (SEND_TOOLS.includes(name) && !account.allowSend) {
    return `Sending is not allowed for ${who} (its ALLOW_SEND is off); accounts that can send: ${others('allowSend')}. Nothing was sent.`;
  }
  if (name === 'delete_email' && args.permanent === true && !account.allowPermanentDelete) {
    return (
      `Permanent deletion is not allowed for ${who} (its ALLOW_PERMANENT_DELETE is off); accounts that allow it: ` +
      `${others('allowPermanentDelete')}. Nothing was deleted.`
    );
  }
  const attaching = ATTACHING_TOOLS.includes(name) && args.attachments !== undefined && args.attachments !== null;
  if ((ATTACHMENT_TOOLS.includes(name) || attaching) && !account.attachmentDir) {
    return `Attachments are not set up for ${who} (it has no ATTACHMENT_DIR); accounts with attachments: ${others('attachmentDir')}. Nothing was done.`;
  }
  return null;
}

/** An `account` value for a message: a string JSON-quoted and cut at 40 characters, anything else by its kind. */
const shownAccount = (v) =>
  typeof v === 'string' ? JSON.stringify(v.length > 40 ? `${v.slice(0, 40)}...` : v) : `of type ${v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v}`;

/**
 * The account a call names, and its arguments without `account`; or the refusal. With one account `account` may be
 * left out (the call is exactly today's); with several it is required. Only a name in the config is ever used, so
 * no argument can reach another account's settings, connection or password.
 */
function chooseAccount(accounts, args) {
  const names = accounts.map(accountName);
  const given = Object.hasOwn(args, 'account') && args.account !== undefined && args.account !== null;
  if (!Object.hasOwn(args, 'account')) {
    if (accounts.length > 1) return { error: `account is required: this server has several accounts (${names.join(', ')})` };
    return { account: accounts[0], args };
  }
  const { account: value, ...rest } = args;
  if (!given) {
    if (accounts.length > 1) return { error: `account is required: this server has several accounts (${names.join(', ')})` };
    return { account: accounts[0], args: rest };
  }
  const i = typeof value === 'string' ? names.indexOf(value) : -1;
  if (i < 0) return { error: `Unknown account ${shownAccount(value)}: the accounts are ${names.join(', ')}` };
  return { account: accounts[i], args: rest };
}

/**
 * A result with several accounts: `account` first; list_folders' list goes in `folders`, any other list (such as
 * download_attachment's) or anything else not an object in `result`.
 */
function withAccount(tool, name, data) {
  if (tool === 'list_folders' && Array.isArray(data)) return { account: name, folders: data };
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return { account: name, result: data };
  return { account: name, ...data };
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
  // Each account's config, made once at startup: a handler is given the chosen account's and nothing else.
  const accounts = accountsOf(config);
  const several = accounts.length > 1;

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
    const chosen = chooseAccount(accounts, args && typeof args === 'object' ? args : {});
    if (chosen.error) return fail(chosen.error);
    const refused = several ? accountRefusal(name, chosen.account, chosen.args, accounts) : null;
    if (refused) return fail(refused);
    try {
      const result = await handler(chosen.account, chosen.args);
      return ok(several ? withAccount(name, accountName(chosen.account), result) : result);
    } catch (err) {
      return fail(err?.message || String(err));
    }
  });

  return server;
}
