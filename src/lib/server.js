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
import { MAX_ACCOUNTS } from './accounts.js';
import { ATTACHMENTS_DISABLED } from './attachments.js';
import { accountName, accountsOf, toolSelection, toolView } from './config.js';
import { VERSION } from './constants.js';
import { getErrorField, getErrorMessage } from './errors.js';
import { codePointCut } from './format.js';
import { withShortTimeout } from './imapClient.js';
import { attachmentHandlers, attachmentTools } from './tools/attachments.js';
import { draftHandlers, draftTools } from './tools/drafts.js';
import { organiseHandlers, organiseTools } from './tools/organise.js';
import { accountReads, readHandlers, readTools } from './tools/read.js';
import { SEND_DISABLED, sendHandlers, sendTools } from './tools/send.js';

/**
 * The tools that read several accounts in one call, given `account: "all"` or a list of names (B22, D34 4). Every
 * other tool takes one account: a UID means something only in one account's folder, and an acting tool never acts
 * on several (D41).
 */
const MULTI_ACCOUNT_TOOLS = Object.keys(accountReads);

/**
 * The most messages one call across accounts lists in all (B22). Measured in the spec's Step 0: a listed message is
 * about 680 bytes as the result prints it, so 100 is about 68 KB, as large as one account's largest list (limit 100).
 * config.accountResultLimit lowers it in tests.
 */
export const ACCOUNT_RESULT_LIMIT = 100;

/**
 * The cap for one call across accounts: config.accountResultLimit (set only by tests), else ACCOUNT_RESULT_LIMIT. It
 * must be a whole number of at least 1: NaN would make `listed + limit > cap` always false and the cap never stop.
 */
function accountResultCap(config) {
  const n = config.accountResultLimit ?? ACCOUNT_RESULT_LIMIT;
  if (!Number.isInteger(n) || n < 1) throw new Error('accountResultLimit must be a whole number of at least 1');
  return n;
}

/**
 * The tool list. With several accounts (B21, D41) a tool is listed when at least one account allows it (toolView),
 * and every tool takes `account`, required: one of the names, or for the MULTI_ACCOUNT_TOOLS also "all" or a list
 * (B22). With one account the list is exactly the single account's (no `account` in it: the argument is still
 * accepted, but only the account's own name, or "all" or a list of it for the MULTI_ACCOUNT_TOOLS).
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
  const one = accountProp(accounts, false);
  // The cap a call applies; a bad test value (refused by every call across accounts) is neither shown nor thrown here.
  let cap = ACCOUNT_RESULT_LIMIT;
  try {
    cap = accountResultCap(config);
  } catch {
    // keep ACCOUNT_RESULT_LIMIT
  }
  const several = accountProp(accounts, true, cap);
  return listed.map((t) => ({
    ...t,
    inputSchema: {
      ...t.inputSchema,
      properties: { account: MULTI_ACCOUNT_TOOLS.includes(t.name) ? several : one, ...t.inputSchema.properties },
      required: ['account', ...(t.inputSchema.required || [])],
    },
  }));
}

/**
 * The `account` parameter with several accounts: its names, and which allow sending, permanent delete and attachments.
 * For the MULTI_ACCOUNT_TOOLS (`multi`) also "all" or a list of names, and the grouped result.
 */
function accountProp(accounts, multi, cap) {
  const names = accounts.map(accountName);
  const which = (key) => accounts.filter((a) => a[key]).map(accountName).join(', ') || 'none';
  const switches =
    `Sending (ALLOW_SEND): ${which('allowSend')}. Permanent delete (ALLOW_PERMANENT_DELETE): ` +
    `${which('allowPermanentDelete')}. Attachments (ATTACHMENT_DIR): ${which('attachmentDir')}. A call that needs one ` +
    "of these for an account without it is refused, nothing done. Every successful result has account, the account's " +
    "name (list_folders' list is in folders, any other list in result); a call that fails (an error result) does not.";
  if (!multi) {
    return {
      type: 'string',
      enum: names,
      description:
        `The account (mailbox) to use: ${names.join(', ')}. Required: this server has several accounts, and a call acts on ` +
        `the one named only: one account, never "all" or a list (only ${MULTI_ACCOUNT_TOOLS.join(', ')} read several). ` +
        switches,
    };
  }
  return {
    anyOf: [
      { type: 'string', enum: [...names, 'all'] },
      { type: 'array', items: { type: 'string', enum: names }, minItems: 1, maxItems: names.length, uniqueItems: true },
    ],
    description:
      `The account (mailbox) to read: ${names.join(', ')}; "all" for every account (in that order); or a list of names ` +
      '(read in the order given). Required: this server has several accounts. ' +
      switches +
      ' With "all" or a list the accounts are read one after another, each as it would be alone (folder, limit and ' +
      'the other arguments apply to each; a server silent for its connection timeout fails that account), and the ' +
      "result is { accounts: [...], accounts_failed: [...] }: each entry is that account's result with account, or " +
      '{ account, error } when its connection, login or folder failed ' +
      `(never shown as empty; its name is then in accounts_failed). At most ${cap} messages are listed in all: an ` +
      `account is read only while the messages already listed plus limit are at most ${cap}, the rest are listed as ` +
      '{ account, not_read: "result limit" } and the result has result_limit_reached: true (a smaller limit reads ' +
      'more accounts in one call).',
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
/** An unknown account's name, cut at 40 characters (code points). */
const shortName = (name) => {
  const end = codePointCut(name, 40);
  return end === -1 ? name : `${name.slice(0, end)}...`;
};

const shownAccount = (v) =>
  typeof v === 'string' ? JSON.stringify(shortName(v)) : `of type ${v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v}`;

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
 * The accounts a call to one of the MULTI_ACCOUNT_TOOLS names with `account: "all"` or a list (B22), and its
 * arguments without `account`; the refusal; or null when `account` is neither (one account, chooseAccount). "all" is
 * every account in configuration order; a list is 1 to 20 distinct names, in its order. Every entry is checked before
 * any connection, and only names in the config are used.
 */
function chooseAccounts(accounts, args) {
  if (!Object.hasOwn(args, 'account')) return null;
  const { account: value, ...rest } = args;
  if (value !== 'all' && !Array.isArray(value)) return null;
  if (value === 'all') return { accounts, args: rest };
  const names = accounts.map(accountName);
  const list = `the accounts are ${names.join(', ')}`;
  if (!value.length) return { error: `account is an empty list: name one or more accounts, or "all" (${list})` };
  if (value.length > MAX_ACCOUNTS) return { error: `account lists ${value.length} names; the most is ${MAX_ACCOUNTS} (${list})` };
  const chosen = [];
  for (const entry of value) {
    const i = typeof entry === 'string' ? names.indexOf(entry) : -1;
    if (i < 0) return { error: `Unknown account ${shownAccount(entry)} in the list: ${list}` };
    if (chosen.includes(accounts[i])) return { error: `account "${entry}" is in the list twice: name each account once (${list})` };
    chosen.push(accounts[i]);
  }
  return { accounts: chosen, args: rest };
}

/** A tool outside MULTI_ACCOUNT_TOOLS given "all" or a list: refused, naming the tools that read several (D41). */
function singleAccountOnly(tool, accounts, args) {
  if (!Object.hasOwn(args, 'account') || (args.account !== 'all' && !Array.isArray(args.account))) return null;
  return (
    `${tool} takes one account, not "all" or a list: only ${MULTI_ACCOUNT_TOOLS.join(', ')} read several ` +
    `(the accounts are ${accounts.map(accountName).join(', ')})`
  );
}

/**
 * The most time one account has in a read across accounts, 10 minutes: a server that keeps sending but never answers would
 * otherwise hold up the accounts after it for ever. A listing takes seconds. An honest server can be busy for minutes with
 * a search of a very large mailbox, and says so meanwhile, so the limit is well above that.
 */
const MAX_ACCOUNT_READ_MS = 10 * 60 * 1000;

/** The longest time a timer takes, about 24 days: Node fires one with a longer time at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * An account's config for its part of a read across accounts (2.3 audit, AC1): its IMAP socket timeout (how long a
 * command may wait with nothing from the server) no longer than its connection timeout, so a server that greets and
 * then stalls ends only its own part, as failed, after IMAP_CONNECTION_TIMEOUT (15 s by default) instead of holding up
 * every account after it for IMAP_SOCKET_TIMEOUT (5 minutes). A server that keeps answering has MAX_ACCOUNT_READ_MS, or
 * IMAP_SOCKET_TIMEOUT when that is longer.
 *
 * @param account The account's config, which is not changed.
 * @return A copy with the shorter of the two timeouts as its socket timeout, and the limit (a test's own is kept).
 */
function acrossAccounts(account) {
  const { readLimit = Math.min(Math.max(MAX_ACCOUNT_READ_MS, account.imap.socketTimeout), MAX_TIMER_MS) } =
    account.imap;
  const short = withShortTimeout(account);
  return { ...short, imap: { ...short.imap, readLimit } };
}

/** The error of an account whose read threw a value with no text. */
const NO_ERROR_TEXT = 'the read failed, and the error has no text';

/** The error of an account that timed out in a read across accounts (acrossAccounts), naming the bound. */
function acrossError(account, err) {
  let message;
  try {
    message = `${getErrorMessage(err)}`;
  } catch {
    return NO_ERROR_TEXT;
  }
  if (getErrorField(err, 'code') !== 'ETIMEOUT' && !/^Socket timeout/i.test(message)) return message;
  const { connectionTimeout, socketTimeout } = account.imap;
  if (!(connectionTimeout < socketTimeout)) return message;
  return (
    `timed out: the IMAP server sent nothing for ${connectionTimeout / 1000} s, this account's IMAP_CONNECTION_TIMEOUT, ` +
    'which bounds each account in a read across accounts; a call for this account alone waits up to its ' +
    `IMAP_SOCKET_TIMEOUT (${socketTimeout / 1000} s)`
  );
}

/**
 * One of the MULTI_ACCOUNT_TOOLS across `chosen` (B22, D34 4): its arguments are checked once, before any connection
 * (a problem refuses the call), then each account is read in turn over its own connection, closed before the next
 * opens, so there is one connection at a time. A server that stops answering ends its account's part after its
 * connection timeout (acrossAccounts). An account whose read throws, whatever the error, is `{ account, error }` (the
 * message a call for it alone would give, as that call reports any error, or the timeout's) and is listed in
 * accounts_failed, never shown as empty. An account is
 * read only while the messages already listed plus the call's limit are at most `cap` (the first always is); the call's
 * limit is at most MAX_LIMIT, which the cap equals outside tests, so the total never passes it and no account's list is
 * cut short (a test cap below the limit lets the first account pass it); the
 * rest are `{ account, not_read: "result limit" }`, with result_limit_reached.
 */
async function readAccounts(tool, chosen, args, { all, several, cap, server }) {
  // `server`: the server's config, for its server-wide settings (list_emails' IMAP_STATE_DIR, B23).
  const { limit, read } = accountReads[tool](args, server);
  const entries = [];
  const failed = [];
  let listed = 0;
  let stopped = false;
  for (const [i, account] of chosen.entries()) {
    const name = accountName(account);
    if (stopped || (i > 0 && listed + limit > cap)) {
      stopped = true;
      entries.push({ account: name, not_read: 'result limit' });
      continue;
    }
    // The account's own switches, as a call for it alone checks them (none gates a read today).
    const refused = several ? accountRefusal(tool, account, args, all) : null;
    try {
      if (refused) throw new Error(refused);
      const data = await read(acrossAccounts(account));
      entries.push(withAccount(tool, name, data));
      // A compact listing (B24) has its messages as lines.
      if (Array.isArray(data?.messages)) listed += data.messages.length;
      else if (Array.isArray(data?.lines)) listed += data.lines.length;
    } catch (err) {
      entries.push({ account: name, error: acrossError(account, err) });
      failed.push(name);
    }
  }
  return {
    accounts: entries,
    ...(failed.length ? { accounts_failed: failed } : {}),
    ...(stopped ? { result_limit_reached: true } : {}),
  };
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
    const input = args && typeof args === 'object' ? args : {};
    if (MULTI_ACCOUNT_TOOLS.includes(name)) {
      const across = chooseAccounts(accounts, input);
      if (across?.error) return fail(across.error);
      if (across) {
        try {
          const cap = accountResultCap(config);
          return ok(await readAccounts(name, across.accounts, across.args, { all: accounts, several, cap, server: config }));
        } catch (err) {
          return fail(err?.message || String(err));
        }
      }
    } else {
      const refusal = singleAccountOnly(name, accounts, input);
      if (refusal) return fail(refusal);
    }
    const chosen = chooseAccount(accounts, input);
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
