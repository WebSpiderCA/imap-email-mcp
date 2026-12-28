/**
 * IMAP Email MCP Server: tool argument parsers. Every argument is checked here before anything reaches a server: a UID
 * is a single positive integer, never a range or "*".
 *
 * @license MIT
 */

import { InputError } from './errors.js';

export const MAX_LIMIT = 100;

export const DEFAULT_LIMIT = 20;

/** A UID must be one positive integer. Rejects ranges and wildcards such as "1:*" or "1,2". */
export function parseUid(value, field = 'uid') {
  const n = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  if (!Number.isInteger(n) || n < 1 || n > 4294967295) {
    throw new InputError(`${field} must be a single positive integer UID (got ${JSON.stringify(value)})`);
  }
  return n;
}

/** The most UIDs one mark_email, move_email or delete_email call takes in uids. */
export const MAX_BULK = 200;

/**
 * mark_email's, move_email's and delete_email's target: exactly one of uid (returned as { uid }) and uids (returned
 * as { uids }). uids is a list of 1 to MAX_BULK entries, counted as given; each entry passes parseUid on its own (the
 * error names its position), and duplicates are dropped, keeping the order of first appearance. A uid or uids of null
 * counts as not given.
 */
export function parseUidTarget(args) {
  const given = (key) => args[key] !== undefined && args[key] !== null;
  if (given('uid') && given('uids')) throw new InputError('Give uid or uids, not both');
  if (given('uid')) return { uid: parseUid(args.uid) };
  if (!given('uids')) throw new InputError('Give uid (one message) or uids (a list of up to ' + MAX_BULK + ')');
  if (!Array.isArray(args.uids)) throw new InputError('uids must be a list of UIDs');
  if (args.uids.length < 1 || args.uids.length > MAX_BULK) {
    throw new InputError(`uids must have 1 to ${MAX_BULK} entries (got ${args.uids.length})`);
  }
  return { uids: [...new Set(Array.from(args.uids, (v, i) => parseUid(v, `uids[${i}]`)))] };
}

export function parseFolder(value, fallback, field = 'folder') {
  if (value === undefined || value === null || value === '') {
    if (fallback === undefined) throw new InputError(`${field} is required`);
    return fallback;
  }
  if (typeof value !== 'string' || /[\r\n\0]/.test(value)) {
    throw new InputError(`${field} must be a folder name without line breaks`);
  }
  return value;
}

export function parseLimit(value) {
  if (value === undefined || value === null) return DEFAULT_LIMIT;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) throw new InputError('limit must be a positive number');
  return Math.min(Math.floor(n), MAX_LIMIT);
}

export const MIN_CHARS = 100;

export const MAX_CHARS_CEILING = 100000;

const MAX_OFFSET = 1000000000;

export function parseWholeNumber(value, field, min, max = Number.MAX_SAFE_INTEGER) {
  const n = typeof value === 'string' && /^\s*\d+\s*$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw new InputError(`${field} must be a whole number from ${min} to ${max}`);
  }
  return n;
}

/** The first year a date takes. No mail is older, and `Date.UTC` reads the years 0 to 99 as 1900 to 1999. */
const MIN_YEAR = 1900;

/** max_chars, offset and html_offset for get_email/get_draft: validated; max_chars from 100 to 100,000. */
export function parseWindow(config, args) {
  const given = (key) => args[key] !== undefined && args[key] !== null;
  const maxChars = given('max_chars')
    ? parseWholeNumber(args.max_chars, 'max_chars', MIN_CHARS, MAX_CHARS_CEILING)
    : config.maxBodyChars;
  const offset = given('offset') ? parseWholeNumber(args.offset, 'offset', 0, MAX_OFFSET) : 0;
  const htmlOffset = given('html_offset') ? parseWholeNumber(args.html_offset, 'html_offset', 0, MAX_OFFSET) : 0;
  return { maxChars, offset, htmlOffset };
}

export function parseDate(value, field) {
  if (value === undefined || value === null || value === '') return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value).trim());
  const d = m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (!d || d.getUTCMonth() !== +m[2] - 1) throw new InputError(`${field} must be a date in YYYY-MM-DD format`);
  if (+m[1] < MIN_YEAR) throw new InputError(`${field} must be a date from ${MIN_YEAR}-01-01 on`);
  return d;
}

/** Header-bound strings: collapse any line break so nothing can start a new header. */
export function oneLine(value) {
  if (value === undefined || value === null) return undefined;
  return String(value).replace(/[\r\n]+/g, ' ');
}

/**
 * A presence probe, despite the name: the argument as given (any type), or undefined when absent or null. Callers
 * check the type themselves (textArg, optionalBool, searchText, the attachments list).
 */
export function optionalString(args, key) {
  return Object.prototype.hasOwnProperty.call(args, key) && args[key] !== null ? args[key] : undefined;
}

/**
 * A text argument, or undefined when absent. Anything but a string is refused: nodemailer treats an object such as
 * { path: "..." } or { href: "..." } as "read this file or URL", so a non-string must never reach a message.
 */
export function textArg(args, key) {
  const v = optionalString(args, key);
  if (v === undefined || typeof v === 'string') return v;
  const kind = Array.isArray(v) ? 'an array' : typeof v === 'object' ? 'an object' : `a ${typeof v}`;
  throw new InputError(`${key} must be text, not ${kind}: give it as plain text (a string)`);
}

/** An optional boolean argument: true, false, or undefined when not given; anything else is an error. */
export function optionalBool(args, key) {
  const v = optionalString(args, key);
  if (v !== undefined && typeof v !== 'boolean') throw new InputError(`${key} must be true or false`);
  return v;
}

/** The longest text a search criterion takes. */
export const MAX_SEARCH_TEXT = 1000;

/**
 * A search_emails text criterion: one line of text, at most MAX_SEARCH_TEXT characters (Unicode code points, as the
 * schema's maxLength counts them); blank means not given. imapflow sends it as an IMAP string, never spliced into the
 * command.
 */
export function searchText(args, key) {
  const v = textArg(args, key);
  if (v === undefined) return undefined;
  if (/[\r\n\0]/.test(v)) throw new InputError(`${key} must be one line of text`);
  // A code point is one or two UTF-16 units, so only a string between the cap and twice it needs counting.
  const chars = v.length <= MAX_SEARCH_TEXT ? v.length : v.length > 2 * MAX_SEARCH_TEXT ? Infinity : [...v].length;
  if (chars > MAX_SEARCH_TEXT) throw new InputError(`${key} must be at most ${MAX_SEARCH_TEXT} characters`);
  return v.trim() ? v : undefined;
}
