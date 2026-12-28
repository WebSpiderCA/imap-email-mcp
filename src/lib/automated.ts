/**
 * IMAP Email MCP Server (Enterprise Fork): what counts as automated mail (hide_automated), in one place: as the
 * criteria a mail server searches by, and as a check of fetched headers for Gmail, which can't search by them.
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

/** The header fields isAutomated reads, as imapflow's `headers` takes them (BODY.PEEK: nothing is marked read). */
export const AUTOMATED_FIELDS: string[] = [...MARKING_HEADERS, "precedence"];

/**
 * Whether a fetched message is automated mail, by the rules of AUTOMATED_SEARCH. The headers are the sender's text:
 * only compared, never interpreted.
 *
 * @param msg The message, fetched with AUTOMATED_FIELDS.
 * @return True when it has one of the headers that mark it; false otherwise, and for a message the server gave no
 *   headers of, since mail that can't be judged is shown, never hidden.
 */
export function isAutomated(msg: Pick<FetchMessageObject, "headers">): boolean {
	// A long header goes on in lines that start with a space or a tab (RFC 5322 2.2.3).
	const lines = (msg.headers?.toString("latin1") ?? "").replace(/\r?\n(?=[ \t])/g, "").split(/\r?\n/);
	return lines.some((line) => {
		const colon = line.indexOf(":");
		if (colon < 0) return false;
		const name = line.slice(0, colon).trim().toLowerCase();
		if (name !== "precedence") return MARKING_HEADERS.some((marking) => marking === name);
		const value = line.slice(colon + 1).toLowerCase();
		return BULK_PRECEDENCE.some((bulk) => value.includes(bulk));
	});
}
