/**
 * IMAP Email MCP Server: reading one message whole (get_email, get_draft, update_draft): its source
 * parsed and its text in windows.
 *
 * @license MIT
 */

import { simpleParser } from 'mailparser';

import { InputError } from './errors.js';
import { openFolder } from './folderCommands.js';
import { isoDate, MAX_RAW_DATE, MAX_READ_SUBJECT, READ_ADDRESSES, shortAddresses, shortText } from './format.js';

import { readMail, withoutEmbeddedBytes } from './mailText.js';
import { attachmentList } from './messageParts.js';
import { trimFields, trimText } from './trim.js';

/**
 * Give a window of `text` from `offset`, at most `max` characters.
 * @param text The text: the message's plain text or HTML.
 * @param offset Where the window starts, in characters (UTF-16 code units, 0-based).
 * @param max The most characters the window holds (Infinity for all of them).
 * @return The window, whether more follows (`truncated`), the whole text's length and the next window's offset
 *   (undefined when nothing follows). Throws nothing for its typed inputs.
 */
function textWindow(text, offset, max) {
  // Defensive: readMessage passes only strings (messageText's text, a truthy HTML).
  if (typeof text !== 'string') return { value: text, truncated: false };
  const value = text.slice(offset, offset + max);
  const end = offset + value.length;
  return { value, truncated: end < text.length, total: text.length, nextOffset: end < text.length ? end : undefined };
}

/**
 * Add a text's window to a result, under the text's key: the window itself, then the offset (when not 0), the whole
 * length (when cut or offset), `_truncated` and `_next_offset` (when cut), and `_past_end` (an offset at or past the
 * end). Throws nothing.
 * @param out The result read so far, which gets the fields.
 * @param key The text's key: `text` or `html`.
 * @param w The text's window (textWindow).
 * @param offset Where the window starts, in characters (0-based), as asked.
 */
function addWindow(out, key, w, offset) {
  out[key] = w.value;
  if (offset > 0) out[`${key}_offset`] = offset;
  if (w.truncated || offset > 0) out[`${key}_total_chars`] = w.total;
  if (w.truncated) {
    out[`${key}_truncated`] = true;
    out[`${key}_next_offset`] = w.nextOffset;
  }
  // An offset at or past the end returns nothing: say so, so it doesn't read as an empty email. (The length test is
  // for tsc: only the Defensive window has none, and `offset >= undefined` was always false.)
  if (offset > 0 && w.total !== undefined && offset >= w.total) out[`${key}_past_end`] = true;
}

/**
 * Give a To, Cc or Bcc header as text, as mailparser writes it. For a message with more than one such header mailparser
 * gives an array, one object per header: every header's text is given, so repeating a header hides no recipient from
 * the reader (FIX-B37). The text is for display only, never parsed as addresses again.
 * @param value The header as mailparser parsed it: none, one header's addresses, or an array of them.
 * @return One header's text as it is ("" for an empty header); for an array, the texts that aren't empty, in the
 *   message's order and with duplicates kept, joined with ", "; undefined for none and for an array without any text.
 */
function addressText(value) {
  if (!Array.isArray(value)) return value?.text;
  const texts = value.map((header) => header.text).filter((text) => text !== '');
  return texts.length ? texts.join(', ') : undefined;
}

/**
 * Give an address header as addressText does, or, when it is longer than READ_ADDRESSES, its first addresses and how many
 * more there are.
 * @param value The header as mailparser parsed it.
 * @return The text; undefined for none.
 */
function shownAddresses(value) {
  const entries = [value ?? []].flat().flatMap((header) => header.value);
  const addresses = entries.flatMap((entry) => (entry.group?.length ? entry.group : [entry]));
  const text = addressText(value);
  const { count, chars } = READ_ADDRESSES;
  return addresses.length > count || (text?.length ?? 0) > chars ? shortAddresses(addresses, READ_ADDRESSES) : text;
}

/**
 * Give a header's lines as the message has them, without the header's name.
 * @param mail The message as mailparser parsed it.
 * @param key The header's name, in lower case.
 * @return Each line's value, in the message's order: folded lines as one, trimmed; [] for a header it doesn't have.
 */
export const headerValues = (mail, key) =>
  mail.headerLines
    .filter((header) => header.key === key)
    // mailparser keeps the bytes of a line as Latin-1 characters.
    .map(({ line }) => Buffer.from(line.slice(line.indexOf(':') + 1), 'latin1').toString())
    .map((value) => value.replace(/\r?\n/g, '').trim());

/**
 * Give a From or Reply-To header as shownAddresses does, but for a message that repeats it with every header's addresses:
 * mailparser keeps the first only, while a reply goes to all that the mail server gives.
 * @param mail The message as mailparser parsed it.
 * @param key The header, in lower case.
 * @param first The header as mailparser parsed it.
 * @return A promise of the text; undefined for none. Rejects with mailparser's error, which no header it has read before
 *   gives.
 */
async function everyAddress(mail, key, first) {
  const lines = mail.headerLines.filter((header) => header.key === key);
  if (lines.length < 2) return shownAddresses(first);
  // Read again as To headers, of which mailparser keeps every one.
  const source = lines.map(({ line }) => `To${line.slice(line.indexOf(':'))}\r\n`).join('');
  return shownAddresses((await simpleParser(Buffer.from(`${source}\r\n`, 'latin1'))).to);
}

/**
 * Give a message's Date header as the listings give it. mailparser's own date is the time of the call for a header it
 * can't read, which would look like the message's.
 * @param mail The message as mailparser parsed it.
 * @return The date (isoDate's), or the header's text when it isn't a date; undefined without a Date header, or for a
 *   blank one.
 */
function sentDate(mail) {
  const [text] = headerValues(mail, 'date');
  return shortText(isoDate(text === undefined || Number.isNaN(Date.parse(text)) ? text : mail.date), MAX_RAW_DATE);
}

/** The largest message get_email, get_draft and update_draft read: its whole source is held and parsed in memory. */
export const MAX_READ_BYTES = 50 * 1024 * 1024;

/** The most characters of a Message-ID or In-Reply-To header shown: more than the longest line a header may have. */
export const MAX_READ_ID = 1000;

/** The most attachments listed, as many as one download_attachment call saves. The others keep their index. */
const MAX_LISTED_ATTACHMENTS = 100;

/** MAX_READ_BYTES as the descriptions and errors write it. */
export const MAX_READ_MIB = `${MAX_READ_BYTES / (1024 * 1024)} MiB`;

/**
 * Give a message's text as get_email shows it (readMail's), and with `trim` (B26) trimmed (trimText; the subject tells a forward) with its trimFields. The HTML is never trimmed. The text is the
 * sender's, untrusted: it is only cut, never acted on.
 * @param message The message's text ("" for none) and subject.
 * @param options `trim` (default false): trim the text.
 * @return The text (trimmed with `trim`) and, with `trim`, trimFields' fields for it (`{}` without). Throws TypeError
 *   when `message` is null or undefined or `options` is null.
 */
export function messageText({ text, subject }, { trim = false } = {}) {
  if (!trim) return { text, fields: {} };
  const result = trimText(text, { subject });
  return { text: result.text, fields: trimFields(result, text.length) };
}

/**
 * `html_skipped` for a result that doesn't have the HTML: why the text is without it, and how to get it.
 *
 * @param reason readMail's reason.
 * @return The reason, and that get_email gives the HTML.
 */
export const htmlSkippedHint = (reason) => `${reason}; get_email with include_html: true gives the HTML`;

/**
 * Read one message whole. With `trim` (get_email's, B26) the text is trimmed and `offset` and the text window count in
 * the trimmed text; get_draft and update_draft never pass it. The folder is opened read-only and the source fetched
 * with BODY.PEEK, so nothing is marked read; at most MAX_READ_BYTES + 1 bytes of it are fetched, so a larger message is
 * refused without being held whole. The message is the sender's, untrusted: it is parsed as data and given back in
 * windows, never acted on.
 * @param client The IMAP client, connected.
 * @param folder The folder the message is in.
 * @param uid The message's UID: one UID, as parseUid validated it.
 * @param options The windows' size and offsets, and what is read (ReadOptions).
 * @return A promise that resolves to the message (its headers, the text's window, the HTML's or `has_html`, the
 *   attachments with `structure`, and `_raw` and `_source`, for publicMessage to strip), or to null when the server gives no such
 *   message or no source for it. It rejects with InputError when the message is over MAX_READ_BYTES (by the server's
 *   size or by the bytes fetched); with imapflow's error when the folder can't be opened (it doesn't exist, the
 *   connection is lost) or the FETCH fails; as readMail rejects for a source it can't parse; and with TypeError when
 *   `options` is null or undefined (a number, string or boolean is destructured, not refused).
 */
export async function readMessage(
  client,
  folder,
  uid,
  { maxChars, includeHtml, offset = 0, htmlOffset = 0, structure = true, keepCidLinks = false, trim = false }
) {
  await openFolder(client, folder, { readOnly: true });
  // The body structure is for the attachment list; a caller that doesn't show it (update_draft) passes structure: false.
  // At most MAX_READ_BYTES + 1 bytes of the source are fetched, in the same FETCH as its size, so a huge message is
  // refused without being held whole.
  const query = {
    uid: true,
    size: true,
    source: { maxLength: MAX_READ_BYTES + 1 },
    flags: true,
    ...(structure ? { bodyStructure: true } : {}),
  };
  const msg = await client.fetchOne(String(uid), query, { uid: true });
  if (!msg || !msg.source) return null;
  // imapflow leaves the size out when the server gives none: undefined is never over the limit.
  if ((msg.size !== undefined && msg.size > MAX_READ_BYTES) || msg.source.length > MAX_READ_BYTES) {
    // Without the server's size (RFC822.SIZE) only the bytes fetched are known: more than the limit.
    const size =
      typeof msg.size === 'number' && msg.size > MAX_READ_BYTES ? `${msg.size} bytes` : `over ${MAX_READ_BYTES} bytes`;
    throw new InputError(
      `UID ${uid} in "${folder}" is ${size}; the most read whole is ${MAX_READ_BYTES} bytes (${MAX_READ_MIB}). ` +
        'Its attachments can still be saved one at a time with download_attachment.'
    );
  }
  // update_draft keeps the HTML's cid: links (keepCidLinks), so a kept embedded image stays embedded, not a data: URL.
  const { mail: parsed, text: whole, htmlSkipped } = await readMail(msg.source, { html: includeHtml, keepCidLinks });
  const out = {
    uid: msg.uid,
    folder,
    message_id: shortText(parsed.messageId, MAX_READ_ID),
    from: await everyAddress(parsed, 'from', parsed.from),
    reply_to: await everyAddress(parsed, 'reply-to', parsed.replyTo),
    to: shownAddresses(parsed.to),
    cc: shownAddresses(parsed.cc),
    bcc: shownAddresses(parsed.bcc),
    subject: shortText(parsed.subject, MAX_READ_SUBJECT),
    date: sentDate(parsed),
    flags: msg.flags ? [...msg.flags] : [],
    in_reply_to: shortText(parsed.inReplyTo, MAX_READ_ID),
  };
  const { text, fields } = messageText({ text: whole, subject: parsed.subject }, { trim });
  addWindow(out, 'text', textWindow(text, offset, maxChars), offset);
  Object.assign(out, fields);
  if (htmlSkipped) out.html_skipped = includeHtml ? htmlSkipped : htmlSkippedHint(htmlSkipped);
  if (includeHtml && parsed.html) {
    addWindow(out, 'html', textWindow(withoutEmbeddedBytes(parsed.html), htmlOffset, maxChars), htmlOffset);
  } else if (parsed.html) {
    out.has_html = true;
  }
  // The attachment rule (messageParts), so listing's has_attachments and this list agree; embedded images are marked.
  // With structure: false (update_draft) no list is built: no structure was asked for, which is not the server
  // giving none (attachmentList's fallback).
  if (structure) {
    const all = attachmentList(msg.bodyStructure, parsed.attachments);
    out.attachments = all.slice(0, MAX_LISTED_ATTACHMENTS);
    if (all.length > MAX_LISTED_ATTACHMENTS) out.attachments_not_listed = all.length - MAX_LISTED_ATTACHMENTS;
  }
  // Internal use only; stripped before returning to the client.
  out._raw = parsed;
  out._source = msg.source;
  // addWindow set `text`, and the other two are set just above; tsc doesn't follow either through the mutations.
  return out;
}

/**
 * Give a message read whole as a tool returns it: without `_raw` and `_source`, which are for internal use only.
 * @param m The message, as readMessage gave it.
 * @return Every other field, in the same order. Throws TypeError when `m` is null or undefined.
 */
export function publicMessage(m) {
  const { _raw, _source, ...rest } = m;
  return rest;
}
