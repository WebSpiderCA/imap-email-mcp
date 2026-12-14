#!/usr/bin/env node

/**
 * IMAP Email MCP Server: stdio entry point.
 *
 * Tools and handlers live in server.js. Configuration comes from environment variables;
 * see README.md and .env.example.
 *
 * @license MIT
 */

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer, loadConfig, prepareAttachments, toolDefinitions, toolSelection, validateConfig, VERSION } from './server.js';
import { resolvePasswords } from './credentials.js';

async function main() {
  const config = loadConfig();
  const problems = validateConfig(config);
  if (problems.length) {
    for (const p of problems) console.error(p);
    console.error('Please set these variables before starting the server.');
    process.exit(1);
  }
  // IMAP_PASSWORD_CREDENTIAL / SMTP_PASSWORD_CREDENTIAL: read once, now; the password stays in memory only.
  try {
    await resolvePasswords(config);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  // ATTACHMENT_DIR's outbox/ and received/ are created last, so a startup that fails before this creates nothing (B12, CO12).
  const late = prepareAttachments(config);
  if (late.length) {
    for (const p of late) console.error(p);
    process.exit(1);
  }

  const server = createServer(config);
  await server.connect(new StdioServerTransport());

  // Exit when the client closes the pipe, so the process never lingers after a session ends.
  process.stdin.on('close', () => process.exit(0));

  const enabled = [config.allowSend && 'send', config.allowPermanentDelete && 'permanent delete', config.attachmentDir && 'attachments'].filter(
    Boolean
  );
  // With IMAP_TOOLS: how many of the tools the other settings allow are exposed, and any group that adds none (B16).
  const selection = toolSelection(config);
  const tools = selection
    ? `, tools: ${selection.names.size} of ${toolDefinitions({ ...config, tools: null }).length}` +
      (selection.notes.length ? ` (${selection.notes.join('; ')})` : '')
    : '';
  console.error(
    `IMAP Email MCP Server ${VERSION} running on stdio` +
      (enabled.length ? ` (enabled: ${enabled.join(', ')})` : ' (send and permanent delete disabled)') +
      tools
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
