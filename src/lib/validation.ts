/**
 * IMAP Email MCP Server (Enterprise Fork): tool argument parsers. Every argument is checked here before anything
 * reaches a server: a UID is a single positive integer, never a range or "*".
 *
 * @license MIT
 */

import type { AccountConfig, ToolArgs } from "../types/index.ts";
import { MAX_UID } from "./constants.ts";
import { InputError } from "./errors.ts";

/**
 * parseUidTarget's result: exactly one of `uid` (one message) and `uids` (a list), the other never set, so a caller
 * can destructure both and tell them apart by which is set (tools/organise.ts).
 */
type UidTarget = { uid: number; uids?: undefined } | { uid?: undefined; uids: number[] };

/** parseWindow's result: the window of the body get_email and get_draft read. */
type BodyWindow = { maxChars: number; offset: number; htmlOffset: number };

/** `Number.isInteger` as a type guard, so a value that passes reads as a number: the same call, the same result. */
const isInteger = (value: unknown): value is number => Number.isInteger(value);

/** `Number.isSafeInteger` as a type guard, so a value that passes reads as a number: the same call, the same result. */
const isSafeInteger = (value: unknown): value is number => Number.isSafeInteger(value);

// The listings' limit (list_emails, search_emails, list_drafts): parseLimit's cap and default, which the tool
// definitions (tools/common.ts) state.

/** The most messages one listing returns: a larger limit is cut to it. */
export const MAX_LIMIT = 100;

/** The listings' limit when none is given. */
export const DEFAULT_LIMIT = 20;

/**
 * A UID must be one positive integer: a number, or a string of digits (surrounding white space ignored). Rejects
 * ranges and wildcards such as "1:*" or "1,2", so only a single validated UID reaches STORE, MOVE, COPY or EXPUNGE.
 *
 * @param value The argument as the client gave it (untrusted: any type).
 * @param field The argument's name, as the error names it.
 * @return The UID, an integer from 1 to MAX_UID. Throws InputError for any
 *   other JSON value, quoting it as `JSON.stringify` writes it (a BigInt, which JSON can't carry, throws TypeError).
 */
export function parseUid(value: unknown, field: string = "uid"): number {
	const n = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
	if (!isInteger(n) || n < 1 || n > MAX_UID) {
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
 * counts as not given. Every UID is checked before anything reaches the server.
 *
 * @param args The call's arguments (untrusted); `uid` and `uids` are read.
 * @return `{ uid }` or `{ uids }`, the other not set. Throws InputError when both or neither are given, when uids
 *   isn't a list or has fewer than 1 or more than MAX_BULK entries, or when an entry fails parseUid (a hole in the list
 *   too, as undefined).
 */
export function parseUidTarget(args: ToolArgs): UidTarget {
	/** Whether the call gives an argument: null counts as not given. */
	const given = (key: string): boolean => args[key] !== undefined && args[key] !== null;
	if (given("uid") && given("uids")) throw new InputError("Give uid or uids, not both");
	if (given("uid")) return { uid: parseUid(args.uid) };
	if (!given("uids")) throw new InputError("Give uid (one message) or uids (a list of up to " + MAX_BULK + ")");
	if (!Array.isArray(args.uids)) throw new InputError("uids must be a list of UIDs");
	if (args.uids.length < 1 || args.uids.length > MAX_BULK) {
		throw new InputError(`uids must have 1 to ${MAX_BULK} entries (got ${args.uids.length})`);
	}
	// Array.from, not map: map skips a sparse array's holes, which would leave undefined among the checked UIDs.
	return { uids: [...new Set(Array.from(args.uids, (v: unknown, i: number) => parseUid(v, `uids[${i}]`)))] };
}

/**
 * A folder name: any text without a line break or NUL; absent, null or "" gives the fallback.
 *
 * @param value The argument as the client gave it (untrusted: any type).
 * @param fallback The folder when none is given ("INBOX" for most tools); undefined makes the folder required.
 * @param field The argument's name, as the error names it.
 * @return The folder name as given, or the fallback. Throws InputError when it is required and not given, or when it
 *   isn't text or holds a CR, LF or NUL.
 */
export function parseFolder(value: unknown, fallback?: string, field: string = "folder"): string {
	if (value === undefined || value === null || value === "") {
		if (fallback === undefined) throw new InputError(`${field} is required`);
		return fallback;
	}
	if (typeof value !== "string" || /[\r\n\0]/.test(value)) {
		throw new InputError(`${field} must be a folder name without line breaks`);
	}
	return value;
}

/**
 * A listing's limit: any value `Number()` reads as a finite number of at least 1, rounded down and capped at
 * MAX_LIMIT, so a listing never fetches more than that.
 *
 * @param value The argument as the client gave it (untrusted: any type).
 * @return DEFAULT_LIMIT when absent or null; otherwise a whole number from 1 to MAX_LIMIT. Throws InputError when a
 *   JSON value isn't a finite number of at least 1 (a Symbol, which JSON can't carry, throws TypeError).
 */
export function parseLimit(value: unknown): number {
	if (value === undefined || value === null) return DEFAULT_LIMIT;
	const n = Number(value);
	if (!Number.isFinite(n) || n < 1) throw new InputError("limit must be a positive number");
	return Math.min(Math.floor(n), MAX_LIMIT);
}

// max_chars' range (get_email, get_draft), which config.ts checks MAX_BODY_CHARS against and the tool definitions
// (tools/common.ts) state; and the largest offset.

/** The fewest characters max_chars takes. */
export const MIN_CHARS = 100;

/** The most characters max_chars takes. */
export const MAX_CHARS_CEILING = 100000;

/** The largest offset and html_offset: a billion characters. */
export const MAX_OFFSET = 1000000000;

/**
 * A whole number in a range: a safe integer, or a string of digits (surrounding white space ignored).
 *
 * @param value The argument as the client gave it (untrusted: any type).
 * @param field The argument's name, as the error names it.
 * @param min The smallest value allowed.
 * @param max The largest value allowed; Number.MAX_SAFE_INTEGER when not given.
 * @return The number. Throws InputError when it isn't a safe integer from min to max.
 */
export function parseWholeNumber(
	value: unknown,
	field: string,
	min: number,
	max: number = Number.MAX_SAFE_INTEGER,
): number {
	const n = typeof value === "string" && /^\s*\d+\s*$/.test(value) ? Number(value) : value;
	if (!isSafeInteger(n) || n < min || n > max) {
		throw new InputError(`${field} must be a whole number from ${min} to ${max}`);
	}
	return n;
}

/**
 * max_chars, offset and html_offset for get_email/get_draft: validated; max_chars from 100 to 100,000. Each counts as
 * not given when absent or null.
 *
 * @param config The account's config; only `maxBodyChars` (MAX_BODY_CHARS, max_chars' default) is read.
 * @param args The call's arguments (untrusted); `max_chars`, `offset` and `html_offset` are read.
 * @return max_chars (MIN_CHARS to MAX_CHARS_CEILING; config.maxBodyChars when not given), offset and html_offset (0
 *   to MAX_OFFSET; 0 when not given). Throws InputError (parseWholeNumber) for a value out of its range.
 */
export function parseWindow(config: Pick<AccountConfig, "maxBodyChars">, args: ToolArgs): BodyWindow {
	/** Whether the call gives an argument: null counts as not given. */
	const given = (key: string): boolean => args[key] !== undefined && args[key] !== null;
	const maxChars = given("max_chars")
		? parseWholeNumber(args.max_chars, "max_chars", MIN_CHARS, MAX_CHARS_CEILING)
		: config.maxBodyChars;
	const offset = given("offset") ? parseWholeNumber(args.offset, "offset", 0, MAX_OFFSET) : 0;
	const htmlOffset = given("html_offset") ? parseWholeNumber(args.html_offset, "html_offset", 0, MAX_OFFSET) : 0;
	return { maxChars, offset, htmlOffset };
}

/** The first year a date takes. No mail is older, and `Date.UTC` reads the years 0 to 99 as 1900 to 1999. */
const MIN_YEAR = 1900;

/**
 * A calendar date in YYYY-MM-DD form (surrounding white space ignored), as midnight UTC; a day the month doesn't have
 * (2024-02-30) and a year before MIN_YEAR are refused.
 *
 * @param value The argument as the client gave it (untrusted: any type, read as `String()` writes it).
 * @param field The argument's name, as the error names it.
 * @return The date at 00:00 UTC, or undefined when absent, null or "". Throws InputError for anything else.
 */
export function parseDate(value: unknown, field: string): Date | undefined {
	if (value === undefined || value === null || value === "") return undefined;
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value).trim());
	// Number() is the conversion unary + makes (ToNumber), and takes a group the type checker can't prove was captured
	// (all three always are when the pattern matches).
	const d = m && new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
	// `!m` only tells the type checker what `!d` already means (d is null exactly when m is): no result changes.
	if (!m || !d || d.getUTCMonth() !== Number(m[2]) - 1) {
		throw new InputError(`${field} must be a date in YYYY-MM-DD format`);
	}
	if (Number(m[1]) < MIN_YEAR) throw new InputError(`${field} must be a date from ${MIN_YEAR}-01-01 on`);
	return d;
}

/**
 * Header-bound strings: collapse any line break so nothing can start a new header.
 *
 * @param value The text (any value, as `String()` writes it).
 * @return The text with each run of CR and LF as one space; undefined when absent or null.
 */
export function oneLine(value: unknown): string | undefined {
	if (value === undefined || value === null) return undefined;
	return String(value).replace(/[\r\n]+/g, " ");
}

/**
 * A presence probe, despite the name: the argument as given (any type), or undefined when absent or null. Callers
 * check the type themselves (textArg, optionalBool, searchText, the attachments list).
 *
 * @param args The call's arguments (untrusted); only an own property counts.
 * @param key The argument's name.
 * @return The value as given (unchecked), or undefined when it isn't an own property or is null.
 */
export function optionalString<Args extends ToolArgs>(args: Args, key: keyof Args & string): unknown {
	return Object.prototype.hasOwnProperty.call(args, key) && args[key] !== null ? args[key] : undefined;
}

/**
 * A text argument, or undefined when absent. Anything but a string is refused: nodemailer treats an object such as
 * { path: "..." } or { href: "..." } as "read this file or URL", so a non-string must never reach a message.
 *
 * @param args The call's arguments (untrusted).
 * @param key The argument's name, as the error names it.
 * @return The text as given, or undefined when absent or null. Throws InputError for any other type, naming its kind
 *   (an array, an object, a number, ...).
 */
export function textArg<Args extends ToolArgs>(args: Args, key: keyof Args & string): string | undefined {
	const v = optionalString(args, key);
	if (v === undefined || typeof v === "string") return v;
	const kind = Array.isArray(v) ? "an array" : typeof v === "object" ? "an object" : `a ${typeof v}`;
	throw new InputError(`${key} must be text, not ${kind}: give it as plain text (a string)`);
}

/**
 * An optional boolean argument: true, false, or undefined when not given; anything else is an error.
 *
 * @param args The call's arguments (untrusted).
 * @param key The argument's name, as the error names it.
 * @return true or false as given, or undefined when absent or null. Throws InputError for any other value (the
 *   strings "true" and "false" included).
 */
export function optionalBool<Args extends ToolArgs>(args: Args, key: keyof Args & string): boolean | undefined {
	const v = optionalString(args, key);
	if (v !== undefined && typeof v !== "boolean") throw new InputError(`${key} must be true or false`);
	return v;
}

/** The longest text a search criterion takes. */
export const MAX_SEARCH_TEXT = 1000;

/**
 * A search_emails text criterion: one line of text, at most MAX_SEARCH_TEXT characters (Unicode code points, as the
 * schema's maxLength counts them); blank means not given. imapflow sends it as an IMAP string, never spliced into the
 * command.
 *
 * @param args The call's arguments (untrusted).
 * @param key The criterion's name (subject, from, to, body, text), as the error names it.
 * @return The text as given (not trimmed), or undefined when absent, null or only white space. Throws InputError
 *   when it isn't text (textArg), holds a CR, LF or NUL, or has more than MAX_SEARCH_TEXT code points.
 */
export function searchText<Args extends ToolArgs>(args: Args, key: keyof Args & string): string | undefined {
	const v = textArg(args, key);
	if (v === undefined) return undefined;
	if (/[\r\n\0]/.test(v)) throw new InputError(`${key} must be one line of text`);
	// A code point is one or two UTF-16 units, so only a string between the cap and twice it needs counting.
	const chars = v.length <= MAX_SEARCH_TEXT ? v.length : v.length > 2 * MAX_SEARCH_TEXT ? Infinity : [...v].length;
	if (chars > MAX_SEARCH_TEXT) throw new InputError(`${key} must be at most ${MAX_SEARCH_TEXT} characters`);
	return v.trim() ? v : undefined;
}
