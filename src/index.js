#!/usr/bin/env node

/**
 * IMAP Email MCP Server: stdio entry point.
 *
 * The tools and handlers are in lib/ (lib/server.js assembles them). Configuration comes from environment variables;
 * see README.md and .env.example.
 *
 * @license MIT
 */

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { accountProblem } from './lib/accounts.js';
import { accountName, accountsOf, loadConfig, prepareAttachments, toolSelection, validateConfig } from './lib/config.js';
import { VERSION } from './lib/constants.js';
import { resolvePasswords } from './lib/credentials.js';
import { createServer, toolDefinitions } from './lib/server.js';

async function main() {
  const config = loadConfig();
  const problems = validateConfig(config);
  if (problems.length) {
    for (const p of problems) console.error(p);
    console.error('Please set these variables before starting the server.');
    process.exit(1);
  }
  // IMAP_PASSWORD_CREDENTIAL / SMTP_PASSWORD_CREDENTIAL: read once, now, only once every account's settings have
  // passed; the password stays in memory only, in its own account's config. A failure in any account stops the server
  // (named) before any connection.
  for (const account of accountsOf(config)) {
    try {
      await resolvePasswords(account);
    } catch (err) {
      console.error(accountProblem(account, err.message));
      process.exit(1);
    }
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

  // With several accounts (B21), each account's switches, by its name.
  const exposed = new Set(toolDefinitions(config).map((t) => t.name));
  const accounts = config.accounts
    ? `, ${config.accounts.length} account${config.accounts.length === 1 ? '' : 's'}: ` +
      config.accounts.map((account) => `${accountName(account)} ${switchState(account, exposed)}`).join(', ')
    : ` ${switchState(config, exposed)}`;
  // With IMAP_TOOLS: how many of the tools the other settings allow are exposed, and any group that adds none (B16).
  const selection = toolSelection(config);
  const tools = selection
    ? `, tools: ${selection.names.size} of ${toolDefinitions({ ...config, tools: null }).length}` +
      (selection.notes.length ? ` (${selection.notes.join('; ')})` : '')
    : '';
  console.error(`IMAP Email MCP Server ${VERSION} running on stdio${accounts}${tools}`);
}

/**
 * An account's switches that are on, in parentheses, each named as enabled only when IMAP_TOOLS exposes a tool it adds
 * to (R2.2, DG4): one whose tools are all hidden is named apart, so the line never says a hidden tool is on.
 */
function switchState(account, exposed) {
  const switches = [
    [account.allowSend, 'send', ['send_email', 'send_draft']],
    [account.allowPermanentDelete, 'permanent delete', ['delete_email']],
    [account.attachmentDir, 'attachments', ['list_attachments', 'download_attachment', 'create_draft', 'update_draft', 'send_email']],
  ].filter(([on]) => on);
  const shown = (tools) => tools.some((name) => exposed.has(name));
  const enabled = switches.filter(([, , tools]) => shown(tools)).map(([, name]) => name);
  const hidden = switches.filter(([, , tools]) => !shown(tools)).map(([, name]) => name);
  const state = [
    enabled.length && `enabled: ${enabled.join(', ')}`,
    hidden.length && `enabled but not exposed by IMAP_TOOLS: ${hidden.join(', ')}`,
  ].filter(Boolean);
  return state.length ? `(${state.join('; ')})` : '(send and permanent delete disabled)';
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
