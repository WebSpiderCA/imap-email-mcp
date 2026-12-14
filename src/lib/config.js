/**
 * IMAP Email MCP Server: the environment read into a config (loadConfig), IMAP_TOOLS's groups (toolSelection), the
 * startup checks (validateConfig) and the attachment folders made at startup (prepareAttachments).
 *
 * @license MIT
 */

import { attachmentFolders, checkAttachmentDir } from './attachments.js';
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

export function loadConfig(env = process.env) {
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
    env.IMAP_CONNECTION_TIMEOUT !== undefined ? 'IMAP_CONNECTION_TIMEOUT' : 'IMAP_AUTH_TIMEOUT';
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
    // IMAP_TOOLS (B16, D26): the tool names and groups to expose, as written (trimmed, blank entries dropped); null
    // when unset or blank, which is every tool the other settings allow. toolSelection reads it.
    tools:
      env.IMAP_TOOLS !== undefined && String(env.IMAP_TOOLS).trim() !== ''
        ? String(env.IMAP_TOOLS).split(',').map((s) => s.trim()).filter(Boolean)
        : null,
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
export function toolSelection(config) {
  if (!config.tools) return null;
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

export function validateConfig(config) {
  const missing = [];
  if (!config.imap.host) missing.push('IMAP_HOST');
  if (!config.imap.user) missing.push('IMAP_USER');
  if (!config.imap.pass && !config.imap.passCredential) missing.push('IMAP_PASSWORD (or IMAP_PASSWORD_CREDENTIAL)');
  const problems = missing.length ? [`Missing required environment variables: ${missing.join(', ')}`] : [];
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
  problems.push(...(config.invalid || []));
  problems.push(...(toolSelection(config)?.problems || []));
  if (config.maxBodyChars < MIN_CHARS || config.maxBodyChars > MAX_CHARS_CEILING) {
    problems.push(`MAX_BODY_CHARS must be from ${MIN_CHARS} to ${MAX_CHARS_CEILING} (got ${config.maxBodyChars})`);
  }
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
  if (config.maxAttachmentBytes > MAX_ATTACHMENT_CEILING) {
    problems.push(`MAX_ATTACHMENT_BYTES must be at most ${MAX_ATTACHMENT_CEILING} (100 MiB) (got ${config.maxAttachmentBytes})`);
  }
  if (config.attachmentDir) {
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
  if (!config.attachmentDir) return [];
  try {
    attachmentFolders(config);
    return [];
  } catch (err) {
    return [err.message];
  }
}
