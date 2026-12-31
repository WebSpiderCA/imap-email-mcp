/**
 * IMAP Email MCP Server (Enterprise Fork): making a folder (B80), for create_folder.
 *
 * @license MIT
 */

import type { ImapFlow, ListResponse } from "imapflow";

import type { AccountConfig } from "../types/index.ts";
import { ImapError, InputError } from "./errors.ts";
import { hasFlag } from "./format.ts";
import { resolveSpecialFolder } from "./imapClient.ts";
import { isRefusal, isThrottled, refusalWords } from "./refusals.ts";
import { isNamedShared, ownerOf, resolveFolder } from "./sharedFolders.ts";
import { parseFolder } from "./validation.ts";

/** What stands for any name in IMAP's LIST, so that a folder called so could not be told from others; and control characters. */
const NOT_IN_A_NAME = /[*%\p{Cc}]/u;

/** What most people write between the parts of a path, and what most servers take there. */
const USUAL_SEPARATOR = "/";

/** create_folder's result: the folder's path as list_folders has it, and whether it was made now or was there. */
export type NewFolder = {
	path: string;
	created: boolean;
	already_existed?: true;
	/** What stands between a folder and one inside it; null on a server that has no folders inside others. */
	separator: string | null;
};

/**
 * The path of a folder to make, as far as it can be checked before any connection.
 *
 * @param value The argument as the client gave it (untrusted: any type).
 * @return The path as given. Throws InputError when it is missing, isn't text, or has `*`, `%` or a control character.
 */
export function parseNewFolder(value: unknown): string {
	const path = parseFolder(value, undefined, "path");
	if (NOT_IN_A_NAME.test(path)) throw new InputError("path can't have *, % or a control character in it");
	return path;
}

/**
 * Refuse a path that would make another folder than the one that was meant.
 *
 * @param path The path as given.
 * @param separator The server's separator; null when it has none.
 */
function checkParts(path: string, separator: string | null): void {
	const parts = separator ? path.split(separator) : [path];
	if (parts.some((part) => !part || part !== part.trim())) {
		throw new InputError(
			`path "${path}" has a part that is empty or that starts or ends with a space. Nothing was made`,
		);
	}
	// "/" is what most people write. In a name on a server that separates with "." it is nearly always meant as the separator;
	// the other way round it isn't: "v1.0" is a good name.
	if (separator && separator !== USUAL_SEPARATOR && path.includes(USUAL_SEPARATOR)) {
		throw new InputError(
			`This mail server puts "${separator}" between folders, not "${USUAL_SEPARATOR}": give path as ` +
				`"${path.replaceAll(USUAL_SEPARATOR, separator)}". Nothing was made`,
		);
	}
}

/**
 * Make a folder, unless the account has it. Its parents are made by the server where they are missing. imapflow also subscribes
 * to it, so that mail programs that show only those folders show it.
 *
 * @param client The connected client.
 * @param config The account's config, for its Trash folder.
 * @param path The folder's path, from parseNewFolder; the server's prefix (`INBOX.`) may be left out.
 * @return A promise of the result. Rejects with InputError, before anything is sent, for a path that isn't one on this server
 *   (checkParts), that is outside the account's own folders, or that is inside Trash; with an ImapError that has the server's
 *   words when it refuses; and with imapflow's error when it asks to wait, or when LIST fails or the connection is lost. Making it
 *   again is safe after any of them.
 */
export async function createFolder(
	client: ImapFlow,
	config: Pick<AccountConfig, "folders">,
	path: string,
): Promise<NewFolder> {
	const listed = await client.list();
	const separator = listed.find((box) => box.delimiter)?.delimiter ?? null;
	const wanted = await resolveFolder(client, path);
	/** The listed folder of this path, in any case: most servers take the two for one, and where not, one of them is a slip. */
	const existing = (): ListResponse | undefined => {
		const usable = listed.filter((box) => !hasFlag(box.flags, "\\Noselect") && !hasFlag(box.flags, "\\NonExistent"));
		return (
			usable.find((box) => box.path === wanted) ?? usable.find((box) => box.path.toLowerCase() === wanted.toLowerCase())
		);
	};
	const found = existing();
	if (found) return { path: found.path, created: false, already_existed: true, separator };
	checkParts(path, separator);
	if (isNamedShared(client, path) || ownerOf(client, wanted)) {
		throw new InputError(
			`"${path}" is outside this account's own folders, where others would see it. Nothing was made`,
		);
	}
	// The one that is set, and also the server's own: that one is emptied whatever the setting says.
	const asFound = { folders: { ...config.folders, trash: null } };
	for (const trash of [
		await resolveSpecialFolder(client, config, "trash"),
		await resolveSpecialFolder(client, asFound, "trash"),
	]) {
		if (!trash || !separator) continue;
		const inTrash = (await resolveFolder(client, trash)).toLowerCase() + separator;
		if (wanted.toLowerCase().startsWith(inTrash)) {
			throw new InputError(
				`"${path}" is inside Trash ("${trash}"), which is emptied by many mail servers. Nothing was made`,
			);
		}
	}
	try {
		const { created } = await client.mailboxCreate(wanted);
		return { path: wanted, created, ...(created ? {} : { already_existed: true }), separator };
	} catch (err) {
		if (!isRefusal(err) || isThrottled(err)) throw err;
		throw new ImapError(`Could not create the folder "${path}": the mail server refused${refusalWords(err)}`, {
			cause: err,
		});
	}
}
