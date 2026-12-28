/**
 * IMAP Email MCP Server: the compact listing (B24, D33): one tab-separated line per message instead of an object, for
 * list_emails' and search_emails' format: "compact". Every field is untrusted text made into one line and one column.
 *
 * @license MIT
 */

import { codePointCut, hasFlag, LISTED_ADDRESSES, shortAddresses } from './format.js';

/** The most characters (code points) of a preview a compact line carries. */
export const COMPACT_PREVIEW_CHARS = 80;

/** The flags a compact line shows, each by its letter, in this order. */
const FLAG_LETTERS = [
  ['\\Seen', 'S'],
  ['\\Flagged', 'F'],
  ['\\Answered', 'A'],
  ['\\Draft', 'D'],
];

/**
 * A field as one line and one column: every control character (tab, CR and LF among them), the Unicode line and
 * paragraph separators and the other spaces (an em space, a no-break space) become a space, and the format characters
 * (bidi controls and isolates, zero-width spaces and joiners, the BOM) are dropped (2.3 audit, ST5); runs of spaces
 * become one and the ends are trimmed. So a subject or a name can never start another line or column, imitate one with
 * wide spaces, or show the columns after it reversed.
 */
const oneField = (value) =>
  String(value ?? '')
    .replace(/\p{Cf}/gu, '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Zs}]/gu, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();

/** The most of a Date header that isn't a date a compact line keeps, in code points (2.3 audit, ST6). */
const COMPACT_RAW_DATE_CHARS = 40;

/**
 * The listed date (ISO, UTC) as YYYY-MM-DD HH:MM; a Date header that isn't a date stays its own text, as one field,
 * cut at COMPACT_RAW_DATE_CHARS code points with "…". Only the whole form isoDate gives a real date is cut to
 * YYYY-MM-DD HH:MM, so a header that merely starts like one is kept as written.
 */
function compactDate(iso) {
  if (typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(iso)) return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
  const text = oneField(iso);
  const end = codePointCut(text, COMPACT_RAW_DATE_CHARS);
  return end === -1 ? text : `${text.slice(0, end).trimEnd()}…`;
}

/** The first From address as the JSON listing writes it, and +n when there are n more. */
function firstFrom(list) {
  if (!list?.length) return '';
  return `${shortAddresses([list[0]], LISTED_ADDRESSES)}${list.length > 1 ? ` +${list.length - 1}` : ''}`;
}

/** S, F, A and D for the flags, then @ when the message has attachments (only when the server gave its structure). */
function flagLetters(msg, summary) {
  const letters = FLAG_LETTERS.filter(([flag]) => hasFlag(msg.flags, flag)).map(([, letter]) => letter);
  if (summary.has_attachments === true) letters.push('@');
  return letters.join(' ');
}

/** A preview as one field, cut at COMPACT_PREVIEW_CHARS code points with "…" when cut. */
function shortPreview(preview) {
  const text = oneField(preview);
  const end = codePointCut(text, COMPACT_PREVIEW_CHARS);
  return end === -1 ? text : `${text.slice(0, end).trimEnd()}…`;
}

/**
 * The compact form of a listing's messages, which replaces `messages` in the result: `rows` newest first, each `{ msg,
 * summary, folder, preview, duplicate }` (summary: the JSON listing's object for it). The columns are uid, folder
 * (with `folders`: an all-folder search), date (UTC), from, subject, flags, dup (only when a listed message has
 * duplicate_message_id: "yes" for those) and preview (unless `previews` is false). Each line is its own string.
 */
export function compactList(rows, { previews = true, folders = false } = {}) {
  const dup = rows.some((r) => r.duplicate);
  const columns = [
    'uid',
    ...(folders ? ['folder'] : []),
    'date',
    'from',
    'subject',
    'flags',
    ...(dup ? ['dup'] : []),
    ...(previews ? ['preview'] : []),
  ];
  const lines = rows.map(({ msg, summary, folder, preview, duplicate }) =>
    [
      String(msg.uid),
      ...(folders ? [oneField(folder)] : []),
      compactDate(summary.date),
      oneField(firstFrom(msg.envelope?.from)),
      oneField(summary.subject),
      flagLetters(msg, summary),
      ...(dup ? [duplicate ? 'yes' : ''] : []),
      ...(previews ? [shortPreview(preview)] : []),
    ].join('\t')
  );
  return { format: 'compact', columns, lines };
}
