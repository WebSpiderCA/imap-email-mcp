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

/** A quoted string, also one that isn't closed: matched to the end, so that a long run of quotes is read only once. */
const QUOTED = /"(?:[^"\\]|\\.)*(?:"|\\?$)/gs;

/** What stands before a quoted name: the start of an entry. */
const ENTRY_START = /(?:^|[,;:])$/;

/** What follows a quoted name: its address, or the colon of a group. */
const AFTER_NAME = /\s*[<:]/y;

/** What follows a quoted local part. */
const DOMAIN = /@[^\s<>(),;"]+/y;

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

/** A word and the address in `<...>` after it. The lookbehind starts it at the word's first character only. */
const NAMED = /(?<![^\s<>(),;"])([^\s<>(),;"]+)(?=\s*<\s*([^\s<>]+)\s*>)/g;

/** An address as nodemailer means it, to compare: `"ann"@x.com` is `ann@x.com`, and `"a\ b"@x.com` is `"a b"@x.com`. */
const unquoted = (address: string): string =>
	address.replace(/^"((?:[^"\\]|\\.)*)"(?=@)/s, (_match, local: string) => local.replace(/\\(.)/gs, "$1"));

/**
 * What looks like an address in a text, wherever it stands outside a quoted name, which goes from the start of an entry to
 * its `<` or a group's `:`. Any other quote, such as one that isn't closed, can hide a recipient from the parser, so its
 * text is searched too.
 *
 * @param text A line of the caller's recipients.
 * @return `quoted`: the addresses with a quoted local part. `words`: every other word with an "@" inside it, without the
 *   single quotes around it; not a name that repeats its own address in other letters, as in `Ann@X.com <ann@x.com>`.
 */
function findAddresses(text: string): { quoted: string[]; words: string[] } {
	const quoted: string[] = [];
	const rest = text
		.replace(QUOTED, (string, offset: number) => {
			DOMAIN.lastIndex = AFTER_NAME.lastIndex = offset + string.length;
			const domain = DOMAIN.exec(text)?.[0];
			if (domain) quoted.push(string + domain);
			const isName = AFTER_NAME.test(text) && ENTRY_START.test(text.slice(0, offset).trimEnd().slice(-1));
			return domain || isName ? " " : string;
		})
		.replace(NAMED, (word, _word, address: string) =>
			word.replace(/^'|'$/g, "").toLowerCase() === address.toLowerCase() ? " " : word,
		);
	const words = [...rest.matchAll(WORD)]
		.flatMap(([word]) => {
			const literal = word.indexOf("@[");
			return literal === -1 ? word.split(":") : [word.slice(word.lastIndexOf(":", literal) + 1)];
		})
		.map((word) => word.replace(/^'|'$/g, ""))
		.filter((word) => /.@./.test(word));
	return { quoted, words };
}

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
 * @param quoted The text's addresses with a quoted local part, as `unquoted` gives them.
 * @return True when it has a local part and a domain, and one with quotes is among `quoted`.
 */
const isWhole = (address: string | undefined, quoted: ReadonlySet<string>): address is string =>
	!!address && !/^@|[@"\\]$/.test(address) && (!address.startsWith('"') || quoted.has(unquoted(address)));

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
	const { quoted, words } = findAddresses(line);
	const quotedLocals = new Set(quoted.map(unquoted));
	for (const entry of addressparser(line)) {
		if (entry.group && !entry.group.length) out.push(emptyGroup(entry.name));
		// nodemailer flattens a group in a group, so a group's members are never groups.
		for (const { name, address } of entry.group ?? [entry]) {
			if (!isWhole(address, quotedLocals)) throw unreadable(field, name || line.trim());
			out.push({ name, address });
		}
	}
	const read = new Set(flatRecipients(out).map((r) => unquoted(r.address)));
	const lost =
		quoted.find((text) => !read.has(unquoted(text))) ??
		words.find((text) => !read.has(text) || text.indexOf("@") !== text.lastIndexOf("@"));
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
