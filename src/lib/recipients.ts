/**
 * IMAP Email MCP Server (Enterprise Fork): the to, cc and bcc that a call gives, read whole or refused, and the sender's
 * address. nodemailer leaves out what it can't read, without a word, so every address in the caller's text is checked to be
 * one that it read.
 *
 * @license MIT
 */

import addressparser from "nodemailer/lib/addressparser";
import MailComposer from "nodemailer/lib/mail-composer";
import type { MailComposerOptions } from "nodemailer/lib/mail-composer";

import { domainToASCII } from "node:url";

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

/** The arguments that hold addresses: `from` (B90) is read as strictly as a recipient. */
type AddressField = RecipientField | "from";

/** What ends a line in the caller's text. An address each on its own line is a list, as with commas. */
const LINE_BREAKS = /[\r\n\v\f\u0085\u2028\u2029]+/;

/** A quoted string, also one that isn't closed: matched to the end, so that a long run of quotes is read only once. */
const QUOTED = /"(?:[^"\\]|\\.)*(?:"|\\?$)/gs;

/** What stands before a quoted name: the start of an entry. */
const ENTRY_START = /(?:^|[,;:])$/;

/** What follows a quoted name: its address, or the colon of a group. */
const AFTER_NAME = /\s*[<:]/y;

/** A quoted string inside a name, as in `Ann "ann@x.com" Lee <ann@x.com>`: closed, and without list syntax or a `<`. */
const NAME_PART = /^"[^<>,;:]*"$/;

/** What follows it: more words of the name, none with an "@", and the address. */
const REST_OF_NAME = /\s*(?:[^\s<>(),;:"@]+\s+)*</y;

/** A domain: a name, or an address in brackets that are closed. */
const DOMAIN_TEXT = String.raw`(?:\[[^\s\p{Cc}[\]\\]+\]|[^\s\p{Cc}<>()[\]"',;:@\\]+)`;

/** An address without quotes: one "@", and no white space, control character or list syntax. */
const PLAIN_ADDRESS = new RegExp(String.raw`^[^\s\p{Cc}<>()[\]",;:@\\]+@${DOMAIN_TEXT}$`, "u");

/** An address with a quoted local part. */
const QUOTED_ADDRESS = new RegExp(String.raw`^"(?:[^"\\]|\\.)*"@${DOMAIN_TEXT}$`, "su");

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
const unreadable = (field: AddressField, entry: string): InputError =>
	new InputError(
		`${field}: ${JSON.stringify(shortText(entry, MAX_QUOTED_ENTRY))} can't be read as a recipient, so nothing was saved ` +
			"or sent. Separate addresses with commas, or give each its own line; put a name that holds an address in double quotes.",
	);

/**
 * The error for a line of recipients with a double quote out of place (hasMisplacedQuote).
 *
 * @param field The argument.
 * @param entry The line, without the blanks around it.
 * @return The InputError, for the caller to throw.
 */
const misplacedQuote = (field: AddressField, entry: string): InputError =>
	new InputError(
		`${field}: ${JSON.stringify(shortText(entry, MAX_QUOTED_ENTRY))} has a double quote out of place, so nothing was saved or ` +
			`sent. Put the whole name in double quotes, with a backslash before a quote in it: "5\\" pipes" <bob@example.com>`,
	);

/** A word and the address in `<...>` after it. The lookbehind starts it at the word's first character only. */
const NAMED = /(?<![^\s<>(),;"])([^\s<>(),;"]+)(?=\s*<\s*([^\s<>]+)\s*>)/g;

/** Whether the word before `<...>` only repeats its address in other letters, single quotes around it aside. */
const isRepeated = (word: string, address: string): boolean =>
	word.replace(/^'|'$/g, "").toLowerCase() === address.toLowerCase();

/**
 * A line with each name that only repeats its address in other letters written as the address, as in `Ann@X.com <ann@x.com>`:
 * address books have such names, and nodemailer reads two people there and refuses them.
 *
 * @param line One line of the caller's recipients.
 * @return It, for the parser. No address in `<...>` changes.
 */
function withSameLetters(line: string): string {
	/** The same for a piece of it without quoted strings and comments: those stay as they are. */
	const changed = (piece: string): string =>
		piece.replace(NAMED, (word, _word, address: string) => (isRepeated(word, address) ? address : word));
	let out = "";
	let start = 0;
	for (let i = 0; i < line.length; i++) {
		if (!/["(]/.test(line.charAt(i))) continue;
		const end = closedAt(line, i);
		if (end === -1) break;
		out += changed(line.slice(start, i)) + line.slice(i, end);
		start = end;
		i = end - 1;
	}
	return out + changed(line.slice(start));
}

/** An address as nodemailer means it, to compare: `"ann"@x.com` is `ann@x.com`, and `"a\ b"@x.com` is `"a b"@x.com`. */
const unquoted = (address: string): string =>
	address.replace(/^"((?:[^"\\]|\\.)*)"(?=@)/s, (_match, local: string) => local.replace(/\\(.)/gs, "$1"));

/**
 * What looks like an address in a text, wherever it stands outside a quoted name, which goes from the start of an entry to
 * its `<` or a group's `:`, or is a part of a name (NAME_PART). Any other quote, such as one that isn't closed, can hide a recipient from the parser, so its
 * text is searched too.
 *
 * @param text A line of the caller's recipients.
 * @return `quoted`: the addresses with a quoted local part. `words`: every other word with an "@" inside it; not a name that repeats its own address in other letters, as in `Ann@X.com <ann@x.com>`.
 */
function findAddresses(text: string): { quoted: string[]; words: string[] } {
	const quoted: string[] = [];
	const rest = text
		.replace(QUOTED, (string, offset: number) => {
			DOMAIN.lastIndex = AFTER_NAME.lastIndex = REST_OF_NAME.lastIndex = offset + string.length;
			const domain = DOMAIN.exec(text)?.[0];
			if (domain) quoted.push(string + domain);
			const isName =
				(AFTER_NAME.test(text) && ENTRY_START.test(text.slice(0, offset).trimEnd().slice(-1))) ||
				(/^\s?$/.test(text.charAt(offset - 1)) && NAME_PART.test(string) && REST_OF_NAME.test(text));
			return domain || isName ? " " : string;
		})
		.replace(NAMED, (word, _word, address: string) => (isRepeated(word, address) ? " " : word));
	const words = [...rest.matchAll(WORD)]
		.flatMap(([word]) => {
			const literal = word.indexOf("@[");
			return literal === -1 ? word.split(":") : [word.slice(word.lastIndexOf(":", literal) + 1)];
		})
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
 * @return True when it is one local part and one domain, and one with quotes is among `quoted`.
 */
const isWhole = (address: string | undefined, quoted: ReadonlySet<string>): address is string =>
	!!address && (PLAIN_ADDRESS.test(address) || (QUOTED_ADDRESS.test(address) && quoted.has(unquoted(address))));

/** A line's words, and each of the characters that part them. */
const LINE_TOKEN = /[^\s<>(),;"]+|[<>(),;"]/g;

/** The end of what stands before a recipient of its own: a comma, a semicolon, a group's colon, or a `<`. */
const BEFORE_ADDRESS = /[<,;:]$/;

/** The start of a token that is a word, or a quoted string. An invisible character is a word too. */
const WORD_START = /^[^<>(),;]/;

/**
 * An address with a single quote in front of it and other words beside it, as in `Ann 'ann@x.com`: the quote is read as the
 * address's first letter, which makes it someone else's.
 *
 * @param line One line of the caller's recipients, or a header.
 * @return The address with its quote; undefined when there is none. Not one that is a name with its address after it
 *   (`Ann 'ann@x.com' <ann@x.com>`), nor what is in double quotes.
 */
export function halfQuoted(line: string): string | undefined {
	const tokens = line.replace(QUOTED, '""').match(LINE_TOKEN) ?? [];
	return tokens.find((token, i) => {
		if (!token.startsWith("'") || !token.includes("@") || tokens[i + 1] === "<") return false;
		const hasWordBefore = i > 0 && !BEFORE_ADDRESS.test(tokens[i - 1] ?? "");
		return hasWordBefore || WORD_START.test(tokens[i + 1] ?? "");
	});
}

/** What may stand before a quoted string, besides another quoted string or a comment. */
const BEFORE_QUOTED = /^[\s<,;:]?$/;

/** What may stand right after a quoted string. Anything else is glued to it, as `Lee` is in `"Ann"Lee`. */
const AFTER_QUOTED = /^[\s<>(),;:"@.]?$/;

/**
 * Find the end of a quoted string or a comment.
 *
 * @param text The text it is in.
 * @param start Where its opening character stands.
 * @return The index after its last character; -1 when it isn't closed.
 */
function closedAt(text: string, start: number): number {
	const isComment = text.charAt(start) === "(";
	let depth = 1;
	for (let i = start + 1; i < text.length; i++) {
		const char = text.charAt(i);
		if (char === "\\") i++;
		else if (isComment && char === "(") depth++;
		else if (char === (isComment ? ")" : '"') && --depth === 0) return i + 1;
	}
	return -1;
}

/**
 * Whether a double quote in a recipient text is out of place, as in `5" pipes <ann@x.com>, 6" pipes <bob@x.com>`, which is
 * read as Bob alone with Ann in the name. What such a text means is a guess, so it is refused as a whole.
 *
 * @param value One header as the message has it, or a line of the caller's recipients.
 * @return True when a quote doesn't stand where a quoted string can start (BEFORE_QUOTED, or after another one or a comment
 *   with nothing, blanks or one dot between them), isn't closed, or is in a comment that isn't. Also when characters are glued
 *   to a quoted string and, outside quoted strings and comments, an "@" comes before the next "<", ",", ";" or ":", since
 *   `"ann"x@y.com` is read as annx@y.com.
 */
export function hasMisplacedQuote(value: string): boolean {
	let lastEnd = 0; // where the last quoted string or comment ended
	let isGlued = false; // whether characters are glued to a quoted string of this entry
	for (let i = 0; i < value.length;) {
		const char = value.charAt(i);
		if (char !== '"' && char !== "(") {
			if (char === "@" && isGlued) return true;
			if (/[<,;:]/.test(char)) isGlued = false;
			i++;
			continue;
		}
		const isAfterLast = lastEnd > 0 && ["", "."].includes(value.slice(lastEnd, i).trim());
		if (char === '"' && !isAfterLast && !BEFORE_QUOTED.test(value.charAt(i - 1))) return true;
		const end = closedAt(value, i);
		if (end === -1) return value.includes('"', i);
		if (char === '"' && !AFTER_QUOTED.test(value.charAt(end))) isGlued = true;
		i = lastEnd = end;
	}
	return false;
}

/**
 * A second `<...>` in one recipient, as `<bob>` in `Ann <ann@x.com> Bob <bob>`: a comma is missing, and what stands
 * there is read as a part of Ann's name.
 *
 * @param line One line of the caller's recipients. (In a stored draft mailparser gives an entry whose address comes first no
 *   address, and refuseNameless refuses it.)
 * @return It, with its brackets, also when it is no address but a remark; undefined when each recipient has one at most, or
 *   the same one twice. What is in quoted strings and closed comments doesn't count, nor do brackets with nothing in them.
 *   After a comment that isn't closed any brackets are too many. A `<` before the first `>` starts the brackets again, so
 *   `Ann <foo <bob@x.com>` has only one pair. Brackets that aren't closed end at the next comma or semicolon, or with the line; a route's (`<@a.com,...`) at the next `<` or with the line.
 */
function secondAddress(line: string): string | undefined {
	let first: string | undefined; // what this recipient's first brackets hold
	let start = -1; // where the brackets that are open began
	let isRoute: boolean | undefined; // whether they hold a route (`<@a.com,@b.com:ann@x.com>`), whose commas end nothing
	let isUnclosed = false; // whether a comment without an end was found: looking for more ends would take minutes
	for (let i = 0; i <= line.length; i++) {
		const char = line.charAt(i);
		if (!isUnclosed && (char === '"' || char === "(")) {
			const end = closedAt(line, i);
			isUnclosed = end === -1;
			if (!isUnclosed) {
				if (char === '"') isRoute ??= false;
				i = end - 1;
				continue;
			}
			// The parser drops all that follows such a comment, so no other brackets can stand there.
			if (start === -1) first ??= "";
		}
		if (start !== -1 && (isRoute ? /^[<>]?$/ : /^[>,;]?$/).test(char)) {
			const address = line.slice(start + 1, i).trim();
			if (address && first !== undefined && address !== first) return `<${address}>`;
			first ??= address || undefined;
			start = -1;
		}
		if (char === "<") {
			start = i;
			isRoute = undefined;
		} else if (start !== -1) {
			if (char.trim()) isRoute ??= char === "@";
		} else if (!isUnclosed && /[,;:]/.test(char)) first = undefined;
	}
	return undefined;
}

/**
 * An address that a line has and a reading of it lacks: two addresses without a comma between them are read as one, or as
 * none.
 *
 * @param line One line of the caller's recipients.
 * @param read What the parser made of it: its recipients' addresses, each through `unquoted`.
 * @return The address as it stands in the line, outside a quoted name (findAddresses); undefined when none is lacking.
 */
function lostAddress(line: string, read: Set<string>): string | undefined {
	const { quoted, words } = findAddresses(line);
	return (
		quoted.find((text) => !read.has(unquoted(text))) ??
		words.find(
			(text) =>
				!(read.has(text) || read.has(text.replace(/^'|'$/g, ""))) || text.indexOf("@") !== text.lastIndexOf("@"),
		)
	);
}

/** An address that stands as the name of the first recipient in a text, as in `ann@old.com <ann@x.com>`. */
const ADDRESS_AS_NAME = /^\s*[^\s<>(),;:"]+(?=\s*<)/;

/**
 * A text with the letters A to Z in lower case and no other changed: in full Unicode the Kelvin sign would become a "k", and the
 * address of someone else the owner's.
 *
 * @param text An address, or a part of one.
 * @return It in lower case.
 */
const lowerAscii = (text: string): string => text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());

/**
 * An address in the one form that two readings of it share: without needless quotes or blanks, A to Z in lower case, and a domain
 * in other letters than ASCII as mail servers have it (`xn--...`), while mailparser gives its letters.
 *
 * @param address The address, from the envelope or as mailparser gives it.
 * @return It in that form, only to compare.
 */
export function sameForm(address: string): string {
	const plain = lowerAscii(unquoted(address));
	const at = plain.lastIndexOf("@");
	const domain = plain.slice(at + 1).replace(/\s/g, "");
	return `${plain.slice(0, Math.max(at, 0)).trim()}@${domainToASCII(domain) || domain}`;
}

/**
 * What the account's own addresses are compared by: sameForm, but a login that is no address stays as it is.
 *
 * @param address The address, or a mail login.
 * @return It in that form, only to compare.
 */
export const ownForm = (address: string): string =>
	address.includes("@") ? sameForm(address.trim()) : lowerAscii(address.trim());

/**
 * The addresses in an entry of a received email that isn't one recipient, as in `Ann <ann@x.com> Bob <bob@x.com>`.
 *
 * @param entry A recipient that mailparser couldn't read, or a header with a quote out of place.
 * @return Every address in it (findAddresses), but not one that stands as the name of the first (ADDRESS_AS_NAME): some mail
 *   programs write such names, and the email goes to what is in the brackets.
 */
export function addressesIn(entry: string): string[] {
	const { quoted, words } = findAddresses(hasMisplacedQuote(entry) ? entry : entry.replace(ADDRESS_AS_NAME, ""));
	return [...quoted, ...words];
}

/**
 * The recipients in one line, in order, a group's members in its place.
 *
 * @param field The argument, for the error.
 * @param line The text up to a line break.
 * @return The recipients. Throws InputError for an entry without an address, for a group with neither a name nor
 *   anyone in it, and for an address in the line, outside the
 *   quoted strings, that isn't one of them: two addresses without a comma between them are read as one, or as none
 *   (lostAddress, secondAddress). A second `<...>` in one recipient is refused too,
 *   also when it is no address but a remark; not when it is empty or the same one again, nor in
 *   `Ann <foo <bob@x.com>`, which has one pair.
 *   Also for a line with a double quote out of place (hasMisplacedQuote), and for an address with a single quote in front of it
 *   and other words beside it (halfQuoted).
 */
function parseLine(field: AddressField, line: string): Recipients {
	// The parser gives an entry for a line of blanks that aren't ASCII, such as a no-break space.
	if (!line.trim()) return [];
	if (hasMisplacedQuote(line)) throw misplacedQuote(field, line.trim());
	const out: Recipients = [];
	const { quoted } = findAddresses(line);
	const quotedLocals = new Set(quoted.map(unquoted));
	for (const entry of addressparser(withSameLetters(line))) {
		if (entry.group && !entry.group.length) {
			if (!entry.name) throw unreadable(field, line.trim());
			out.push(emptyGroup(entry.name));
		}
		// nodemailer flattens a group in a group, so a group's members are never groups.
		for (const { name, address } of entry.group ?? [entry]) {
			if (!isWhole(address, quotedLocals)) throw unreadable(field, name || line.trim());
			out.push({ name, address });
		}
	}
	const read = new Set(flatRecipients(out).map((r) => unquoted(r.address)));
	const lost = lostAddress(line, read) ?? secondAddress(line) ?? halfQuoted(line);
	if (lost !== undefined) throw unreadable(field, lost);
	return out;
}

/** A quoted name before its `<`. One with an "@" or a bracket in it isn't matched: it can be two recipients. */
const QUOTED_NAME = /"[^"\\@<>]*"(?=\s*<)/g;

/**
 * A call's recipients with each quoted name on one line, as in one that was copied from an email's folded header.
 *
 * @param text The argument.
 * @return It, with a blank for the line breaks in a quoted name that starts a recipient.
 */
const withWholeNames = (text: string): string =>
	text.replace(QUOTED_NAME, (name, offset: number) => {
		const before = text.slice(0, offset).trimEnd();
		const isStart = ENTRY_START.test(before.slice(-1)) || LINE_BREAKS.test(text.slice(before.length, offset));
		if (!isStart) return name;
		return name
			.split(LINE_BREAKS)
			.map((part) => part.trim())
			.join(" ");
	});

/**
 * A call's to, cc or bcc. A line break separates as a comma does, but not in a quoted name (withWholeNames).
 *
 * @param args The call's arguments (untrusted).
 * @param field The argument to read.
 * @return The recipients, every one in the text; [] when it is blank; undefined when it isn't given. Throws InputError
 *   when it isn't text, when an entry can't be read as a recipient (nothing is dropped), when a double quote is
 *   out of place, or when it names no one at all.
 */
export function recipientsArg<Args extends ToolArgs>(
	args: Args,
	field: RecipientField & keyof Args & string,
): Recipients | undefined {
	const text = textArg(args, field);
	if (text === undefined) return undefined;
	const list = withWholeNames(text)
		.split(LINE_BREAKS)
		.flatMap((line) => parseLine(field, line));
	if (!list.length && text.trim()) throw unreadable(field, text.trim());
	return list;
}

/**
 * One sender in a text: a call's `from`, or an entry of SEND_AS (B90).
 *
 * @param text An address, with a name if wanted.
 * @return The sender; a comment after a bare address is its name, as for a recipient. Throws InputError when it can't be read as
 *   recipientsArg reads one, or isn't exactly one address; a group isn't, also with one member.
 */
export function parseSender(text: string): Recipient {
	const isGroup = addressparser(text).some((entry) => entry.group);
	const list = isGroup || LINE_BREAKS.test(text.trim()) ? [] : parseLine("from", text);
	const [sender, ...others] = list;
	if (sender === undefined || typeof sender === "string" || others.length)
		throw new InputError("from must be one address, such as Sales <sales@example.com>");
	return sender;
}

/** A quoted string that is closed, and what is in it. */
const CLOSED_QUOTED = /"((?:[^"\\]|\\.)*)"/gs;

/** One sender whose name isn't in `<...>`, but for what is in quotes, with a comment after the address at most. A quote mark that isn't closed before the `<` is a part of the name. */
const NAMED_SENDER = /^((?:"(?:[^"\\]|\\.)*"|[^<>"]|"(?![^"<]*"))*)(<[^<>]*>)\s*(?:\([^()]*\))?\s*$/s;

/**
 * EMAIL_FROM for nodemailer, which reads no address in one whose name has an "@", as in `Ann @ Work <ann@x.com>`: that name
 * is put in quotes. The owner wrote this one sender, so what stands in the brackets is no guess, as it would be for a
 * recipient.
 *
 * @param from The setting.
 * @return It, with the whole name in quotes; as it is when nodemailer reads an address in it, or reads none either way. Quotes around
 *   a part of the name are left out, and one that belongs to it (`\\"`, or one that isn't closed) stays.
 */
export function quotedSender(from: string): string {
	const [, name = "", address] = NAMED_SENDER.exec(from.trim()) ?? [];
	if (address === undefined || senderAddress(from)) return from;
	const text = name.replace(CLOSED_QUOTED, (_, inner: string) => inner.replace(/\\(.)/gs, "$1")).trim();
	const quoted = `"${text.replace(/["\\]/g, "\\$&")}" ${address}`;
	return senderAddress(quoted) ? quoted : from;
}

/**
 * The first address that nodemailer doesn't write, such as one that a mail server gave for a malformed header. It leaves
 * it out of the message without an error.
 *
 * @param mail The recipients, or an `envelope` in place of them.
 * @return The entry; undefined when it writes them all.
 */
export function findUnwritable({
	to,
	cc,
	bcc,
	envelope,
}: Pick<MailComposerOptions, "to" | "cc" | "bcc" | "envelope">): string | undefined {
	const node = new MailComposer({ to, cc, bcc, ...(envelope ? { envelope } : {}) }).compile();
	return node.getRefusedAddresses().to[0];
}

/**
 * Refuse a message with a recipient that nodemailer would leave out (findUnwritable), while it sends to the others.
 *
 * @param mail The message, or an `envelope` in place of its recipients: a stored draft's.
 */
export function refuseUnwritable(mail: Pick<MailComposerOptions, "to" | "cc" | "bcc" | "envelope">): void {
	const refused = findUnwritable(mail);
	if (refused === undefined) return;
	throw new InputError(
		`${JSON.stringify(shortText(refused, MAX_QUOTED_ENTRY))} isn't an address that an email can go to, so nothing was saved or sent. ` +
			(mail.envelope ? "Give update_draft that field again, without it." : "Give to, cc and bcc yourself, without it."),
	);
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
