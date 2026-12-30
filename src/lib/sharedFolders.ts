/**
 * IMAP Email MCP Server (Enterprise Fork): the folders outside the account's own folder tree (B109): those that another user
 * shares with the account, and shared or public ones (NAMESPACE, RFC 2342).
 *
 * Where a server keeps the account's own folders under a prefix such as `INBOX.`, imapflow lists only what is under it, and
 * puts the prefix before every other name, so there none of these folders could be listed or opened.
 *
 * @license MIT
 */

import type { ImapFlow, ListResponse } from "imapflow";
import { normalizePath } from "imapflow/lib/tools.js";

import { InputError } from "./errors.ts";
import { hasFlag } from "./format.ts";
import { isRefusal } from "./refusals.ts";

/** Whose a folder outside the account's own is: one that another user shares, or a shared or public one. */
export type FolderOwner = "other_user" | "shared";

/** One of the server's other namespaces: how the names of its folders start (it can be ""), and what is between their parts. */
type Namespace = { owner: FolderOwner; prefix: string; delimiter: string };

/** What is known of a connection whose server has other namespaces. */
type SharedAccess = {
	/** How the account's own folders start: "" on most servers. */
	ownPrefix: string;
	others: Namespace[];
	/** The path on the server of each name asked about, so that it is asked once. */
	paths: Map<string, string>;
};

/** Each connection whose server has other namespaces. */
const connections = new WeakMap<object, SharedAccess>();

/** imapflow's run, one of its command modules; imapflow marks it internal, so its published types leave it out. */
type RunClient = { run: (command: string, ...args: unknown[]) => Promise<unknown> };

/** Whether a name is INBOX's, which counts in any case. */
const isInbox = (name: string): boolean => name.toUpperCase() === "INBOX";

/**
 * List what a pattern finds, as the server names it.
 *
 * @param client The connected client.
 * @param reference What the names start with.
 * @param pattern The rest of the name, where `*` stands for anything.
 * @return A promise of the folders, without a special use: none when the server refuses. Rejects with imapflow's error when it
 *   asks to wait or the connection is lost.
 */
async function listNames(client: ImapFlow, reference: string, pattern: string): Promise<ListResponse[]> {
	try {
		const found = await (client as unknown as RunClient).run("LIST", reference, pattern, { listOnly: true });
		return Array.isArray(found) ? (found as ListResponse[]) : [];
	} catch (err) {
		if (!isRefusal(err)) throw err;
		return [];
	}
}

/**
 * Whether the server has a folder of exactly this path that can be opened. It is asked within the folder's namespace: some
 * servers find a folder of another one only so.
 *
 * @param client The connected client (openSharedFolders).
 * @param path The path, as the server names it.
 * @return A promise of true when it is listed and selectable. Rejects as listNames rejects.
 */
async function isFolder(client: ImapFlow, path: string): Promise<boolean> {
	const { ownPrefix = "", others = [] } = connections.get(client) ?? {};
	const [reference = ""] = [ownPrefix, ...others.map(({ prefix }) => prefix)]
		.filter((prefix) => path.startsWith(prefix) && path !== prefix)
		.sort((x, y) => y.length - x.length);
	const found = await listNames(client, reference, path.slice(reference.length));
	return found.some((box) => box.path === path && !hasFlag(box.flags, "\\Noselect"));
}

/**
 * Whose a folder is.
 *
 * @param client The connected client, or a test's own.
 * @param path The folder's path, as the server names it.
 * @return The owner; undefined for one of the account's own, and for every folder where the server has no other namespaces.
 */
export function ownerOf(client: object, path: string): FolderOwner | undefined {
	const access = connections.get(client);
	if (!access || isInbox(path)) return undefined;
	const { ownPrefix, others } = access;
	// The namespace itself can be listed too, without what follows its name: `shared` for `shared.`.
	const [closest] = others
		.filter(({ prefix, delimiter }) => (path + delimiter).startsWith(prefix))
		.sort((a, b) => b.prefix.length - a.prefix.length);
	if (!closest) return undefined;
	// The account's own are those under the longer of the prefixes that fit; with none at all, nothing tells them apart.
	const isOwn = path.startsWith(ownPrefix) && ownPrefix.length >= closest.prefix.length;
	return isOwn ? undefined : closest.owner;
}

/**
 * The path on the server of a folder that a call or a setting names. The account's own folders may be named without the
 * server's prefix (`Trash` for `INBOX.Trash`); a folder that isn't the account's own is named by its whole path, as listed.
 *
 * @param client The connected client.
 * @param named The folder's name; imapflow also takes the parts of a path.
 * @return A promise of the path. The server is asked only when the name starts like a folder of another namespace. Rejects
 *   with InputError when the name could mean two folders, and as listNames rejects.
 */
export async function resolveFolder(client: ImapFlow, named: string | string[]): Promise<string> {
	const access = connections.get(client);
	// imapflow's own way, also where the account's folders have no prefix: every name is then a whole path.
	if (!access?.ownPrefix) return normalizePath(client, named);
	const name = typeof named === "string" ? named : named.join(client.namespace?.delimiter ?? "");
	if (isInbox(name)) return "INBOX";
	const { ownPrefix, others, paths } = access;
	if (name.startsWith(ownPrefix)) return name;
	const own = ownPrefix + name;
	if (!others.some(({ prefix }) => name.startsWith(prefix))) return own;
	const known = paths.get(name);
	if (known !== undefined) return known;
	const isShared = await isFolder(client, name);
	if (isShared && (await isFolder(client, own))) {
		throw new InputError(
			`"${name}" could be two folders: this account's own, which "${own}" names too, or one outside the account, which ` +
				"can't be opened while both are there. Nothing was done",
		);
	}
	const path = isShared ? name : own;
	paths.set(name, path);
	return path;
}

/**
 * Whether two paths are folders of their own, for paths that differ only in case.
 *
 * @param client The connected client.
 * @param a One path, as the server names it.
 * @param b The other.
 * @return A promise of true when the server has both. Rejects as listNames rejects.
 */
export const areBothFolders = async (client: ImapFlow, a: string, b: string): Promise<boolean> =>
	(await isFolder(client, a)) && (await isFolder(client, b));

/**
 * The folders outside the account's own tree.
 *
 * @param client The connected client.
 * @param listed What the account's own list gave; on many servers it has these folders too.
 * @return A promise of each folder with whose it is, by path, and `isClear`: false when its path also means one of the
 *   account's own folders (resolveFolder), so that it can't be opened. A namespace that the server refuses to list is passed
 *   over. Rejects as listNames rejects.
 */
export async function listShared(
	client: ImapFlow,
	listed: readonly ListResponse[],
): Promise<{ box: ListResponse; owner: FolderOwner; isClear: boolean }[]> {
	const access = connections.get(client);
	if (!access) return [];
	const { ownPrefix, others, paths } = access;
	const own = new Set(listed.map((box) => box.path));
	const found = new Map(listed.map((box) => [box.path, box]));
	for (const { prefix } of others) {
		// A server without a prefix for the account's own folders lists the others with them, but for those that it hides.
		const isListed = prefix === "" ? ownPrefix === "" : listed.some((box) => box.path.startsWith(prefix));
		if (isListed) continue;
		for (const box of await listNames(client, prefix, "*")) if (!found.has(box.path)) found.set(box.path, box);
	}
	const shared: { box: ListResponse; owner: FolderOwner; isClear: boolean }[] = [];
	for (const box of found.values()) {
		const owner = ownerOf(client, box.path);
		if (!owner) continue;
		const isClear = !ownPrefix || box.path.startsWith(ownPrefix) || !own.has(ownPrefix + box.path);
		// Known now, so that opening it, or asking for its counts, doesn't ask again.
		if (ownPrefix && isClear) paths.set(box.path, box.path);
		shared.push({ box, owner, isClear });
	}
	return shared.sort((a, b) => a.box.path.localeCompare(b.box.path));
}

/** imapflow's operations that take a folder, as they are changed here. */
type FolderOperations = Pick<ImapFlow, "append" | "list" | "mailboxOpen" | "messageCopy" | "messageMove" | "status">;

/**
 * Make the folders outside the account's own tree reachable on a connection. Where the server has a prefix for the
 * account's own folders and other namespaces too, imapflow no longer puts the prefix before a name: resolveFolder does, and
 * knows the names that aren't the account's. The list stays that of the account's own folders. On every other server
 * nothing changes but that ownerOf can tell whose a folder is.
 *
 * @param client The client, once logged in: imapflow has asked for the namespaces by then.
 */
export function openSharedFolders(client: ImapFlow): void {
	const { namespace, namespaces } = client;
	const others = (["other", "shared"] as const).flatMap((kind) =>
		(namespaces?.[kind] || []).map(({ prefix, delimiter }): Namespace => ({
			owner: kind === "other" ? "other_user" : "shared",
			prefix,
			delimiter: delimiter ?? "",
		})),
	);
	if (!namespace || !others.length) return;
	const ownPrefix = namespace.prefix;
	connections.set(client, { ownPrefix, others, paths: new Map() });
	if (!ownPrefix) return;
	const { run } = client as unknown as RunClient;
	const { append, mailboxOpen, messageCopy, messageMove, status } = client;
	const changed: FolderOperations = {
		/** The account's own folders, as imapflow lists them: what is under the prefix, and INBOX. */
		list: async (options = {}) => (await run.call(client, "LIST", ownPrefix, "*", options)) as ListResponse[],
		/** Opens a folder by its path on the server. */
		mailboxOpen: async (path, options) => mailboxOpen.call(client, await resolveFolder(client, path), options),
		/** Asks for a folder's STATUS by its path on the server. */
		status: async (path, query) => status.call(client, await resolveFolder(client, path), query),
		/** Saves a message in a folder by its path on the server. */
		append: async (path, ...rest) => append.call(client, await resolveFolder(client, path), ...rest),
		/** Copies messages to a folder by its path on the server. */
		messageCopy: async (range, path, options) =>
			messageCopy.call(client, range, await resolveFolder(client, path), options),
		/** Moves messages to a folder by its path on the server. */
		messageMove: async (range, path, options) =>
			messageMove.call(client, range, await resolveFolder(client, path), options),
	};
	// A new object: imapflow keeps the one it had among its namespaces, too.
	Object.assign(client, changed, { namespace: { ...namespace, prefix: "" } });
}
