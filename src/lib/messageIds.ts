/**
 * IMAP Email MCP Server (Enterprise Fork): message IDs in header text: the IDs a header lists, and the ones a reply can
 * name; a fetched message's Message-ID, and what two copies of one are compared on.
 *
 * @license MIT
 */

import type { FetchMessageObject } from "imapflow";
import { formatAddresses, isoDate } from "./format.ts";

/**
 * A fetched message as messageIdOf and copyShape read it: only imapflow's envelope (search.ts, send.ts and thread.ts
 * pass their fetched rows). Its text is untrusted: an ID is only compared, never interpreted.
 */
type Fetched = Pick<FetchMessageObject, "envelope">;

/**
 * The message IDs a header's text lists: each `<…>` with no `<`, `>` or white space inside (so an ID with a line break
 * in it is never one), in the order they appear, duplicates kept. The text comes from the message (untrusted): an ID is
 * only matched here, never interpreted.
 *
 * @param value The header's text, a list of texts (mailparser's References), joined with spaces, or nothing. Header
 *   values arrive untyped (imapflow's envelope, mailparser's headers), so any other value is read as `String(value)`.
 * @return The IDs with their angle brackets; `[]` when the value is empty or nothing, or lists none. A value that
 *   `String` can't convert (an object with no `toString`, which no header value is) throws TypeError.
 */
export function extractMessageIds(value: unknown): string[] {
	if (!value) return [];
	const s = Array.isArray(value) ? value.join(" ") : String(value);
	return s.match(/<[^<>\s]+>/g) || [];
}

/**
 * The most bytes a message ID a reply names may have: at most 900, so no header line passes RFC 5322's 998 (R2.2, SE4,
 * SE7).
 */
const MAX_REPLY_ID_BYTES = 900;

/**
 * Whether a message ID (one extractMessageIds found) can be named in a reply's In-Reply-To or References, or reported as
 * get_thread's message_id and in_reply_to: at most 900 bytes (MAX_REPLY_ID_BYTES), so no header line passes RFC 5322's
 * 998 (R2.2, SE4, SE7), and no control or format character (\p{Cf}: a bidi override or a zero-width character would
 * show an ID other than the one it is, as the forwarded block's header lines already drop them; 2.2's R2.2 fix check).
 * Non-ASCII IDs (RFC 6532), quotes and backslashes are kept, as replies kept them before (D33's check); only a forward's
 * X-Forwarded-Message-Id is printable ASCII (FORWARDED_ID).
 *
 * @param id The message ID, from the message (untrusted).
 * @return `true` when a reply can name it, `false` when it is longer than 900 bytes in UTF-8 or holds a control
 *   (\p{Cc}) or format (\p{Cf}) character.
 */
export const replyableId = (id: string): boolean =>
	Buffer.byteLength(id) <= MAX_REPLY_ID_BYTES && !/[\p{Cc}\p{Cf}]/u.test(id);

/**
 * The first message ID in a header's text that a reply can name (replyableId: at most 900 bytes).
 *
 * @param value The header's text, a list of texts, or nothing, as extractMessageIds takes it.
 * @return The ID with its angle brackets, or `undefined` when the text lists none that replyableId passes. A value
 *   that `String` can't convert throws TypeError, as in extractMessageIds.
 */
export const firstId = (value: unknown): string | undefined => extractMessageIds(value).find(replyableId);

/**
 * Where a comment ends (RFC 5322: in parentheses, also one in another, with `\\` before a literal one).
 *
 * @param text The header's text.
 * @param start The index of its opening parenthesis.
 * @return The index after the closing one; -1 when it is never closed.
 */
function commentEnd(text: string, start: number): number {
	let depth = 0;
	for (let i = start; i < text.length; i++) {
		const one = text[i];
		if (one === "\\") i++;
		else if (one === "(") depth++;
		else if (one === ")" && --depth === 0) return i + 1;
	}
	return -1;
}

/**
 * A header's text without its comments.
 *
 * @param text The header's text.
 * @return The text with a space for each comment. Parentheses in angle brackets stay; with one that is never closed, so does all.
 */
export function withoutComments(text: string): string {
	let out = "";
	// Looked up once: a search from each "<" of very many would take minutes.
	const lastClose = text.lastIndexOf(">");
	for (let i = 0; i < text.length;) {
		const one = text[i]!;
		let end = i + 1;
		if (one === "<" && i < lastClose) end = text.indexOf(">", i) + 1;
		else if (one === "(") end = commentEnd(text, i);
		if (end === -1) return text;
		out += one === "(" ? " " : text.slice(i, end);
		i = end;
	}
	return out;
}

/**
 * What a header's text is made of, for listedIds: an ID in angle brackets; one without them, whose part before the @ can have
 * parentheses, and is as long as one that a reply can name; an encoded word; and any other word or character.
 */
const ID_PARTS =
	/(<[^<>\s]+>)|([^\s<>(@][^\s<>@]{0,899}@[^\s<>()]+)|(=\?[^\s<>?]+\?[bq]\?[^\s<>?]*\?=)|[^\s<>(]+|[^]/giy;

/**
 * Whether an encoded word has an @ in it, so that it can be a whole ID.
 *
 * @param word The word, as the header has it, with its charset and encoding.
 * @return True when it has one, as itself or encoded.
 */
function hasEncodedAt(word: string): boolean {
	const [, , encoding, text = ""] = word.split("?");
	return encoding?.toLowerCase() === "b" ? Buffer.from(text, "base64").includes("@") : /@|=40/.test(text);
}

/**
 * The IDs in a header's text, also those without angle brackets, which some programs leave out.
 *
 * @param text The header's text, as it is written.
 * @return Each with its angle brackets, in order; none of a comment, and no word without an @. After a comment that is never closed
 *   only those in brackets.
 */
export function listedIds(text: string): string[] {
	const ids: string[] = [];
	ID_PARTS.lastIndex = 0;
	while (ID_PARTS.lastIndex < text.length) {
		const at = ID_PARTS.lastIndex;
		if (text[at] === "(") {
			const end = commentEnd(text, at);
			if (end === -1) return [...ids, ...extractMessageIds(text.slice(at))];
			ID_PARTS.lastIndex = end;
			continue;
		}
		// Every character is a part of one.
		const [, whole, bare, encoded] = ID_PARTS.exec(text)!;
		const word = bare?.replace(/[,;]+$/, "") ?? (encoded && hasEncodedAt(encoded) ? encoded : undefined);
		if (whole) ids.push(whole);
		else if (word) ids.push(`<${word}>`);
	}
	return ids;
}

/**
 * An email's own ID, as get_email gives it and finds it by: the one that get_thread gives (firstId), or where the header has
 * none in angle brackets, or only longer ones, the first of listedIds, or else its first word.
 *
 * @param value The Message-ID header's text, or nothing.
 * @return The ID with its angle brackets, without a comment or anything else after it; `undefined` when the text is empty.
 */
export function ownId(value: unknown): string | undefined {
	// A comment can have an address in angle brackets of its own. What is in brackets is taken whole: an ID can have parentheses.
	const written = String(value ?? "");
	const text = withoutComments(written);
	const first = firstId(text) ?? listedIds(written)[0];
	if (first !== undefined) return first;
	const word = text.replace(/[<>]/g, " ").trim().split(/\s+/)[0];
	return word ? `<${word}>` : undefined;
}

/**
 * A fetched message's Message-ID, trimmed, or '' without one.
 *
 * @param msg The fetched message (its envelope is read).
 * @return The envelope's Message-ID as `String` writes it, trimmed; `''` when there is no envelope or no Message-ID
 *   (or only white space).
 */
export const messageIdOf = (msg: Fetched): string =>
	msg.envelope?.messageId ? String(msg.envelope.messageId).trim() : "";

/**
 * What copies of one Message-ID are compared on: From, Subject and Date as listed. get_thread and an all_folders search
 * (R2.2, SE1; B20) treat copies with the same shape as one message (Gmail's labels) and flag the others
 * duplicate_message_id.
 *
 * @param msg The fetched message (its envelope's From, Subject and Date are read).
 * @return A JSON array of the From as formatAddresses writes it, the Subject, and the Date as isoDate writes it, each
 *   `""` when it is missing, so two copies have the same shape exactly when the strings are equal.
 */
export const copyShape = (msg: Fetched): string =>
	JSON.stringify([
		formatAddresses(msg.envelope?.from) ?? "",
		msg.envelope?.subject ?? "",
		isoDate(msg.envelope?.date) ?? "",
	]);
