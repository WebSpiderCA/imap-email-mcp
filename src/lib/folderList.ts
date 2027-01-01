/**
 * IMAP Email MCP Server (Enterprise Fork): the account's folders as list_folders gives them, with how many messages and
 * unread ones each has when that is asked for (B75).
 *
 * @license MIT
 */

import type { ImapFlow, ListResponse } from "imapflow";
// imapflow's own reading of a STATUS answer (package export ./lib/*.js): a number that can't be one is left out.
import { parseStatusList } from "imapflow/lib/commands/status-fields.js";
import { decodePath, encodePath, getStatusCode } from "imapflow/lib/tools.js";

import { getErrorField, getErrorMessage } from "./errors.ts";
import { openFolder } from "./folderCommands.ts";
import { hasFlag } from "./format.ts";
import { hasCap } from "./imapClient.ts";
import { keywordForm } from "./keywords.ts";
import { askedToWait, isRefusal, isThrottled, messageWithoutAdvice, refusalWords, wasRefused } from "./refusals.ts";
import { type FolderOwner, isGone, isOthersRoot, listShared, ownerOf } from "./sharedFolders.ts";

/** What STATUS is asked for. It opens no folder, so it changes nothing on the server. */
const COUNTED = ["MESSAGES", "UNSEEN"].map((value) => ({ type: "ATOM", value }));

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

/** An answer as imapflow's parser has it; `command` is OK, NO or BAD in one that ends a command. */
type Answered = { command?: string; attributes?: unknown[] };

/**
 * imapflow's exec, which runs one command and gives its untagged answers to handlers; imapflow marks it internal, so its
 * published types leave it out. `next` lets the next command's answers be read.
 */
type ExecClient = {
	exec: (
		command: string,
		attributes: unknown[],
		options: { untagged: Record<string, (untagged: Answered) => Promise<void>> },
	) => Promise<{ next: () => void; response: Answered }>;
};

/** Why a folder has no counts, when nothing more is known. */
const NO_COUNTS = "the server gave no counts for this folder";

/** A folder's name in a STATUS answer, as paths are compared; INBOX counts in any case. */
const pathName = (name: string): string => (name.toUpperCase() === "INBOX" ? "INBOX" : name);

/**
 * Run a command that the server answers with STATUS lines, and read them. imapflow's own status isn't used: it takes the
 * numbers of whatever folder the server names, it lists the folder after any refusal, also a request to wait, and it gives
 * a lost connection as it gives a refusal.
 *
 * @param client The connected client.
 * @param command The command: STATUS, or LIST where the server has LIST-STATUS.
 * @param attributes Its arguments.
 * @param boxes The folders asked for, as listed; an answer for any other one is passed over.
 * @return A promise of the answers by the folder's path; none when the command didn't end with OK, since imapflow takes one kind of NO
 *   for one. Rejects with imapflow's error when the server refuses, asks to wait, or the connection is lost.
 */
async function readStatus(
	client: ImapFlow,
	command: "LIST" | "STATUS",
	attributes: unknown[],
	boxes: readonly ListResponse[],
): Promise<Map<string, StatusAnswer>> {
	// Also as the server listed it: some put a separator before every name, which isn't in the path.
	const paths = new Map(
		boxes.flatMap(({ path, pathAsListed }) =>
			[decodePath(client, pathAsListed), path].map((name): [string, string] => [pathName(name), path]),
		),
	);
	const answers = new Map<string, StatusAnswer>();
	/**
	 * Keeps one folder's answer.
	 *
	 * @param untagged The STATUS answer: the folder's name, and the items with their values.
	 * @return A promise that resolves once it is kept, as imapflow wants of a handler.
	 */
	const keep = async (untagged: Answered): Promise<void> => {
		const { attributes = [] } = untagged;
		const [name, list] = attributes as [{ value?: unknown } | null | undefined, unknown];
		// A name sent as a literal is a Buffer.
		const folder = paths.get(pathName(decodePath(client, String(name?.value ?? ""))));
		if (folder === undefined || !Array.isArray(list)) return;
		const answer: Record<string, unknown> = {};
		parseStatusList(list, (key: string, value: unknown) => {
			answer[key] = value;
		});
		answers.set(folder, answer);
	};
	const ended = await (client as unknown as ExecClient).exec(command, attributes, { untagged: { STATUS: keep } });
	ended.next();
	return ended.response.command?.toUpperCase() === "OK" ? answers : new Map();
}

/**
 * Ask for all folders' counts in one command (LIST-STATUS, RFC 5819).
 *
 * @param client The connected client, whose server has LIST-STATUS.
 * @param boxes The folders, as listed.
 * @return A promise of readStatus's answers: none when the server refuses the command, or asks to wait (listFolders asks which).
 *   Rejects when the connection is lost.
 */
async function statusOfAll(client: ImapFlow, boxes: readonly ListResponse[]): Promise<Map<string, StatusAnswer>> {
	const all = ["", "*", { type: "ATOM", value: "RETURN" }, [{ type: "ATOM", value: "STATUS" }, COUNTED]];
	try {
		return await readStatus(client, "LIST", all, boxes);
	} catch (err) {
		if (!wasRefused(client, "LIST")) throw err;
		return new Map();
	}
}

/** What asking for one folder's counts gave: the server's answer, why there is none, or that it asks to wait. */
type Counted = { answer?: StatusAnswer | undefined; refused?: string; waiting?: string };

/**
 * Ask for one folder's counts. When the server refuses, it is asked whether the folder is still there, unless it said so.
 *
 * @param client The connected client.
 * @param box The folder, as listed.
 * @return A promise of what it gave; nothing in it when the server answered without this folder's. Rejects when the connection
 *   is lost.
 */
async function statusOfOne(client: ImapFlow, box: ListResponse): Promise<Counted> {
	try {
		const name = { type: "STRING", value: encodePath(client, box.path) };
		return { answer: (await readStatus(client, "STATUS", [name, COUNTED], [box])).get(box.path) };
	} catch (err) {
		// Also when the connection was closed after that: then nothing more is sent.
		const wait = askedToWait(client, "STATUS");
		if (wait) return { waiting: wait.message };
		if (!isRefusal(err)) throw err;
		const words = refusalWords(err);
		try {
			const isMissing =
				getStatusCode(getErrorField(err, "response") as Parameters<typeof getStatusCode>[0]) === "NONEXISTENT" ||
				(await isGone(client, box.path));
			return { refused: `${isMissing ? "the folder isn't there any more" : NO_COUNTS}${words}` };
		} catch (listErr) {
			const waitNow = askedToWait(client, "LIST");
			if (!waitNow) throw listErr;
			return { refused: NO_COUNTS + words, waiting: waitNow.message };
		}
	}
}

/**
 * Add to each folder that can be opened the keywords that the server lists for it (FLAGS), as it opens read-only. A folder's
 * PERMANENTFLAGS would say which can be kept, but it has none when it is open read-only.
 *
 * @param client The connected client.
 * @param entries The folders; `keywords` or `keywords_error` is set on them.
 * @param asked The server's request to wait, when it made one while the folders were counted: then none is opened.
 * @return A promise that resolves when all are read, or the server asked to wait. Rejects when the connection is lost.
 */
async function addKeywords(client: ImapFlow, entries: FolderEntry[], asked: string | undefined): Promise<void> {
	let waiting = asked;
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
 *   asks to wait, the folders not counted yet all say so, none is opened for its keywords, and it isn't asked again. Rejects as imapflow's list and listShared reject, and
 *   when the connection is lost while counting.
 */
export async function listFolders(client: ImapFlow, counts: boolean, keywords = false): Promise<FolderEntry[]> {
	const listed = await client.list();
	const own = listed.filter((box) => ownerOf(client, box.path) === undefined && !isOthersRoot(client, box));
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
		let counted: Counted = { answer: answers.get(box.path) };
		if (!counted.answer) {
			if (waiting) return { counts_error: waiting };
			counted = await statusOfOne(client, box);
			waiting = counted.waiting;
		}
		const { messages, unseen } = counted.answer ?? {};
		if (messages !== undefined && unseen !== undefined) return { messages, unseen };
		return { counts_error: counted.refused ?? waiting ?? NO_COUNTS };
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
	if (keywords && keywordForm(client) === "imap_keywords") await addKeywords(client, entries, waiting);
	return entries;
}
