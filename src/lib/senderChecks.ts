/**
 * IMAP Email MCP Server (Enterprise Fork): what the receiving mail server found out about an email's sender (B76): its SPF,
 * DKIM and DMARC results and its spam filter's score, and whether answers and unsubscribing go to another domain.
 *
 * All of it is in the email's headers, and a sender can write the same headers. So one counts only where the receiving
 * server must have written it: above the first Received header, which that server puts over all that came with the email;
 * or where the user has said so (AUTHSERV_ID, SPAM_HEADERS); or on Gmail, which always writes its own.
 *
 * @license MIT
 */

import type { ImapFlow } from "imapflow";
import { type ParsedMail, simpleParser } from "mailparser";
import { domainToASCII } from "node:url";

import type { AccountConfig } from "../types/index.ts";
import { hasCap } from "./imapClient.ts";
import { everyHeader, headerValues } from "./message.ts";
import { fetchByUid } from "./messageParts.ts";
import { isRefusal } from "./refusals.ts";

/** One header line as mailparser gives it: its name in lower case, and the line as sent. */
type HeaderLines = Pick<ParsedMail, "headerLines">;

/** The checks whose results are given. */
const METHODS = ["spf", "dkim", "dmarc"] as const;

/** The results that a check can have (RFC 8601, and the two that some servers add); any other word isn't given. */
const RESULTS = new Set("none pass fail softfail neutral policy temperror permerror hardfail bestguesspass".split(" "));

/** What the receiving server found: its name where it gives one, and each check's result; a check it doesn't name is missing. */
type CheckResults = { server?: string } & { [M in (typeof METHODS)[number]]?: string };

/** What the server's spam filter said: spam or not, its score, and from which score on it is spam; Microsoft's level (SCL). */
type SpamReport = { is_spam?: boolean; score?: number; threshold?: number; scl?: number };

/** What get_email and get_thread say about a message's sender. */
export type SenderChecks = {
	authentication: CheckResults | string;
	reply_to_domain_differs?: true;
	unsubscribe_domain_differs?: true;
	spam?: SpamReport;
};

/** What is read of the account's config. */
export type SenderCheckConfig = Pick<AccountConfig, "authservId" | "spamHeaders">;

/** Whose headers count on this account: AUTHSERV_ID, or Gmail's own name; and whether X-Spam headers do anywhere. */
type Trust = { server: string | undefined; hasSpamHeaders: boolean };

/** The name in Gmail's own Authentication-Results. */
const GMAIL_SERVER = "mx.google.com";

/** The most characters of a header that are read: an ordinary one has a few hundred. A longer one isn't read at all. */
const MAX_HEADER = 8192;

/** The longest server name shown, the most a host name has. */
const MAX_SERVER = 253;

/** `authentication` when no header says anything. */
export const NOT_REPORTED = "not reported by the server";

/** `authentication` when only headers are there that the sender could have written. */
export const NOT_KNOWN =
	"not known: the email has results, but nothing shows that your mail server wrote them and not the sender (AUTHSERV_ID can name your mail server)";

/** `authentication` when the server didn't give the message's headers. */
export const NOT_GIVEN = "not known: the mail server didn't give the email's headers";

/** `authentication` when the server's own header can't be read. */
export const NOT_READABLE = "not known: the mail server's results can't be read";

/**
 * Split a header at its semicolons, without its comments. What is in quotes stays together and is left out of the text:
 * a sender chooses the address in it, and could write a result there.
 *
 * @param value The header's value, untrusted.
 * @return The parts, trimmed; null when a quote or a comment isn't closed, or the header is too long.
 */
function headerParts(value: string): string[] | null {
	if (value.length > MAX_HEADER) return null;
	const parts = [""];
	let depth = 0;
	let isQuoted = false;
	for (let i = 0; i < value.length; i++) {
		const char = value.charAt(i);
		if (char === "\\" && (isQuoted || depth > 0)) i++;
		else if (isQuoted) isQuoted = char !== '"';
		else if (char === "(") depth++;
		else if (depth > 0) depth -= char === ")" ? 1 : 0;
		else if (char === '"') isQuoted = true;
		else if (char === ";") parts.push("");
		else parts[parts.length - 1] += char;
	}
	return depth > 0 || isQuoted ? null : parts.map((part) => part.trim());
}

/**
 * Read an Authentication-Results header (RFC 8601).
 *
 * @param value The header's value, untrusted.
 * @return The server's name in lower case ("" when it gives none) and each check's results in order; null when the header
 *   can't be read.
 */
function readResults(value: string): { server: string; found: [string, string][] } | null {
	const parts = headerParts(value);
	if (!parts) return null;
	const found: [string, string][] = [];
	for (const part of parts) {
		const [, method = "", result = ""] = /^([a-z]+)(?:\s*\/\s*\d+)?\s*=\s*([a-z]+)(?=\s|$)/i.exec(part) ?? [];
		if (RESULTS.has(result.toLowerCase())) found.push([method.toLowerCase(), result.toLowerCase()]);
	}
	// Microsoft 365 begins with the first result, without its name.
	const [first = ""] = parts;
	const server = first.includes("=") ? "" : (first.split(/\s/)[0] ?? "").toLowerCase();
	return { server: server.length > MAX_SERVER ? "" : server, found };
}

/**
 * One check's result, of all that the server gives for it.
 *
 * @param method The check.
 * @param results Its results, in order.
 * @return For DKIM, which has one for each signature, pass when any is; for the others the result, or undefined when two
 *   differ: a server gives one, so something else has got into the header.
 */
function oneResult(method: string, results: readonly string[]): string | undefined {
	if (method === "dkim" && results.includes("pass")) return "pass";
	return method === "dkim" || new Set(results).size === 1 ? results[0] : undefined;
}

/** How many header lines are above the first Received: those that only the receiving server can have written. */
function ownLines({ headerLines }: HeaderLines): number {
	const first = headerLines.findIndex(({ key }) => key === "received");
	return Math.max(first, 0);
}

/**
 * The receiving server's own SPF, DKIM and DMARC results.
 *
 * @param mail The message's headers.
 * @param trust Whose headers count.
 * @return The results; NOT_REPORTED, NOT_KNOWN or NOT_READABLE when there are none to give.
 */
function authentication(mail: HeaderLines, { server }: Trust): SenderChecks["authentication"] {
	const key = "authentication-results";
	const all = headerValues(mail, key);
	if (!all.length) return NOT_REPORTED;
	const above = headerValues({ headerLines: mail.headerLines.slice(0, ownLines(mail)) }, key);
	/** Whether a header has the name of the server whose results count. */
	const isNamed = (value: string): boolean => readResults(value)?.server === server;
	// Below the first Received only the topmost of that name: a sender's own is further down.
	const named =
		server === undefined ? [] : [...above, ...all.slice(above.length, all.findIndex(isNamed) + 1)].filter(isNamed);
	// With AUTHSERV_ID, nobody else's count. A server can write one header for each check.
	const own = server === undefined ? above : named;
	if (!own.length) return NOT_KNOWN;
	const read = own.map(readResults);
	const results: CheckResults = {};
	const name = read[0]?.server;
	if (name) results.server = name;
	let count = 0;
	for (const method of METHODS) {
		const values = read.flatMap((r) => (r?.found ?? []).filter(([m]) => m === method).map(([, result]) => result));
		const result = oneResult(method, values);
		if (result === undefined) continue;
		results[method] = result;
		count++;
	}
	return count && !read.includes(null) ? results : NOT_READABLE;
}

/** A number as a mail server's filter writes it. */
const NUMBER = /^[+-]?\d{1,6}(?:\.\d{1,6})?(?=\s|$)/;

/**
 * A number at a text's start.
 *
 * @param text The text; undefined for none.
 * @return The number; undefined when the text doesn't start with one.
 */
function numberIn(text: string | undefined): number | undefined {
	const [found] = NUMBER.exec(text ?? "") ?? [];
	return found === undefined ? undefined : Number(found);
}

/**
 * What the server's spam filter said, as it wrote it: SpamAssassin's headers, which other filters write too, and Microsoft's.
 *
 * @param mail The message's headers.
 * @param trust Whose headers count.
 * @return The report; undefined when there is none that counts. A header that is there twice with two values isn't given.
 */
function spamReport(mail: HeaderLines, { hasSpamHeaders }: Trust): SpamReport | undefined {
	const lines = hasSpamHeaders ? mail.headerLines : mail.headerLines.slice(0, ownLines(mail));
	/** A header's one value. */
	const only = (key: string): string | undefined => {
		const values = new Set(headerValues({ headerLines: lines }, key));
		const [value] = values;
		return values.size === 1 && value !== undefined && value.length <= MAX_HEADER ? value : undefined;
	};
	const status = only("x-spam-status");
	const verdict = /^(yes|no)\b/i.exec(status ?? only("x-spam-flag") ?? "")?.[1]?.toLowerCase();
	/** A number that X-Spam-Status names. */
	const inStatus = (name: string): number | undefined =>
		numberIn(new RegExp(`[\\s,]${name}=(\\S+)`, "i").exec(status ?? "")?.[1]?.replace(/,$/, ""));
	const report: SpamReport = {};
	if (verdict) report.is_spam = verdict === "yes";
	// cPanel writes X-Spam-Score ten times as high as the score, so it counts only without an X-Spam-Status.
	const score = status === undefined ? numberIn(only("x-spam-score")) : inStatus("score");
	if (score !== undefined) report.score = score;
	const threshold = inStatus("required");
	if (threshold !== undefined) report.threshold = threshold;
	const scl = numberIn(only("x-ms-exchange-organization-scl"));
	if (scl !== undefined) report.scl = scl;
	return Object.keys(report).length ? report : undefined;
}

/**
 * The domain of an email address or a web address.
 *
 * @param address The address: `ann@example.com`, `mailto:` before one, or a web address.
 * @return The domain in lower case, as DNS has it; undefined without one.
 */
function domainOf(address: string): string | undefined {
	const [, domain = ""] = /^(?:https?:\/\/(?:[^/?#@]*@)?|(?:mailto:)?[^@\s]*@)([^\s/?#:@]+)/i.exec(address) ?? [];
	return domainToASCII(domain).replace(/\.$/, "").toLowerCase() || undefined;
}

/** Whether two domains belong together: they are the same, or one is below the other (`news.example.com`). */
const isRelated = (a: string, b: string): boolean => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

/**
 * Whether addresses lead away from the sender's domain.
 *
 * @param senders The From addresses.
 * @param targets Where answers or unsubscribing go.
 * @return True when one of the targets has a domain that isn't related to a sender's; false also when either has none.
 */
function leadsAway(senders: readonly string[], targets: readonly string[]): boolean {
	const own = senders.map(domainOf).filter((domain): domain is string => domain !== undefined);
	return (
		own.length > 0 && targets.map(domainOf).some((to) => to !== undefined && !own.some((from) => isRelated(from, to)))
	);
}

/** The most addresses of a List-Unsubscribe header that are looked at; an ordinary one has two. */
const MAX_UNSUBSCRIBE = 10;

/** The addresses in a List-Unsubscribe header, each of which is between < and >. */
const unsubscribeAddresses = (mail: HeaderLines): string[] =>
	headerValues(mail, "list-unsubscribe")
		.flatMap((value) => [...value.slice(0, MAX_HEADER).matchAll(/<\s*([^<>\s]+)\s*>/g)])
		.slice(0, MAX_UNSUBSCRIBE)
		.map(([, address = ""]) => address);

/** The email addresses in a message's From or Reply-To headers. */
const addressesOf = async (mail: HeaderLines, key: "from" | "reply-to"): Promise<string[]> =>
	(await everyHeader(mail, key))
		.flatMap(({ value }) => value)
		.flatMap((entry) => entry.group ?? [entry])
		.flatMap(({ address }) => address ?? []);

/**
 * What the receiving mail server found out about a message's sender, and whether answers and unsubscribing go elsewhere.
 * It reads the headers only: nothing is computed, looked up in DNS or acted on.
 *
 * @param client The connected client, which tells Gmail.
 * @param config The account's AUTHSERV_ID and SPAM_HEADERS.
 * @param mail The message's headers, as mailparser gives them: the sender's text but for those that count.
 * @return A promise of the fields: `authentication` always, the others only when they have something to say. Rejects with
 *   mailparser's error, which no header it has read before gives.
 */
export async function senderChecks(
	client: ImapFlow,
	config: SenderCheckConfig,
	mail: HeaderLines,
): Promise<SenderChecks> {
	const trust: Trust = {
		server: config.authservId ?? (hasCap(client, "X-GM-EXT-1") ? GMAIL_SERVER : undefined),
		hasSpamHeaders: config.spamHeaders,
	};
	const senders = await addressesOf(mail, "from");
	const spam = spamReport(mail, trust);
	return {
		authentication: authentication(mail, trust),
		...(leadsAway(senders, await addressesOf(mail, "reply-to")) ? { reply_to_domain_differs: true } : {}),
		...(leadsAway(senders, unsubscribeAddresses(mail)) ? { unsubscribe_domain_differs: true } : {}),
		...(spam ? { spam } : {}),
	};
}

/** What ends a message's headers. */
const END_OF_HEADERS = Buffer.from("\r\n\r\n");

/** The most bytes of a message's headers that readSenderChecks reads. Those that count for `authentication` come first. */
const MAX_HEADERS_BYTES = 256 * 1024;

/** How many messages' headers readSenderChecks fetches at once. */
const HEADERS_BATCH = 20;

/**
 * senderChecks for messages of the open folder, of which only the headers are read, with BODY.PEEK: nothing is marked read.
 *
 * @param client The connected client, with the messages' folder open.
 * @param config The account's AUTHSERV_ID and SPAM_HEADERS.
 * @param uids The messages' UIDs.
 * @return A promise of each message's fields by its UID, one for every UID: NOT_GIVEN when the
 *   server refuses. Rejects with imapflow's error when it asks to wait or the connection is lost.
 */
export async function readSenderChecks(
	client: ImapFlow,
	config: SenderCheckConfig,
	uids: readonly number[],
): Promise<Map<number, SenderChecks>> {
	const checks = new Map<number, SenderChecks>(uids.map((uid) => [uid, { authentication: NOT_GIVEN }]));
	const query = { bodyParts: [{ key: "HEADER", start: 0, maxLength: MAX_HEADERS_BYTES }] };
	for (let i = 0; i < uids.length; i += HEADERS_BATCH) {
		const rows = await fetchByUid(client, uids.slice(i, i + HEADERS_BATCH), query).catch((err: unknown) => {
			// The conversation can be read without them.
			if (!isRefusal(err)) throw err;
			return [];
		});
		// imapflow gives a message's own headers as `headers`, however they were asked for.
		for (const { uid, headers } of rows) {
			if (!headers?.length) continue;
			// The blank line ends the headers also where they were cut.
			const mail = await simpleParser(Buffer.concat([headers, END_OF_HEADERS]));
			checks.set(uid, await senderChecks(client, config, mail));
		}
	}
	return checks;
}
