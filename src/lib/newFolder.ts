/**
 * IMAP Email MCP Server (Enterprise Fork): making a folder (B80), for create_folder.
 *
 * @license MIT
 */

import type { ImapFlow, ListResponse } from "imapflow";

import type { AccountConfig } from "../types/index.ts";
import { ImapError, InputError } from "./errors.ts";
import { hasFlag } from "./format.ts";
import { askedToWait, isRefusal, isThrottled, refusalWords } from "./refusals.ts";
import {
	firstPrefix,
	inOwnCase,
	isNamedShared,
	morePrefixOf,
	ownerOf,
	resolveFolder,
	separatorOf,
} from "./sharedFolders.ts";
import { asListed, refusedUse } from "./specialFolders.ts";
import { parseFolder } from "./validation.ts";

/**
 * What stands for any name in IMAP's LIST, so that a folder called so could not be told from others; control characters; and half of
 * a character (a surrogate alone), in whose place another one would be sent.
 */
const NOT_IN_A_NAME = /[*%\p{Cc}\p{Cs}]/u;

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
 * @return The path as given. Throws InputError when it is missing, isn't text, or has `*`, `%`, a control character or half of one.
 */
export function parseNewFolder(value: unknown): string {
	const path = parseFolder(value, undefined, "path");
	if (NOT_IN_A_NAME.test(path))
		throw new InputError("path can't have *, %, a control character or half of a character in it");
	return path;
}

/** Whether a part of a path is empty, or starts or ends with a space. */
const hasBadPart = (parts: readonly string[]): boolean => parts.some((part) => !part || part !== part.trim());

/**
 * Refuse a path that would make another folder than the one that was meant.
 *
 * @param path The path as given.
 * @param separator The server's separator; null when it has none.
 */
function checkParts(path: string, separator: string | null): void {
	const parts = separator ? path.split(separator) : [path];
	if (hasBadPart(parts)) {
		throw new InputError(
			`path "${path}" has a part that is empty or that starts or ends with a space. Nothing was made`,
		);
	}
	// "/" is what most people write. In a name on a server that separates with "." it is nearly always meant as the separator;
	// the other way round it isn't: "v1.0" is a good name.
	if (separator && separator !== USUAL_SEPARATOR && path.includes(USUAL_SEPARATOR)) {
		const meant = path.replaceAll(USUAL_SEPARATOR, separator);
		const hint = hasBadPart(meant.split(separator)) ? "" : `: give path as "${meant}"`;
		throw new InputError(
			`This mail server puts "${separator}" between folders, not "${USUAL_SEPARATOR}"${hint}. Nothing was made`,
		);
	}
}

/**
 * Refuse a path under another of the account's own prefixes where the first has a folder of that name too.
 *
 * @param client The connected client.
 * @param listed The account's folders.
 * @param path The path as given. Where its letters differ from the prefix's in case, so may those of the folder in the first.
 * @param asked The path with the prefix in its own letter case (inOwnCase).
 * @param prefix The prefix that it starts with.
 */
function checkFirst(
	client: ImapFlow,
	listed: readonly ListResponse[],
	path: string,
	asked: string,
	prefix: string,
): void {
	const first = firstPrefix(client);
	const separator = separatorOf(client, listed, first);
	// The prefix ends with its own separator, where it has one.
	const own = separatorOf(client, [], prefix);
	const name = own && prefix.endsWith(own) ? prefix.slice(0, -own.length) : prefix;
	const rest = asked.slice(prefix.length);
	const parts = own ? rest.split(own) : [rest];
	// A name with the first place's separator in it can't be there.
	if (separator !== own && [name, ...parts].some((part) => separator && part.includes(separator))) return;
	/** A path as it is compared. */
	const form = (text: string): string => (path === asked ? text : text.toLowerCase());
	const top = form(first + name);
	const beside = listed.find(
		(box) => form(box.path) === top || (separator && form(box.path).startsWith(top + separator)),
	);
	if (!first || !beside) return;
	const inFirst = separator === null ? first + asked : [beside.path.slice(0, top.length), ...parts].join(separator);
	throw new InputError(
		`"${path}" could be in two places: as "${inFirst}", or as "${asked}" beside it. For the first, give its whole path. Nothing was made`,
	);
}

/**
 * Make a folder, unless the account has it. Its parents are made by the server where they are missing. imapflow also subscribes
 * to it, so that mail programs that show only those folders show it.
 *
 * @param client The connected client.
 * @param config The account's config, for its Trash folder.
 * @param path The folder's path, from parseNewFolder; the server's prefix (`INBOX.`) may be left out. The folders in it that are there
 *   may be in any letter case.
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
	const asked = inOwnCase(client, listed, path);
	const separator = separatorOf(client, listed, asked);
	// Before and after the server's prefix is added, since the path may have it already, in another case.
	const named = asListed(listed, separator, asked);
	const more = morePrefixOf(client, named);
	// One that is there by just this path is the one that list_folders shows.
	if (more && !listed.some((box) => box.path === named)) checkFirst(client, listed, path, asked, more);
	/** A name's path on the server. One under another of the account's own prefixes is a whole path, also when there is none yet. */
	const pathOf = async (name: string): Promise<string> =>
		morePrefixOf(client, name) ? name : resolveFolder(client, name);
	const wanted = asListed(listed, separator, await pathOf(named));
	/** The listed folder of this path, in any case: most servers take the two for one, and where not, one of them is a slip. */
	const existing = (): ListResponse | undefined => {
		const usable = listed.filter((box) => !hasFlag(box.flags, "\\Noselect") && !hasFlag(box.flags, "\\NonExistent"));
		return (
			usable.find((box) => box.path === wanted) ?? usable.find((box) => box.path.toLowerCase() === wanted.toLowerCase())
		);
	};
	// Also as it was given: "shared/x" is another user's, even when the account has a "Shared" of its own.
	const given = await pathOf(path);
	if ([path, named].some((one) => isNamedShared(client, one)) || [given, wanted].some((one) => ownerOf(client, one))) {
		throw new InputError(
			`"${path}" is outside this account's own folders, where others would see it. Nothing was made`,
		);
	}
	const special = await refusedUse(client, config, listed, wanted);
	if (special?.use === "Trash" && special.isInside) {
		throw new InputError(
			`"${path}" is inside Trash ("${special.name}"), which is emptied by many mail servers. Nothing was made`,
		);
	}
	const found = existing();
	if (found) return { path: found.path, created: false, already_existed: true, separator };
	// Only now: a folder that is there may have such a name.
	checkParts(asked, separator);
	try {
		const { created } = await client.mailboxCreate(wanted);
		return { path: wanted, created, ...(created ? {} : { already_existed: true }), separator };
	} catch (err) {
		if (!client.usable && !askedToWait(client, "CREATE")) {
			throw new ImapError(
				`The connection was lost while the folder "${path}" was made. It may have been made: see list_folders. Making it again is safe`,
				{ cause: err },
			);
		}
		if (!isRefusal(err) || isThrottled(err)) throw err;
		throw new ImapError(`Could not create the folder "${path}": the mail server refused${refusalWords(err)}`, {
			cause: err,
		});
	}
}
