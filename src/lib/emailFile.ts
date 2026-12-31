/**
 * IMAP Email MCP Server (Enterprise Fork): one whole email saved as a file (B107).
 *
 * @license MIT
 */

import type { ImapFlow } from "imapflow";

import type { AttachmentFolder } from "./attachmentFolder.ts";
import { leastSize, roomProblem, storeReceived } from "./attachments.ts";
import { ImapError, InputError } from "./errors.ts";
import { safeFileName } from "./fileNames.ts";

/** What of imapflow is used. */
type FetchClient = Pick<ImapFlow, "fetchOne">;

/** The account's settings that are read. */
type EmailFileConfig = Parameters<typeof storeReceived>[0];

/** save_email's result: which email it was, and the file (storeReceived's fields). */
type SavedEmail = { uid: number; folder: string; saved_as: string; size: number; mark_failed?: string };

/** The ending of an email's file: mail programs open it. */
const EMAIL_ENDING = ".eml";

/** The name of an email without a subject, after its date. */
const NO_SUBJECT = "no subject";

/** As many characters of the subject as are looked at for the name, which has room for fewer. */
const SUBJECT_CHARS = 200;

/**
 * The name an email is saved under: the day it arrived (UTC) and its subject, made safe as an attachment's name is.
 *
 * @param received When the email arrived; undefined when the server didn't say.
 * @param subject Its subject (the sender's text), if it has one.
 * @return One plain file name that ends in `.eml`.
 */
export function emailFileName(received: Date | undefined, subject: string | undefined): string {
	const isDate = received !== undefined && !Number.isNaN(received.getTime());
	const day = isDate ? `${received.toISOString().slice(0, "2026-01-01".length)} ` : "";
	// A slash in a subject is no path: safeFileName would keep only what is after it, and after a full-width one, which its
	// normalization makes a plain one.
	const start = [...(subject ?? "")].slice(0, SUBJECT_CHARS).join("").normalize("NFKC");
	const about = start.replace(/[\\/]/g, "-").trim();
	const name = safeFileName(`${day}${about || NO_SUBJECT}${EMAIL_ENDING}`);
	// Without a day before it, a subject of which nothing is left (dots, colons) takes the ending's dot with it.
	return name.endsWith(EMAIL_ENDING) ? name : `${NO_SUBJECT}${EMAIL_ENDING}`;
}

/**
 * Save an email into received/ as the server has it, byte for byte, headers and attachments included. Its size is looked at
 * first, so that one that is too large isn't fetched. It is read with BODY.PEEK: it isn't marked as read.
 *
 * @param client The connection, with the email's folder open read-only.
 * @param config The account's config: MAX_ATTACHMENT_BYTES, MAX_RECEIVED_BYTES, and the settings only tests set.
 * @param received The account's attachment folder.
 * @param folder The email's folder, as the result names it.
 * @param uid Its UID: one validated UID.
 * @return A promise of the file's name and size. It rejects with InputError when the folder has no such email, or when it is too
 *   large or received/ has no room; with ImapError when the server gives no content or the file can't be written; with FolderChanged when
 *   ATTACHMENT_DIR or received/ changed; and with imapflow's error when a FETCH fails.
 */
export async function saveEmail(
	client: FetchClient,
	config: EmailFileConfig,
	received: AttachmentFolder,
	folder: string,
	uid: number,
): Promise<SavedEmail> {
	const max = config.maxAttachmentBytes;
	const which = `UID ${uid} in "${folder}"`;
	const limit = `the most is ${max} bytes (MAX_ATTACHMENT_BYTES)`;
	const call = { saved: 0, max };
	/** The error for an email that has no room, or whose file couldn't be written. */
	const notSaved = (why: { refused: string } | { failed: string }): Error =>
		"refused" in why
			? new InputError(`${which} wasn't saved: ${why.refused}`)
			: new ImapError(`${which} wasn't saved: ${why.failed}`);

	const head = await client.fetchOne(
		String(uid),
		{ uid: true, size: true, envelope: true, internalDate: true },
		{ uid: true },
	);
	if (!head) throw new InputError(`No message with UID ${uid} in "${folder}"`);
	if (head.size !== undefined && head.size > max) {
		throw notSaved({ refused: `it is ${head.size} bytes; ${limit}` });
	}
	const noRoom = roomProblem(config, received, leastSize({ encoding: undefined, size: head.size }), call);
	if (noRoom) throw notSaved(noRoom);

	const body = await client.fetchOne(String(uid), { uid: true, source: { maxLength: max + 1 } }, { uid: true });
	if (!body || !body.source) throw new ImapError(`The server returned no content for ${which}`);
	if (body.source.length > max) throw notSaved({ refused: `it is over ${max} bytes; ${limit}` });

	const { internalDate, envelope } = head;
	const arrived = internalDate === undefined ? undefined : new Date(internalDate);
	const data = { chunks: [body.source], length: body.source.length };
	const stored = await storeReceived(config, received, emailFileName(arrived, envelope?.subject), data, call);
	if (!("saved_as" in stored)) throw notSaved(stored);
	const { saved_as, size, mark_failed } = stored;
	return { uid, folder, saved_as, size, ...(mark_failed !== undefined ? { mark_failed } : {}) };
}
