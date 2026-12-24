/**
 * IMAP Email MCP Server (Enterprise Fork): opening a folder and saving a message in one, with an error that names the folder
 * when the mail server refuses.
 *
 * @license MIT
 */

import type { ImapFlow } from "imapflow";

import { getErrorField, ImapError } from "./errors.ts";

/** Whether imapflow's error is the server's own NO or BAD to a command, which it words only as "Command failed". */
const isRefusal = (err: unknown): boolean => getErrorField(err, "message") === "Command failed";

/**
 * Open a folder, with an error that names it when the server refuses: a mistyped name is the commonest reason. The
 * server's own text isn't quoted.
 *
 * @param client The connected client.
 * @param folder The folder, as the call or a setting names it.
 * @param options imapflow's: `readOnly` for EXAMINE, which changes nothing in the folder.
 * @return A promise of the folder as imapflow describes it. Rejects with an ImapError, imapflow's its cause, when the server
 *   refuses to open it, and with imapflow's error otherwise.
 */
export async function openFolder(
	client: Pick<ImapFlow, "mailboxOpen">,
	folder: string,
	options?: Parameters<ImapFlow["mailboxOpen"]>[1],
): ReturnType<ImapFlow["mailboxOpen"]> {
	try {
		return await client.mailboxOpen(folder, options);
	} catch (err) {
		if (!isRefusal(err)) throw err;
		throw new ImapError(
			`Could not open the folder "${folder}": the mail server refused. Check its name (list_folders has them all)`,
			{ cause: err },
		);
	}
}

/**
 * Save a message in a folder (APPEND), with an error that says so when the server refuses.
 *
 * @param client The connected client.
 * @param folder The folder, by its path as listed or set.
 * @param message The message's bytes, its `flags` and its internal `date`.
 * @param refused What the error says when the server refuses, such as `Server refused to save the draft in "Drafts"`.
 * @return A promise of imapflow's answer, or false when the connection isn't logged in. Rejects with an ImapError, imapflow's
 *   its cause, when the server refuses, saying that the mailbox is full when the server gave that code, or when the message
 *   is over the size that it takes (imapflow then doesn't send it); and with imapflow's error otherwise.
 */
export async function saveMessage(
	client: Pick<ImapFlow, "append">,
	folder: string,
	{ raw, flags, date }: { raw: Buffer; flags: string[]; date: Date },
	refused: string,
): ReturnType<ImapFlow["append"]> {
	try {
		return await client.append(folder, raw, flags, date);
	} catch (err) {
		const code = getErrorField(err, "serverResponseCode");
		if (!isRefusal(err) && code !== "APPENDLIMIT") throw err;
		const why =
			code === "OVERQUOTA"
				? ": the mailbox is full"
				: code === "APPENDLIMIT"
					? ": it is larger than the server takes"
					: "";
		throw new ImapError(`${refused}${why}`, { cause: err });
	}
}
