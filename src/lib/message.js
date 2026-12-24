/**
 * IMAP Email MCP Server: reading one message whole (get_email, get_draft, update_draft): its source parsed and its text
 * in windows.
 *
 * @license MIT
 */

import { InputError } from './errors.js';
import { isoDate } from './format.js';
import { readMail } from './mailText.js';
import { attachmentList } from './messageParts.js';
import { trimFields, trimText } from './trim.js';

/** A window of `text` from `offset`, at most `max` characters. */
function textWindow(text, offset, max) {
  if (typeof text !== 'string') return { value: text, truncated: false };
  const value = text.slice(offset, offset + max);
  const end = offset + value.length;
  return { value, truncated: end < text.length, total: text.length, nextOffset: end < text.length ? end : undefined };
}

function addWindow(out, key, w, offset) {
  out[key] = w.value;
  if (offset > 0) out[`${key}_offset`] = offset;
  if (w.truncated || offset > 0) out[`${key}_total_chars`] = w.total;
  if (w.truncated) {
    out[`${key}_truncated`] = true;
    out[`${key}_next_offset`] = w.nextOffset;
  }
  // An offset at or past the end returns nothing: say so, so it doesn't read as an empty email.
  if (offset > 0 && offset >= w.total) out[`${key}_past_end`] = true;
}

/** The largest message get_email, get_draft and update_draft read: its whole source is held and parsed in memory. */
export const MAX_READ_BYTES = 50 * 1024 * 1024;

/** MAX_READ_BYTES as the descriptions and errors write it. */
export const MAX_READ_MIB = `${MAX_READ_BYTES / (1024 * 1024)} MiB`;

/**
 * A message's text (readMail's, '' for none) as get_email shows it, and with `trim` (B26) trimmed (trimText; the
 * subject tells a forward) with its trimFields. The HTML is never trimmed.
 */
export function messageText({ text, subject }, { trim = false } = {}) {
  if (!trim) return { text, fields: {} };
  const result = trimText(text, { subject });
  return { text: result.text, fields: trimFields(result, text.length) };
}

/** `html_skipped` for a result that doesn't have the HTML: readMail's reason, and how to get the HTML. */
export const htmlSkippedHint = (reason) => `${reason}; get_email with include_html: true gives the HTML`;

/**
 * One message read whole. With `trim` (get_email's, B26) the text is trimmed and `offset` and the text window count in
 * the trimmed text; get_draft and update_draft never pass it. `html_skipped` says why HTML that belongs in the text isn't
 * in it (readMail).
 */
export async function readMessage(client, folder, uid, { maxChars, includeHtml, offset = 0, htmlOffset = 0, structure = true, keepCidLinks = false, trim = false }) {
  await client.mailboxOpen(folder, { readOnly: true });
  // The body structure is for the attachment list; a caller that doesn't show it (update_draft) passes structure: false.
  // At most MAX_READ_BYTES + 1 bytes of the source are fetched, in the same FETCH as its size, so a huge message is
  // refused without being held whole.
  const query = { uid: true, size: true, source: { maxLength: MAX_READ_BYTES + 1 }, flags: true, ...(structure ? { bodyStructure: true } : {}) };
  const msg = await client.fetchOne(String(uid), query, { uid: true });
  if (!msg || !msg.source) return null;
  if (msg.size > MAX_READ_BYTES || msg.source.length > MAX_READ_BYTES) {
    // Without the server's size (RFC822.SIZE) only the bytes fetched are known: more than the limit.
    const size = typeof msg.size === 'number' && msg.size > MAX_READ_BYTES ? `${msg.size} bytes` : `over ${MAX_READ_BYTES} bytes`;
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
    message_id: parsed.messageId,
    from: parsed.from?.text,
    reply_to: parsed.replyTo?.text,
    to: parsed.to?.text,
    cc: parsed.cc?.text,
    bcc: parsed.bcc?.text,
    subject: parsed.subject,
    date: isoDate(parsed.date),
    flags: msg.flags ? [...msg.flags] : [],
    in_reply_to: parsed.inReplyTo,
  };
  const { text, fields } = messageText({ text: whole, subject: parsed.subject }, { trim });
  addWindow(out, 'text', textWindow(text, offset, maxChars), offset);
  Object.assign(out, fields);
  if (htmlSkipped) out.html_skipped = includeHtml ? htmlSkipped : htmlSkippedHint(htmlSkipped);
  if (includeHtml && parsed.html) {
    addWindow(out, 'html', textWindow(parsed.html, htmlOffset, maxChars), htmlOffset);
  } else if (parsed.html) {
    out.has_html = true;
  }
  // The attachment rule (messageParts), so listing's has_attachments and this list agree; embedded images are marked.
  // With structure: false (update_draft) no list is built: no structure was asked for, which is not the server
  // giving none (attachmentList's fallback).
  if (structure) out.attachments = attachmentList(msg.bodyStructure, parsed.attachments);
  out._raw = parsed; // internal use only; stripped before returning to the client
  return out;
}

export function publicMessage(m) {
  const { _raw, ...rest } = m;
  return rest;
}
