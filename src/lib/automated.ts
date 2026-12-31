/**
 * IMAP Email MCP Server (Enterprise Fork): what counts as automated mail, in one place: for hide_automated as the
 * criteria a mail server searches by, and as a check of fetched headers for Gmail, which can't search by them; and for the
 * mark that a message carries in a result (B84).
 *
 * @license MIT
 */

import type { FetchMessageObject, SearchObject } from "imapflow";

/** The headers whose presence is enough, whatever they say: so a rare Auto-Submitted: no counts too. */
const MARKING_HEADERS = ["auto-submitted", "list-unsubscribe", "list-id"] as const;

/** What a Precedence header must contain to count, as a server's SEARCH HEADER matches it: a substring, in any case. */
const BULK_PRECEDENCE = ["bulk", "list", "junk"] as const;

/**
 * hide_automated's criteria (B24, D33): a message that meets any of them is mail a machine sent. HEADER <name> "" asks
 * only that the header is there.
 */
export const AUTOMATED_SEARCH: SearchObject[] = [
	...MARKING_HEADERS.map((name) => ({ header: { [name]: "" } })),
	...BULK_PRECEDENCE.map((value) => ({ header: { precedence: value } })),
];

/** The header fields isAutomated and bulkKind read, as imapflow's `headers` takes them (BODY.PEEK: nothing is marked read). */
export const AUTOMATED_FIELDS: string[] = [...MARKING_HEADERS, "precedence"];

/** What a listing says of mail that isn't written to its reader alone (B84). */
export type BulkKind = "newsletter" | "automated";

/** One header of a message: its name in lower case, and its value with folded lines as one. */
type HeaderField = { name: string; value: string };

/**
 * Split a fetched header block into its headers.
 *
 * @param msg The message, fetched with some of its headers.
 * @return Each header, in the message's order; [] when the server gave none. The values are the sender's text.
 */
export function headerFields(msg: Pick<FetchMessageObject, "headers">): HeaderField[] {
	// A long header goes on in lines that start with a space or a tab (RFC 5322 2.2.3).
	const lines = (msg.headers?.toString() ?? "").replace(/\r?\n(?=[ \t])/g, "").split(/\r?\n/);
	return lines.flatMap((line) => {
		const colon = line.indexOf(":");
		return colon < 0 ? [] : [{ name: line.slice(0, colon).trim().toLowerCase(), value: line.slice(colon + 1).trim() }];
	});
}

/**
 * Whether a fetched message is automated mail, by the rules of AUTOMATED_SEARCH. The headers are the sender's text:
 * only compared, never interpreted.
 *
 * @param msg The message, fetched with AUTOMATED_FIELDS.
 * @return True when it has one of the headers that mark it; false otherwise, and for a message the server gave no
 *   headers of, since mail that can't be judged is shown, never hidden.
 */
export const isAutomated = (msg: Pick<FetchMessageObject, "headers">): boolean =>
	headerFields(msg).some(({ name, value }) =>
		name === "precedence"
			? BULK_PRECEDENCE.some((bulk) => value.toLowerCase().includes(bulk))
			: MARKING_HEADERS.some((marking) => marking === name),
	);

/**
 * What kind of bulk mail a message is, by the headers that isAutomated reads. It differs from isAutomated in one case: an
 * Auto-Submitted: no, which says that a person wrote the message, marks nothing. A server's search can't tell it apart.
 *
 * @param fields The message's headers: those of AUTOMATED_FIELDS count.
 * @return "newsletter" for mail to a list of people, "automated" for other mail that a machine sent; undefined for the rest.
 */
export function bulkKind(fields: readonly HeaderField[]): BulkKind | undefined {
	/**
	 * Look for a header by its value.
	 *
	 * @param name The header, in lower case.
	 * @param test What its value must match.
	 * @return True when the message has such a header.
	 */
	const has = (name: string, test: RegExp): boolean => fields.some((f) => f.name === name && test.test(f.value));
	if (has("list-unsubscribe", /^/) || has("list-id", /^/) || has("precedence", /list/i)) return "newsletter";
	// RFC 3834 5: "no", with comments before it, and parameters or a comment after it.
	return has("auto-submitted", /^(?!(?:\([^()]*\)\s*)*no\s*(?:[;(]|$))/i) || has("precedence", /bulk|junk/i)
		? "automated"
		: undefined;
}
