/**
 * IMAP Email MCP Server (Enterprise Fork): where the email with a Message-ID is (B77), for get_email.
 *
 * @license MIT
 */

import type { FetchMessageObject, ImapFlow } from "imapflow";

import type { AccountConfig } from "../types/index.ts";
import { getErrorMessage, InputError } from "./errors.ts";
import { openFolder } from "./folderCommands.ts";
import { type FolderFailure, THREAD_ID } from "./headerThread.ts";
import { searchUids } from "./imapClient.ts";
import { copyShape, firstId, messageIdOf } from "./messageIds.ts";
import { fetchByUid } from "./messageParts.ts";
import { arrival, searchableFolders } from "./search.ts";

/** One email with the ID: where it is, when it arrived, and what copies are compared on (copyShape). */
type Copy = { folder: string; uid: number; arrived: number; shape: string };

/** Where an email is. */
type Place = { folder: string; uid: number };

/**
 * What findByMessageId adds to the email's place, each field only when there is something: `also_in`, the other emails
 * with the ID, the first to arrive first, and `also_in_not_listed`, how many more there are; `duplicate_message_id`, one
 * of them has another From, Subject or Date; `matches_not_checked`, how many emails with a similar ID weren't looked at; and
 * the folders that weren't searched, as search_emails names them.
 */
export type LookupNotes = {
	also_in?: Place[];
	also_in_not_listed?: number;
	duplicate_message_id?: true;
	matches_not_checked?: number;
	folders_failed?: FolderFailure[];
	folder_limit_reached?: true;
};

/**
 * The most emails that are checked in a folder, the lowest UIDs: the first ones that were put into it. The server also
 * finds IDs that only contain the one asked for, so a sender could put any number of them there.
 */
const MAX_CHECKED = 1000;

/** The most emails that also_in lists. */
const MAX_ALSO_IN = 20;

/** The most folders that the error for an ID that isn't found names. */
const MAX_NAMED = 20;

/**
 * Check a message_id argument.
 *
 * @param value The argument (untrusted): the ID, with or without its angle brackets.
 * @return The ID with its brackets, one that a SEARCH can take. Throws InputError for anything else.
 */
export function parseMessageId(value: string): string {
	const text = value.trim();
	const id = /[<>]/.test(text) ? text : `<${text}>`;
	if (!THREAD_ID.test(id)) {
		throw new InputError(
			"message_id must be one Message-ID such as <abc@example.com>: at most 900 characters, without spaces, quotes, backslashes or letters outside ASCII",
		);
	}
	return id;
}

/** An email's Message-ID as get_email and get_thread give it: the first in the header, or all of it where the brackets are missing. */
const idOf = (msg: FetchMessageObject): string => firstId(messageIdOf(msg)) ?? `<${messageIdOf(msg)}>`;

/**
 * The emails in one folder whose Message-ID is this one.
 *
 * @param client The connected client; the folder is opened read-only.
 * @param folder Where to look.
 * @param id The ID, one that parseMessageId gave.
 * @return A promise of the emails and `unchecked`, how many of those that the server found weren't looked at. It rejects
 *   as openFolder, searchUids and fetchByUid reject.
 */
async function copiesIn(client: ImapFlow, folder: string, id: string): Promise<{ copies: Copy[]; unchecked: number }> {
	await openFolder(client, folder, { readOnly: true });
	// Without the brackets, which a header can lack. A server searches for a part of the header, in any letter case.
	const query = { header: { "message-id": id.slice(1, -1) } };
	const uids = (await searchUids(client, query, folder)).sort((a, b) => a - b);
	const rows = await fetchByUid(client, uids.slice(0, MAX_CHECKED), { envelope: true, internalDate: true });
	return {
		copies: rows
			.filter((msg) => idOf(msg) === id)
			.map((msg) => ({ folder, uid: msg.uid, arrived: arrival(msg), shape: copyShape(msg) })),
		unchecked: Math.max(0, uids.length - MAX_CHECKED),
	};
}

/** Folders' names for an error: the first MAX_NAMED, and how many more there are. */
const named = (folders: readonly string[]): string =>
	folders.slice(0, MAX_NAMED).join(", ") +
	(folders.length > MAX_NAMED ? ` and ${folders.length - MAX_NAMED} more` : "");

/**
 * The error for an ID that no folder has.
 *
 * @param id What was looked for.
 * @param searched Every folder that could be searched.
 * @param notes The folders that weren't.
 * @return The error, which names the folders.
 */
function notFound(id: string, searched: readonly string[], notes: LookupNotes): InputError {
	const failed = notes.folders_failed?.map(({ folder }) => folder) ?? [];
	return new InputError(
		`No message with Message-ID ${id} in the ${searched.length} folders searched (${named(searched)}). ` +
			(failed.length ? `Not searched, because it failed: ${named(failed)}. ` : "") +
			(notes.matches_not_checked ? `${notes.matches_not_checked} emails with a similar ID weren't checked. ` : "") +
			(notes.folder_limit_reached ? "There are more folders than are searched. " : "") +
			"Trash, Junk and shared folders aren't searched: search_emails finds an email there, for uid and folder.",
	);
}

/**
 * Find the email with a Message-ID in the folders that search_emails searches with all_folders, INBOX first. All of them
 * are searched, also when INBOX has one: anyone can send an email with an ID that another one has, so it is the one that
 * arrived first, as in search_emails and get_thread.
 *
 * @param client The connected client; every folder is opened read-only.
 * @param config The account's config (its Trash override is read).
 * @param id The ID, one that parseMessageId gave.
 * @return A promise of the email's folder and UID, and `notes`. It rejects with InputError when no folder has it; as
 *   searchableFolders rejects; and with a folder's error when the connection is lost.
 */
export async function findByMessageId(
	client: ImapFlow,
	config: Pick<AccountConfig, "folders">,
	id: string,
): Promise<Place & { notes: LookupNotes }> {
	const { folders, more } = await searchableFolders(client, config, false);
	const copies: Copy[] = [];
	const failed: FolderFailure[] = [];
	const searched: string[] = [];
	let unchecked = 0;
	for (const folder of folders) {
		try {
			const found = await copiesIn(client, folder, id);
			copies.push(...found.copies);
			unchecked += found.unchecked;
			searched.push(folder);
		} catch (err) {
			if (!client.usable) throw err;
			failed.push({ folder, error: getErrorMessage(err) });
		}
	}
	const notes: LookupNotes = {
		...(unchecked ? { matches_not_checked: unchecked } : {}),
		...(failed.length ? { folders_failed: failed } : {}),
		...(more ? { folder_limit_reached: true } : {}),
	};
	// Those that arrived together stay in the folders' order.
	const [first, ...others] = copies.sort((a, b) => a.arrived - b.arrived);
	if (!first) throw notFound(id, searched, notes);
	const unlisted = Math.max(0, others.length - MAX_ALSO_IN);
	return {
		folder: first.folder,
		uid: first.uid,
		notes: {
			...(others.length ? { also_in: others.slice(0, MAX_ALSO_IN).map(({ folder, uid }) => ({ folder, uid })) } : {}),
			...(unlisted ? { also_in_not_listed: unlisted } : {}),
			...(others.some(({ shape }) => shape !== first.shape) ? { duplicate_message_id: true } : {}),
			...notes,
		},
	};
}
