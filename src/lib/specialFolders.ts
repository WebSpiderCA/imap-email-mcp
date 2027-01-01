/**
 * IMAP Email MCP Server (Enterprise Fork): which of the account's folders are Trash or Spam, for the tools that put nothing
 * there, and a folder's name as the server lists it.
 *
 * @license MIT
 */

import type { ImapFlow, ListResponse } from "imapflow";
import { specialUse } from "imapflow/lib/special-use.js";

import type { AccountConfig } from "../types/index.ts";
import { hasFlag } from "./format.ts";
import { pickSpecialFolder } from "./imapClient.ts";
import { isTopFolder, ownerOf, resolveFolder, separatorOf } from "./sharedFolders.ts";

/** What a folder is that no email is copied to and no folder is made in, in words. */
export type RefusedUse = "Trash" | "Spam";

/** One of the account's Trash or Spam folders: its path on the server, and its name as listed or set. */
type SpecialPath = { path: string; use: RefusedUse; name: string };

/** The special uses that count, by their flag. */
const REFUSED_USES: Record<string, RefusedUse> = { "\\Trash": "Trash", "\\Junk": "Spam" };

/**
 * A path with its folders that are there written as the server lists them. "inbox.projects.x" would else make a second "projects" on a
 * server that tells the cases apart, or an "INBOX.inbox" where the account's folders start with "INBOX.".
 *
 * @param listed The folders that are there.
 * @param separator The server's separator; null when it has none.
 * @param path The path, as given or with the server's prefix.
 * @return The path, with the longest part that is a listed folder as listed, in just this case if there is one, else in any;
 *   the same path when none is.
 */
export function asListed(listed: readonly ListResponse[], separator: string | null, path: string): string {
	// Not every server lists INBOX, but each has it.
	const paths = [...listed.map((box) => box.path), "INBOX"];
	const parts = separator ? path.split(separator) : [path];
	for (let length = parts.length; length > 0; length--) {
		const start = parts.slice(0, length).join(separator ?? "");
		const found = paths.find((one) => one === start) ?? paths.find((one) => one.toLowerCase() === start.toLowerCase());
		if (found) return [found, ...parts.slice(length)].join(separator ?? "");
	}
	return path;
}

/**
 * All of the account's Trash and Spam folders: each that the server flags so, whatever else it is flagged as, or that is called so
 * at the top of the tree; the one that deleted emails go to; and the one that is set. imapflow gives each use to one folder only.
 *
 * @param client The connected client.
 * @param config The account's config, for its Trash folder.
 * @param listed The account's folders.
 * @return A promise of them. Rejects as resolveFolder rejects.
 */
async function refusedFolders(
	client: ImapFlow,
	config: Pick<AccountConfig, "folders">,
	listed: readonly ListResponse[],
): Promise<SpecialPath[]> {
	const found: SpecialPath[] = [];
	for (const box of listed.filter(({ path }) => ownerOf(client, path) === undefined)) {
		const byName = isTopFolder(client, box) ? specialUse(false, box) : { flag: null };
		const uses = [box.specialUse, byName.source === "name" ? byName.flag : null];
		for (const [flag, use] of Object.entries(REFUSED_USES))
			if (hasFlag(box.flags, flag) || uses.includes(flag)) found.push({ path: box.path, use, name: box.path });
	}
	const own = pickSpecialFolder(client, listed, "trash");
	if (own) found.push({ path: own, use: "Trash", name: own });
	const { trash } = config.folders;
	if (trash) found.push({ path: await resolveFolder(client, trash), use: "Trash", name: trash });
	return found;
}

/**
 * Whether a folder is Trash or Spam, or is inside one. Names that differ only in case are two folders where the server lists both.
 *
 * @param client The connected client.
 * @param config The account's config, for its Trash folder.
 * @param listed The account's folders.
 * @param path The folder's path on the server; it may be one that isn't there.
 * @return A promise of which one, and whether it is inside it; of a Trash and a Spam where one is inside the other, Trash. Undefined
 *   for any other folder. Rejects as resolveFolder rejects.
 */
export async function refusedUse(
	client: ImapFlow,
	config: Pick<AccountConfig, "folders">,
	listed: readonly ListResponse[],
	path: string,
): Promise<{ name: string; use: RefusedUse; isInside: boolean } | undefined> {
	/** The path as the server lists it. */
	const real = (one: string): string => asListed(listed, separatorOf(client, listed, one), one);
	const folder = real(path);
	const all = await refusedFolders(client, config, listed);
	// Trash first: no folder is made in it, while one in Spam is.
	for (const special of all.sort((a, b) => Number(b.use === "Trash") - Number(a.use === "Trash"))) {
		const top = real(special.path);
		const separator = separatorOf(client, listed, top);
		const isInside = separator !== null && folder.startsWith(top + separator);
		if (folder === top || isInside) return { name: special.name, use: special.use, isInside };
	}
	return undefined;
}
