/**
 * IMAP Email MCP Server (Enterprise Fork): how addresses, dates and flags are shown in results, a cut that never splits a
 * code point, and a text without its last line breaks.
 *
 * @license MIT
 */

/**
 * One address of a list, as the callers hold it: imapflow's envelope addresses (`MessageAddressObject`, both fields
 * optional) and compose.ts's structured recipients (`{ name, address }`, name "" when the envelope gave none). The
 * name is untrusted text from the message and is only ever shown, never parsed as an address.
 */
type Address = { name?: string | undefined; address?: string | undefined };

/**
 * A display name as an address list writes it: as is when it is only atext and spaces (RFC 5322 phrase), otherwise
 * a quoted-string (quotes and backslashes escaped), so a name such as "Boss <boss@co>, Eve" reads as one name, never as
 * another recipient, also when the list is given back as to or cc (2.1.1, CS3).
 *
 * @param name The display name (untrusted); line breaks become spaces.
 * @return The name as is, or as a quoted-string.
 */
const displayName = (name: string): string => {
	const s = String(name).replace(/[\r\n]+/g, " ");
	return /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~ \u0080-\u{10FFFF}]*$/u.test(s) ? s : `"${s.replace(/["\\]/g, "\\$&")}"`;
};

/**
 * One entry of an address list: `Name <address>`, the bare address when it has no name, or the bare name when it has no
 * address (a group: imapflow gives its name as an entry with an empty address). A bare name with an `@` is written as an
 * empty group (`"name@example.com":;`): alone, even quoted, nodemailer would read it as an address when the list is
 * given back as to or cc.
 *
 * @param entry The entry (its name is untrusted text, written by displayName so it reads as one name).
 * @return The entry as text; "" when it has neither a name nor an address.
 */
function formatAddress({ name, address }: Address): string {
	if (!name) return address ?? "";
	if (address) return `${displayName(name)} <${address}>`;
	return name.includes("@") ? `${displayName(name)}:;` : displayName(name);
}

/**
 * An address list as one line: each entry as formatAddress writes it, joined with ", ".
 *
 * @param list The addresses, as imapflow's envelope or compose.ts gives them.
 * @return The list as text, or `undefined` when there is no list or it is empty.
 */
export function formatAddresses(list: readonly Address[] | null | undefined): string | undefined {
	if (!list || !list.length) return undefined;
	return list.map(formatAddress).join(", ");
}

/**
 * ISO date, or the raw header text when it isn't a parsable date (imapflow keeps those as strings).
 *
 * @param value A header date: a Date (imapflow's envelope, mailparser), header text, or nothing.
 * @return The date as `toISOString()` writes it; the text as given when it doesn't parse; `undefined` when there is
 *   no value, it is "", or it is a Date that isn't valid.
 */
export function isoDate(value: Date | string | null | undefined): string | undefined {
	if (value === undefined || value === null || value === "") return undefined;
	const d = value instanceof Date ? value : new Date(String(value));
	if (!Number.isNaN(d.getTime())) return d.toISOString();
	return typeof value === "string" ? value : undefined;
}

/**
 * Recipients for display: a string as given, or structured addresses formatted.
 *
 * @param value The recipients as a draft holds them: the text given, or structured addresses (a reply's). A mutable
 *   array type, since `Array.isArray` doesn't narrow a `readonly` one out of the union.
 * @return The text as given, or the addresses as formatAddresses writes them; `undefined` when none are set.
 */
export function displayAddresses(value: string | Address[] | undefined): string | undefined {
	return Array.isArray(value) ? formatAddresses(value) : value;
}

/**
 * Whether a flag list (imapflow's Set, or an array) has `flag`; IMAP flags are case-insensitive.
 *
 * @param flags The flags, or nothing (no flags).
 * @param flag The flag to look for, e.g. `\Seen`.
 * @return `true` when the list has the flag in any case, `false` otherwise.
 */
export const hasFlag = (flags: Iterable<string> | null | undefined, flag: string): boolean =>
	[...(flags || [])].some((f) => String(f).toLowerCase() === flag.toLowerCase());

/**
 * A Date header value as nodemailer writes one.
 *
 * @param date The date to write.
 * @return `toUTCString()` with "GMT" written as "+0000".
 */
export const dateValue = (date: Date): string => date.toUTCString().replace(/GMT/, "+0000");

/**
 * Where the first `max` code points of `text` end (a surrogate pair is one, never split), or -1 if it has no more.
 * The loop is bounded by `max` and by the text's length.
 *
 * @param text The text to cut.
 * @param max How many code points to keep.
 * @return The UTF-16 index (0-based) at which to cut, or -1 when the text has `max` code points or fewer.
 */
export function codePointCut(text: string, max: number): number {
	let i = 0;
	// `i < text.length`, so codePointAt never gives undefined here; `?? 0` only satisfies the type checker.
	for (let n = 0; n < max && i < text.length; n++) i += (text.codePointAt(i) ?? 0) > 0xffff ? 2 : 1;
	return i < text.length ? i : -1;
}

/**
 * A text without the line breaks (LF or CRLF) at its end. A loop from the end, not a pattern with `$`, whose time isn't in
 * proportion to every text's length.
 *
 * @param text The text to cut at its end.
 * @return The text up to its last line that isn't empty.
 */
export function withoutFinalBreaks(text: string): string {
	let end = text.length;
	while (text[end - 1] === "\n") end -= text[end - 2] === "\r" ? 2 : 1;
	return text.slice(0, end);
}

/** The most characters (code points) of a subject a listing shows, and of one a message read whole does. */
export const MAX_LISTED_SUBJECT = 500;
export const MAX_READ_SUBJECT = 2000;

/** The most characters (code points) of a Date header that isn't a date. */
export const MAX_RAW_DATE = 100;

/** How much of an address list is shown: at most `count` addresses, and `chars` characters after the first. */
type AddressLimits = { count: number; chars: number };

/** A listing's From and To, which only tell the message apart from others. */
export const LISTED_ADDRESSES: AddressLimits = { count: 20, chars: 1000 };

/** The addresses of a message read whole. */
export const READ_ADDRESSES: AddressLimits = { count: 100, chars: 10_000 };

/** The most characters (code points) of one address's name, and of the address (RFC 5321 allows 254). */
const MAX_NAME = 200;
const MAX_ADDRESS = 320;

/** The most characters (code points) of an attachment's filename, and how many of them are its end. */
const MAX_FILENAME = 255;
const FILENAME_END = 55;

/**
 * A header's text cut to a length, so that one message can't make a result too long for the assistant to take.
 *
 * @param text The text (untrusted), or undefined.
 * @param max The most code points kept.
 * @return The text, with "…" after the cut when it was longer; undefined for undefined.
 */
export function shortText(text: string | undefined, max: number): string | undefined {
	if (text === undefined) return undefined;
	const end = codePointCut(text, max);
	return end === -1 ? text : `${text.slice(0, end)}…`;
}

/**
 * A sender's filename cut in the middle when it is very long: its end says what kind of file it is.
 *
 * @param filename The filename (untrusted), or undefined.
 * @return The filename, at most MAX_FILENAME code points and "…"; undefined for undefined.
 */
export function shortFilename(filename: string | undefined): string | undefined {
	if (filename === undefined || codePointCut(filename, MAX_FILENAME) === -1) return filename;
	const chars = [...filename];
	return `${chars.slice(0, MAX_FILENAME - FILENAME_END).join("")}…${chars.slice(-FILENAME_END).join("")}`;
}

/** The most files or addresses that one list in a result has. */
const MAX_IN_RESULT = 100;

/** Whom the SMTP server took and refused, as a result lists them; how many more there are, when there are more. */
type SentTo = { accepted: string[]; accepted_not_listed?: number; rejected: string[]; rejected_not_listed?: number };

/** A list of files in a result, by its field's name, and how many more there are, when there are more. */
export type ShownFiles<Field extends string, Entry> = { [Name in Field]?: Entry[] } & {
	[Name in `${Field}_not_listed`]?: number;
};

/**
 * A result's list of files whose names a sender chose, with a limit, as get_email's attachments have.
 *
 * @param field The list's name in the result.
 * @param files The files; a `filename` is shortened when it is very long.
 * @return The field, and `<field>_not_listed` when there are more files than MAX_IN_RESULT.
 */
export function shownFiles<Field extends string, Entry extends { filename: string | undefined }>(
	field: Field,
	files: readonly Entry[],
): ShownFiles<Field, Entry> {
	const list = files.slice(0, MAX_IN_RESULT).map((file) => ({ ...file, filename: shortFilename(file.filename) }));
	// Object literals with computed names are typed by their string index: these are the two names of ShownFiles.
	return {
		[field]: list,
		...(files.length > list.length ? { [`${field}_not_listed`]: files.length - list.length } : {}),
	} as ShownFiles<Field, Entry>;
}

/**
 * Whom the SMTP server took and refused, for a result: an email can have thousands of recipients.
 *
 * @param info What sendMessage gave.
 * @return `accepted` and `rejected`, at most MAX_IN_RESULT of each, and `accepted_not_listed` or `rejected_not_listed`
 *   with how many more there are.
 */
export function sentTo({ accepted, rejected }: { accepted: string[]; rejected: string[] }): SentTo {
	/** How many of a list aren't shown. */
	const left = (list: string[]): number => Math.max(0, list.length - MAX_IN_RESULT);
	return {
		accepted: accepted.slice(0, MAX_IN_RESULT),
		...(left(accepted) ? { accepted_not_listed: left(accepted) } : {}),
		rejected: rejected.slice(0, MAX_IN_RESULT),
		...(left(rejected) ? { rejected_not_listed: left(rejected) } : {}),
	};
}

/**
 * An address list as formatAddresses writes it, with a limit; how many addresses were left out is always said.
 *
 * @param list The addresses, as imapflow's envelope or mailparser gives them.
 * @param limits How much is shown.
 * @return The list as text, " +<n>" at its end when n more aren't shown (the first always is), and a very long name or
 *   address cut with "…"; undefined when there is no list or it is empty.
 */
export function shortAddresses(
	list: readonly Address[] | null | undefined,
	{ count, chars }: AddressLimits,
): string | undefined {
	if (!list || !list.length) return undefined;
	const shown: string[] = [];
	let length = 0;
	for (const { name, address } of list.slice(0, count)) {
		const text = formatAddress({ name: shortText(name, MAX_NAME), address: shortText(address, MAX_ADDRESS) });
		length += text.length;
		if (shown.length && length > chars) break;
		shown.push(text);
	}
	return shown.join(", ") + (shown.length < list.length ? ` +${list.length - shown.length}` : "");
}

/** The domain that a mail server makes up for a name without an address: Dovecot's and UW IMAP's. */
const MADE_UP_DOMAIN = /@(?:missing_domain|\.missing-host-name\.|\.syntax-error\.)$/i;

/**
 * Whether an envelope's address was made up by the mail server, for a header that has only a name.
 *
 * @param address The address, as the envelope has it.
 * @return True for one that nobody wrote and no email can reach.
 */
export const isMadeUp = (address: string): boolean => MADE_UP_DOMAIN.test(address);
