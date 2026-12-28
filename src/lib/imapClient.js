/**
 * IMAP Email MCP Server: the IMAP connection (withImap: TLS, the client ID, logout), capabilities, the special folders
 * and folder comparison, and UID SEARCH. No tool rules.
 *
 * @license MIT
 */

import { ImapFlow } from 'imapflow';
// imapflow's own check (package export ./lib/*.js), so our gates agree with the library's choice of MOVE/UID EXPUNGE;
// and its path normalization, so a folder argument is compared with Trash as the server will be asked for it
// (R2.2, DG1)
import { hasCapability, normalizePath } from 'imapflow/lib/tools.js';
import { accountName } from './config.js';
import { VERSION } from './constants.js';
import { certificateAdvice, getErrorField, ImapError, InputError, redactSecret, serverText, TLS_CERT_ERROR } from './errors.js';
import { hasFlag } from './format.js';
import { isThrottled, nameRefusals, serverSaid } from './refusals.js';

/** IMAP_REQUIRE_TLS's advice, after a refused STARTTLS. */
const IMAP_TLS_ADVICE = 'Use IMAP_TLS=true (port 993), or set IMAP_REQUIRE_TLS=false only for a trusted local server.';

/**
 * With IMAP_TLS=false and IMAP_REQUIRE_TLS (the default), imapflow logs in only after STARTTLS (doSTARTTLS: true) and
 * otherwise fails with tlsFailed set, before LOGIN. That failure is reported naming the setting; the library's reason
 * carries no credential.
 */
function imapTlsError(client, err) {
  if (!err?.tlsFailed) return err;
  if (!client.capabilities?.has('STARTTLS')) {
    return new Error(`The IMAP server did not offer STARTTLS, so the password was not sent. ${IMAP_TLS_ADVICE}`);
  }
  const advice = TLS_CERT_ERROR.test(String(err.code ?? '')) ? certificateAdvice('IMAP') : IMAP_TLS_ADVICE;
  return new Error(`STARTTLS with the IMAP server failed (${err.message}), so the password was not sent. ${advice}`);
}

/**
 * With IMAP_TLS (TLS from the start), a certificate that failed verification: Node's reason, that the password was not
 * sent, and certificateAdvice.
 *
 * @param err What connect rejected with.
 * @return `err` as it is when its `code` isn't one of Node's certificate codes (TLS_CERT_ERROR); else an ImapError,
 *   `err` its cause.
 */
function imapCertificateError(err) {
  if (!TLS_CERT_ERROR.test(String(getErrorField(err, 'code') ?? ''))) return err;
  return new ImapError(
    `The IMAP server's certificate was refused (${getErrorField(err, 'message')}), so the password was not sent. ${certificateAdvice('IMAP')}`,
    { cause: err }
  );
}

/** Gmail's advice after a refused login (a Gmail host, or a server listing X-GM-EXT-1). */
const GMAIL_LOGIN_ADVICE = 'Gmail needs an app password (2-step verification on); see the README';

/**
 * A refused login (imapflow sets authenticationFailed on a tagged NO or BAD to LOGIN or AUTHENTICATE) as
 * `Login failed for account "<name>": <the server's text>`, instead of imapflow's bare "Command failed". The text is
 * the server's response text when the message is that bare one (else the message, as imapflow's own "No password
 * configured"), as serverText gives it: an echoed password replaced (as sent, IMAP-quoted or base64 as AUTHENTICATE
 * sends it, in any letter case, also with its spacing put on one line), on one line, at most 300 code points. A server that
 * asks to wait says so. Any other error is returned as it is. `capabilities` is the server's (before login, as it greeted).
 */
export function loginError(config, capabilities, err) {
  if (isThrottled(err)) {
    const said = typeof err.responseText === 'string' ? serverText(err.responseText, { user: config.imap?.user, pass: config.imap?.pass }) : '';
    return new Error(
      `The mail server asks to wait before the next login${said && ` (the server said "${said.replaceAll('"', "'")}")`}: try again in a few minutes`
    );
  }
  if (!err?.authenticationFailed) return err;
  const given = typeof err.message === 'string' && err.message && err.message !== 'Command failed' ? err.message : '';
  const text = serverText(given || err.responseText || 'the server refused the login', { user: config.imap?.user, pass: config.imap?.pass });
  const host = String(config.imap?.host ?? '').trim().toLowerCase();
  const gmail = host === 'imap.gmail.com' || host === 'imap.googlemail.com' || Boolean(capabilities?.has?.('X-GM-EXT-1'));
  const advice = gmail ? `${/[.!?]$/.test(text) ? '' : '.'} ${GMAIL_LOGIN_ADVICE}` : '';
  return new Error(`Login failed for account "${accountName(config)}": ${text}${advice}`);
}

/**
 * Wait for a connection's work, but no longer than a limit: a server that keeps sending without ever answering the command
 * is never idle, so no socket timeout ends it.
 *
 * @param client The work's client, closed at the limit.
 * @param work The work. After the limit it is no longer waited for; on a closed connection it fails, unheard.
 * @param limit The limit, in ms.
 * @return A promise that settles as `work` does, or rejects with an ImapError at the limit.
 */
async function withinLimit(client, work, limit) {
  let timer;
  const late = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new ImapError(
          `timed out: the IMAP server kept sending, but this account's read wasn't done after ${limit / 1000} s, the most ` +
            'an account gets in a read across accounts; a call for this account alone has no such limit'
        )
      );
      client.close();
    }, limit);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The slowest line, in bytes per ms, on which withShortTimeout lets an upload finish: 512 KiB (about 4 Mbit) a second. */
const SLOWEST_UPLOAD = (512 * 1024) / 1000;

/**
 * An account's config for a connection that must not hold up what is waiting for it: a server that stops answering ends it
 * after IMAP_CONNECTION_TIMEOUT (15 s by default), not after IMAP_SOCKET_TIMEOUT (5 minutes).
 *
 * @param account The account's config, which is not changed.
 * @param upload How many bytes one command uploads (0 by default). imapflow writes them at once, which can count as
 *   silence until the last one is out, so the timeout is longer by the time they take on a slow line.
 * @return A copy with the shorter of the two timeouts as its socket timeout.
 */
export function withShortTimeout(account, upload = 0) {
  const { connectionTimeout, socketTimeout } = account.imap;
  const short = connectionTimeout + Math.ceil(upload / SLOWEST_UPLOAD);
  return { ...account, imap: { ...account.imap, socketTimeout: Math.min(short, socketTimeout) } };
}

/**
 * Give an open connection's server, from now on, no more time than withShortTimeout gives a new one: something is done that
 * the caller is waiting to hear of, such as a sent draft.
 *
 * @param client The connected client.
 * @param account The account's config.
 * @param upload How many bytes one command uploads.
 */
export function shortenTimeout(client, account, upload) {
  // imapflow sets its socketTimeout on the socket once, as it connects; its own handler stays.
  const { socketTimeout } = withShortTimeout(account, upload).imap;
  client.socket?.setTimeout?.(socketTimeout);
  // It also waits as long as a server asks for, up to half of this.
  client.socketTimeout = socketTimeout;
}

export async function withImap(config, fn) {
  const requireStartTls = !config.imap.secure && config.imap.requireTls;
  const client = new ImapFlow({
    host: config.imap.host,
    port: config.imap.port,
    secure: config.imap.secure,
    // Unset is imapflow's opportunistic STARTTLS (IMAP_REQUIRE_TLS=false); true together with secure is an error.
    ...(requireStartTls ? { doSTARTTLS: true } : {}),
    auth: { user: config.imap.user, pass: config.imap.pass },
    tls: { rejectUnauthorized: config.imap.rejectUnauthorized },
    connectionTimeout: config.imap.connectionTimeout,
    socketTimeout: config.imap.socketTimeout,
    logger: false,
    // Sent as IMAP ID (RFC 2971) when the server advertises it (imapflow does this itself, after STARTTLS): some
    // servers (163.com and other NetEase hosts) refuse SELECT from a client that hasn't identified itself. Only the
    // name and version: what imapflow adds of its own (vendor and support-url, and from 2.14 on the operating system and
    // its version) is cleared, since an empty value isn't sent. A field that a later imapflow adds must be cleared here
    // too; a test shows it.
    clientInfo: { name: 'imap-email-mcp', version: VERSION, vendor: null, 'support-url': null, os: null, 'os-version': null },
  });
  // An 'error' event with no listener would crash the process. The awaited command reports the
  // failure to the caller; the event is logged to stderr for the operator, an echoed password replaced as in
  // loginError.
  client.on('error', (err) => {
    console.error(`[imap-email-mcp] IMAP connection error: ${redactSecret(err?.message || err, { user: config.imap.user, pass: config.imap.pass })}`);
  });
  const run = async () => {
    try {
      await client.connect();
    } catch (err) {
      const failure = requireStartTls ? imapTlsError(client, err) : config.imap.secure ? imapCertificateError(err) : err;
      throw loginError(config, client.capabilities, failure);
    }
    nameRefusals(client, { user: config.imap.user, pass: config.imap.pass });
    try {
      return await fn(client);
    } finally {
      await client.logout().catch(() => client.close());
    }
  };
  // Only a read across accounts has a limit (acrossAccounts).
  const { readLimit } = config.imap;
  return readLimit === undefined ? run() : withinLimit(client, run(), readLimit);
}

const SPECIAL = {
  drafts: { use: '\\Drafts', names: ['drafts', 'draft', 'draft messages'] },
  sent: { use: '\\Sent', names: ['sent', 'sent items', 'sent messages', 'sent mail'] },
  trash: { use: '\\Trash', names: ['trash', 'deleted items', 'deleted messages', 'bin', 'deleted'] },
};

/** Find the Drafts/Sent/Trash folder: env override, then SPECIAL-USE, then common names. */
export async function resolveSpecialFolder(client, config, kind) {
  if (config.folders[kind]) return config.folders[kind];
  const boxes = (await client.list()).filter((b) => !hasFlag(b.flags, '\\Noselect'));
  const byUse = boxes.find((b) => b.specialUse === SPECIAL[kind].use);
  if (byUse) return byUse.path;
  const byName = boxes.filter((b) => SPECIAL[kind].names.includes(String(b.name).toLowerCase()));
  // Prefer a top-level folder, then one directly under INBOX.
  byName.sort((a, b) => a.path.split(a.delimiter || '/').length - b.path.split(b.delimiter || '/').length);
  return byName[0]?.path || null;
}

export async function requireSpecialFolder(client, config, kind) {
  const path = await resolveSpecialFolder(client, config, kind);
  if (!path) {
    throw new InputError(
      `Could not find the ${kind} folder. Set IMAP_${kind.toUpperCase()}_FOLDER to its name (see list_folders).`
    );
  }
  return path;
}

/**
 * Whether folder names `a` and `b` name the same mailbox on this server (R2.2, DG1, DG3), so no check that refuses a
 * folder (Trash for a delete, the source for a move) can be passed by another spelling of it. Each is compared as
 * imapflow will send it (normalizePath: the personal namespace's prefix added where missing, as `INBOX.` on Courier or
 * a cPanel Dovecot, and INBOX in any case). Names that differ only in case are the same mailbox unless the server lists
 * both (a case-sensitive server with two such folders): a server that ignores case (Exchange, Gmail's labels) opens
 * either for the other. A LIST is sent only for that last question.
 */
export async function sameFolder(client, a, b) {
  const x = normalizePath(client, a);
  const y = normalizePath(client, b);
  if (x === y) return true;
  if (x.toLowerCase() !== y.toLowerCase()) return false;
  const listed = new Set((await client.list()).map((box) => box.path));
  return !(listed.has(x) && listed.has(y));
}

/**
 * The listed folder that a setting's folder name means, as sameFolder compares names: as imapflow will send it, and
 * without regard to case when no listed folder has the name as written.
 *
 * @param client The connected client, for its namespace.
 * @param listed The folders' paths, as LIST gave them.
 * @param name The folder, as the setting has it.
 * @return The folder's path as listed; undefined when none is it.
 */
export function listedFolder(client, listed, name) {
  const path = normalizePath(client, name);
  return listed.find((p) => p === path) ?? listed.find((p) => p.toLowerCase() === path.toLowerCase());
}

/**
 * A capability, counting the extensions RFC 9051 Appendix E folds into IMAP4rev2 (MOVE and UIDPLUS among them):
 * a rev2-only server needn't list them. This is the check imapflow's own messageMove and messageDelete use.
 */
export function hasCap(client, name) {
  if (!client.capabilities) return false;
  return hasCapability(client, name);
}

/** UID SEARCH that treats a server refusal as an error, never as "no matches". */
export async function searchUids(client, query, folder) {
  const uids = await client.search(query, { uid: true });
  if (!uids) throw new ImapError(`The server refused to search "${folder}"${serverSaid(client, 'SEARCH')}`);
  return uids;
}
