/**
 * IMAP Email MCP Server: after the SMTP send: the Sent copy (SMTP_SAVE_SENT), and send_draft's envelope and re-stamped
 * headers.
 *
 * @license MIT
 */

import addressparser from 'nodemailer/lib/addressparser';
import { InputError } from './errors.js';
import { codePointCut, dateValue } from './format.js';
import { requireSpecialFolder, searchUids } from './imapClient.js';
import { extractMessageIds, messageIdOf } from './messageIds.js';
import { fetchByUid } from './messageParts.js';
import { THREAD_ID } from './thread.js';
import { parseUid } from './validation.js';

/**
 * B25: set \Answered on the original a sent reply answered (send_email's reply_to_uid): `target` is replyContext's
 * { folder, uid, uidValidity }. The folder is opened read-write; a changed UIDVALIDITY (the UID may now be another
 * message) or a UID no longer there flags nothing. Then one UID STORE +FLAGS (\Answered) on that one UID: the other
 * flags are left as they are. 'set', or 'failed: <why>'. Never throws: the mail has already gone out.
 */
export async function markAnswered(client, target) {
  try {
    const uid = parseUid(target.uid);
    const box = await client.mailboxOpen(target.folder);
    if (target.uidValidity !== undefined && String(box?.uidValidity) !== String(target.uidValidity)) {
      return `failed: the UIDVALIDITY of "${target.folder}" changed, so UID ${uid} may now be another message`;
    }
    if (!(await searchUids(client, { uid: String(uid) }, target.folder)).includes(uid)) {
      return `failed: UID ${uid} is no longer in "${target.folder}"`;
    }
    if (!(await client.messageFlagsAdd(String(uid), ['\\Answered'], { uid: true }))) {
      return 'failed: the server refused to set the flag';
    }
    return 'set';
  } catch (err) {
    return `failed: ${err?.message || String(err)}`;
  }
}

/**
 * The most matches of a draft's In-Reply-To whose envelopes are read (SEARCH HEADER matches a substring, so a
 * malformed Message-ID that contains the ID matches too); more is "not set: ... too many to check".
 */
const MAX_ANSWERED_MATCHES = 500;

/** How many of those matches' envelopes are read at a time, until two exact ones are found. */
const ANSWERED_BATCH = 100;

/**
 * B25: set \Answered on the message a sent draft replies to, found by the draft's In-Reply-To in INBOX only (`parsed`,
 * the draft's headers as mailparser reads them). Undefined when the draft has no In-Reply-To (not a reply: nothing is
 * done). Its first ID must pass get_thread's THREAD_ID before it reaches a SEARCH; then UID SEARCH HEADER Message-ID
 * in INBOX, opened read-write, and of what it finds (a substring match, at most MAX_ANSWERED_MATCHES, read
 * ANSWERED_BATCH at a time) only the messages whose Message-ID is exactly that ID count. Exactly one: UID STORE +FLAGS
 * (\Answered) on it ('set', or 'failed: <why>'); none, more than one or too many matches to check: nothing is flagged
 * and the result says why. Never throws: the mail has already gone out.
 */
export async function markAnsweredById(client, parsed) {
  if (!parsed.headers?.has('in-reply-to')) return undefined;
  const id = extractMessageIds(parsed.inReplyTo ?? parsed.headers.get('in-reply-to'))[0];
  if (!id || !THREAD_ID.test(id)) return 'not set: the draft\'s In-Reply-To is not a Message-ID that can be searched for';
  try {
    await client.mailboxOpen('INBOX');
    const uids = (await searchUids(client, { header: { 'message-id': id } }, 'INBOX')).sort((a, b) => a - b);
    if (uids.length > MAX_ANSWERED_MATCHES) {
      return `not set: more than ${MAX_ANSWERED_MATCHES} messages in INBOX have a Message-ID containing that ID, too many to check`;
    }
    const exact = [];
    for (let i = 0; i < uids.length && exact.length < 2; i += ANSWERED_BATCH) {
      // One row per UID asked for (fetchByUid): a duplicated or unsolicited row never counts as a second match.
      for (const row of await fetchByUid(client, uids.slice(i, i + ANSWERED_BATCH), { envelope: true })) {
        if (messageIdOf(row) === id) exact.push(row.uid);
      }
    }
    if (!exact.length) return 'not found in INBOX';
    if (exact.length > 1) return 'more than one message in INBOX has that Message-ID';
    const uid = parseUid(exact[0]);
    if (!(await client.messageFlagsAdd(String(uid), ['\\Answered'], { uid: true }))) return 'failed: the server refused to set the flag';
    return 'set';
  } catch (err) {
    return `failed: ${err?.message || String(err)}`;
  }
}

function providerSavesSent(host) {
  return /(^|\.)(gmail\.com|googlemail\.com|office365\.com|outlook\.com|hotmail\.com|live\.com)$/i.test(host || '');
}

/** How much of the IMAP server's ID name is read (the server's own text, so bounded): spaces and "proton" must fit in it. */
export const SERVER_ID_NAME_CHARS = 200;

/**
 * Whether the IMAP server's ID (imapflow's serverInfo, set when the server answered ID) names Proton Mail Bridge,
 * which files sent mail itself: the name, trimmed, starts with "proton" in any case (D17), so a name that merely
 * contains it ("Not Proton") doesn't count. The ID is the server's own text: it is only tested here, on a bounded
 * prefix, and is never shown in a result or used to pick a folder, path or recipient.
 */
function imapServerSavesSent(client) {
  const name = client?.serverInfo?.name;
  return typeof name === 'string' && /^proton/i.test(name.slice(0, SERVER_ID_NAME_CHARS).trim());
}

/**
 * Why sent mail isn't filed in Sent here (SMTP_SAVE_SENT, or a provider that files it itself), or null to file it.
 * With `client`, the IMAP connection that would write the copy, auto also skips for a server whose ID is Proton's.
 */
export function sentCopySkipped(config, client = null) {
  const providerSaves = providerSavesSent(config.smtp.host) || imapServerSavesSent(client);
  const save = config.saveSent === 'true' || (config.saveSent === 'auto' && !providerSaves);
  if (save) return null;
  return config.saveSent === 'false' ? 'skipped (SMTP_SAVE_SENT=false)' : 'skipped (provider files sent mail itself)';
}

export async function appendSent(client, config, raw, date) {
  const sent = await requireSpecialFolder(client, config, 'sent');
  await client.append(sent, raw, ['\\Seen'], date);
  return `saved to "${sent}"`;
}

/**
 * A stored message's header block (through the last header's line break) as latin1 text, and the rest (the blank
 * line and the body) as the original bytes. latin1 maps each byte to one character, so the header text converts
 * back to the same bytes.
 */
export function splitHeaders(source) {
  const text = source.toString('latin1');
  if (/^\r?\n/.test(text)) return { header: '', rest: source };
  const m = /\r?\n(\r?\n)/.exec(text);
  if (!m) return { header: text, rest: Buffer.alloc(0) };
  const end = m.index + m[0].length - m[1].length;
  return { header: text.slice(0, end), rest: source.subarray(end) };
}

/** Header fields, each with its folded continuation lines and line breaks, in order. */
function headerFields(header) {
  const fields = [];
  for (const line of header.split(/(?<=\n)/)) {
    if (/^[ \t]/.test(line) && fields.length) fields[fields.length - 1] += line;
    else if (line) fields.push(line);
  }
  return fields;
}

const fieldName = (field) => /^([^:\r\n]*):/.exec(field)?.[1].trim().toLowerCase();

/**
 * The stored draft as send_draft sends or files it: the Date field set to `date` (added first if there was none)
 * and, unless keepBcc, every Bcc field removed with its folded lines. Every other header and the body are the
 * stored bytes.
 */
export function restamp(source, date, { keepBcc }) {
  const { header, rest } = splitHeaders(source);
  const newline = /\r?\n/.exec(header)?.[0] ?? '\r\n';
  const out = [];
  let dated = false;
  for (const field of headerFields(header)) {
    const name = fieldName(field);
    if (name === 'bcc' && !keepBcc) continue;
    if (name === 'date') {
      if (!dated) out.push(`Date: ${dateValue(date)}${/\r?\n$/.exec(field)?.[0] ?? ''}`);
      dated = true;
      continue;
    }
    out.push(field);
  }
  if (!dated) out.unshift(`Date: ${dateValue(date)}${newline}`);
  return Buffer.concat([Buffer.from(out.join(''), 'latin1'), rest]);
}

/** The envelope recipients of a parsed message: To, Cc and Bcc, groups expanded, deduped ignoring case. */
export function envelopeRecipients(parsed) {
  const seen = new Map();
  const walk = (list) => {
    for (const a of list || []) {
      if (a.group) walk(a.group);
      else if (a.address && !seen.has(a.address.toLowerCase())) seen.set(a.address.toLowerCase(), a.address);
    }
  };
  // mailparser gives one address object per header, or an array of them when a header repeats
  for (const key of ['to', 'cc', 'bcc']) for (const obj of [].concat(parsed[key] || [])) walk(obj.value);
  return [...seen.values()];
}

/** The most characters (code points) of a recipient that refuseNameless quotes. */
const MAX_QUOTED_NAME = 200;

/**
 * Refuse a stored draft's recipient that has a name but no address (2.3.2), in the headers `fields` of the draft as
 * mailparser parsed it: one that was still being typed in a mail program, or that can be read in two ways, such as
 * `Bob @ Work <bob@example.com>` without quotes. It is in the header that the user sees, but the email wouldn't go
 * there, and a new version would lose it. `outcome`: how the error goes on, such as "nothing was sent".
 */
export function refuseNameless(parsed, uid, fields, outcome) {
  for (const field of fields) {
    const entries = [].concat(parsed[field] || []).flatMap((obj) => obj.value || []);
    const nameless = entries.flatMap((a) => a.group ?? [a]).find((a) => a.name && !a.address && !a.group);
    if (!nameless) continue;
    const end = codePointCut(nameless.name, MAX_QUOTED_NAME);
    const name = end === -1 ? nameless.name : `${nameless.name.slice(0, end)}…`;
    throw new InputError(
      `Draft UID ${uid} has ${JSON.stringify(name)} in ${field}, which can't be read as a recipient; ${outcome}. ` +
        `Give update_draft ${field} again, with every recipient's address`
    );
  }
}

/** The envelope sender: the address in EMAIL_FROM (never a display name). */
export function envelopeSender(config) {
  const first = addressparser(config.from || '', { flatten: true }).find((a) => a.address);
  if (!first) throw new InputError('EMAIL_FROM has no address to send from');
  return first.address;
}
