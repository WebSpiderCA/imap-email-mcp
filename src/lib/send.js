/**
 * IMAP Email MCP Server: after the SMTP send: the Sent copy (SMTP_SAVE_SENT), and send_draft's envelope and re-stamped
 * headers.
 *
 * @license MIT
 */

import addressparser from 'nodemailer/lib/addressparser';
import { InputError } from './errors.js';
import { dateValue } from './format.js';
import { requireSpecialFolder } from './imapClient.js';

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

/** The envelope sender: the address in EMAIL_FROM (never a display name). */
export function envelopeSender(config) {
  const first = addressparser(config.from || '', { flatten: true }).find((a) => a.address);
  if (!first) throw new InputError('EMAIL_FROM has no address to send from');
  return first.address;
}
