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
