/**
 * IMAP Email MCP Server (Enterprise Fork): keywords (B79), the marks of one's own on an email: IMAP keywords, and on Gmail,
 * which keeps none, its labels.
 *
 * @license MIT
 */

import type { FetchMessageObject, ImapFlow, MailboxObject, SearchObject } from "imapflow";

import type { ToolArgs } from "../types/index.ts";
import { InputError } from "./errors.ts";
import { hasFlag } from "./format.ts";
import { hasCap } from "./imapClient.ts";
import { optionalString } from "./validation.ts";

/** What a server keeps for a keyword, as a result's keywords_as names it. */
export type KeywordForm = "imap_keywords" | "gmail_labels";

/** The words a listing looks for: an email with any of `any`, and with none of `none`. */
export type KeywordFilter = { any: string[]; none: string[] };

/** The words mark_email adds and removes. */
export type KeywordChange = { add: string[]; remove: string[] };

/** The most words in one argument. */
export const MAX_KEYWORDS = 20;

/** The most characters of a word: Gmail takes labels of up to 225. */
export const MAX_KEYWORD_CHARS = 225;

/** An IMAP keyword: an atom (RFC 3501), so no space, no control character, nothing outside ASCII, and none of ( ) { % * " \ ]. */
const KEYWORD = /^[!#$&'+-[^-z|}~]+$/;

/** Gmail's own folders, which are labels too: INBOX, and those under [Gmail] ([Google Mail] in some countries). */
const GMAIL_FOLDER = /^(inbox|\[(gmail|google mail)\](\/.*)?)$/i;

/** Whether two words are the same keyword: letter case doesn't count. */
const isSame = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The words as an error names them. */
const quoted = (words: readonly string[]): string => words.map((word) => `"${word}"`).join(", ");

/**
 * What the server keeps for a keyword.
 *
 * @param client The connected client.
 * @return `gmail_labels` on Gmail, else `imap_keywords`.
 */
export const keywordForm = (client: ImapFlow): KeywordForm =>
	hasCap(client, "X-GM-EXT-1") ? "gmail_labels" : "imap_keywords";

/**
 * One of the arguments that take a list of keywords.
 *
 * @param args The call's arguments (untrusted).
 * @param key The argument's name, as the error names it.
 * @return The words, each once; none when the argument isn't given. Throws InputError when it isn't a list of 1 to MAX_KEYWORDS
 *   words, and for a word that isn't text of 1 to MAX_KEYWORD_CHARS characters, begins with a backslash as a system flag does, begins
 *   or ends with a space, or has a quote, a backslash or a control character.
 */
export function parseKeywords<Args extends ToolArgs>(args: Args, key: keyof Args & string): string[] {
	const list: unknown = optionalString(args, key);
	if (list === undefined) return [];
	if (!Array.isArray(list)) throw new InputError(`${key} must be a list of keywords`);
	if (list.length < 1 || list.length > MAX_KEYWORDS)
		throw new InputError(`${key} must have 1 to ${MAX_KEYWORDS} entries (got ${list.length})`);
	const words: string[] = [];
	// Array.from, so that a hole in the list is checked too.
	for (const [i, word] of Array.from(list as unknown[]).entries()) {
		if (typeof word !== "string" || !word.trim() || word.length > MAX_KEYWORD_CHARS)
			throw new InputError(`${key}[${i}] must be a keyword of 1 to ${MAX_KEYWORD_CHARS} characters`);
		if (word.startsWith("\\"))
			throw new InputError(`${key}[${i}] is a system flag, not a keyword: seen and flagged are for those`);
		if (word !== word.trim() || /["\\\p{Cc}\p{Cf}]/u.test(word))
			throw new InputError(`${key}[${i}] must have no quotes, backslashes, control characters, or spaces at its ends`);
		if (!words.some((other) => isSame(other, word))) words.push(word);
	}
	return words;
}

/**
 * Refuse words that the server can't take as keywords. On Gmail every word that parseKeywords gives can be a label.
 *
 * @param client The connected client.
 * @param words The words. Throws InputError, which names them, for any that isn't an atom.
 */
function requireKeywords(client: ImapFlow, words: readonly string[]): void {
	if (keywordForm(client) === "gmail_labels") return;
	const bad = words.filter((word) => !KEYWORD.test(word));
	if (bad.length)
		throw new InputError(
			`${quoted(bad)} can't be a keyword on this mail server: no spaces, no ( ) { % * ] and only plain English letters, digits and signs`,
		);
}

/**
 * A search that also looks for keywords. On Gmail they are a part of its own search (X-GM-RAW), each label's name in quotes.
 *
 * @param client The connected client.
 * @param query The search as it is without them.
 * @param filter The words, as parseKeywords gives them.
 * @return `query` itself without any words, else a new one. Throws InputError as requireKeywords throws.
 */
export function withKeywords(client: ImapFlow, query: SearchObject, { any, none }: KeywordFilter): SearchObject {
	if (!any.length && !none.length) return query;
	requireKeywords(client, [...any, ...none]);
	const { all: _all, ...criteria } = query;
	if (keywordForm(client) === "gmail_labels") {
		const has = any.length ? [`{${any.map((word) => `label:"${word}"`).join(" ")}}`] : [];
		return { ...criteria, gmraw: [...has, ...none.map((word) => `-label:"${word}"`)].join(" ") };
	}
	/** One word as a search. */
	const keyword = (word: string): SearchObject => ({ keyword: word });
	return {
		...criteria,
		...(any.length ? { or: any.map(keyword) } : {}),
		...(none.length ? { not: { or: [...(query.not ? [query.not] : []), ...none.map(keyword)] } } : {}),
	};
}

/**
 * Check a change of keywords before anything is sent.
 *
 * @param client The connected client.
 * @param box The folder, opened to be changed.
 * @param change The words to add and remove.
 * @return The change, each word to add in the letters that the server lists it in. Throws InputError as requireKeywords throws; on Gmail for
 *   one of its own folders and for removing the open folder's label, which are moves; and elsewhere for a word to add that the
 *   folder doesn't keep, by its PERMANENTFLAGS.
 */
export function checkChange(client: ImapFlow, box: MailboxObject, change: KeywordChange): KeywordChange {
	const words = [...change.add, ...change.remove];
	requireKeywords(client, words);
	if (keywordForm(client) === "gmail_labels") {
		for (const [list, what] of [
			[change.add, "moves an email there"],
			[change.remove, "takes an email out of it"],
		] as const) {
			const own = list.filter((word) => GMAIL_FOLDER.test(word));
			if (own.length)
				throw new InputError(
					`${quoted(own)}: this is one of Gmail's own folders. move_email ${what}. Nothing was changed`,
				);
		}
		if (change.remove.some((word) => isSame(word, box.path)))
			throw new InputError(
				`"${box.path}" is the folder that the email is in: use move_email to take it out. Nothing was changed`,
			);
		return change;
	}
	// A server that doesn't say what it keeps is asked to, and looked at afterwards (notKept).
	const kept = box.permanentFlags;
	if (!kept || kept.has("\\*")) return change;
	const refused = change.add.filter((word) => !hasFlag(kept, word));
	if (refused.length) {
		const listed = [...kept].filter((flag) => !flag.startsWith("\\"));
		throw new InputError(
			`"${box.path}" doesn't keep ${quoted(refused)}: the mail server takes ` +
				(listed.length ? `only ${quoted(listed)} there` : "no keywords there"),
		);
	}
	return { ...change, add: change.add.map((word) => [...kept].find((flag) => isSame(flag, word)) ?? word) };
}

/**
 * What the server didn't do of a change that it answered with OK.
 *
 * @param client The connected client.
 * @param box The open folder: on Gmail its own label isn't among an email's labels there.
 * @param msg The email as fetched after the change, with its flags, and on Gmail its labels.
 * @param change The change, as checkChange gave it.
 * @return The words that are still missing or still there; none when all was done.
 */
export function notKept(
	client: ImapFlow,
	box: MailboxObject,
	msg: Pick<FetchMessageObject, "flags" | "labels">,
	change: KeywordChange,
): string[] {
	const isLabels = keywordForm(client) === "gmail_labels";
	const now = isLabels ? [...(msg.labels ?? []), box.path] : [...(msg.flags ?? [])];
	return [...change.add.filter((word) => !hasFlag(now, word)), ...change.remove.filter((word) => hasFlag(now, word))];
}
