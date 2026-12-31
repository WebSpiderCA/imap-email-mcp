/**
 * IMAP Email MCP Server (Enterprise Fork): what the receiving mail server found out about an email's sender (B76): its SPF,
 * DKIM and DMARC results and its spam filter's score, and whether answers and unsubscribing go to another domain.
 *
 * All of it is in the email's headers, and a sender can write the same headers. So one counts only where the receiving
 * server must have written it: above the first Received header, which that server puts over all that came with the email;
 * on Gmail above the second, since it writes two; or where the user has said so (AUTHSERV_ID, SPAM_HEADERS).
 *
 * @license MIT
 */

import type { ImapFlow } from "imapflow";
import { type ParsedMail, simpleParser } from "mailparser";
import { domainToASCII } from "node:url";

import type { AccountConfig } from "../types/index.ts";
import { AUTOMATED_FIELDS, bulkKind, type BulkKind } from "./automated.ts";
import { hasCap } from "./imapClient.ts";
import { everyHeader, headerValues } from "./message.ts";
import { fetchByUid } from "./messageParts.ts";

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

/** Whose headers count on this account: Gmail's, or those with AUTHSERV_ID's name; and whether X-Spam headers do anywhere. */
type Trust = { server: string | undefined; isGmail: boolean; hasSpamHeaders: boolean };

/** The name in Gmail's own results. */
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

/** What there is to say of a message whose headers couldn't be read. */
export const NO_HEADERS: SenderChecks = { authentication: NOT_GIVEN };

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
 * @param isSure Whether nobody but the server can have written them.
 * @return The result, or undefined when two differ: a server gives one, so something else has got into the header. DKIM has
 *   one for each signature, so there it is pass when any is, but only when the results are sure.
 */
function oneResult(method: string, results: readonly string[], isSure: boolean): string | undefined {
	if (method === "dkim" && isSure && results.includes("pass")) return "pass";
	return (method === "dkim" && isSure) || new Set(results).size === 1 ? results[0] : undefined;
}

/**
 * The header lines above the first Received, or the second, which the receiving server wrote.
 *
 * @param mail The message's headers.
 * @param received How many Received headers the server writes over an email: 1, or 2 on Gmail.
 * @return The lines, without those of a message that has fewer Received headers (one that was never received).
 */
function ownLines({ headerLines }: HeaderLines, received: number): HeaderLines {
	const places = headerLines.flatMap(({ key }, i) => (key === "received" ? [i] : []));
	return { headerLines: headerLines.slice(0, places[received - 1] ?? 0) };
}

/** An Authentication-Results header as readResults gives it. */
type ReadResults = ReturnType<typeof readResults>;

/**
 * The headers with the receiving server's own results.
 *
 * @param mail The message's headers.
 * @param trust Whose headers count.
 * @return The headers, null for one that can't be read, and whether nobody else can have written in them. None when
 *   nothing shows that they are the server's.
 */
function ownResults(mail: HeaderLines, { server, isGmail }: Trust): { read: ReadResults[]; isSure: boolean } {
	if (isGmail) {
		// Gmail's Authentication-Results is the last line above the sender's own, whose first line could go on with it. The
		// same results are in its ARC-Authentication-Results, higher up, after the number of the ARC set.
		const [arc] = headerValues(ownLines(mail, 2), "arc-authentication-results");
		const found = arc === undefined ? [] : [readResults(arc.replace(/^i\s*=\s*\d+\s*;/i, ""))];
		return { read: found.filter((r) => r === null || r.server === GMAIL_SERVER), isSure: true };
	}
	const key = "authentication-results";
	// With AUTHSERV_ID, nobody else's count. A server can write one header for each check.
	const above = headerValues(ownLines(mail, 1), key).map(readResults);
	const own = above.filter((r) => server === undefined || r === null || r.server === server);
	if (own.length || server === undefined) return { read: own, isSure: true };
	// Further down only the topmost of that name: a sender's own is below it. One that can't be read may be the server's, so
	// no other is looked for below it.
	const first = headerValues(mail, key)
		.map(readResults)
		.find((r) => r === null || r.server === server);
	return { read: first === undefined ? [] : [first], isSure: false };
}

/**
 * The receiving server's own SPF, DKIM and DMARC results.
 *
 * @param mail The message's headers.
 * @param trust Whose headers count.
 * @return The results; NOT_REPORTED, NOT_KNOWN or NOT_READABLE when there are none to give.
 */
function authentication(mail: HeaderLines, trust: Trust): SenderChecks["authentication"] {
	const { read, isSure } = ownResults(mail, trust);
	if (!read.length)
		return mail.headerLines.some(({ key }) => key === "authentication-results") ? NOT_KNOWN : NOT_REPORTED;
	const results: CheckResults = {};
	const name = read[0]?.server;
	if (name) results.server = name;
	let count = 0;
	for (const method of METHODS) {
		const values = read.flatMap((r) => (r?.found ?? []).filter(([m]) => m === method).map(([, result]) => result));
		const result = oneResult(method, values, isSure);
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
	const lines = hasSpamHeaders ? mail : ownLines(mail, 1);
	/** A header's one value. */
	const only = (key: string): string | undefined => {
		const values = new Set(headerValues(lines, key));
		const [value] = values;
		return values.size === 1 && value !== undefined && value.length <= MAX_HEADER ? value : undefined;
	};
	const status = only("x-spam-status");
	/** Whether a header says yes or no. */
	const verdictOf = (text: string | undefined): string | undefined =>
		/^(yes|no)\b/i.exec(text ?? "")?.[1]?.toLowerCase();
	const [verdict, ...others] = new Set(
		[verdictOf(status), verdictOf(only("x-spam-flag"))].filter((v) => v !== undefined),
	);
	// With two that differ, one isn't the filter's, and nothing tells which: then its other headers don't count either.
	const isMixed =
		others.length > 0 || (status === undefined && lines.headerLines.some(({ key }) => key === "x-spam-status"));
	/** A number that X-Spam-Status names. */
	const inStatus = (name: string): number | undefined =>
		numberIn(new RegExp(`[\\s,]${name}=(\\S+)`, "i").exec(status ?? "")?.[1]?.replace(/,$/, ""));
	const report: SpamReport = {};
	if (verdict && !isMixed) report.is_spam = verdict === "yes";
	// cPanel writes X-Spam-Score ten times as high as the score, so it counts only without an X-Spam-Status.
	const score = status === undefined ? numberIn(only("x-spam-score")) : inStatus("score");
	if (score !== undefined && !isMixed) report.score = score;
	const threshold = inStatus("required");
	if (threshold !== undefined && !isMixed) report.threshold = threshold;
	const scl = numberIn(only("x-ms-exchange-organization-scl"));
	if (scl !== undefined) report.scl = scl;
	return Object.keys(report).length ? report : undefined;
}

/** The most characters of a domain, as DNS has it. */
const MAX_DOMAIN = 253;

/**
 * The most addresses of a From or Reply-To header that are compared. With more in a Reply-To, and with one that only a later
 * address of From is like, the answers count as leading away.
 */
const MAX_COMPARED = 1000;

/**
 * The domain of an email address.
 *
 * @param address The address, whose part before the last @ can have others in quotes.
 * @return The domain in lower case, as DNS has it, or an IP address in brackets; undefined without one.
 */
function domainOf(address: string): string | undefined {
	const at = address.lastIndexOf("@");
	const domain = at < 0 ? "" : address.slice(at + 1).trim();
	if (domain.length > MAX_DOMAIN) return undefined;
	const name = domain.startsWith("[") ? domain : domainToASCII(domain).replace(/\.$/, "");
	return name.toLowerCase() || undefined;
}

/**
 * The domains that a List-Unsubscribe address leads to.
 *
 * @param address The address, without white space: `mailto:` with one or more email addresses, or a web address.
 * @return The domains; none for anything else.
 */
function unsubscribeDomains(address: string): (string | undefined)[] {
	const [, emails] = /^mailto:([^?]*)/i.exec(address) ?? [];
	if (emails !== undefined) {
		// Those in quotes can have a comma or semicolon in them, and %40 is an @.
		const parts = emails.replace(/%40/g, "@").match(/(?:"[^"]*"|[^",;])+/g) ?? [];
		return parts.map(domainOf);
	}
	const url = /^https?:/i.test(address) ? URL.parse(address) : null;
	return url ? [domainOf(`@${url.hostname}`)] : [];
}

/** A domain and all that it is below: `news.example.com`, `example.com`, `com`. */
const withParents = (domain: string): string[] => domain.split(".").map((_, i, parts) => parts.slice(i).join("."));

/**
 * Whether domains lead away from the sender's.
 *
 * @param senders The From addresses' domains; undefined for one without.
 * @param targets The domains that answers or unsubscribing go to.
 * @return True when one of the targets isn't a sender's domain, nor one above or below it. False when no sender has a
 *   domain: then there is none to differ from.
 */
function leadsAway(senders: readonly (string | undefined)[], targets: readonly (string | undefined)[]): boolean {
	const own = new Set(senders.slice(0, MAX_COMPARED).filter((domain): domain is string => domain !== undefined));
	if (!own.size) return false;
	if (targets.length > MAX_COMPARED) return true;
	const above = new Set([...own].flatMap(withParents));
	return [...new Set(targets)].some(
		(to) => to !== undefined && !above.has(to) && !withParents(to).some((domain) => own.has(domain)),
	);
}

/** The most addresses of a List-Unsubscribe header that are looked at; an ordinary one has two. */
const MAX_UNSUBSCRIBE = 10;

/**
 * Read the addresses in a message's List-Unsubscribe headers, each between < and >. White space in one is left out, as RFC 2369 2
 * says: a mail server on the way may have folded the header there.
 *
 * @param mail The message as mailparser parsed it.
 * @return At most MAX_UNSUBSCRIBE addresses, in the headers' order; none without the header.
 */
const unsubscribeAddresses = (mail: HeaderLines): string[] =>
	headerValues(mail, "list-unsubscribe")
		.flatMap((value) => [...value.slice(0, MAX_HEADER).matchAll(/<([^<>]+)>/g)])
		.slice(0, MAX_UNSUBSCRIBE)
		.map(([, address = ""]) => address.replace(/\s/g, ""));

/** The domains that a message's List-Unsubscribe headers lead to. */
const unsubscribeTargets = (mail: HeaderLines): (string | undefined)[] =>
	unsubscribeAddresses(mail).flatMap(unsubscribeDomains);

/** What get_email says of bulk mail (B84); no field of it for ordinary mail. */
export type BulkMail = {
	bulk?: BulkKind;
	/** Where the sender says one can unsubscribe: untrusted, and never used by this server. */
	unsubscribe?: { https?: string; mailto?: string; one_click?: true };
};

/** The most characters of an unsubscribe address that is given; a longer one is left out, since a part of it is of no use. */
const MAX_UNSUBSCRIBE_CHARS = 2000;

/**
 * What a message read whole says of being bulk mail, and where one can unsubscribe. Nothing is fetched or sent.
 *
 * @param mail The message as mailparser parsed it.
 * @return `bulk` as bulkKind gives it, and `unsubscribe`: the first https and the first mailto address of List-Unsubscribe, and
 *   `one_click` when RFC 8058's header says that a POST of `List-Unsubscribe=One-Click` to the https one is enough. Each only when there is one.
 */
export function bulkMail(mail: HeaderLines): BulkMail {
	const bulk = bulkKind(AUTOMATED_FIELDS.flatMap((name) => headerValues(mail, name).map((value) => ({ name, value }))));
	const addresses = unsubscribeAddresses(mail);
	/**
	 * Find the first address of a kind that can be given.
	 *
	 * @param scheme What it starts with.
	 * @return The address; undefined when there is none that is short enough and in plain characters.
	 */
	const first = (scheme: string): string | undefined =>
		addresses.find(
			(address) =>
				address.toLowerCase().startsWith(scheme) &&
				address.length <= MAX_UNSUBSCRIBE_CHARS &&
				/^[\x21-\x7e]+$/.test(address),
		);
	const https = first("https://");
	const mailto = first("mailto:");
	const isOneClick = headerValues(mail, "list-unsubscribe-post").some((v) => /^List-Unsubscribe=One-Click$/i.test(v));
	return {
		...(bulk ? { bulk } : {}),
		...(https || mailto
			? {
					unsubscribe: {
						...(https ? { https } : {}),
						...(mailto ? { mailto } : {}),
						...(https && isOneClick ? { one_click: true } : {}),
					},
				}
			: {}),
	};
}

/** The domains of the email addresses in a message's From or Reply-To headers. */
const domainsOf = async (mail: HeaderLines, key: "from" | "reply-to"): Promise<(string | undefined)[]> =>
	(await everyHeader(mail, key))
		.flatMap(({ value }) => value)
		.flatMap((entry) => entry.group ?? [entry])
		.map(({ address }) => domainOf(address ?? ""));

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
		server: config.authservId,
		isGmail: hasCap(client, "X-GM-EXT-1") && (config.authservId ?? GMAIL_SERVER) === GMAIL_SERVER,
		hasSpamHeaders: config.spamHeaders,
	};
	const senders = await domainsOf(mail, "from");
	const spam = spamReport(mail, trust);
	return {
		authentication: authentication(mail, trust),
		...(leadsAway(senders, await domainsOf(mail, "reply-to")) ? { reply_to_domain_differs: true } : {}),
		...(leadsAway(senders, unsubscribeTargets(mail)) ? { unsubscribe_domain_differs: true } : {}),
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
 * @return A promise of each message's fields by its UID, one for every UID. Rejects with imapflow's
 *   error when the FETCH fails.
 */
export async function readSenderChecks(
	client: ImapFlow,
	config: SenderCheckConfig,
	uids: readonly number[],
): Promise<Map<number, SenderChecks>> {
	const checks = new Map<number, SenderChecks>(uids.map((uid) => [uid, NO_HEADERS]));
	const query = { bodyParts: [{ key: "HEADER", start: 0, maxLength: MAX_HEADERS_BYTES }] };
	for (let i = 0; i < uids.length; i += HEADERS_BATCH) {
		const rows = await fetchByUid(client, uids.slice(i, i + HEADERS_BATCH), query);
		// imapflow gives a message's own headers as `headers`, however they were asked for.
		for (const { uid, headers } of rows) {
			if (!headers?.length) continue;
			// A server can give all of them. The blank line ends the headers also where they were cut.
			const read = Buffer.concat([headers.subarray(0, MAX_HEADERS_BYTES), END_OF_HEADERS]);
			const mail = await simpleParser(read);
			checks.set(uid, await senderChecks(client, config, mail));
		}
	}
	return checks;
}
