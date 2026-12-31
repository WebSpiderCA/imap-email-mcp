/**
 * IMAP Email MCP Server (Enterprise Fork): the compact listing (B24, D33): one tab-separated line per message instead
 * of an object, for list_emails' and search_emails' format: "compact". Every field is untrusted text made into one line
 * and one column.
 *
 * @license MIT
 */

import type { FetchMessageObject, MessageAddressObject } from "imapflow";

import type { ListingFormat } from "../types/index.ts";
import type { BulkKind } from "./automated.ts";
import { codePointCut, hasFlag, LISTED_ADDRESSES, shortAddresses } from "./format.ts";

/** A listed message as a compact line reads it: imapflow's UID, its flags, and its envelope's From list. */
type CompactMessage = Pick<FetchMessageObject, "uid" | "flags" | "envelope">;

/**
 * What a compact line reads of the JSON listing's object for a message (search.ts's summarize): the date as isoDate
 * gives it (ISO, or the Date header's own text), the envelope's subject, and has_attachments, present only when the
 * server gave the body structure.
 */
type CompactSummary = {
	date?: string | undefined;
	subject?: string | undefined;
	has_attachments?: boolean | undefined;
	bulk?: BulkKind | undefined;
};

/**
 * One listed message, as search.ts's present gives it: imapflow's message, its summary, its folder (an all-folder
 * search), its preview (undefined without previews) and whether another listed message shares its Message-ID.
 */
type CompactRow = {
	msg: CompactMessage;
	summary: CompactSummary;
	folder?: string | undefined;
	preview?: string | undefined;
	duplicate?: boolean | undefined;
};

/** compactList's options: `previews` (default true) gives the preview column, `folders` (default false) the folder's. */
type CompactOptions = { previews?: boolean | undefined; folders?: boolean | undefined };

/** A compact line's columns, by name, in the order a line gives them. */
type CompactColumn = "uid" | "folder" | "date" | "from" | "subject" | "flags" | "dup" | "preview";

/** compactList's result, which replaces a listing's `messages`: the columns' names and one line per message. */
type CompactListing = { format: Extract<ListingFormat, "compact">; columns: CompactColumn[]; lines: string[] };

/** The most characters (code points) of a preview a compact line carries. */
export const COMPACT_PREVIEW_CHARS = 80;

/** The flags a compact line shows, each by its letter, in this order. */
const FLAG_LETTERS: readonly (readonly [flag: string, letter: string])[] = [
	["\\Seen", "S"],
	["\\Flagged", "F"],
	["\\Answered", "A"],
	["\\Draft", "D"],
];

/** The letters for bulk mail (B84), after the flags. */
const BULK_LETTERS: Readonly<Record<BulkKind, string>> = { newsletter: "N", automated: "M" };

/**
 * Make a field one line and one column: every control character (tab, CR and LF among them), the Unicode line and
 * paragraph separators and the other spaces (an em space, a no-break space) become a space, and the format characters
 * (bidi controls and isolates, zero-width spaces and joiners, the BOM) are dropped (2.3 audit, ST5); runs of spaces
 * become one and the ends are trimmed. So a subject or a name can never start another line or column, imitate one with
 * wide spaces, or show the columns after it reversed. The value is untrusted text from the message; no pattern has
 * adjacent or nested quantifiers that match the same characters (2.3 audit, RS1), so each runs in linear time.
 *
 * @param value The field: any value, read with `String()`; null and undefined are "".
 * @return The field as one line, trimmed. Throws TypeError when `String()` can't convert the value (an object with no
 *   prototype, say); a value whose own `toString` throws throws its error.
 */
const oneField = (value: unknown): string =>
	String(value ?? "")
		.replace(/\p{Cf}/gu, "")
		.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Zs}]/gu, " ")
		.replace(/ {2,}/g, " ")
		.trim();

/** The most of a Date header that isn't a date a compact line keeps, in code points (2.3 audit, ST6). */
const COMPACT_RAW_DATE_CHARS = 40;

/**
 * Show the listed date (ISO, UTC) as YYYY-MM-DD HH:MM; a Date header that isn't a date stays its own text, as one
 * field, cut at COMPACT_RAW_DATE_CHARS code points with "…". Only the whole form isoDate gives a real date is cut to
 * YYYY-MM-DD HH:MM, so a header that merely starts like one is kept as written.
 *
 * @param iso The summary's date: isoDate's ISO text, the Date header's own text, or undefined when there is none.
 * @return The date as YYYY-MM-DD HH:MM, or the header's text as one field (cut, with "…", past 40 code points); ""
 *   for none. Throws nothing for a string or undefined.
 */
function compactDate(iso: string | undefined): string {
	if (typeof iso === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(iso))
		return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
	const text = oneField(iso);
	const end = codePointCut(text, COMPACT_RAW_DATE_CHARS);
	return end === -1 ? text : `${text.slice(0, end).trimEnd()}…`;
}

/**
 * Show the first From address as the JSON listing writes it (shortAddresses: an untrusted display name is quoted
 * unless it is only atext, so it never reads as another address), and +n when there are n more.
 *
 * @param list The envelope's From list, or undefined when the envelope has none.
 * @return The first address, then " +n" for n more; "" when there is no list or it is empty. Throws TypeError when
 *   the first address's name or address can't be made text (an object with no prototype), which no imapflow envelope
 *   gives.
 */
function firstFrom(list: readonly MessageAddressObject[] | undefined): string {
	if (!list?.length) return "";
	const first = list[0];
	// Defensive: a list with a length has a first address (imapflow's envelope parser builds each one). The
	// JavaScript threw TypeError for a hole there; this gives "" instead.
	if (first === undefined) return "";
	return `${shortAddresses([first], LISTED_ADDRESSES)}${list.length > 1 ? ` +${list.length - 1}` : ""}`;
}

/**
 * Give S, F, A and D for the flags, then @ when the message has attachments (only when the server gave its
 * structure), and N or M for bulk mail.
 *
 * @param msg The message, for its flags (none when imapflow gave none).
 * @param summary Its summary, for has_attachments and bulk.
 * @return The letters, space-separated, in FLAG_LETTERS' order, then @, then N or M; "" for none. Throws nothing.
 */
function flagLetters(msg: CompactMessage, summary: CompactSummary): string {
	const letters = FLAG_LETTERS.filter(([flag]) => hasFlag(msg.flags, flag)).map(([, letter]) => letter);
	if (summary.has_attachments === true) letters.push("@");
	if (summary.bulk) letters.push(BULK_LETTERS[summary.bulk]);
	return letters.join(" ");
}

/**
 * Make a preview one field, cut at COMPACT_PREVIEW_CHARS code points with "…" when cut.
 *
 * @param preview The preview (untrusted text from the message), or undefined without previews.
 * @return The preview as one field, at most COMPACT_PREVIEW_CHARS code points then "…" when cut; "" for none. Throws
 *   nothing for a string or undefined.
 */
function shortPreview(preview: string | undefined): string {
	const text = oneField(preview);
	const end = codePointCut(text, COMPACT_PREVIEW_CHARS);
	return end === -1 ? text : `${text.slice(0, end).trimEnd()}…`;
}

/**
 * Make the compact form of a listing's messages, which replaces `messages` in the result. The columns are uid, folder
 * (with `folders`: an all-folder search), date (UTC), from, subject, flags, dup (only when a listed message has
 * duplicate_message_id: "yes" for those) and preview (unless `previews` is false). Each line is its own string. Every
 * field but the UID and the flags is untrusted text from the message, made one line and one column (oneField), so no
 * message can add a line or a column; the preview and a Date header that isn't a date are cut to their bounds.
 *
 * @param rows The listed messages, newest first, each `{ msg, summary, folder, preview, duplicate }` (summary: the
 *   JSON listing's object for it).
 * @param options `previews` (default true) and `folders` (default false).
 * @return `format` "compact", `columns` (their names) and `lines`, one per row in the order given (none for no rows).
 *   Throws TypeError when `options` is null or a row has no `msg` or `summary`, and as oneField does for a folder,
 *   subject or name `String()` can't convert; search.ts gives none of these.
 */
export function compactList(
	rows: readonly CompactRow[],
	{ previews = true, folders = false }: CompactOptions = {},
): CompactListing {
	const dup = rows.some((r) => r.duplicate);
	const columns: CompactColumn[] = [
		"uid",
		...(folders ? (["folder"] satisfies CompactColumn[]) : []),
		"date",
		"from",
		"subject",
		"flags",
		...(dup ? (["dup"] satisfies CompactColumn[]) : []),
		...(previews ? (["preview"] satisfies CompactColumn[]) : []),
	];
	const lines = rows.map(({ msg, summary, folder, preview, duplicate }) =>
		[
			String(msg.uid),
			...(folders ? [oneField(folder)] : []),
			compactDate(summary.date),
			oneField(firstFrom(msg.envelope?.from)),
			oneField(summary.subject),
			flagLetters(msg, summary),
			...(dup ? [duplicate ? "yes" : ""] : []),
			...(previews ? [shortPreview(preview)] : []),
		].join("\t"),
	);
	return { format: "compact", columns, lines };
}
