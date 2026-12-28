/**
 * IMAP Email MCP Server: the environment read into a config (loadConfig), IMAP_TOOLS's groups (toolSelection), the
 * startup checks (validateConfig) and the attachment folders made at startup (prepareAttachments).
 *
 * Several accounts (B21): with only the single-account variables, the config is today's, one account named `default`.
 * With an accounts file or numbered variables (accounts.js finds them), it is `{ accounts: [...], ...server-wide }`:
 * each account a config of today's shape (its own settings and the server-wide ones), which is all a handler is
 * given, so no handler can read another account's settings or password.
 *
 * @license MIT
 */

import { accountProblem, accountsFileProblems, crossAccountProblems, findAccounts } from './accounts.js';
import { attachmentFolders, checkAttachmentDir } from './attachments.js';
import { stateDirProblem } from './checkState.js';
import { readSignature } from './signatureFile.js';
import { MAX_CHARS_CEILING, MIN_CHARS } from './validation.js';

/** MAX_ATTACHMENT_BYTES' default: 25 MiB (26,214,400 bytes), as MAX_SEND_BYTES. */
const DEFAULT_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** The largest MAX_ATTACHMENT_BYTES: 100 MiB. An attachment is held in memory (once, as its chunks) until it is complete. */
const MAX_ATTACHMENT_CEILING = 100 * 1024 * 1024;

/** MAX_RECEIVED_BYTES' default: 1 GiB in received/ altogether. */
const DEFAULT_RECEIVED_BYTES = 1024 * 1024 * 1024;

function envBool(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(value).trim());
}

/** true or false (any case) from the environment, blank for the default; anything else is reported by validateConfig. */
function envTrueFalse(env, name, fallback, invalid) {
  const raw = env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const v = String(raw).trim().toLowerCase();
  if (v === 'true' || v === 'false') return v === 'true';
  invalid.push(`${name} must be true or false (got "${raw}")`);
  return fallback;
}

/** A positive whole number from the environment; anything else is reported by validateConfig. */
function envInt(env, name, fallback, invalid) {
  const raw = env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const n = Number(String(raw).trim());
  if (!Number.isInteger(n) || n < 1) {
    invalid.push(`${name} must be a positive whole number (got "${raw}")`);
    return fallback;
  }
  return n;
}

/** A password from the environment, as written (never trimmed); blank (empty or only white space) is unset. */
function envPassword(env, name) {
  const raw = env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
  return raw;
}

/** A credential name from the environment (trimmed); blank is unset. */
function envName(env, name) {
  const raw = env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  return String(raw).trim();
}

/** The most entries IGNORE_SENDERS takes (B24). */
export const MAX_IGNORE_SENDERS = 50;

/** The longest IGNORE_SENDERS entry, in characters (an address is at most 254). */
const MAX_IGNORE_ENTRY = 254;

/** What is wrong with one IGNORE_SENDERS entry (trimmed), or null. Never its text: the message names its position. */
function ignoreEntryProblem(entry) {
  if (!entry) return 'is empty (two commas together, or one at the start or end)';
  if ([...entry].length > MAX_IGNORE_ENTRY) return `is over ${MAX_IGNORE_ENTRY} characters`;
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(entry)) return 'holds a control character or a line break';
  if (/\s/u.test(entry)) return 'holds a space';
  if (/["']/.test(entry)) return 'holds a quote';
  // imapflow sends a value made of a backslash and atom characters bare, as it sends a flag (\Seen), and the server
  // answers BAD to FROM \Seen: every listing of the account would fail (2.3 audit, ST7). Anything else is quoted.
  if (entry.startsWith('\\')) return 'starts with a backslash';
  return null;
}

/**
 * IGNORE_SENDERS (B24, D33): the From substrings the account's listings leave out, comma-separated, each trimmed; null
 * when unset or blank. A bad entry or more than MAX_IGNORE_SENDERS is reported by validateConfig, naming the entry by
 * its position, never its text; the list is then null.
 */
function envIgnoreSenders(env, invalid) {
  const raw = env.IGNORE_SENDERS;
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const entries = String(raw).split(',').map((s) => s.trim());
  if (entries.length > MAX_IGNORE_SENDERS) {
    invalid.push(`IGNORE_SENDERS has ${entries.length} entries; the most is ${MAX_IGNORE_SENDERS}`);
    return null;
  }
  const problems = entries.map((entry, i) => [i + 1, ignoreEntryProblem(entry)]).filter(([, problem]) => problem);
  for (const [n, problem] of problems) invalid.push(`IGNORE_SENDERS entry ${n} ${problem}`);
  return problems.length ? null : entries;
}

/** The account the single-account variables make (B21, D34 2). */
const DEFAULT_ACCOUNT = 'default';

/**
 * The config: the single account's, as it always was, or with an accounts file or numbered variables `{ way,
 * accounts, invalid, ...server-wide }`. Each account is read by loadOne from its own settings (under their
 * single-account names, so every default and check is the same), then given the server-wide settings; nothing is
 * inherited from another account or from the single-account variables (set together, they are an error).
 */
export function loadConfig(env = process.env) {
  // IMAP_ACCOUNTS_FILE: the accounts file's absolute path (accounts.js reads it).
  const found = findAccounts(env, env.IMAP_ACCOUNTS_FILE);
  if (found.way === 'single') return loadOne(env);
  // The server-wide settings, read from the environment once (loadOne reads only those, as it is given only those).
  const server = loadOne(Object.fromEntries(SERVER_WIDE.filter((k) => env[k] !== undefined).map((k) => [k, env[k]])));
  const shared = {
    maxBodyChars: server.maxBodyChars,
    maxAttachmentBytes: server.maxAttachmentBytes,
    tools: server.tools,
    stateDir: server.stateDir,
  };
  const accounts = found.accounts.map(({ name, label, prefix, env: settings }) => ({
    ...loadOne(settings),
    ...shared,
    name,
    label,
    prefix,
  }));
  // Each account's SIGNATURE_FILE is checked against every other account's ATTACHMENT_DIR at every compose, as against
  // its own (readSignature): a list of paths, nothing else of the other accounts.
  for (const account of accounts) {
    account.otherAttachmentDirs = accounts.filter((a) => a !== account && a.attachmentDir).map((a) => a.attachmentDir);
    // The accounts file is never attached (2.3 audit, AC3): readOutboxFile refuses the file it names, and the file read
    // at startup (its device and file id), wherever it is now.
    if (found.file) Object.assign(account, { accountsFile: found.file, accountsFileId: found.fileId });
  }
  return { way: found.way, invalid: [...found.problems, ...server.invalid], accounts, ...(found.file ? { accountsFile: found.file } : {}), ...shared };
}

/** The server-wide settings' variables (accounts.js's SERVER_WIDE_SETTINGS but the file's own path). */
const SERVER_WIDE = ['MAX_BODY_CHARS', 'MAX_ATTACHMENT_BYTES', 'IMAP_TOOLS', 'IMAP_STATE_DIR'];

/** The config's accounts: each one's config (the single account's config is itself). */
export const accountsOf = (config) => config.accounts ?? [config];

/** An account's name: the single account is `default`. */
export const accountName = (account) => account.name ?? DEFAULT_ACCOUNT;

/**
 * What the tool list is built from (B21, D41): with several accounts, a tool is listed when at least one account
 * allows it, so the switches are "any account's". Only the switches and the server-wide settings; `attachmentDir` is
 * true, not a path, so this is never a config a handler could use. The single account's config is itself.
 */
export function toolView(config) {
  if (!config.accounts) return config;
  const { accounts } = config;
  const withDir = accounts.filter((a) => a.attachmentDir);
  const limits = [...new Set(withDir.map((a) => a.maxReceivedBytes))];
  return {
    tools: config.tools,
    maxBodyChars: config.maxBodyChars,
    maxAttachmentBytes: config.maxAttachmentBytes,
    // list_emails' new_only and mark_checked (B23): true, not the path.
    stateDir: Boolean(config.stateDir),
    allowSend: accounts.some((a) => a.allowSend),
    allowPermanentDelete: accounts.some((a) => a.allowPermanentDelete),
    // list_emails' and search_emails' ignore-list sentence (2.3 review): true when any account has IGNORE_SENDERS, not the list.
    anyIgnoreSenders: accounts.some((a) => a.ignoreSenders?.length > 0),
    attachmentDir: withDir.length > 0,
    maxReceivedBytes: limits.length === 1 ? limits[0] : Math.min(...limits),
    // download_attachment's description, when the accounts' MAX_RECEIVED_BYTES differ.
    receivedLimit:
      limits.length > 1 ? `each account's MAX_RECEIVED_BYTES (${withDir.map((a) => `${a.name}: ${a.maxReceivedBytes}`).join(', ')} bytes)` : undefined,
  };
}

function loadOne(env) {
  const invalid = [];
  const imapUser = env.IMAP_USER;
  // A password is used as written, but one that is blank (only white space) is unset, as a blank credential name is.
  const imapPass = envPassword(env, 'IMAP_PASSWORD');
  const smtpPass = envPassword(env, 'SMTP_PASSWORD');
  // A stored credential's name, read by index.js at startup (credentials.js) when the password itself isn't set.
  const imapCredential = envName(env, 'IMAP_PASSWORD_CREDENTIAL');
  const smtpCredential = envName(env, 'SMTP_PASSWORD_CREDENTIAL');
  // Both hosts are trimmed, and a blank one is unset, as the other settings' blanks are (a blank IMAP_HOST is then
  // reported missing).
  const imapHost = envName(env, 'IMAP_HOST') ?? undefined;
  const smtpHostSet = envName(env, 'SMTP_HOST');
  const smtpHost = smtpHostSet || imapHost;
  // SMTP may use the IMAP password only when it is the IMAP host (2.1.1, CR10): SMTP_HOST unset, or the same name.
  const sameHost = !smtpHostSet || smtpHostSet.toLowerCase() === String(imapHost ?? '').toLowerCase();
  // IMAP_AUTH_TIMEOUT is the 1.x name, kept as a fallback.
  const connectionTimeoutVar =
    String(env.IMAP_CONNECTION_TIMEOUT ?? '').trim() ? 'IMAP_CONNECTION_TIMEOUT' : 'IMAP_AUTH_TIMEOUT';
  return {
    invalid,
    // Both a password and a credential name set: reported by validateConfig as ambiguous.
    passwordConflicts: [
      Boolean(imapPass) && imapCredential && 'IMAP',
      Boolean(smtpPass) && smtpCredential && 'SMTP',
    ].filter(Boolean),
    imap: {
      host: imapHost,
      port: envInt(env, 'IMAP_PORT', 993, invalid),
      secure: env.IMAP_TLS !== 'false',
      user: imapUser,
      pass: imapPass,
      passCredential: imapCredential,
      rejectUnauthorized: env.IMAP_TLS_REJECT_UNAUTHORIZED !== 'false',
      // With IMAP_TLS=false: log in only after STARTTLS has upgraded the connection.
      requireTls: envTrueFalse(env, 'IMAP_REQUIRE_TLS', true, invalid),
      connectionTimeout: envInt(env, connectionTimeoutVar, 15000, invalid),
      socketTimeout: envInt(env, 'IMAP_SOCKET_TIMEOUT', 300000, invalid),
    },
    smtp: {
      host: smtpHost,
      port: envInt(env, 'SMTP_PORT', 465, invalid),
      secure: env.SMTP_SECURE !== 'false',
      user: env.SMTP_USER || imapUser,
      // SMTP falls back to the IMAP password, unless it names its own credential or is another host (validateConfig
      // then stops the server when sending is on); resolvePasswords fills in the rest.
      pass: smtpPass || (smtpCredential || !sameHost ? undefined : imapPass),
      passCredential: smtpCredential,
      hasOwnPassword: Boolean(smtpPass) || Boolean(smtpCredential),
      sharesImapPassword: sameHost,
      rejectUnauthorized: env.SMTP_TLS_REJECT_UNAUTHORIZED !== 'false',
      // With SMTP_SECURE=false: authenticate and send only after STARTTLS has upgraded the connection.
      requireTls: envTrueFalse(env, 'SMTP_REQUIRE_TLS', true, invalid),
    },
    from: env.EMAIL_FROM || env.SMTP_USER || imapUser,
    allowSend: envBool(env.ALLOW_SEND, false),
    allowPermanentDelete: envBool(env.ALLOW_PERMANENT_DELETE, false),
    saveSent: (env.SMTP_SAVE_SENT || 'auto').trim().toLowerCase(),
    folders: {
      drafts: env.IMAP_DRAFTS_FOLDER || null,
      sent: env.IMAP_SENT_FOLDER || null,
      trash: env.IMAP_TRASH_FOLDER || null,
    },
    maxBodyChars: envInt(env, 'MAX_BODY_CHARS', 20000, invalid),
    // The operator's setting, as written: it must be an absolute path (2.1.1, CR7), so the client's working directory
    // (a cloned repository, say) can never choose the file. validateConfig and readSignature refuse a relative one.
    signatureFile:
      env.SIGNATURE_FILE !== undefined && String(env.SIGNATURE_FILE).trim() !== '' ? String(env.SIGNATURE_FILE).trim() : null,
    // The attachment folder (D3), as the operator wrote it: validateConfig requires an absolute path.
    attachmentDir:
      env.ATTACHMENT_DIR !== undefined && String(env.ATTACHMENT_DIR).trim() !== '' ? String(env.ATTACHMENT_DIR).trim() : null,
    maxAttachmentBytes: envInt(env, 'MAX_ATTACHMENT_BYTES', DEFAULT_ATTACHMENT_BYTES, invalid),
    // The most received/ may hold, in bytes (2.1.1, FS2): download_attachment refuses a file that would pass it.
    maxReceivedBytes: envInt(env, 'MAX_RECEIVED_BYTES', DEFAULT_RECEIVED_BYTES, invalid),
    // IGNORE_SENDERS and HIDE_AUTOMATED (B24): what list_emails and search_emails leave out for this account.
    ignoreSenders: envIgnoreSenders(env, invalid),
    hideAutomated: envTrueFalse(env, 'HIDE_AUTOMATED', false, invalid),
    // IMAP_TOOLS (B16, D26): the tool names and groups to expose, as written (trimmed, blank entries dropped); null
    // when unset or blank, which is every tool the other settings allow. toolSelection reads it.
    tools:
      env.IMAP_TOOLS !== undefined && String(env.IMAP_TOOLS).trim() !== ''
        ? String(env.IMAP_TOOLS).split(',').map((s) => s.trim()).filter(Boolean)
        : null,
    // IMAP_STATE_DIR (B23, D41): where list_emails' new_only keeps what was marked checked, as the operator wrote it
    // (validateConfig requires an absolute path); null when unset or blank, which leaves new_only and mark_checked out.
    stateDir:
      env.IMAP_STATE_DIR !== undefined && String(env.IMAP_STATE_DIR).trim() !== '' ? String(env.IMAP_STATE_DIR).trim() : null,
  };
}

/**
 * IMAP_TOOLS's groups (B16, D26). A group adds the tools it names that the other settings allow; every tool is in
 * exactly one group.
 */
export const TOOL_GROUPS = {
  read: ['list_folders', 'list_emails', 'get_email', 'search_emails', 'get_thread'],
  organise: ['move_email', 'mark_email', 'delete_email'],
  drafts: ['list_drafts', 'get_draft', 'create_draft', 'update_draft'],
  send: ['send_email', 'send_draft'],
  attachments: ['list_attachments', 'download_attachment'],
};

/** The settings a tool may need: the config key that turns it on, and the setting as the startup error names it. */
const SETTING_SEND = { key: 'allowSend', label: 'ALLOW_SEND=true' };

const SETTING_ATTACHMENTS = { key: 'attachmentDir', label: 'ATTACHMENT_DIR' };

/**
 * The tools that exist only with a setting on, and which setting. A new gated tool must be added here too (the test
 * "IMAP_TOOLS agrees with the other settings on which tools exist" fails otherwise).
 */
const TOOL_NEEDS = {
  send_email: SETTING_SEND,
  send_draft: SETTING_SEND,
  list_attachments: SETTING_ATTACHMENTS,
  download_attachment: SETTING_ATTACHMENTS,
};

/** Whether the settings other than IMAP_TOOLS allow the tool (ALLOW_SEND, ATTACHMENT_DIR). */
function toolAllowed(config, name) {
  return !Object.hasOwn(TOOL_NEEDS, name) || Boolean(config[TOOL_NEEDS[name].key]);
}

/**
 * IMAP_TOOLS resolved (B16, D26), or null when it is unset (every tool the other settings allow). It only narrows:
 * `names` are the tools exposed, those it names that the other settings allow; `requested` every tool it names (groups
 * expanded), so a call to one it doesn't name is refused as unknown; `problems` the startup errors (an unknown name,
 * a tool named one by one whose setting is off, a list that leaves no tool); `notes` the groups that add no tool.
 */
export function toolSelection(server) {
  if (!server.tools) return null;
  // With several accounts, a tool is allowed when any account allows it (B21, D41).
  const config = toolView(server);
  const all = Object.values(TOOL_GROUPS).flat();
  const requested = new Set();
  const unknown = [];
  const problems = [];
  const notes = new Set();
  for (const entry of config.tools) {
    const key = entry.toLowerCase();
    if (Object.hasOwn(TOOL_GROUPS, key)) {
      for (const name of TOOL_GROUPS[key]) requested.add(name);
      if (TOOL_GROUPS[key].every((name) => !toolAllowed(config, name))) {
        notes.add(`${key} adds no tool without ${TOOL_NEEDS[TOOL_GROUPS[key][0]].label}`);
      }
    } else if (all.includes(key)) {
      requested.add(key);
      if (!toolAllowed(config, key)) problems.push(`IMAP_TOOLS: ${key} needs ${TOOL_NEEDS[key].label}`);
    } else {
      unknown.push(JSON.stringify(entry));
    }
  }
  if (unknown.length) {
    problems.unshift(
      `IMAP_TOOLS: unknown tool or group ${unknown.join(', ')}. Groups: ${Object.keys(TOOL_GROUPS).join(', ')}; ` +
        `tools: ${all.join(', ')}`
    );
  }
  const names = new Set([...requested].filter((name) => toolAllowed(config, name)));
  if (!problems.length && !names.size) {
    problems.push(`IMAP_TOOLS leaves no tool to expose${notes.size ? ` (${[...notes].join('; ')})` : ''}: name at least one`);
  }
  return { names, requested, problems, notes: [...notes] };
}

/**
 * The startup problems, each a line for the operator; none means the server may start. With several accounts: every
 * account's (each named), the checks between them, then the server-wide ones; nothing has been read or made yet.
 */
export function validateConfig(config) {
  if (!config.accounts) return configProblems(config);
  const problems = [...config.invalid];
  for (const account of config.accounts) {
    problems.push(...configProblems(account, { server: false }).map((p) => accountProblem(account, p)));
  }
  problems.push(...crossAccountProblems(config.accounts));
  problems.push(...accountsFileProblems(config.accountsFile, config.accounts));
  problems.push(...configProblems(config, { account: false }));
  return problems;
}

/**
 * One config's problems, in the order they have always been listed: `account` the per-account checks, `server` the
 * server-wide ones (IMAP_TOOLS, MAX_BODY_CHARS, MAX_ATTACHMENT_BYTES, IMAP_STATE_DIR). The single account's config has
 * both.
 */
function configProblems(config, { account = true, server = true } = {}) {
  const problems = [];
  if (account) {
    const missing = [];
    if (!config.imap.host) missing.push('IMAP_HOST');
    if (!config.imap.user) missing.push('IMAP_USER');
    if (!config.imap.pass && !config.imap.passCredential) missing.push('IMAP_PASSWORD (or IMAP_PASSWORD_CREDENTIAL)');
    // An accounts file's settings are keys, not variables.
    const what = config.label && !config.prefix ? 'settings' : 'environment variables';
    if (missing.length) problems.push(`Missing required ${what}: ${missing.join(', ')}`);
    for (const kind of config.passwordConflicts || []) {
      problems.push(`${kind}_PASSWORD and ${kind}_PASSWORD_CREDENTIAL are both set: set only one`);
    }
    for (const [variable, name] of [
      ['IMAP_PASSWORD_CREDENTIAL', config.imap.passCredential],
      ['SMTP_PASSWORD_CREDENTIAL', config.smtp.passCredential],
    ]) {
      if (name && (name.startsWith('-') || name.includes('\0'))) {
        problems.push(`${variable} must not start with "-" or contain a NUL character`);
      }
    }
  }
  // The server-wide part of a config with several accounts has its own invalid list (validateConfig adds it).
  if (account) problems.push(...(config.invalid || []));
  if (server) {
    problems.push(...(toolSelection(config)?.problems || []));
    if (config.maxBodyChars < MIN_CHARS || config.maxBodyChars > MAX_CHARS_CEILING) {
      problems.push(`MAX_BODY_CHARS must be from ${MIN_CHARS} to ${MAX_CHARS_CEILING} (got ${config.maxBodyChars})`);
    }
  }
  if (account) {
    if (!['auto', 'true', 'false'].includes(config.saveSent)) {
      problems.push(`SMTP_SAVE_SENT must be auto, true or false (got "${config.saveSent}")`);
    }
    if (config.allowSend && !config.smtp.sharesImapPassword && !config.smtp.hasOwnPassword) {
      // The IMAP password is never sent to another host (2.1.1, CR10).
      problems.push(
        `SMTP_HOST "${config.smtp.host}" is not IMAP_HOST, so the IMAP password is not sent to it: set SMTP_PASSWORD or ` +
          'SMTP_PASSWORD_CREDENTIAL (it may name the same credential as IMAP_PASSWORD_CREDENTIAL), or leave SMTP_HOST unset ' +
          'to send through IMAP_HOST'
      );
    }
    if (config.signatureFile) {
      try {
        readSignature(config, { showPath: true });
      } catch (err) {
        problems.push(err.message);
      }
    }
  }
  if (server && config.maxAttachmentBytes > MAX_ATTACHMENT_CEILING) {
    problems.push(`MAX_ATTACHMENT_BYTES must be at most ${MAX_ATTACHMENT_CEILING} (100 MiB) (got ${config.maxAttachmentBytes})`);
  }
  if (server && config.stateDir) {
    // Only checked: the folder is created on the first mark_checked (B23), so a startup that fails makes nothing.
    const problem = stateDirProblem(config.stateDir);
    if (problem) problems.push(problem);
  }
  if (account && config.attachmentDir) {
    // Only checked (ATTACHMENT_DIR, and outbox/ and received/ where they exist): nothing is created in it here, since
    // the passwords are read after this and may still stop the server (B12, CO12). prepareAttachments creates them.
    try {
      checkAttachmentDir(config.attachmentDir, { subfolders: true });
    } catch (err) {
      problems.push(err.message);
    }
  }
  return problems;
}

/**
 * The last step of startup, once validateConfig found nothing and the passwords are read (B12, CO12): ATTACHMENT_DIR's
 * outbox/ and received/ created if missing, and the real paths the tools use found, once. Returns the problems (a
 * folder that can't be created or isn't a real folder inside ATTACHMENT_DIR), like validateConfig. Without
 * ATTACHMENT_DIR, nothing. A server made without it (the tests) finds them on the first tool call that needs them.
 */
export function prepareAttachments(config) {
  if (config.accounts) return config.accounts.flatMap((account) => prepareAttachments(account).map((p) => accountProblem(account, p)));
  if (!config.attachmentDir) return [];
  try {
    attachmentFolders(config);
    return [];
  } catch (err) {
    return [err.message];
  }
}
