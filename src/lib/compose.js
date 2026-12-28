/**
 * IMAP Email MCP Server: composing a message: MailComposer (buildRaw), replies and their quote, forwards and their
 * attachments, the signature.
 *
 * @license MIT
 */

import MailComposer from 'nodemailer/lib/mail-composer';
import addressparser from 'nodemailer/lib/addressparser';
import { fetchAttachment, leastSize, MAX_SAVES, MIME_TYPE, riskyName, safeFileName } from './attachments.js';
import { MAX_SEND_BYTES, MAX_SEND_MIB, NO_CONTENT_ACCESS } from './constants.js';
import { EncodingMismatch, InputError } from './errors.js';
import { openFolder } from './folderCommands.js';
import { codePointCut, dateValue, formatAddresses, READ_ADDRESSES, shortAddresses, shortText, withoutFinalBreaks } from './format.js';
import { MAX_HTML_CHARS, readMail } from './mailText.js';
import { MAX_READ_BYTES, MAX_READ_MIB } from './message.js';
import { extractMessageIds, firstId, replyableId } from './messageIds.js';
import { CHARSET, messageParts, notAttachment, PART_NUMBER } from './messageParts.js';
import { flatRecipients, recipientsArg } from './recipients.js';
import { readSignature } from './signatureFile.js';
import { oneLine, optionalBool, optionalString, parseFolder, parseUid, textArg } from './validation.js';

/**
 * A message's raw size checked against MAX_SEND_BYTES when it carries files from outbox/ (base64 makes them about a
 * third larger), so a draft is never saved that send_draft would refuse and no oversized message is sent. Without
 * files from outbox/ it isn't checked: update_draft's kept parts (also with attachments: [], keeping an image the HTML
 * shows) are the stored draft's own, so the new draft is never bigger than the stored one plus the new text. A
 * forward that carries the original's attachments (`forwarded`: how many) is checked too, and then the error names
 * include_attachments: false (B14, D21).
 */
export function checkMessageSize(raw, files, forwarded = 0) {
  if ((files?.length || forwarded) && raw.length > MAX_SEND_BYTES) {
    throw new InputError(
      `With its attachments the message is ${raw.length} bytes (base64 makes a file about a third larger); the most is ` +
        `${MAX_SEND_BYTES} bytes (${MAX_SEND_MIB}).` +
        (forwarded ? " The original's attachments count: give include_attachments: false to forward it without them." : '') +
        ' Nothing was saved or sent.'
    );
  }
}

export async function buildRaw(mail, { keepBcc }) {
  const node = new MailComposer({ ...mail, ...NO_CONTENT_ACCESS }).compile();
  node.keepBcc = keepBcc;
  return node.build();
}

/** The most characters (Unicode code points) of the original's text a reply quotes, or a forward carries (B14). */
export const MAX_QUOTE_CHARS = 50000;

/**
 * The most bytes of the original's text part a reply's quote reads (2 MiB), or of its whole source when the server
 * gives no body structure. A longer text part's (or source's) quote ends with the truncation marker.
 */
const MAX_QUOTE_SOURCE_BYTES = 2 * 1024 * 1024;

/** The transfer encodings a quoted part may name; another is left out, so its bytes are read as they are. */
const TRANSFER_ENCODINGS = new Set(['7bit', '8bit', 'binary', 'base64', 'quoted-printable']);

/**
 * A body part's text as mailparser gives a message's text: `bytes` (the part as stored, or only its start) parsed as a
 * message of that one part, so the transfer encoding, the charset, format=flowed and, for HTML, the conversion to text
 * are mailparser's. The part's headers are made only of checked values (text/plain or text/html, a charset that is a
 * bare token, a known transfer encoding): no other text from the server reaches them. Of HTML too large for readMail only
 * the start is read (`cut`; a character is at least a byte, so the start isn't too large). `htmlSkipped`: the HTML was
 * left out.
 */
async function partText(bytes, body) {
  const params = [];
  if (body.charset && CHARSET.test(String(body.charset))) params.push(`charset="${body.charset}"`);
  if (body.type === 'text/plain' && body.flowed) params.push('format=flowed', ...(body.flowed === 'delsp' ? ['delsp=yes'] : []));
  const type = body.type === 'text/html' ? 'text/html' : 'text/plain';
  const encoding = TRANSFER_ENCODINGS.has(body.encoding) ? `Content-Transfer-Encoding: ${body.encoding}\r\n` : '';
  const head = Buffer.from(`Content-Type: ${type}${params.map((p) => `; ${p}`).join('')}\r\n${encoding}\r\n`, 'latin1');
  const whole = await readMail(Buffer.concat([head, bytes]));
  const cut = whole.htmlSkipped === 'too large to turn into text';
  const { text, htmlSkipped } = cut ? await readMail(Buffer.concat([head, bytes.subarray(0, MAX_HTML_CHARS)])) : whole;
  return { text, cut, htmlSkipped: htmlSkipped !== undefined };
}

/**
 * The text a reply quotes and whether it was cut (B12, CO6): the body text part (get_email's: the first text/plain
 * part that isn't an attachment, else the HTML's, by messageParts' rule) fetched on its own as BODY.PEEK[part], at
 * most MAX_QUOTE_SOURCE_BYTES and one byte more, so attachments never count and the quote is marked cut only when the
 * text part itself is longer. A message without a body text part quotes nothing. Without a body structure (a server
 * that gives none), the start of the whole source is read as before: cut when the source is longer. `htmlSkipped`: HTML
 * that belongs in the text was left out of it (readMail).
 */
async function quotedText(client, uid, structure) {
  const parts = structure ? messageParts(structure) : null;
  const body = parts && (parts.text || parts.html);
  if (parts && !body) return { text: '', cut: false };
  if (body && PART_NUMBER.test(body.part)) {
    const row = await client.fetchOne(String(uid), { uid: true, bodyParts: [{ key: body.part, maxLength: MAX_QUOTE_SOURCE_BYTES + 1 }] }, { uid: true });
    const buf = row?.bodyParts ? [...row.bodyParts.values()][0] : undefined;
    if (!buf) return { text: '', cut: false };
    // Cut when the extra byte came, or when the structure's size says the part is longer than the cap (a server that
    // gave less than was asked for), as the source's RFC822.SIZE does below.
    const { text, cut, htmlSkipped } = await partText(buf.subarray(0, MAX_QUOTE_SOURCE_BYTES), body);
    return {
      text,
      cut: cut || buf.length > MAX_QUOTE_SOURCE_BYTES || body.size > MAX_QUOTE_SOURCE_BYTES,
      htmlSkipped,
    };
  }
  // One byte more than is read, so a longer source is known to be cut even when the server gives no size.
  const msg = await client.fetchOne(String(uid), { uid: true, size: true, source: { maxLength: MAX_QUOTE_SOURCE_BYTES + 1 } }, { uid: true });
  if (!msg?.source) return { text: undefined, cut: Boolean(msg?.size > MAX_QUOTE_SOURCE_BYTES) };
  const { text, htmlSkipped } = await readMail(msg.source.subarray(0, MAX_QUOTE_SOURCE_BYTES));
  return {
    text,
    // Only the start of a longer source was read (by the server's size, or the extra byte), so its text may be cut short.
    cut: msg.size > MAX_QUOTE_SOURCE_BYTES || msg.source.length > MAX_QUOTE_SOURCE_BYTES,
    htmlSkipped: htmlSkipped !== undefined,
  };
}

/** Structured addresses from an envelope list: a display name is untrusted text and is never re-parsed as an address. */
const envelopeAddresses = (list) => (list || []).filter((a) => a.address).map((a) => ({ name: a.name || '', address: a.address }));

/** The most message IDs a reply's References carries: the root and the newest. */
const MAX_REFERENCES = 20;

/**
 * Threading data for a reply to `uid` in `folder`, the original's recipients (structured, from the envelope) and,
 * with `quote`, its plain text (quotedText). The folder is opened read-only, so nothing marks the original read.
 * `target` is the original as send_email flags it \Answered after the send (B25): its folder, UID and the folder's
 * UIDVALIDITY as read now, so a renumbered folder never has another message flagged.
 */
export async function replyContext(client, folder, uid, { quote }) {
  const box = await openFolder(client, folder, { readOnly: true });
  const query = { uid: true, envelope: true, headers: ['references'], ...(quote ? { bodyStructure: true } : {}) };
  const msg = await client.fetchOne(String(uid), query, { uid: true });
  if (!msg) throw new InputError(`No message with UID ${uid} in "${folder}" to reply to`);
  const quoted = quote ? await quotedText(client, uid, msg.bodyStructure) : undefined;
  const env = msg.envelope || {};
  // Only IDs of at most 900 bytes (replyableId), so no header line passes RFC 5322's 998 (R2.2, SE4); a longer one is
  // left out. References keeps the thread's root and the newest 19 (RFC 5322 §3.6.4), so later replies still name the
  // root (R2.2, SE8).
  const prior = extractMessageIds(msg.headers ? msg.headers.toString().replace(/^references:/im, '') : '').filter(replyableId);
  const messageId = firstId(env.messageId);
  const chain = messageId ? [...prior.filter((id) => id !== messageId), messageId] : prior;
  const references = chain.length > MAX_REFERENCES ? [chain[0], ...chain.slice(1 - MAX_REFERENCES)] : chain;
  const from = envelopeAddresses(env.from);
  return {
    inReplyTo: messageId || undefined,
    references: references.length ? references.join(' ') : undefined,
    subject: env.subject || '',
    replyTo: env.replyTo?.length ? envelopeAddresses(env.replyTo) : from,
    hasReplyTo: Boolean(env.replyTo?.length),
    to: envelopeAddresses(env.to),
    cc: envelopeAddresses(env.cc),
    from: from[0],
    // imapflow keeps an unparsable Date header as a string
    date: env.date instanceof Date && !Number.isNaN(env.date.getTime()) ? env.date : undefined,
    text: quoted?.text,
    textCut: Boolean(quoted?.cut),
    htmlSkipped: Boolean(quoted?.htmlSkipped),
    target: { folder, uid, uidValidity: box?.uidValidity },
  };
}

/** A Message-ID a forward names in X-Forwarded-Message-Id: one <id> of printable ASCII (no <>), at most 900 characters. */
const FORWARDED_ID = /^<[\x21-\x3b\x3d\x3f-\x7e]{1,898}>$/;

/** `value` (a Message-ID header's text) as the one message ID it holds, or undefined when it isn't exactly one. */
export function oneMessageId(value) {
  if (typeof value !== 'string') return undefined;
  const id = value.trim();
  return FORWARDED_ID.test(id) ? id : undefined;
}

/**
 * The forward options (B14): null without forward_uid (absent or null); otherwise { uid, folder, attachments }.
 * forward_folder and include_attachments are only for a forward; a forward is never a reply (reply_to_uid, reply_all,
 * quote_original are refused with it) and never addressed from the original, so `to` is required. Checked before
 * anything is read or the server is reached.
 */
export function forwardOptions(args) {
  const given = args.forward_uid !== undefined && args.forward_uid !== null;
  const include = optionalBool(args, 'include_attachments');
  for (const key of ['include_attachments', 'forward_folder']) {
    if (!given && optionalString(args, key) !== undefined) throw new InputError(`${key} is used only with forward_uid`);
  }
  if (!given) return null;
  // reply_to_folder too: a forward would otherwise ignore it silently (R2.2, CO9)
  for (const key of ['reply_to_uid', 'reply_to_folder', 'reply_all', 'quote_original', 'reply_to_latest']) {
    if (optionalString(args, key) !== undefined) {
      throw new InputError(`forward_uid can't be used with ${key}: a forward starts a new conversation (give one or the other)`);
    }
  }
  const uid = parseUid(args.forward_uid, 'forward_uid');
  const folder = parseFolder(args.forward_folder, 'INBOX', 'forward_folder');
  if (!recipientsArg(args, 'to')?.length) {
    throw new InputError("to is required with forward_uid: a forward is never addressed from the original's headers");
  }
  return { uid, folder, attachments: include !== false };
}

/**
 * The most attachments a forward carries (R2.2, CS1): the 100 download_attachment tries in one call (MAX_SAVES). Each
 * is its own FETCH and its own entry in the result, so an original with thousands of tiny parts is refused, from its
 * structure, before anything is fetched.
 */
export const MAX_FORWARDED_ATTACHMENTS = MAX_SAVES;

/** The error for a forward whose attachments, with the files from outbox/, would pass the per-message cap (D21). */
const forwardTooBig = (outbox) =>
  new InputError(
    `The original's attachments${outbox ? ' and the files from outbox/' : ''} come to over ${MAX_SEND_BYTES} bytes ` +
      `(${MAX_SEND_MIB}), the most one message carries. Give include_attachments: false to forward it without them. ` +
      'Nothing was saved or sent.'
  );

/**
 * Whether `buf` can be sent as 8bit (RFC 2045 §2.8): no NUL, every CR followed by LF, no line over 998 bytes. A bare
 * LF is taken as a line break, as in every body this server builds: buildRaw keeps it (so the saved draft or Sent copy
 * has it, which IMAP servers take on APPEND), and nodemailer's SMTP stream sends every bare LF as CRLF.
 */
function fitsEightBit(buf) {
  let line = 0;
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (b === 0) return false;
    if (b === 13) {
      if (buf[i + 1] !== 10) return false;
      i++;
      line = 0;
    } else if (b === 10) line = 0;
    else if (++line > 998) return false;
  }
  return true;
}

/**
 * The original's attachments a forward carries (D21): the parts messageParts counts as attachments (as
 * download_attachment saves them: not embedded images, body text parts or signatures), each fetched with BODY.PEEK and
 * its transfer encoding decoded (fetchAttachment), at most `budget` bytes in all (the cap less the files from outbox/),
 * so no more than that is ever held. The structure's sizes are checked first, so an original that is clearly too big is
 * refused before anything is fetched. Each becomes a MailComposer attachment of bytes: the filename the sender gave
 * (without control characters; none: attachment-<index> as download_attachment names it), the declared type (one
 * that isn't a bare type/subtype, or a multipart one, is application/octet-stream; a text type keeps its charset, a calendar file its method),
 * Content-Disposition: attachment. Nothing in them is interpreted. A part that can't be read safely fails the call.
 */
async function forwardedAttachments(client, uid, parts, budget, outbox) {
  const chosen = parts.attachments.filter((a) => !notAttachment(a));
  if (chosen.length > MAX_FORWARDED_ATTACHMENTS) {
    throw new InputError(
      `UID ${uid} has ${chosen.length} attachments; a forward carries at most ${MAX_FORWARDED_ATTACHMENTS}. Give ` +
        'include_attachments: false to forward it without them (with ATTACHMENT_DIR set, download_attachment saves the ones you need). ' +
        'Nothing was saved or sent.'
    );
  }
  if (chosen.reduce((n, a) => n + leastSize(a), 0) > budget) throw forwardTooBig(outbox);
  const out = [];
  let total = 0;
  const cannot = (a, why) =>
    new InputError(`Attachment ${a.index} of UID ${uid} ${why}; give include_attachments: false to forward it without its attachments. Nothing was saved or sent.`);
  for (const a of chosen) {
    if (!PART_NUMBER.test(a.part)) throw cannot(a, `has a part number (${a.part}) that can't be fetched`);
    let data;
    try {
      data = await fetchAttachment(client, uid, a, budget - total);
    } catch (err) {
      if (err instanceof EncodingMismatch) throw cannot(a, `can't be forwarded: ${err.message}`);
      throw err;
    }
    if (!data) throw cannot(a, 'came back empty from the server');
    total += data.length;
    if (total > budget) throw forwardTooBig(outbox);
    const type = String(a.content_type || '').toLowerCase();
    const filename = typeof a.filename === 'string' ? a.filename.replace(/[\p{Cc}]/gu, '') : '';
    const content = Buffer.concat(data.chunks, data.length);
    // A message/* part goes out as 7bit or 8bit, the only encodings RFC 2046 allows it; bytes 8bit can't carry (a
    // part the sender base64-encoded anyway, or an .eml with long lines) go as application/octet-stream, which is
    // base64, under the same .eml name (R2.2, CS2).
    const asMessage = type.startsWith('message/') && fitsEightBit(content);
    out.push({
      filename: filename || safeFileName(undefined, a.index, type),
      content,
      contentType: !MIME_TYPE.test(type) || type.startsWith('multipart/') || (type.startsWith('message/') && !asMessage)
        ? 'application/octet-stream'
        : type + (a.charset && type.startsWith('text/') ? `; charset=${a.charset}` : '') + (a.method ? `; method=${a.method}` : ''),
      contentDisposition: 'attachment',
    });
  }
  return out;
}

/**
 * What a forward (B14) takes from the original `uid` in `folder`: its headers for the forwarded block (from the
 * envelope: structured addresses, never re-parsed), its plain text (quotedText, B12's CO6 reading: the body text part
 * alone, at most 2 MiB), whether it has HTML, its Message-ID when it is exactly one, and, with `attachments`, its
 * attachments (forwardedAttachments, within `budget`). The folder is opened read-only and every part is fetched with
 * BODY.PEEK: nothing is marked read. An original over MAX_READ_BYTES (by the server's size) is refused, as get_email
 * refuses it; one whose structure the server doesn't give can't have its attachments told apart, so it is forwarded
 * only with include_attachments: false.
 */
export async function forwardContext(client, folder, uid, { attachments, budget, outbox }) {
  await openFolder(client, folder, { readOnly: true });
  const msg = await client.fetchOne(String(uid), { uid: true, size: true, envelope: true, bodyStructure: true }, { uid: true });
  if (!msg) throw new InputError(`No message with UID ${uid} in "${folder}" to forward`);
  if (typeof msg.size === 'number' && msg.size > MAX_READ_BYTES) {
    throw new InputError(
      `UID ${uid} in "${folder}" is ${msg.size} bytes; the most forwarded is ${MAX_READ_BYTES} bytes (${MAX_READ_MIB}), as ` +
        'for get_email. Its attachments can still be saved one at a time with download_attachment.'
    );
  }
  const parts = msg.bodyStructure ? messageParts(msg.bodyStructure) : null;
  if (attachments && !parts) {
    throw new InputError(
      `The server gave no structure for UID ${uid}, so its attachments can't be told apart; give include_attachments: ` +
        'false to forward its text only. Nothing was saved or sent.'
    );
  }
  const files = attachments ? await forwardedAttachments(client, uid, parts, budget, outbox) : [];
  const quoted = await quotedText(client, uid, msg.bodyStructure);
  const env = msg.envelope || {};
  return {
    subject: env.subject || '',
    from: envelopeAddresses(env.from),
    to: envelopeAddresses(env.to),
    cc: envelopeAddresses(env.cc),
    // imapflow keeps an unparsable Date header as a string
    date: env.date instanceof Date && !Number.isNaN(env.date.getTime()) ? env.date : typeof env.date === 'string' ? env.date : undefined,
    messageId: oneMessageId(env.messageId),
    hasHtml: Boolean(parts?.html),
    text: quoted.text,
    textCut: Boolean(quoted.cut),
    htmlSkipped: Boolean(quoted.htmlSkipped),
    included: attachments,
    attachments: files,
  };
}

/**
 * The owner's own addresses, lower-case: the address in EMAIL_FROM, SMTP_USER and IMAP_USER. A computed reply never
 * goes to them. The logins are compared whole: one that isn't an address matches no recipient.
 */
export function ownAddresses(config) {
  const own = new Set();
  for (const a of addressparser(String(config.from || ''), { flatten: true })) {
    if (a.address) own.add(a.address.trim().toLowerCase());
  }
  for (const login of [config.smtp.user, config.imap.user]) {
    if (login && String(login).trim()) own.add(String(login).trim().toLowerCase());
  }
  return own;
}

/**
 * The owner's own addresses that a SEARCH FROM may take (B25's unanswered): ownAddresses' entries with an @. A login
 * that isn't an address ("jsmith") is left out: SEARCH FROM matches a substring, so it would hide every sender whose
 * From holds it.
 */
export const ownSearchAddresses = (config) => [...ownAddresses(config)].filter((a) => a.includes('@'));

/** Whether a fetched message is from one of the owner's addresses (ownAddresses), by its envelope's From. */
export const fromOwner = (msg, own) => (msg.envelope?.from || []).some((a) => a.address && own.has(String(a.address).trim().toLowerCase()));

/**
 * A reply's To and Cc. To: the original's Reply-To (or From), plus its To with replyAll; Cc: its Cc with replyAll.
 * The owner's addresses are dropped and an address appears once (To wins). An explicit to or cc replaces its computed
 * field; an explicit to's addresses are also left out of a computed Cc. When only Cc is left, its first address
 * moves to To. Computed recipients stay address objects.
 */
function replyRecipients(config, reply, { replyAll, to, cc }) {
  const taken = new Set(ownAddresses(config));
  /** The recipients not taken yet, compared without case; each is taken from then on. */
  const take = (list) =>
    list.filter((a) => {
      const key = a.address.toLowerCase();
      if (taken.has(key)) return false;
      taken.add(key);
      return true;
    });
  for (const a of flatRecipients(to ?? [])) taken.add(a.address.toLowerCase());
  const toList = to ?? take([...reply.replyTo, ...(replyAll ? reply.to : [])]);
  const ccList = cc ?? (replyAll ? take(reply.cc) : []);
  if (!toList.length) {
    // The first address of the Cc, computed or the caller's own, moves to To (2.1.1, CO9).
    const [first, ...others] = flatRecipients(ccList);
    if (!first) {
      if (cc !== undefined) throw new InputError('No one to reply to: cc has no address. Give to.');
      const fields = replyAll ? 'Reply-To/From, To and Cc' : 'Reply-To/From';
      const offered = [...reply.replyTo, ...(replyAll ? [...reply.to, ...reply.cc] : [])];
      // Without reply_all, the original's To or Cc may still have someone else to reply to (B12, B3 N4: D19).
      const own = ownAddresses(config);
      const hasOthers = !replyAll && [...reply.to, ...reply.cc].some((a) => !own.has(a.address.toLowerCase()));
      const advice = hasOthers
        ? "Give to, or give reply_all: true to reply to the original's other recipients."
        : 'Give to.';
      throw new InputError(
        offered.length
          ? `No one to reply to: every address in the original's ${fields} is your own (EMAIL_FROM, SMTP_USER or IMAP_USER). ${advice}`
          : `No one to reply to: the original has no address in its ${fields}. ${advice}`
      );
    }
    return { to: [first], cc: others.length ? others : undefined };
  }
  return { to: toList, cc: ccList.length ? ccList : undefined };
}

const escapeHtml = (s) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** The line a quote or a forwarded block has where the original's HTML was left out of its text (readMail). */
const HTML_SKIPPED_LINE = '[the original is HTML that could not be turned into text]';

/** The most characters (code points) of the sender's name, or address, above a quote. */
const MAX_SENDER_CHARS = 200;

/**
 * The quoted original, as text and (for a reply with HTML) HTML. Untrusted text, copied as data: the original's HTML
 * is never used, only its plain text, escaped. Null when the original has no text, unless its source was cut
 * (textCut) or its HTML left out (htmlSkipped): then the quote is the attribution and the marker, so neither is silent.
 */
function quoteOriginal(reply) {
  let text = lfText(reply.text);
  if (!text && reply.textCut !== true && !reply.htmlSkipped) return null;
  const end = codePointCut(text, MAX_QUOTE_CHARS);
  if (end !== -1) text = text.slice(0, end);
  const truncated = end !== -1 || reply.textCut === true;
  const who = [reply.from?.name, reply.from?.address]
    .map((text) => shortText(blockLine(text).trim(), MAX_SENDER_CHARS))
    .find(Boolean);
  const attribution = `${reply.date ? `On ${dateValue(reply.date)}, ` : ''}${who ?? 'the sender'} wrote:`;
  const lines = text ? text.split('\n') : [];
  if (reply.htmlSkipped) lines.push(HTML_SKIPPED_LINE);
  if (truncated) lines.push('[quoted text truncated]');
  return {
    text: [attribution, ...lines.map((l) => `> ${l}`)].join('\n'),
    html: `<p>${escapeHtml(attribution)}</p><blockquote>${lines.map(escapeHtml).join('<br>')}</blockquote>`,
  };
}

/** The signature argument: true (the default) appends SIGNATURE_FILE's signature, false leaves it out of this message. */
export function signatureOption(args) {
  const v = optionalString(args, 'signature');
  if (v !== undefined && typeof v !== 'boolean') throw new InputError('signature must be true or false');
  return v !== false;
}

/** The signature, or null; a problem with the file stops the compose before anything is saved or sent. */
export function composeSignature(config) {
  try {
    return readSignature(config);
  } catch (err) {
    throw new InputError(`${err.message}. Nothing was saved or sent; fix the file and try again.`);
  }
}

/** The signature as HTML: escaped, its line breaks as <br>. */
const signatureHtml = (signature) => escapeHtml(signature).replace(/\n/g, '<br>');

/**
 * The body with the signature after it: text + a blank line + "-- " + the signature, in the body's line endings
 * (CRLF when the body has any); HTML (only when there is HTML) + <br><br>-- <br> (only -- <br> when no own words are above a
 * forwarded text) + the escaped signature. Trailing
 * line breaks of the body are trimmed first. A reply's quote goes after this, below the signature. In a body with a forwarded
 * text the signature goes above that text, with at least one blank line between, under the user's own words, as withForward has it.
 */
export function withSignature({ text, html }, signature) {
  if (!signature) return { text, html };
  const body = text === undefined || text === null ? '' : String(text);
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const textParts = splitForwardInText(withoutFinalBreaks(body));
  const signed = {
    text:
      `${textParts.own ? `${textParts.own}${eol}${eol}` : ''}-- ${eol}${signature.replace(/\n/g, eol)}` +
      (textParts.forwarded ? `${eol}${eol}${textParts.forwarded}` : ''),
    html,
  };
  if (html !== undefined && html !== null && html !== '') {
    const parts = splitForwardInHtml(String(html));
    const own = parts.own.trim() || !parts.forwarded ? `${parts.own}<br><br>` : parts.own;
    // Nothing of the forwarded text is changed: only the line breaks that it lacks for a blank line are added.
    const breaks = BREAKS_FIRST.exec(parts.forwarded)?.[0].match(/<br/gi)?.length ?? 0;
    const space = parts.forwarded ? '<br>'.repeat(2 - breaks) : '';
    signed.html = `${own}-- <br>${signatureHtml(signature)}${space}${parts.forwarded}`;
  }
  return signed;
}

/** Text with LF line breaks and no trailing ones. */
const lfText = (text) => withoutFinalBreaks(String(text ?? '').replace(/\r\n?/g, '\n'));

/** The line a forwarded block starts with (B14). */
const FORWARD_LINE = '---------- Forwarded message ----------';
/**
 * The line that starts a forwarded message, as mail programs write it: Gmail's has 10 dashes and 9 (as many on both sides in
 * its older emails and in this server's), Thunderbird's has 8 and "Message".
 */
const FORWARD_STARTS = '-{4,40} Forwarded message -{4,40}';
const FORWARD_IN_TEXT = new RegExp(`^${FORWARD_STARTS}[ \\t]{0,20}$`, 'im');
/** The same in HTML, between tags or line breaks, in whatever element it is. */
const FORWARD_IN_HTML = `(?:^|[>\\n])\\s{0,20}${FORWARD_STARTS}\\s{0,20}(?=[<\\n]|$)`;
/** A tag in HTML, with its quoted attributes: longer ones than these aren't seen as a tag. */
const TAG = `</?[a-z](?:[^<>"']|"[^"]{0,5000}"|'[^']{0,5000}'){0,5000}>`;
/** The line above a signature in HTML: first in it, or right after a tag. */
const SIGNATURE_IN_HTML = `-- <br>(?<=(?:^\\s*|${TAG}\\s{0,20})-- <br>)`;
/** What stands below a signature in HTML: a tag, the end, or a forwarded text after a line break or a blank. */
const LINE_END_IN_HTML = new RegExp(`^(?:\\s*(?:<|$)|\\s+${FORWARD_STARTS}\\s{0,20}(?:[<\\n]|$))`, 'i');
/** The first two line breaks that some HTML starts with. */
const BREAKS_FIRST = /^(?:<br(?=[\s/>])[^<>]{0,1000}>\s{0,20}){0,2}/i;
/** An element's start or a line break at the end of some HTML, as a forwarded text has right before its first line. */
const ELEMENT_BEFORE = /<(?:div|p|span|font|b|i|strong|em|br)(?=[\s/>])[^<>]{0,1000}>\s{0,20}$/i;
/** How much HTML is given to ELEMENT_BEFORE: more than the longest that it matches. */
const MAX_ELEMENT_CHARS = 1100;
/** The most elements looked at before a forwarded text's first line; mail programs have a few. */
const MAX_ELEMENTS_BEFORE = 50;

/**
 * Where a pattern matches in some HTML, but for the matches in a <blockquote>: those are part of the email that a reply quotes.
 *
 * @param html The HTML to search.
 * @param pattern The pattern's source, without groups that capture.
 * @return The start and the end of each match, in order.
 */
function matchesOutsideQuotes(html, pattern) {
  const matches = [];
  let depth = 0;
  for (const match of html.matchAll(new RegExp(`<(/?)blockquote(?=[\\s/>])|${pattern}`, 'gi'))) {
    if (match[1] === '/') depth = Math.max(0, depth - 1);
    else if (match[1] === '') depth++;
    else if (depth === 0) matches.push({ start: match.index, end: match.index + match[0].length });
  }
  return matches;
}

/**
 * Where a forwarded text starts in some HTML: the line that starts it, with the elements that open right before it.
 *
 * @param html The HTML to search: a stored draft's, or a new body's.
 * @return The index, or -1 when no forwarded text is in it (matchesOutsideQuotes).
 */
function forwardStartInHtml(html) {
  const [line] = matchesOutsideQuotes(html, FORWARD_IN_HTML);
  if (!line) return -1;
  let start = line.start + (/[>\n]/.test(html.charAt(line.start)) ? 1 : 0);
  for (let i = 0; i < MAX_ELEMENTS_BEFORE; i++) {
    const tail = html.slice(Math.max(0, start - MAX_ELEMENT_CHARS), start);
    const element = ELEMENT_BEFORE.exec(tail);
    if (!element) break;
    start -= tail.length - element.index;
  }
  return start;
}

/**
 * A text in two: the user's own part, and the forwarded text after it.
 *
 * @param text The text, with any line endings.
 * @return `own`, without its trailing line breaks when a forwarded text follows, and `forwarded`, "" when there is none.
 */
function splitForwardInText(text) {
  const start = text.search(FORWARD_IN_TEXT);
  return start === -1 ? { own: text, forwarded: '' } : { own: withoutFinalBreaks(text.slice(0, start)), forwarded: text.slice(start) };
}

/**
 * HTML in two, as splitForwardInText does with text.
 *
 * @param html The HTML to split.
 * @return `own`, and `forwarded`, "" when there is none.
 */
function splitForwardInHtml(html) {
  const start = forwardStartInHtml(html);
  return start === -1 ? { own: html, forwarded: '' } : { own: html.slice(0, start), forwarded: html.slice(start) };
}

/**
 * A stored draft's own signature block, as withSignature wrote it: in text, what follows its last "-- " line; in
 * HTML, what follows its last "<br>-- <br>" that isn't in a quote (<blockquote>), or a "-- <br>" that starts the HTML (white space aside) when a forwarded text follows below. Null when there is none (or nothing follows it). A reply's block runs on
 * through the quote below the signature, which an edit of the draft's own body keeps too. In a draft with a forwarded text, only
 * what is above that text is searched and taken: a "-- " line below it is most likely its sender's (R2.2, CS7).
 */
export function storedSignatureBlocks(stored) {
  const text = `\n${lfText(stored.text)}`;
  const { own } = splitForwardInText(text);
  // A forwarded text's first line right below the "-- " line is the signature's own first line.
  const isAll = own.length < text.length && own.endsWith('\n-- ');
  const ti = isAll ? own.length - '\n-- '.length : own.lastIndexOf('\n-- \n');
  const html = String(stored.html || '');
  const forward = forwardStartInHtml(html);
  // First in the HTML, the line is withSignature's only above a forwarded text.
  const line = matchesOutsideQuotes(html, `${forward === -1 ? '<br>' : '(?:^\\s*|<br>)'}-- (?=<br>)`)
    .filter(({ start }) => forward === -1 || start < forward)
    .at(-1);
  const from = line ? line.end + '<br>'.length : 0;
  return {
    text: ti === -1 ? null : (isAll ? text : own).slice(ti + '\n-- \n'.length) || null,
    html: line ? html.slice(from, forward === -1 || forward < from ? undefined : forward) || null : null,
  };
}

/**
 * Whether a new update_draft body already has a signature (D15): the exact block this server writes, "-- " then the
 * signature as whole lines (any line endings), with the current signature or the stored draft's own block (so an
 * edit of the draft's own body keeps the signature it was written with after SIGNATURE_FILE changed, and never gets
 * a second). Either counts only above a forwarded text, whose own signature can be the same: the user may forward an email
 * of theirs. With any other "-- " line the body is signed.
 */
export const textHasSignature = (text, signature, stored) => {
  const whole = `\n${lfText(text)}\n`;
  const forward = whole.search(FORWARD_IN_TEXT);
  // The signature itself may hold a line like a forwarded text's first: so it counts by where it starts.
  const isAbove = (block) => {
    const start = whole.indexOf(`\n-- \n${block}\n`);
    return start !== -1 && (forward === -1 || start < forward);
  };
  return isAbove(signature) || Boolean(stored && isAbove(stored));
};

/**
 * Whether some HTML has "-- <br>" and then `block` as whole lines, outside a quote (matchesOutsideQuotes) and above a
 * forwarded text: the block itself may hold a line like that text's first. In HTML any tag counts as the start or the end of a line.
 *
 * @param html The HTML to search.
 * @param block The signature as HTML.
 * @return true when it has.
 */
function hasHtmlBlock(html, block) {
  const forward = forwardStartInHtml(html);
  return matchesOutsideQuotes(html, SIGNATURE_IN_HTML).some(({ start, end }) => {
    if (forward !== -1 && start >= forward) return false;
    const next = end + block.length;
    const rest = html.slice(next, next + MAX_ELEMENT_CHARS);
    const isLineEnd = block.endsWith('>') || next === forward || LINE_END_IN_HTML.test(rest);
    return html.startsWith(block, end) && isLineEnd;
  });
}

/** The same in HTML: "-- <br>" then the current signature escaped, or the stored draft's own block. */
export const htmlHasSignature = (html, signature, stored) => {
  const whole = String(html ?? '');
  return hasHtmlBlock(whole, signatureHtml(signature)) || (stored !== null && hasHtmlBlock(whole, stored));
};

/** Whether reply_to_uid is given: null counts as not given, as for every other optional argument (2.1.1, CO10). */
export const replyGiven = (args) => args.reply_to_uid !== undefined && args.reply_to_uid !== null;

/** reply_all, quote_original and reply_to_latest (B25): booleans, and only with reply_to_uid. */
export function replyOptions(args) {
  const out = {};
  for (const key of ['reply_all', 'quote_original', 'reply_to_latest']) {
    const v = optionalString(args, key);
    if (v === undefined) continue;
    if (typeof v !== 'boolean') throw new InputError(`${key} must be true or false`);
    if (!replyGiven(args)) throw new InputError(`${key} is used only with reply_to_uid`);
    out[key] = v;
  }
  return { replyAll: out.reply_all === true, quote: out.quote_original !== false, latest: out.reply_to_latest !== false };
}

/**
 * The reply's body with the quote below it: text after a blank line; HTML (only when the reply has HTML) after the
 * reply's own, the attribution as its own <p> block.
 */
function withQuote({ text, html }, quoted) {
  if (!quoted) return { text, html };
  return {
    text: `${text ? `${withoutFinalBreaks(String(text))}\n\n` : ''}${quoted.text}`,
    html: html !== undefined && html !== '' ? `${html}${quoted.html}` : html,
  };
}

function reSubject(subject) {
  const s = (subject || '').trim();
  return /^re:/i.test(s) ? s : `Re: ${s}`;
}

/** A forward's subject: "Fwd: " and the original's, unless that already starts with Fwd: or Fw: (any case). */
function fwdSubject(subject) {
  const s = (subject || '').trim();
  return /^fwd?:/i.test(s) ? s : `Fwd: ${s}`;
}

/**
 * A header value of the original as the forwarded block writes it (R2.2, CS3): every control character (C0 and C1, CR
 * and LF among them), line and paragraph separator (U+2028, U+2029) and bidi control (U+061C, U+200E, U+200F,
 * U+202A-U+202E, U+2066-U+2069) made a space, so no client shows a line break or reordered text that the sender wrote
 * as part of a header line. Other format characters (the zero-width joiner in an emoji) are kept. B25's refusal
 * quotes the newer message's From and Subject through it too.
 */
export const blockLine = (value) =>
  value === undefined || value === null
    ? ''
    : String(value).replace(/[\p{Cc}\p{Zl}\p{Zp}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]+/gu, ' ');

/**
 * The forwarded block's lines (B14): the "---------- Forwarded message ----------" line; From, Date, Subject, To and
 * Cc of the original, one line each (Subject always, the others when the original has them); a blank line and the
 * original's plain text, unquoted, cut at MAX_QUOTE_CHARS code points, then HTML_SKIPPED_LINE when its HTML was left out
 * and "[forwarded text truncated]" when it was cut (here or by quotedText's read). Untrusted text, copied as data: the
 * original's HTML is never used.
 */
function forwardLines(fwd) {
  let text = lfText(fwd.text);
  const end = codePointCut(text, MAX_QUOTE_CHARS);
  if (end !== -1) text = text.slice(0, end);
  const truncated = end !== -1 || fwd.textCut === true;
  const date = fwd.date instanceof Date ? dateValue(fwd.date) : blockLine(fwd.date);
  const field = (name, value) => (value ? [`${name}: ${blockLine(value)}`] : []);
  const body = [
    ...(text ? text.split('\n') : []),
    ...(fwd.htmlSkipped ? [HTML_SKIPPED_LINE] : []),
    ...(truncated ? ['[forwarded text truncated]'] : []),
  ];
  return [
    FORWARD_LINE,
    ...field('From', formatAddresses(fwd.from)),
    ...field('Date', date),
    `Subject: ${blockLine(fwd.subject)}`,
    ...field('To', formatAddresses(fwd.to)),
    ...field('Cc', formatAddresses(fwd.cc)),
    ...(body.length ? ['', ...body] : []),
  ];
}

/**
 * A forward's body (B14): the user's text (with its signature) and, after a blank line, the forwarded block. HTML only
 * when the user gave html or the original has HTML: the user's HTML (or, without one, the user's text escaped, its line
 * breaks as <br>), then the block escaped, line breaks as <br>. The original's HTML is never copied, so its scripts and
 * images (embedded or remote) never reach the message.
 */
function withForward({ text, html }, fwd) {
  const lines = forwardLines(fwd);
  const own = text ? withoutFinalBreaks(String(text)) : '';
  const givenHtml = html !== undefined && html !== null && html !== '';
  const ownHtml = givenHtml ? html : own ? escapeHtml(own).replace(/\r?\n/g, '<br>') : '';
  return {
    text: `${own ? `${own}\n\n` : ''}${lines.join('\n')}`,
    html: givenHtml || fwd.hasHtml ? `${ownHtml ? `${ownHtml}<br><br>` : ''}<div>${lines.map(escapeHtml).join('<br>')}</div>` : undefined,
  };
}

/** The files read from outbox/ attached to `mail` (none when not given), after a forward's own (B14). */
export function attachFiles(mail, files) {
  if (files?.length) mail.attachments = [...(mail.attachments || []), ...files.map((f) => f.attachment)];
  return mail;
}

/**
 * Build the nodemailer message object from tool args, plus the reply context (replyContext) for a reply, else
 * undefined. The options are replyOptions(args)'s: `{ replyAll }`, required (with reply_all a reply also addresses the
 * original's To and Cc). `fwd` is a forward's context (forwardContext, B14): the forwarded block goes below the body
 * and signature, the original's attachments are attached, its Message-ID goes in X-Forwarded-Message-Id, and there is
 * no In-Reply-To or References (a new conversation).
 */
export function mailFromArgs(config, args, reply, { replyAll }, fwd) {
  // A blank to or cc is not given (2.1.1, CO9): a reply then still gets its computed recipients.
  /** The argument's recipients, or undefined when there are none. */
  const given = (field) => {
    const list = recipientsArg(args, field);
    return list?.length ? list : undefined;
  };
  let to = given('to');
  let cc = given('cc');
  const bcc = given('bcc');
  const explicitTo = to !== undefined;
  if (reply) ({ to, cc } = replyRecipients(config, reply, { replyAll, to, cc }));
  if (!to) {
    throw new InputError('to is required (or give reply_to_uid to reply to the sender)');
  }
  let subject = oneLine(textArg(args, 'subject'));
  if (reply) subject = reSubject(subject ?? reply.subject);
  // A blank subject is not given for a forward: it gets "Fwd: <original subject>" (B14 review).
  if (fwd && (subject === undefined || subject.trim() === '')) subject = oneLine(fwdSubject(fwd.subject));
  if (subject === undefined) throw new InputError('subject is required');
  // Body, then the signature, then (for a reply) the quote or (for a forward) the forwarded block.
  const signature = signatureOption(args) ? composeSignature(config) : null;
  const signed = withSignature({ text: textArg(args, 'body') ?? '', html: textArg(args, 'html') }, signature);
  const { text, html } = fwd ? withForward(signed, fwd) : withQuote(signed, reply && reply.text !== undefined ? quoteOriginal(reply) : null);
  const mail = {
    from: config.from,
    to,
    cc,
    bcc,
    subject,
    text,
    html,
    inReplyTo: reply?.inReplyTo,
    references: reply?.references,
    date: new Date(),
    ...NO_CONTENT_ACCESS,
  };
  if (fwd?.attachments.length) mail.attachments = [...fwd.attachments];
  // Checked by oneMessageId (one <id>, printable ASCII), so it is written as it is.
  if (fwd?.messageId) mail.headers = { 'X-Forwarded-Message-Id': { prepared: true, value: fwd.messageId } };
  if (fwd?.included) {
    // The result's forwarded_attachments (the original's, as attached); not enumerable, so it never reaches nodemailer.
    // risky: true for a name download_attachment would flag (R2.2, CS5): it runs code when opened, and goes out from
    // the user's own address.
    const list = fwd.attachments.map((a) => ({
      filename: a.filename,
      size: a.content.length,
      ...(riskyName(safeFileName(a.filename)) ? { risky: true } : {}),
    }));
    Object.defineProperty(mail, 'forwardedAttachments', { value: list, enumerable: false });
  }
  // 2.1.1 (CS4): a computed reply goes to the original's Reply-To; when that is not its From, the result says so.
  // Not enumerable, so it never reaches nodemailer.
  if (reply && !explicitTo && reply.hasReplyTo) {
    const fromAddress = reply.from?.address?.toLowerCase();
    if (reply.replyTo.some((a) => a.address.toLowerCase() !== fromAddress)) {
      Object.defineProperty(mail, 'replyToDiffers', {
        value: { from: shortAddresses(reply.from ? [reply.from] : [], READ_ADDRESSES) ?? null, reply_to: shortAddresses(reply.replyTo, READ_ADDRESSES) },
        enumerable: false,
      });
    }
  }
  return mail;
}
