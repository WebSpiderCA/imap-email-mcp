/**
 * IMAP Email MCP Server (Enterprise Fork): include_text (B26, B81): the texts of the messages that get_thread, list_emails
 * and search_emails list, which share one budget of characters.
 *
 * @license MIT
 */

import type { FetchMessageObject, ImapFlow } from "imapflow";

import { getErrorMessage, RebuiltError } from "./errors.ts";
import { openFolder } from "./folderCommands.ts";
import { textToShow, type TextNotes } from "./mailKinds.ts";
import { readMail } from "./mailText.ts";
import { htmlSkippedHint, messageText } from "./message.ts";
import { fetchByUid } from "./messageParts.ts";

/** The client include_text reads with: imapflow's, of which mailboxOpen, fetchAll (fetchByUid) and usable are used. */
type TextClient = Pick<ImapFlow, "mailboxOpen" | "fetchAll" | "usable">;

/** A listed message as its text is read: its folder and its UID. */
type TextEntry = { folder: string; msg: Pick<FetchMessageObject, "uid"> };

/** The characters that a call's texts may still have. messageTexts counts it down, so that several accounts can share one. */
export type TextBudget = { left: number };

/** include_text's options: `trim`, the texts trimmed; `budget`, the characters that all texts share. */
export type TextOptions = { trim: boolean; budget: TextBudget };

/**
 * A text's fields: its trim fields, as messageText gives them (none when it isn't trimmed); `html_skipped`, why HTML that
 * belongs in the text isn't in it; `has_html` for an email with HTML that has no text; and textToShow's notes (B85).
 */
type TextFields = ReturnType<typeof messageText>["fields"] & TextNotes & { html_skipped?: string; has_html?: true };

/**
 * Why a message's text was left out: over MAX_LISTED_TEXT_BYTES, past the budget, or a read that failed and why.
 * Never empty, so a text_omitted that is set is always true.
 */
type OmittedReason = "too large" | "result limit" | `failed: ${string}`;

/**
 * batchTexts' read of one message: why its text was left out, or the text (cut to the budget), its whole length and
 * its trim fields. Each variant's keys are `never` in the other, so text_omitted tells them apart.
 */
type ReadText =
	| { text_omitted: OmittedReason; text?: never; chars?: never; fields?: never }
	| { text_omitted?: never; text: string; chars: number; fields: TextFields };

/** The fields a listed message gains from include_text: why its text was left out, or the text and its fields. */
export type ShownText = { text_omitted: OmittedReason } | ({ text: string; text_truncated?: true } & TextFields);

/** messageTexts' result: each listed message's include_text fields, and whether the budget was reached. */
type MessageTexts<E> = { shown: Map<E, ShownText>; reached: boolean };

// include_text's bounds (B26): what one message's read and one batch may hold.

/** The most of a message's source include_text reads (B26); a larger message is left to get_email. */
export const MAX_LISTED_TEXT_BYTES = 1024 * 1024;

/** How many sources include_text fetches at once: at most this many MAX_LISTED_TEXT_BYTES are held. */
const TEXT_BATCH = 10;

/**
 * include_text's read of `batch` (at most TEXT_BATCH of the listed messages): each message's text, read as get_email reads
 * it (messageText, trimmed with `trim`), one folder at a time, each opened read-only (BODY.PEEK, nothing marked read).
 * The sizes are fetched first, and a message over MAX_LISTED_TEXT_BYTES gets text_omitted: "too large" without its
 * source fetched; then at most MAX_LISTED_TEXT_BYTES + 1 bytes of each other source. One that can't be read gets
 * text_omitted: "failed: <why>" and the others still come back; a lost connection is an error. Each text is kept to
 * `budget` characters (no message gets more), with its length in `chars` to tell a cut. The source is the sender's:
 * parsed as data, never acted on.
 *
 * @param client The IMAP client, connected.
 * @param batch The listed messages to read.
 * @param options `trim` (the texts trimmed) and `budget` (the most characters of each text kept).
 * @return A promise of a map with an entry for every message of the batch. An open, a FETCH or a parse that fails
 *   gives its messages text_omitted: "failed: <its message>" (a message the server gave no source for, "failed: the
 *   server gave no source for it"); it rejects with the open's or FETCH's error instead when the connection is no
 *   longer usable after it, and with a RebuiltError when the folder was rebuilt since it was listed.
 */
async function batchTexts<E extends TextEntry>(
	client: TextClient,
	batch: readonly E[],
	{ trim, budget }: { trim: boolean; budget: number },
): Promise<Map<E, ReadText>> {
	const read = new Map<E, ReadText>();
	/** Records why a message's text couldn't be read. */
	const failed = (c: E, err: unknown): Map<E, ReadText> =>
		read.set(c, { text_omitted: `failed: ${getErrorMessage(err)}` });
	for (const f of new Set(batch.map((c) => c.folder))) {
		const here = batch.filter((c) => c.folder === f);
		try {
			await openFolder(client, f, { readOnly: true });
			const sizes = new Map<number, number | undefined>();
			for (const row of await fetchByUid(
				client,
				here.map((c) => c.msg.uid),
				{ size: true },
			)) {
				sizes.set(row.uid, row.size);
			}
			const wanted: E[] = [];
			for (const c of here) {
				// imapflow leaves the size out when the server gives none: undefined is never over the limit.
				if ((sizes.get(c.msg.uid) ?? 0) > MAX_LISTED_TEXT_BYTES) read.set(c, { text_omitted: "too large" });
				else wanted.push(c);
			}
			const rows = new Map<number, FetchMessageObject>();
			if (wanted.length) {
				const query = { size: true, source: { maxLength: MAX_LISTED_TEXT_BYTES + 1 } };
				for (const row of await fetchByUid(
					client,
					wanted.map((c) => c.msg.uid),
					query,
				))
					rows.set(row.uid, row);
			}
			for (const c of wanted) {
				const row = rows.get(c.msg.uid);
				if (!row?.source) {
					failed(c, "the server gave no source for it");
				} else if (
					(row.size !== undefined && row.size > MAX_LISTED_TEXT_BYTES) ||
					row.source.length > MAX_LISTED_TEXT_BYTES
				) {
					read.set(c, { text_omitted: "too large" });
				} else {
					try {
						const mailText = await readMail(row.source);
						const { mail, htmlSkipped } = mailText;
						const { text: whole, notes } = await textToShow(mailText);
						const { text, fields } = messageText({ text: whole, subject: mail.subject }, { trim });
						const html = {
							...(htmlSkipped ? { html_skipped: htmlSkippedHint(htmlSkipped) } : {}),
							...notes,
							...(mail.html && !whole.trim() ? { has_html: true as const } : {}),
						};
						// A slice of a string keeps the whole string in memory, and a batch of texts made from HTML can be very long.
						const kept = Buffer.from(text.slice(0, budget), "utf16le").toString("utf16le");
						read.set(c, { text: kept, chars: text.length, fields: { ...fields, ...html } });
					} catch (err) {
						failed(c, err);
					}
				}
				rows.delete(c.msg.uid);
			}
		} catch (err) {
			if (!client.usable || err instanceof RebuiltError) throw err;
			for (const c of here) if (!read.has(c)) failed(c, err);
		}
	}
	return read;
}

/**
 * The text of each listed message (`newest`, newest first; batchTexts) over the connection that the listing holds. The
 * texts share `budget`, filled newest first: the message that overflows it is cut to fit (text_truncated: true), every
 * older one gets text_omitted: "result limit" (even one batchTexts found too large or failed: the limit comes first), and
 * `reached` says so. The messages are read TEXT_BATCH at a time (at most TEXT_BATCH MAX_LISTED_TEXT_BYTES held), and no
 * further batch once the budget is spent (the batch that spends it was read whole).
 *
 * @param client The IMAP client, connected.
 * @param newest The listed messages, newest first.
 * @param options `trim` (the texts trimmed) and `budget`, from which the characters given are taken.
 * @return A promise of `shown`, which maps each entry of `newest` to the fields its message gains, and `reached`. It
 *   rejects as batchTexts rejects (a failure that leaves the connection unusable).
 */
export async function messageTexts<E extends TextEntry>(
	client: TextClient,
	newest: readonly E[],
	{ trim, budget }: TextOptions,
): Promise<MessageTexts<E>> {
	const shown = new Map<E, ShownText>();
	let reached = false;
	for (let i = 0; i < newest.length; i += TEXT_BATCH) {
		const batch = newest.slice(i, i + TEXT_BATCH);
		const read =
			budget.left > 0 ? await batchTexts(client, batch, { trim, budget: budget.left }) : new Map<E, ReadText>();
		for (const c of batch) {
			if (budget.left === 0) {
				shown.set(c, { text_omitted: "result limit" });
				reached = true;
				continue;
			}
			// Defensive: batchTexts sets every entry of its batch, or throws.
			const r: ReadText = read.get(c) ?? { text_omitted: "failed: not read" };
			if (r.text_omitted) shown.set(c, r);
			else if (r.chars <= budget.left) {
				shown.set(c, { text: r.text, ...r.fields });
				budget.left -= r.chars;
			} else {
				shown.set(c, { text: r.text.slice(0, budget.left), text_truncated: true, ...r.fields });
				budget.left = 0;
				reached = true;
			}
		}
	}
	return { shown, reached };
}
