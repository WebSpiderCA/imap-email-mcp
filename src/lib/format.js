/**
 * IMAP Email MCP Server: how addresses, dates and flags are shown in results, a cut that never splits a code point, and
 * a text without its last line breaks.
 *
 * @license MIT
 */

/**
 * A display name as an address list writes it: as is when it is only atext and spaces (RFC 5322 phrase), otherwise
 * a quoted-string (quotes and backslashes escaped), so a name such as "Boss <boss@co>, Eve" reads as one name, never as
 * another recipient, also when the list is given back as to or cc (2.1.1, CS3).
 */
const displayName = (name) => {
  const s = String(name).replace(/[\r\n]+/g, ' ');
  return /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~ \u0080-\u{10FFFF}]*$/u.test(s) ? s : `"${s.replace(/["\\]/g, '\\$&')}"`;
};

export function formatAddresses(list) {
  if (!list || !list.length) return undefined;
  return list.map((a) => (a.name ? `${displayName(a.name)} <${a.address}>` : a.address)).join(', ');
}

/** ISO date, or the raw header text when it isn't a parsable date (imapflow keeps those as strings). */
export function isoDate(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const d = value instanceof Date ? value : new Date(String(value));
  if (!Number.isNaN(d.getTime())) return d.toISOString();
  return typeof value === 'string' ? value : undefined;
}

/** Recipients for display: a string as given, or structured addresses formatted. */
export function displayAddresses(value) {
  return Array.isArray(value) ? formatAddresses(value) : value;
}

/** Whether a flag list (imapflow's Set, or an array) has `flag`; IMAP flags are case-insensitive. */
export const hasFlag = (flags, flag) => [...(flags || [])].some((f) => String(f).toLowerCase() === flag.toLowerCase());

/** A Date header value as nodemailer writes one. */
export const dateValue = (date) => date.toUTCString().replace(/GMT/, '+0000');

/** Where the first `max` code points of `text` end (a surrogate pair is one, never split), or -1 if it has no more. */
export function codePointCut(text, max) {
  let i = 0;
  for (let n = 0; n < max && i < text.length; n++) i += text.codePointAt(i) > 0xffff ? 2 : 1;
  return i < text.length ? i : -1;
}

/**
 * `text` without the line breaks (LF or CRLF) at its end. A loop from the end, not a pattern with `$`, whose time isn't
 * in proportion to every text's length.
 */
export function withoutFinalBreaks(text) {
  let end = text.length;
  while (text[end - 1] === '\n') end -= text[end - 2] === '\r' ? 2 : 1;
  return text.slice(0, end);
}
