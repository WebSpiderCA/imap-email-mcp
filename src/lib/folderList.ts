/**
 * IMAP Email MCP Server (Enterprise Fork): the account's folders as list_folders gives them, with how many messages and
 * unread ones each has when that is asked for (B75).
 *
 * @license MIT
 */

import type { ImapFlow, ListResponse } from "imapflow";
// imapflow's own reading of a STATUS answer (package export ./lib/*.js): a number that can't be one is left out.
import { parseStatusList } from "imapflow/lib/commands/status-fields.js";

import { getErrorMessage, ImapError } from "./errors.ts";
import { openFolder } from "./folderCommands.ts";
import { hasFlag } from "./format.ts";
import { hasCap } from "./imapClient.ts";
import { keywordForm } from "./keywords.ts";
import { askedToWait, isThrottled, messageWithoutAdvice, serverSaid, wasRefused } from "./refusals.ts";
import { type FolderOwner, listShared, ownerOf } from "./sharedFolders.ts";

/** What STATUS is asked for. It opens no folder, so it changes nothing on the server. */
const COUNTED = { messages: true, unseen: true };

/** What a STATUS answer has of the two; a number that the server left out, or that can't be one, is missing. */
type StatusAnswer = { messages?: number | undefined; unseen?: number | undefined };

/** A folder's counts, or why there are none: a folder that couldn't be counted is never shown as empty. */
type FolderCounts =
	| { messages: number; unseen: number; counts_error?: never }
	| { counts_error: string; messages?: never; unseen?: never };

/** The keywords that a folder's emails can have, as the server lists them, or why they aren't known. */
type FolderKeywords = { keywords?: string[]; keywords_error?: string };

/** The most folders whose keywords are read in one call: each has to be opened for it. */
export const MAX_KEYWORD_FOLDERS = 100;

/**
 * One folder: its path, its special use where known, whether it can be opened, whose it is when it isn't the account's own,
 * and its counts when they were asked for.
 */
export type FolderEntry = {
	path: string;
	special_use: string | undefined;
	selectable: boolean;
	owner?: FolderOwner;
} & (FolderCounts | { [Name in keyof FolderCounts]?: never }) &
	FolderKeywords;

/** An untagged answer as imapflow's parser has it. */
type Untagged = { attributes?: unknown[] };

/**
 * imapflow's exec, which runs one command and gives its untagged answers to handlers; imapflow marks it internal, so its
 * published types leave it out. `next` lets the next command's answers be read.
 */
type ExecClient = {
	exec: (
		command: string,
		attributes: unknown[],
		options: { untagged: Record<string, (untagged: Untagged) => Promise<void>> },
	) => Promise<{ next: () => void }>;
};

/** A folder's name as the server writes it, which is how a STATUS answer names it; INBOX counts in any case. */
const wireName = (name: string): string => (name.toUpperCase() === "INBOX" ? "INBOX" : name);

/** Fails when the connection is gone: imapflow gives that as a plain false, as it does a refusal. */
function requireConnection(client: ImapFlow): void {
	if (!client.usable) throw new ImapError("The connection to the mail server was lost while the folders were counted");
}

/**
 * Ask for all folders' counts in one command (LIST-STATUS, RFC 5819). imapflow's list can do that too, but it then asks
 * for each folder by itself when the server refuses, whatever the server says to that.
 *
 * @param client The connected client, whose server has LIST-STATUS.
 * @param boxes The folders, as listed; an answer for any other one is passed over.
 * @return A promise of the answers by wireName: none when the server refuses the command. Rejects when the connection is lost.
 */
async function statusOfAll(client: ImapFlow, boxes: readonly ListResponse[]): Promise<Map<string, StatusAnswer>> {
	const names = new Set(boxes.map((box) => wireName(box.pathAsListed)));
	const answers = new Map<string, StatusAnswer>();
	const items = ["MESSAGES", "UNSEEN"].map((value) => ({ type: "ATOM", value }));
	const all = ["", "*", { type: "ATOM", value: "RETURN" }, [{ type: "ATOM", value: "STATUS" }, items]];
	/**
	 * Keeps one folder's answer.
	 *
	 * @param untagged The STATUS answer: the folder's name, and the items with their values.
	 * @return A promise that resolves once it is kept, as imapflow wants of a handler.
	 */
	const keep = async (untagged: Untagged): Promise<void> => {
		const { attributes = [] } = untagged;
		const [name, list] = attributes as [{ value?: unknown } | null | undefined, unknown];
		// A name sent as a literal is a Buffer.
		const folder = wireName(String(name?.value ?? ""));
		if (!names.has(folder) || !Array.isArray(list)) return;
		const answer: Record<string, unknown> = {};
		parseStatusList(list, (key: string, value: unknown) => {
			answer[key] = value;
		});
		answers.set(folder, answer);
	};
	try {
		const response = await (client as unknown as ExecClient).exec("LIST", all, { untagged: { STATUS: keep } });
		response.next();
		return answers;
	} catch (err) {
		// Refused (listFolders asks whether it was a request to wait), or lost.
		if (!wasRefused(client, "LIST")) throw err;
		return new Map();
	}
}

/**
 * Add to each folder that can be opened the keywords that the server lists for it (FLAGS), as it opens read-only. A folder's
 * PERMANENTFLAGS would say which can be kept, but it has none when it is open read-only.
 *
 * @param client The connected client.
 * @param entries The folders; `keywords` or `keywords_error` is set on them.
 * @return A promise that resolves when all are read, or the server asked to wait. Rejects when the connection is lost.
 */
async function addKeywords(client: ImapFlow, entries: FolderEntry[]): Promise<void> {
	let waiting: string | undefined;
	for (const [i, entry] of entries.filter(({ selectable }) => selectable).entries()) {
		if (waiting !== undefined || i >= MAX_KEYWORD_FOLDERS) {
			entry.keywords_error =
				waiting ?? `not read: only the first ${MAX_KEYWORD_FOLDERS} folders are opened for their keywords`;
			continue;
		}
		try {
			const { flags } = await openFolder(client, entry.path, { readOnly: true });
			entry.keywords = [...(flags ?? [])].filter((flag) => !flag.startsWith("\\"));
		} catch (err) {
			if (!client.usable) throw err;
			// Also when it was the LIST that imapflow sends before it opens a folder it doesn't know.
			waiting = isThrottled(err) ? String(getErrorMessage(err)) : undefined;
			entry.keywords_error = waiting ?? messageWithoutAdvice(err);
		}
	}
}

/**
 * List the account's folders, then those outside its own tree that it can see (listShared).
 *
 * With `counts` each selectable folder's come from STATUS: in one command for all where the server can do that (LIST-STATUS,
 * as Gmail and Dovecot can), else, and for a folder left out of that answer, by one STATUS for each folder, one after another.
 *
 * @param client The connected client.
 * @param counts Whether to count each folder's messages and unread ones.
 * @param keywords Whether to give each folder's keywords too (addKeywords).
 * @return A promise of the folders, in imapflow's order. `special_use` is undefined when imapflow knows none, and
 *   `selectable` is false only for a folder flagged \Noselect, in any letter case, and for one outside the account's own tree
 *   whose path also means one of the account's own; such a folder has no counts. When the server
 *   asks to wait, the folders not counted yet all say so, and it isn't asked again. Rejects as imapflow's list and listShared reject, and
 *   when the connection is lost while counting.
 */
export async function listFolders(client: ImapFlow, counts: boolean, keywords = false): Promise<FolderEntry[]> {
	const listed = await client.list();
	const own = listed.filter((box) => ownerOf(client, box.path) === undefined);
	const shared = await listShared(client, listed);
	const boxes = [...own, ...shared.map(({ box }) => box)];
	const answers = counts && hasCap(client, "LIST-STATUS") ? await statusOfAll(client, boxes) : new Map<string, never>();
	let waiting = counts ? askedToWait(client, "LIST")?.message : undefined;
	/**
	 * One folder's counts: those that came for all, else STATUS's.
	 *
	 * @param box The folder, as listed.
	 * @return A promise of the counts, or why there are none. Rejects when the connection is lost.
	 */
	const count = async (box: ListResponse): Promise<FolderCounts> => {
		let answer: StatusAnswer | false | undefined = answers.get(wireName(box.pathAsListed));
		let words = "";
		if (!answer) {
			if (waiting) return { counts_error: waiting };
			answer = await client.status(box.path, COUNTED).catch((err: unknown): false => {
				// imapflow throws only for a folder that isn't there any more; every other failure is its `false`.
				if (!client.usable) throw err;
				return false;
			});
			requireConnection(client);
			waiting = askedToWait(client, "STATUS")?.message;
			words = serverSaid(client, "STATUS");
		}
		const { messages, unseen } = answer || {};
		if (messages !== undefined && unseen !== undefined) return { messages, unseen };
		return { counts_error: waiting ?? `the server gave no counts for this folder${words}` };
	};
	const entries: FolderEntry[] = [];
	/** Adds one folder. */
	const add = async (box: ListResponse, canOpen: boolean, owner?: FolderOwner): Promise<void> => {
		const selectable = canOpen && !hasFlag(box.flags, "\\Noselect");
		entries.push({
			path: box.path,
			special_use: (!owner && box.specialUse) || undefined,
			selectable,
			...(owner ? { owner } : {}),
			...(counts && selectable ? await count(box) : {}),
		});
	};
	for (const box of own) await add(box, true);
	for (const { box, owner, isClear } of shared) await add(box, isClear, owner);
	// Gmail keeps no keywords: its labels are the folders.
	if (keywords && keywordForm(client) === "imap_keywords") await addKeywords(client, entries);
	return entries;
}
