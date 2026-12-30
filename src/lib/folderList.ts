/**
 * IMAP Email MCP Server (Enterprise Fork): the account's folders as list_folders gives them, with how many messages and
 * unread ones each has when that is asked for (B75).
 *
 * @license MIT
 */

import type { ImapFlow, ListResponse } from "imapflow";

import { ImapError } from "./errors.ts";
import { hasFlag } from "./format.ts";
import { hasCap } from "./imapClient.ts";
import { askedToWait, serverSaid } from "./refusals.ts";

/** What STATUS is asked for. It opens no folder, so it changes nothing on the server. */
const COUNTED = { messages: true, unseen: true };

/** A folder's counts, or why there are none: a folder that couldn't be counted is never shown as empty. */
type FolderCounts =
	| { messages: number; unseen: number; counts_error?: never }
	| { counts_error: string; messages?: never; unseen?: never };

/** One folder: its path, its special use where known, whether it can be opened, and its counts when they were asked for. */
export type FolderEntry = { path: string; special_use: string | undefined; selectable: boolean } & (
	FolderCounts | { [Name in keyof FolderCounts]?: never }
);

/**
 * The counts in a STATUS answer.
 *
 * @param status The answer as imapflow gives it: false or undefined for none. A number that the server left out, or that
 *   can't be one, is missing in it.
 * @return Both counts; null unless both are there.
 */
function countsIn(status: ListResponse["status"] | false): FolderCounts | null {
	if (!status) return null;
	const { messages, unseen } = status;
	return typeof messages === "number" && typeof unseen === "number" ? { messages, unseen } : null;
}

/**
 * List the account's folders.
 *
 * With `counts` each selectable folder's come from STATUS: in the one LIST where the server can do that (LIST-STATUS, as
 * Gmail and Dovecot can), else, and for a folder that LIST gave none for, by one STATUS for each folder, one after another.
 *
 * @param client The connected client.
 * @param counts Whether to count each folder's messages and unread ones.
 * @return A promise of the folders, in imapflow's order. `special_use` is undefined when imapflow knows none, and
 *   `selectable` is false only for a folder flagged \Noselect, in any letter case; such a folder has no counts. When the server
 *   asks to wait, the folders not counted yet all say so, and it isn't asked again. Rejects as imapflow's list rejects, and
 *   with an ImapError when the connection is lost while counting.
 */
export async function listFolders(client: ImapFlow, counts: boolean): Promise<FolderEntry[]> {
	const boxes = await client.list(counts && hasCap(client, "LIST-STATUS") ? { statusQuery: COUNTED } : {});
	const entries: FolderEntry[] = [];
	let waiting: string | undefined;
	/**
	 * One folder's counts: those that came with LIST, else STATUS's.
	 *
	 * @param box The folder, as listed.
	 * @return A promise of the counts, or why there are none. Rejects when the connection is lost.
	 */
	const count = async (box: ListResponse): Promise<FolderCounts> => {
		const listed = countsIn(box.status);
		if (listed) return listed;
		if (waiting) return { counts_error: waiting };
		const status = await client.status(box.path, COUNTED).catch((err: unknown): false => {
			// imapflow throws only for a folder that isn't there any more; every other failure is its `false`.
			if (!client.usable) throw err;
			return false;
		});
		if (!client.usable)
			throw new ImapError("The connection to the mail server was lost while the folders were counted");
		waiting = askedToWait(client, "STATUS")?.message;
		return (
			countsIn(status) ?? {
				counts_error: waiting ?? `the server gave no counts for this folder${serverSaid(client, "STATUS")}`,
			}
		);
	};
	for (const box of boxes) {
		const selectable = !hasFlag(box.flags, "\\Noselect");
		entries.push({
			path: box.path,
			special_use: box.specialUse || undefined,
			selectable,
			...(counts && selectable ? await count(box) : {}),
		});
	}
	return entries;
}
