/**
 * IMAP Email MCP Server: a message's body structure (BODYSTRUCTURE): its parts and attachments, previews, the links
 * an HTML body shows (htmlLinks), and the FETCH of a set of UIDs that every listing reads through (fetchByUid).
 *
 * @license MIT
 */

// imapflow's UID-set packing and its merge of one message's FETCH rows (package export ./lib/*.js), for fetchByUid
import { mergeFetchRows, packMessageRange } from 'imapflow/lib/tools.js';
import { codePointCut, shortFilename } from './format.js';
import { withoutEmbeddedBytes } from './mailText.js';

/**
 * A UID FETCH of `uids` (with `query`; the UIDs sent as a packed set) in the open folder: a row for each UID asked for
 * that the server has, in the order asked, and nothing else (2.3 audit, ST1). imapflow gives a fetch every untagged
 * FETCH that arrives while it runs, and a server may send one at any time (RFC 3501 §7.4.2: another client flagged a
 * message), so a row without a UID, or for a message not asked for, is dropped, and the rows a server sends for one
 * message (split, or a flag update in between) are merged in order, as imapflow's fetchOne merges them.
 */
export async function fetchByUid(client, uids, query) {
  const asked = [...new Set(uids)];
  if (!asked.length) return [];
  const wanted = new Set(asked);
  const rows = new Map();
  for (const row of await client.fetchAll(packMessageRange(asked), { uid: true, ...query }, { uid: true })) {
    if (!wanted.has(row?.uid)) continue;
    if (!rows.has(row.uid)) rows.set(row.uid, []);
    rows.get(row.uid).push(row);
  }
  return asked.filter((uid) => rows.has(uid)).map((uid) => mergeFetchRows(rows.get(uid)));
}

/** A preview's length, in Unicode code points. */
export const PREVIEW_CHARS = 160;

/** The most bytes of a message's body text fetched for its preview, unless they show none (PREVIEW_RETRY_BYTES). */
const PREVIEW_BYTES = 4096;

/**
 * The most bytes fetched of a longer HTML body whose first PREVIEW_BYTES hold no text: newsletters often start with
 * their styles. In a real mailbox the text of such mail started 4 to 12 KB in, before the transfer encoding (2.3.2).
 */
const PREVIEW_RETRY_BYTES = 32768;

/** A MIME part number as imapflow numbers the BODYSTRUCTURE: "1", "1.2", ... */
export const PART_NUMBER = /^[1-9]\d*(\.[1-9]\d*)*$/;

/**
 * The attachment rule, in one place: listing (has_attachments), get_email's attachment list and, later,
 * download_attachment use it. `structure` is imapflow's parsed BODYSTRUCTURE.
 *
 * The leaves (non-multipart parts; a message/rfc822 part is one leaf, a forwarded message is one attachment) are
 * walked depth first. The body text is the first text/plain leaf and the first text/html leaf that has neither
 * Content-Disposition: attachment nor a filename (disposition filename, or Content-Type name). Every other leaf is an
 * attachment, except an image with a Content-ID inside multipart/related that is not marked attachment: that one is
 * embedded (shown in the HTML, not an attachment). This is the spec's rule: a leaf that isn't body text is an
 * attachment because it is marked attachment, or has a filename and is not embedded, or is not text, or is a text
 * part other than the first text/plain or text/html body part.
 *
 * Returns { text, html, attachments }. text and html are the body leaves ({ part, type, encoding, charset, and size
 * (bytes as stored) when the structure gives it; the text leaf also has flowed: true or 'delsp' for format=flowed })
 * or null.
 * attachments lists every other leaf in walk order, embedded images included: { index (0-based, the same for the same
 * message every time), part, filename, content_type, size (bytes as stored, transfer-encoded), encoding, disposition,
 * embedded (true only for an embedded image), charset (when the part names one that is a bare token), body_part: true (a further text/plain or text/html part with no filename,
 * not marked attachment: more of the body), signature: true (a multipart/signed signature part) }. The last two are
 * listed, with their index, but are not attachments (2.1.1, CO1). Filenames and types are the sender's text: data,
 * never a path.
 */
export function messageParts(structure) {
  const out = { text: null, html: null, attachments: [] };
  const walk = (node, inRelated, parent) => {
    if (!node || typeof node !== 'object') return;
    const type = String(node.type || 'text/plain').toLowerCase();
    if (type.startsWith('multipart/')) {
      for (const child of node.childNodes || []) walk(child, inRelated || type === 'multipart/related', type);
      return;
    }
    // A single-part message has no part number in imapflow's structure; IMAP numbers its body 1.
    const part = node.part || '1';
    const disposition = node.disposition ? String(node.disposition).toLowerCase() : undefined;
    const filename = node.dispositionParameters?.filename || node.parameters?.name || undefined;
    const encoding = node.encoding ? String(node.encoding).toLowerCase() : undefined;
    if (disposition !== 'attachment' && !filename) {
      const slot = type === 'text/plain' ? 'text' : type === 'text/html' ? 'html' : null;
      if (slot && !out[slot]) {
        out[slot] = { part, type, encoding, charset: node.parameters?.charset };
        // The part's size, so a reply's quote knows a part longer than it read (B12 review)
        if (Number.isSafeInteger(node.size) && node.size >= 0) out[slot].size = node.size;
        // format=flowed (RFC 3676), for a reply's quote, which reads the part on its own (B12, CO6)
        if (slot === 'text' && String(node.parameters?.format || '').toLowerCase() === 'flowed') {
          out[slot].flowed = String(node.parameters?.delsp || '').toLowerCase() === 'yes' ? 'delsp' : true;
        }
        return;
      }
    }
    const embedded = disposition !== 'attachment' && inRelated && type.startsWith('image/') && Boolean(node.id);
    // 2.1.1 (CO1): a further text/plain or text/html part without a filename that isn't marked attachment (a mailing
    // list's footer, Apple Mail's HTML split around an image) is more of the body, which mailparser joins into the
    // text and HTML; a multipart/signed message's signature is not an attachment either. Both keep their index, so
    // a real attachment's index is the same as in 2.1.0.
    const bodyPart = disposition !== 'attachment' && !filename && (type === 'text/plain' || type === 'text/html');
    const signature = parent === 'multipart/signed' && SIGNATURE_TYPES.has(type);
    // The charset a text attachment's bytes are in, for a forward that carries it (B14); never shown in a result.
    const charset = typeof node.parameters?.charset === 'string' && CHARSET.test(node.parameters.charset) ? node.parameters.charset : undefined;
    // What an invitation asks of its reader (RFC 6047): without it a mail program offers no answer to a forwarded one.
    const method = calendarMethod(type, node.parameters?.method);
    out.attachments.push({
      index: out.attachments.length,
      part,
      filename,
      content_type: type,
      size: node.size,
      encoding,
      disposition,
      embedded,
      ...(charset ? { charset } : {}),
      ...(method ? { method } : {}),
      ...(bodyPart ? { body_part: true } : {}),
      ...(signature ? { signature: true } : {}),
    });
  };
  walk(structure, false, null);
  return out;
}

/** The signature parts of multipart/signed (RFC 1847): S/MIME and OpenPGP. */
const SIGNATURE_TYPES = new Set(['application/pkcs7-signature', 'application/x-pkcs7-signature', 'application/pgp-signature']);

/** An entry of messageParts' attachments that is not an attachment: an embedded image, more body text, a signature. */
export const notAttachment = (a) => a.embedded || a.body_part === true || a.signature === true;

/** Whether a message has an attachment by the rule above (embedded images, body parts and signatures don't count). */
export const hasAttachments = (parts) => parts.attachments.some((a) => !notAttachment(a));

/** About how many bytes a stored part decodes to: base64 (76-character lines) shrinks by a quarter, less line breaks. */
export const decodedSize = (a) =>
  a.encoding === 'base64' && Number.isFinite(a.size) ? Math.floor(((a.size - 2 * Math.floor(a.size / 78)) * 3) / 4) : a.size;

/**
 * get_email's attachment list: messageParts' attachments, with the decoded size mailparser measured for the same part
 * (same part number and filename) or, failing that, decodedSize's estimate. Without a body structure (a server that
 * didn't give one, or one imapflow couldn't parse) the list is mailparser's, as in 2.0, without index or embedded:
 * an empty list would say the message has no attachments.
 */
export function attachmentList(structure, parsedAttachments) {
  if (!structure) {
    return (parsedAttachments || []).map((a) => ({
      filename: shortFilename(a.filename),
      content_type: a.contentType,
      size: a.size,
      disposition: a.contentDisposition,
    }));
  }
  return messageParts(structure).attachments.map((a) => {
    const same = (parsedAttachments || []).find((p) => p.partId === a.part && (p.filename || undefined) === a.filename);
    return {
      index: a.index,
      filename: shortFilename(a.filename),
      content_type: a.content_type,
      size: same ? same.size : decodedSize(a),
      disposition: a.disposition,
      ...(a.embedded ? { embedded: true } : {}),
      ...(a.body_part ? { body_part: true } : {}),
      ...(a.signature ? { signature: true } : {}),
    };
  });
}

/** Quoted-printable bytes decoded; an escape cut off by the end of a partial fetch is dropped. */
function decodeQuotedPrintable(buf) {
  const s = buf
    .toString('latin1')
    .replace(/=\r?\n/g, '')
    .replace(/=(\r|[0-9A-Fa-f])?$/, '');
  return Buffer.from(s.replace(/=([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))), 'latin1');
}

/** Base64 decoded; a group of four cut off by the end of a partial fetch is dropped. */
function decodeBase64(buf) {
  const s = buf.toString('latin1').replace(/[^A-Za-z0-9+/=]/g, '');
  return Buffer.from(s.slice(0, s.length - (s.length % 4)), 'base64');
}

/**
 * Bytes as text in the part's charset (UTF-8 when it names none, or one Node doesn't know). A character cut off by the
 * end of a partial fetch is left out (stream mode), not shown as a replacement character.
 */
function decodeCharset(bytes, charset) {
  let decoder;
  try {
    decoder = new TextDecoder(String(charset || 'utf-8').trim() || 'utf-8');
  } catch {
    decoder = new TextDecoder('utf-8');
  }
  return decoder.decode(bytes, { stream: true });
}

/**
 * The named references a preview decodes. zwnj, zwj and shy are invisible: newsletters pad their first line with them, so
 * that a mail program's preview shows nothing after it.
 */
const NAMED_ENTITIES = new Map(
  Object.entries({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', zwnj: '\u200c', zwj: '\u200d', shy: '\u00ad' })
);

/** A character reference's text; an unknown name is left as written, an invalid code point dropped. */
function entityText(match, name) {
  if (name[0] !== '#') return NAMED_ENTITIES.get(name.toLowerCase()) ?? match;
  const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
  return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : '';
}

/**
 * The text of (possibly cut-off) HTML, for a preview: comments, head, script and style removed with their content, every
 * tag (and a tag cut off at the end) replaced by a space, character references decoded. Never rendered or parsed further.
 * An opening tag that never ends takes the rest with it, so many of them don't each search it again.
 */
function htmlText(html) {
  return html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<(head|script|style|title)\b[^>]*(?:$|>[\s\S]*?(?:<\/\1\s*>|$))/gi, ' ')
    .replace(/<[^>]*(?:>|$)/g, ' ')
    .replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, entityText);
}

/**
 * A preview from the first bytes of a body part: transfer encoding and charset decoded, HTML reduced to its text,
 * control characters and whitespace collapsed to single spaces, bidi and invisible characters dropped, then at most
 * PREVIEW_CHARS code points.
 */
export function previewText(buf, body) {
  const bytes =
    body.encoding === 'base64' ? decodeBase64(buf) : body.encoding === 'quoted-printable' ? decodeQuotedPrintable(buf) : buf;
  let text = decodeCharset(bytes, body.charset);
  text = withoutEmbeddedBytes(body.type === 'text/html' ? htmlText(text) : text);
  // Bidi controls and zero-width characters, which can hide or reorder text, are dropped, and so are the soft hyphen and
  // the combining grapheme joiner, which pad newsletters. In some scripts and emoji a few of them change how the letters
  // around them are drawn: a preview does without that, get_email's text keeps them.
  text = text
    .replace(/\u034f|[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .trim();
  const end = codePointCut(text, PREVIEW_CHARS);
  return end === -1 ? text : text.slice(0, end);
}

/**
 * Previews for fetched messages (each with its bodyStructure) in the open folder: a map of UID to preview. The body
 * text (text/plain, else text/html) is fetched with BODY.PEEK, so nothing is marked read: first PREVIEW_BYTES of each, in
 * one FETCH per distinct part number, then once more, up to PREVIEW_RETRY_BYTES, the HTML bodies that go on after what came
 * and showed no text. A message without body text gets "".
 */
export async function fetchPreviews(client, msgs) {
  const previews = new Map();
  const byPart = new Map();
  for (const m of msgs) {
    const parts = messageParts(m.bodyStructure);
    const body = parts.text || parts.html;
    if (!body || !PART_NUMBER.test(body.part)) {
      previews.set(m.uid, '');
      continue;
    }
    if (!byPart.has(body.part)) byPart.set(body.part, new Map());
    byPart.get(body.part).set(m.uid, body);
  }
  for (const [part, bodies] of byPart) {
    for (const uid of bodies.keys()) previews.set(uid, '');
    const cut = await readPreviews(client, part, bodies, PREVIEW_BYTES, previews);
    const unread = cut.filter((uid) => previews.get(uid) === '' && bodies.get(uid).type === 'text/html');
    await readPreviews(client, part, new Map(unread.map((uid) => [uid, bodies.get(uid)])), PREVIEW_RETRY_BYTES, previews);
  }
  return previews;
}

/**
 * Fetch the first `maxBytes` of one part (its number, validated: PART_NUMBER) of several messages (`bodies`: the part by
 * UID; none, and nothing is fetched), and put each one's preview in `previews`; a message the server gives no content of
 * is left as it is there. Returns the UIDs whose part may go on: `maxBytes` came and that isn't its size, or less than its
 * size (a server may send less than it was asked for).
 */
async function readPreviews(client, part, bodies, maxBytes, previews) {
  const cut = [];
  for (const row of await fetchByUid(client, [...bodies.keys()], { bodyParts: [{ key: part, maxLength: maxBytes }] })) {
    const body = bodies.get(row.uid);
    const buf = row.bodyParts ? [...row.bodyParts.values()][0] : undefined;
    if (!body || !buf) continue;
    // Cut here too: some servers give the whole part.
    previews.set(row.uid, previewText(buf.subarray(0, maxBytes), body));
    const isAll = buf.length === body.size && buf.length <= maxBytes;
    if (!isAll && (buf.length >= maxBytes || body.size > buf.length)) cut.push(row.uid);
  }
  return cut;
}

/** A charset parameter as a bare token (RFC 2978 names: letters, digits and a few marks). */
export const CHARSET = /^[a-z0-9][a-z0-9!#$%&'+^_`{}~.-]{0,39}$/i;

/**
 * What a calendar file asks of its reader (RFC 6047), as its Content-Type names it.
 *
 * @param type The part's type, in lower case.
 * @param method Its `method` parameter, or undefined (untrusted).
 * @return The method, such as REQUEST; undefined for another type, and for what isn't one word of letters and dashes.
 */
export const calendarMethod = (type, method) =>
  type === 'text/calendar' && typeof method === 'string' && /^[a-z-]{1,40}$/i.test(method) ? method : undefined;

/**
 * HTML character references in an attribute value decoded: &amp; &quot; &apos; &lt; &gt; and numeric ones. A numeric
 * one that names no character (0, a surrogate, past U+10FFFF) is U+FFFD, as a browser reads it and as decodeCssEscapes
 * does.
 */
function decodeEntities(value) {
  const named = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
  return value.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|quot|apos|lt|gt));?/gi, (_, dec, hex, name) => {
    if (name) return named[name.toLowerCase()];
    const cp = dec ? Number(dec) : parseInt(hex, 16);
    return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : '\ufffd';
  });
}

/** CSS escapes decoded: a backslash and 1-6 hex digits (and one space after them), or a backslash and any character. */
const decodeCssEscapes = (value) =>
  value.replace(/\\(?:([0-9a-f]{1,6})[ \t\r\n\f]?|([\s\S]))/gi, (whole, hex, ch) => {
    if (ch !== undefined) return ch;
    const cp = parseInt(hex, 16);
    return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : '\ufffd';
  });

/**
 * The value of each url(...) in CSS text, escapes decoded: a quoted one to its closing quote (a backslash escapes
 * the next character); an unquoted one to the ")" that closes it, counting nested parentheses and skipping escaped
 * ones, so url(cid:paren(1)) and url(cid:paren\(1\)) both give cid:paren(1). One pass: each url( is read from where
 * the last one ended, so an unclosed one ends the scan.
 */
function cssUrls(css) {
  const out = [];
  const start = /url\(\s*/gi;
  let m;
  while ((m = start.exec(css))) {
    let i = start.lastIndex;
    const quote = css[i] === '"' || css[i] === "'" ? css[i] : null;
    let raw = '';
    if (quote) {
      for (i++; i < css.length && css[i] !== quote; i++) {
        if (css[i] === '\\' && i + 1 < css.length) raw += css[i++];
        raw += css[i];
      }
    } else {
      for (let depth = 0; i < css.length; i++) {
        const c = css[i];
        if (c === '\\' && i + 1 < css.length) {
          raw += c + css[++i];
          continue;
        }
        if (c === '(') depth++;
        else if (c === ')' && depth-- === 0) break;
        raw += c;
      }
      raw = raw.trimEnd();
    }
    out.push(decodeCssEscapes(raw));
    start.lastIndex = i + 1;
  }
  return out;
}

/**
 * An attribute in a start tag's text: its name (after a space or a "/", as in <img/src=...>: 2.1.1, CO4), then a
 * double-quoted, single-quoted or unquoted value.
 */
const HTML_ATTRIBUTE = /(?:^|[\s/])([a-z][a-z0-9:_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;

/** A closing style tag, found in the HTML itself (lower-casing the HTML can change its length: U+0130, CO3). */
const STYLE_CLOSE = /<\/style/gi;

/**
 * Every link an HTML body uses for an image or resource: each src= and href= attribute's value, and each url(...) in
 * a style= attribute or a <style> element, with character references decoded in attribute values (cid:amp&amp;2 is
 * cid:amp&2) and CSS escapes in url(). Text between tags (prose) and other attributes (title=, name=) hold no link.
 * Comments are read as the rest is, on purpose: Outlook shows what its conditional comments (<!--[if mso]>…) hold,
 * so a tag inside an HTML comment, or a url() inside a CSS comment, still counts (a part is kept, never lost).
 * One pass over the HTML: a start tag runs to the first ">" outside a quoted value, and an unclosed tag or <style>
 * ends the scan.
 */
export function htmlLinks(html) {
  const links = [];
  let i = 0;
  while ((i = html.indexOf('<', i)) !== -1) {
    if (!/[a-z]/i.test(html[i + 1] ?? '')) {
      i++;
      continue;
    }
    let j = i + 1;
    let quote = null;
    let last = '';
    for (; j < html.length; j++) {
      const c = html[j];
      if (quote) {
        if (c === quote) quote = null;
      } else if ((c === '"' || c === "'") && last === '=') quote = c;
      else if (c === '>') break;
      if (!/\s/.test(c)) last = c;
    }
    if (j >= html.length) break;
    const tag = html.slice(i + 1, j);
    const nameEnd = tag.search(/[\s/]|$/);
    for (const m of tag.slice(nameEnd).matchAll(HTML_ATTRIBUTE)) {
      const name = m[1].toLowerCase();
      const value = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
      if (name === 'src' || name === 'href') links.push(value.trim());
      else if (name === 'style') links.push(...cssUrls(value));
    }
    i = j + 1;
    if (tag.slice(0, nameEnd).toLowerCase() === 'style') {
      STYLE_CLOSE.lastIndex = i;
      const close = STYLE_CLOSE.exec(html)?.index ?? -1;
      links.push(...cssUrls(html.slice(i, close === -1 ? html.length : close)));
      if (close === -1) break;
      i = close;
    }
  }
  return links;
}

/**
 * Whether a kept attachment is an image the HTML shows (a cid: link to its Content-ID, read by htmlLinks): when
 * update_draft's attachments replace the draft's files, these stay, so the body never points at a part that is gone.
 * A link is the whole value after cid:, so a Content-ID may hold quotes, parentheses or anything else keptAttachments
 * keeps. It matches as written or URL-decoded (RFC 2392), ignoring case, so cid:logo1 never keeps a part "logo", and
 * cid:a%40b shows both a part "a@b" and one named "a%40b" verbatim.
 */
export function shownInHtml(a, html) {
  if (!a.cid || typeof html !== 'string') return false;
  const want = a.cid.toLowerCase();
  for (const value of htmlLinks(html)) {
    if (!/^cid:/i.test(value)) continue;
    const link = value.slice(4).toLowerCase();
    let decoded = link;
    try {
      decoded = decodeURIComponent(link);
    } catch {
      // not valid percent-encoding: compared as written
    }
    if (link === want || decoded === want) return true;
  }
  return false;
}
