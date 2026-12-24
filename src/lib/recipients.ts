/**
 * IMAP Email MCP Server (Enterprise Fork): the to, cc and bcc that a call gives, read whole or refused, and the sender's
 * address. nodemailer leaves out what it can't read, without a word, so every address in the caller's text is checked to be
 * one that it read.
 *
 * @license MIT
 */

import addressparser from "nodemailer/lib/addressparser";

import type { ToolArgs } from "../types/index.ts";
import { InputError } from "./errors.ts";
import { formatAddresses, shortText } from "./format.ts";
import { textArg } from "./validation.ts";

/** One recipient: the display name ("" when none) is only text, never read as an address again. */
export type Recipient = { name: string; address: string };

/** A group without members, such as `undisclosed-recipients:;`, as its header text: it names no one. */
type EmptyGroup = `${string}:;`;

/** A message's To, Cc or Bcc, as MailComposer takes it. */
export type Recipients = (Recipient | EmptyGroup)[];

/** The arguments that hold recipients. */
export type RecipientField = "to" | "cc" | "bcc";

/** What ends a line in the caller's text. An address each on its own line is a list, as with commas. */
const LINE_BREAKS = /[\r\n\v\f\u0085\u2028\u2029]+/;

/**
 * A quoted string whose text is no list of addresses: a whole name, from the start of an entry to its `<` or a group's `:`,
 * or a local part, whose address is the first group. Any other quote, such as one that isn't closed, can hide a recipient
 * from the parser, so what follows it is searched too.
 */
const QUOTED = /(?<=^|[,;:])\s*"(?:[^"\\]|\\.)*"(?=\s*[<:])|("(?:[^"\\]|\\.)*"@[^\s<>(),;"]+)/gs;

/** A run of text without white space or list syntax. A colon is list syntax too, but not in an address's [IPv6:...]. */
const WORD = /[^\s<>(),;"]+/g;

/** The most characters (code points) of an entry that a refusal quotes. */
const MAX_QUOTED_ENTRY = 200;

/**
 * The error for a recipient that can't be read.
 *
 * @param field The argument.
 * @param entry The entry, as the caller wrote it.
 * @return The InputError, for the caller to throw.
 */
const unreadable = (field: RecipientField, entry: string): InputError =>
	new InputError(
		`${field}: ${JSON.stringify(shortText(entry, MAX_QUOTED_ENTRY))} can't be read as a recipient, so nothing was saved ` +
			"or sent. Separate addresses with commas, or give each its own line; put a name that holds an address in double quotes.",
	);

/**
 * What looks like an address in a text, wherever it stands outside a quoted name or local part (QUOTED).
 *
 * @param text A line of the caller's recipients.
 * @return Every word with an "@" inside it, in order, without the single quotes around it.
 */
function findAddresses(text: string): string[] {
	const quoted: string[] = [];
	const rest = text.replace(QUOTED, (_match, address: string | undefined) => {
		if (address) quoted.push(address);
		return " ";
	});
	const words = [...rest.matchAll(WORD)]
		.flatMap(([word]) => {
			const literal = word.indexOf("@[");
			return literal === -1 ? word.split(":") : [word.slice(word.lastIndexOf(":", literal) + 1)];
		})
		.map((word) => word.replace(/^'|'$/g, ""))
		.filter((word) => /.@./.test(word));
	return [...quoted, ...words];
}

/** An address to compare: `"ann"@x.com` and `Ann@X.com` are `ann@x.com`, as nodemailer leaves out quotes that aren't needed. */
const comparable = (address: string): string => address.replace(/["\\]/g, "").toLowerCase();

/** An empty group as header text. formatAddresses writes a name with an `@` as such a group already. */
export function emptyGroup(name: string): EmptyGroup {
	const text = formatAddresses([{ name }]) ?? "";
	return `${text.replace(/:;$/, "")}:;`;
}

/**
 * Whether nodemailer read an address that the text has. With quotes out of place it joins pieces of a list into one local
 * part, which it quotes, or takes a quoted string for the whole address.
 *
 * @param address The address, as nodemailer read it.
 * @param line The text it was read from.
 * @return True when it has a local part and a domain, and one with quotes stands in the text as it is.
 */
const isWhole = (address: string | undefined, line: string): address is string =>
	!!address && !/^@|[@"\\]$/.test(address) && (!address.startsWith('"') || line.includes(address));

/**
 * The recipients in one line, in order, a group's members in its place.
 *
 * @param field The argument, for the error.
 * @param line The text up to a line break.
 * @return The recipients. Throws InputError for an entry without an address, and for an address in the line, outside the
 *   quoted strings, that isn't one of them: two addresses without a comma between them are read as one, or as none.
 */
function parseLine(field: RecipientField, line: string): Recipients {
	const out: Recipients = [];
	for (const entry of addressparser(line)) {
		if (entry.group && !entry.group.length) out.push(emptyGroup(entry.name));
		// nodemailer flattens a group in a group, so a group's members are never groups.
		for (const { name, address } of entry.group ?? [entry]) {
			if (!isWhole(address, line)) throw unreadable(field, name || line.trim());
			out.push({ name, address });
		}
	}
	// A name that repeats the address in other letters, as in `Ann@X.com <ann@x.com>`, is no one else.
	const read = new Set(flatRecipients(out).map((r) => comparable(r.address)));
	const lost = findAddresses(line).find(
		(text) => !read.has(comparable(text)) || (!text.startsWith('"') && text.indexOf("@") !== text.lastIndexOf("@")),
	);
	if (lost !== undefined) throw unreadable(field, lost);
	return out;
}

/**
 * A call's to, cc or bcc. A line break separates as a comma does.
 *
 * @param args The call's arguments (untrusted).
 * @param field The argument to read.
 * @return The recipients, every one in the text; [] when it is blank; undefined when it isn't given. Throws InputError
 *   when it isn't text, when an entry can't be read as a recipient (nothing is dropped), or when it names no one at all.
 */
export function recipientsArg<Args extends ToolArgs>(
	args: Args,
	field: RecipientField & keyof Args & string,
): Recipients | undefined {
	const text = textArg(args, field);
	if (text === undefined) return undefined;
	const list = text.split(LINE_BREAKS).flatMap((line) => parseLine(field, line));
	if (!list.length && text.trim()) throw unreadable(field, text.trim());
	return list;
}

/**
 * The address a sender's text holds, such as EMAIL_FROM's. It is nodemailer's reading, so an email from a text without one
 * goes out without a From.
 *
 * @param from The text; undefined for none.
 * @return The first address in it, never a display name; undefined when it holds none.
 */
export const senderAddress = (from: string | undefined): string | undefined =>
	addressparser(from || "", { flatten: true }).find((a) => a.address)?.address;

/** The recipients that have an address: all but the empty groups. */
export const flatRecipients = (list: Recipients): Recipient[] => list.filter((r) => typeof r !== "string");
