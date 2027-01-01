/**
 * IMAP Email MCP Server (Enterprise Fork): the folders outside the account's own folder tree (B109): those that another user
 * shares with the account, and shared or public ones (NAMESPACE, RFC 2342).
 *
 * Where a server keeps the account's own folders under a prefix such as `INBOX.`, imapflow lists only what is under it, and
 * puts the prefix before every other name, so there none of these folders could be listed or opened.
 *
 * @license MIT
 */

import type { ImapFlow, ListOptions, ListResponse } from "imapflow";
import { specialUse } from "imapflow/lib/special-use.js";
import { decodePath, hasCapability, normalizePath } from "imapflow/lib/tools.js";

import { InputError } from "./errors.ts";
import { hasFlag } from "./format.ts";
import { isRefusal, refusalWords } from "./refusals.ts";

/** Whose a folder outside the account's own is: one that another user shares, or a shared or public one. */
export type FolderOwner = "other_user" | "shared";

/**
 * One of the server's namespaces beside the account's first, and how the names of its folders start (it can be ""). Without an
 * owner it is one more of the account's own.
 */
type Namespace = { owner?: FolderOwner; prefix: string; separator: string | null };

/** What is known of a connection whose server has other namespaces. */
type SharedAccess = {
	/** How the account's own folders start: "" on most servers. Of several such prefixes, the first. */
	ownPrefix: string;
	/** What stands between a folder and one inside it there; null where no folder is inside another. */
	ownSeparator: string | null;
	/** Those of the account's own come first. */
	others: Namespace[];
	/** The path on the server of each name asked about, so that it is asked once. */
	paths: Map<string, string>;
};

/** How imapflow knows a folder's special use, the surest first (its commands/list.js). */
const USE_SOURCES: readonly string[] = ["extension", "name", "name-guess"];

/** Each connection whose server has other namespaces. */
const connections = new WeakMap<object, SharedAccess>();

/** imapflow's run, one of its command modules; imapflow marks it internal, so its published types leave it out. */
type RunClient = { run: (command: string, ...args: unknown[]) => Promise<unknown> };

/** Whether a name is INBOX's, which counts in any case. */
const isInbox = (name: string): boolean => name.toUpperCase() === "INBOX";

/**
 * A namespace's prefix as the names of its folders are read. The server gives it in IMAP's modified UTF-7 (`&AMk-quipe/` for
 * `Équipe/`), and imapflow decodes only the folders' names. It asks for the namespaces before it turns UTF-8 names on, so what
 * is on by now doesn't count here. A server that only knows IMAP4rev2 has never anything but UTF-8.
 *
 * @param client The client, once logged in, or a test's own.
 * @param prefix The prefix, as imapflow has it.
 * @return The prefix, decoded.
 */
const readPrefix = (client: Partial<Pick<ImapFlow, "capabilities">>, prefix: string): string =>
	decodePath({ enabled: new Set(), capabilities: client.capabilities ?? new Map() } as unknown as ImapFlow, prefix);

/**
 * Give folders the whole names that the server has for them. imapflow cuts off a separator at the start, and where a namespace
 * starts with one, `/public/Team` would then be the account's own `public/Team`.
 *
 * @param client The connected client (openSharedFolders).
 * @param listed What imapflow listed. The boxes are changed.
 * @return `listed`.
 */
function keepWholeNames(client: ImapFlow, listed: ListResponse[]): ListResponse[] {
	const { ownPrefix = "", others = [] } = connections.get(client) ?? {};
	const prefixes = [ownPrefix, ...others.map(({ prefix }) => prefix)];
	for (const box of listed) {
		const { delimiter } = box;
		if (!delimiter || !box.pathAsListed.startsWith(delimiter)) continue;
		const whole = decodePath(client, box.pathAsListed);
		if (!prefixes.some((prefix) => prefix.startsWith(delimiter) && whole.startsWith(prefix))) continue;
		box.path = whole;
		box.parent = whole.split(delimiter).slice(0, -1);
		box.parentPath = box.parent.join(delimiter);
	}
	return listed;
}

/**
 * List what a pattern finds, as the server names it, and fail when the server refuses.
 *
 * @param client The connected client.
 * @param reference What the names start with.
 * @param pattern The rest of the name, where `*` stands for anything.
 * @return A promise of the folders, without a special use. Rejects with imapflow's error.
 */
async function askNames(client: ImapFlow, reference: string, pattern: string): Promise<ListResponse[]> {
	const found = await (client as unknown as RunClient).run("LIST", reference, pattern, { listOnly: true });
	return keepWholeNames(client, Array.isArray(found) ? (found as ListResponse[]) : []);
}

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
		return await askNames(client, reference, pattern);
	} catch (err) {
		if (!isRefusal(err)) throw err;
		return [];
	}
}

/**
 * How to ask the server for one folder: within its namespace, since some servers find a folder of another one only so.
 *
 * @param client The connected client.
 * @param path The path, as the server names it.
 * @return LIST's reference and the rest of the path.
 */
function splitPath(client: ImapFlow, path: string): [string, string] {
	// Without others imapflow puts its own prefix before the reference, if it isn't there.
	const { ownPrefix = client.namespace?.prefix ?? "", others = [] } = connections.get(client) ?? {};
	const [reference = ""] = [ownPrefix, ...others.map(({ prefix }) => prefix)]
		.filter((prefix) => path.startsWith(prefix) && path !== prefix)
		.sort((x, y) => y.length - x.length);
	return [reference, path.slice(reference.length)];
}

/** Whether a listed folder can be opened. */
const isSelectable = (box: ListResponse): boolean => !hasFlag(box.flags, "\\Noselect");

/**
 * The folder of exactly this path, as the server lists it.
 *
 * @param client The connected client (openSharedFolders).
 * @param path The path, as the server names it.
 * @return A promise of the folder, which may be one that can't be opened; undefined when it isn't listed. Rejects as listNames
 *   rejects.
 */
async function findFolder(client: ImapFlow, path: string): Promise<ListResponse | undefined> {
	return (await listNames(client, ...splitPath(client, path))).find((box) => box.path === path);
}

/**
 * Whether the server has a folder of exactly this path that can be opened.
 *
 * @param client The connected client (openSharedFolders).
 * @param path The path, as the server names it.
 * @return A promise of true when it is listed and selectable. Rejects as listNames rejects.
 */
async function isFolder(client: ImapFlow, path: string): Promise<boolean> {
	const box = await findFolder(client, path);
	return box !== undefined && isSelectable(box);
}

/**
 * Whether a folder isn't there any more, for one that was listed before.
 *
 * @param client The connected client.
 * @param path The path, as listed.
 * @return A promise of true when the server doesn't list it; false also when it refuses to say. Rejects as listNames
 *   rejects.
 */
export async function isGone(client: ImapFlow, path: string): Promise<boolean> {
	if (isInbox(path)) return false;
	try {
		// A name with * or % in it can find others too.
		return !(await askNames(client, ...splitPath(client, path))).some((box) => box.path === path);
	} catch (err) {
		if (!isRefusal(err)) throw err;
		return false;
	}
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
	// Only what is under the prefix: the account can have a folder of its own that is called `shared`, beside `shared.`.
	// The longest of the prefixes that fit says it. Where two are the same nothing tells them apart, and the account's own is first.
	const [closest] = [{ prefix: ownPrefix } as Partial<Namespace> & { prefix: string }, ...others]
		.filter(({ prefix }) => path.startsWith(prefix))
		.sort((a, b) => b.prefix.length - a.prefix.length);
	return closest?.owner;
}

/**
 * The account's own namespaces.
 *
 * @param client The connected client.
 * @return Them, the first one first.
 */
function ownNamespaces(client: ImapFlow): Namespace[] {
	const { prefix = "", delimiter = null } = client.namespace ?? {};
	const access = connections.get(client);
	if (!access) return [{ prefix, separator: delimiter || null }];
	const { ownPrefix, ownSeparator, others } = access;
	return [{ prefix: ownPrefix, separator: ownSeparator }, ...others.filter(({ owner }) => !owner)];
}

/** How the names of the account's own folders start in its first namespace, which a name without a prefix is in; "" on most servers. */
export const firstPrefix = (client: ImapFlow): string => ownNamespaces(client)[0]?.prefix ?? "";

/**
 * Which of the account's own namespaces a path is in.
 *
 * @param client The connected client.
 * @param path The folder's path; the server's prefix may be left out.
 * @return The one with the longest prefix that fits, or else the first.
 */
function ownNamespaceOf(client: ImapFlow, path: string): Namespace {
	const all = ownNamespaces(client);
	const [closest] = all
		.filter(({ prefix }) => path.startsWith(prefix))
		.sort((a, b) => b.prefix.length - a.prefix.length);
	return closest ?? (all[0] as Namespace);
}

/**
 * What the server puts between a folder of the account's own and one inside it, where a path is or would be. Two namespaces can have
 * different ones, and the folders of others too.
 *
 * @param client The connected client.
 * @param listed The account's folders.
 * @param path The folder's path; the server's prefix may be left out.
 * @return The separator, as the folders listed there have it, else as the namespace has it; null when it has none.
 */
export function separatorOf(client: ImapFlow, listed: readonly ListResponse[], path: string): string | null {
	const space = ownNamespaceOf(client, path);
	const beside = listed.find(
		(box) =>
			!isInbox(box.path) &&
			ownerOf(client, box.path) === undefined &&
			ownNamespaceOf(client, box.path).prefix === space.prefix,
	);
	return beside ? beside.delimiter || null : space.separator;
}

/** Whether a folder of the account's own is at the top of its tree, or in INBOX, which many servers have as the top. */
export const isTopFolder = (client: ImapFlow, box: ListResponse): boolean =>
	!box.parentPath ||
	isInbox(box.parentPath) ||
	box.parentPath + (box.delimiter ?? "") === ownNamespaceOf(client, box.path).prefix;

/**
 * Whether a name is a whole path in another of the account's own namespaces than the first, whose prefix is put before a name.
 *
 * @param client The connected client.
 * @param name The folder's name, as a call has it.
 * @return The prefix that it starts with; undefined when it has none of those.
 */
export function morePrefixOf(client: ImapFlow, name: string): string | undefined {
	const { prefix } = ownNamespaceOf(client, name);
	return prefix === firstPrefix(client) || !prefix || !name.startsWith(prefix) ? undefined : prefix;
}

/**
 * A name as it starts in another of the account's own namespaces than the first, where it is that but for its letter case: with
 * `Archive.Notes` there, `archive.Notes.new` is meant to be in it.
 *
 * @param client The connected client.
 * @param listed The account's folders.
 * @param name The folder's name, as a call has it.
 * @return The name with that namespace's own prefix, when it has folders and the first namespace has none of just that name; else as
 *   it is.
 */
export function inOwnCase(client: ImapFlow, listed: readonly ListResponse[], name: string): string {
	const all = ownNamespaces(client).filter(({ prefix }) => prefix);
	if (all.some(({ prefix }) => name.startsWith(prefix))) return name;
	const first = firstPrefix(client);
	const meant = all.find(({ prefix, separator }) => {
		const top = first + name.slice(0, prefix.length - (separator && prefix.endsWith(separator) ? separator.length : 0));
		return (
			name.toLowerCase().startsWith(prefix.toLowerCase()) &&
			listed.some(({ path }) => path.startsWith(prefix)) &&
			!listed.some(({ path }) => path === top)
		);
	});
	return meant ? meant.prefix + name.slice(meant.prefix.length) : name;
}

/**
 * Whether a name starts like a folder outside the account's own tree, in any letter case, also when there is none of that name: resolveFolder then
 * takes it as one of the account's own.
 *
 * @param client The connected client, or a test's own.
 * @param name The folder's name, as a call has it.
 * @return True when it does. False where the account's own folders have no prefix: ownerOf tells it there.
 */
export function isNamedShared(client: object, name: string): boolean {
	const { ownPrefix, others } = connections.get(client) ?? { ownPrefix: "", others: [] };
	const lower = name.toLowerCase();
	return (
		!!ownPrefix &&
		!name.startsWith(ownPrefix) &&
		others.some(({ owner, prefix }) => owner && prefix && lower.startsWith(prefix.toLowerCase()))
	);
}

/**
 * The path on the server of a folder that a call or a setting names. The account's own folders may be named without the
 * server's prefix (`Trash` for `INBOX.Trash`); a folder that isn't the account's own is named by its whole path, as listed, and
 * is meant also when it can't be opened: one of the account's own is never opened, or emptied, in its place. So is one of the
 * account's own under another of its prefixes.
 *
 * @param client The connected client.
 * @param named The folder's name; imapflow also takes the parts of a path.
 * @return A promise of the path. The server is asked only when the name starts like a folder of another namespace. Rejects
 *   with InputError when the name could mean two folders, or the server refuses to say, and as listNames rejects.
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
	const outside = ownerOf(client, name) ? "outside the account" : "under another of its prefixes";
	/** The folder of exactly this path, as findFolder; but a refusal is rejected, since it doesn't say that there is none. */
	const ask = async (path: string): Promise<ListResponse | undefined> =>
		(await askNames(client, ...splitPath(client, path))).find((box) => box.path === path);
	let isShared: boolean;
	let mine: ListResponse | undefined;
	try {
		isShared = (await ask(name)) !== undefined;
		mine = isShared ? await ask(own) : undefined;
	} catch (err) {
		if (!isRefusal(err)) throw err;
		throw new InputError(
			`"${name}" could be this account's own folder "${own}" or one ${outside}, and the server refused to say ` +
				`which is there${refusalWords(err)}. For the first, give its whole path. Nothing was done`,
		);
	}
	if (mine && isSelectable(mine)) {
		throw new InputError(
			`"${name}" could be two folders: this account's own, which "${own}" names too, or one ${outside}, which ` +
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
 * Whether a listed folder is only what other namespace's folders are under, such as `shared` for `shared/`: some servers, such as
 * Dovecot, list it with the account's own, and it can't be opened. One that can is the account's own.
 *
 * @param client The connected client.
 * @param box The folder, as listed.
 * @return True when it is.
 */
export const isOthersRoot = (client: ImapFlow, box: ListResponse): boolean =>
	!isSelectable(box) &&
	// Also as listed: imapflow cuts off the separator that `/shared` starts with.
	(connections.get(client)?.others ?? []).some(
		({ owner, prefix }) =>
			owner && [box.path, decodePath(client, box.pathAsListed)].some((name) => prefix === name + (box.delimiter ?? "")),
	);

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
	const own = new Set(listed.filter(isSelectable).map((box) => box.path));
	const found = new Map(listed.map((box) => [box.path, box]));
	for (const { owner, prefix } of others) {
		// Also when some of them are listed with the account's own: a server may leave out others.
		if (!owner || (!prefix && !ownPrefix)) continue;
		for (const box of await listNames(client, prefix, "*")) {
			// Nothing else can match, and resolveFolder wouldn't know such a name as another namespace's.
			if (box.path.startsWith(prefix) && !found.has(box.path)) found.set(box.path, box);
		}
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

/**
 * Give the account's own folders the special uses that imapflow gave to a folder outside its own tree: it gives each use to
 * one folder of all that are listed, and a shared folder flagged \\Trash comes before an own one that is only named so.
 *
 * @param client The connected client (openSharedFolders).
 * @param listed What imapflow's list gave. The boxes are changed.
 */
function keepUsesOwn(client: ImapFlow, listed: ListResponse[]): void {
	const own = listed.filter((box) => ownerOf(client, box.path) === undefined);
	const hasUses = hasCapability(client, "XLIST") || hasCapability(client, "SPECIAL-USE");
	for (const box of listed) {
		const use = box.specialUse;
		if (!use || ownerOf(client, box.path) === undefined) continue;
		delete box.specialUse;
		delete box.specialUseSource;
		const candidates = own
			.filter((b) => !b.specialUse && !hasFlag(b.flags, "\\NonExistent"))
			.map((b) => ({ box: b, ...specialUse(hasUses, b) }))
			.filter(({ flag }) => flag === use);
		// As imapflow chooses: the server's flag, then a name, then one that only looks like it; the highest in the tree.
		const [first] = candidates.sort(
			(a, b) =>
				USE_SOURCES.indexOf(a.source ?? "name") - USE_SOURCES.indexOf(b.source ?? "name") ||
				a.box.parent.length - b.box.parent.length,
		);
		if (!first) continue;
		first.box.specialUse = use;
		first.box.specialUseSource = first.source === "extension" ? "extension" : "name";
	}
}

/** imapflow's operations that take a folder, as they are changed here. */
type FolderOperations = Pick<ImapFlow, "append" | "list" | "mailboxOpen" | "messageCopy" | "messageMove" | "status">;

/**
 * Make the folders outside the account's own tree reachable on a connection. Where the server has a prefix for the
 * account's own folders and other namespaces too, imapflow no longer puts the prefix before a name: resolveFolder does, and
 * knows the names that aren't the account's. The list stays that of the account's own folders. Without a prefix the list has
 * all of them, and only the special uses in it change (keepUsesOwn), and names that start with a separator (keepWholeNames). The
 * account's own folders under another prefix of its own are added to either list. On
 * a server without other namespaces nothing changes, but for a prefix with letters outside ASCII (readPrefix), or one that
 * starts with a separator, which is then treated as if there were others.
 *
 * @param client The client, once logged in: imapflow has asked for the namespaces by then.
 */
export function openSharedFolders(client: ImapFlow): void {
	const { namespace, namespaces } = client;
	if (!namespace) return;
	const ownPrefix = readPrefix(client, namespace.prefix);
	const more = (namespaces?.personal || []).map(({ prefix, delimiter }): Namespace => ({
		prefix: readPrefix(client, prefix),
		separator: delimiter || null,
	}));
	const others = [
		...more.filter(({ prefix }) => prefix !== ownPrefix),
		...(["other", "shared"] as const).flatMap((kind) =>
			(namespaces?.[kind] || []).map(({ prefix, delimiter }): Namespace => ({
				owner: kind === "other" ? "other_user" : "shared",
				prefix: readPrefix(client, prefix),
				separator: delimiter || null,
			})),
		),
	];
	// Where the account's own prefix starts with the separator, what imapflow lists can't be opened without the code below.
	if (!others.length && !(namespace.delimiter && ownPrefix.startsWith(namespace.delimiter))) {
		// imapflow puts its prefix before a name and then encodes both, so it needs the decoded one.
		if (ownPrefix !== namespace.prefix) Object.assign(client, { namespace: { ...namespace, prefix: ownPrefix } });
		return;
	}
	const paths = new Map<string, string>();
	connections.set(client, { ownPrefix, ownSeparator: namespace.delimiter || null, others, paths });
	const { append, list, mailboxOpen, messageCopy, messageMove, status } = client;
	/** Keeps the folders by name, as imapflow's own list does: it opens one that it has here without listing it first. */
	const remember = (listed: ListResponse[]): void => {
		Object.assign(client, { folders: new Map(listed.map((box) => [box.path, box])) });
	};
	const { run } = client as unknown as RunClient;
	/**
	 * Lists what is under one prefix, as imapflow lists it.
	 *
	 * @param prefix The prefix, decoded.
	 * @param options imapflow's own list options, if any.
	 * @return A promise of the folders, and INBOX. Rejects with imapflow's error.
	 */
	const listUnder = async (prefix: string, options: ListOptions = {}): Promise<ListResponse[]> =>
		keepWholeNames(client, (await run.call(client, "LIST", prefix, "*", options)) as ListResponse[]);
	/**
	 * Adds the folders under the other prefixes of the account's own to a list. One that the server refuses to list is passed over.
	 *
	 * @param listed The account's other folders; those are added to it.
	 * @param options As listUnder has them.
	 * @return A promise that resolves when they are. Rejects as listNames rejects.
	 */
	const addMoreOwn = async (listed: ListResponse[], options?: ListOptions): Promise<void> => {
		for (const { owner, prefix } of others) {
			if (owner) continue;
			try {
				for (const box of await listUnder(prefix, options)) {
					// One without a prefix lists all there is, those of others too.
					const isMore = box.path.startsWith(prefix) && ownerOf(client, box.path) === undefined;
					if (!isMore || listed.some(({ path }) => path === box.path)) continue;
					if (!listed.some(({ path }) => path === ownPrefix + box.path)) paths.set(box.path, box.path);
					listed.push(box);
				}
			} catch (err) {
				if (!isRefusal(err)) throw err;
			}
		}
	};
	if (!ownPrefix) {
		/**
		 * All folders as imapflow lists them, with the special uses kept to the account's own.
		 *
		 * @param options As listUnder has them.
		 * @return A promise of the folders. Rejects as listUnder rejects.
		 */
		client.list = async (options) => {
			const listed = keepWholeNames(client, await list.call(client, options));
			await addMoreOwn(listed, options);
			remember(listed);
			keepUsesOwn(client, listed);
			return listed;
		};
		return;
	}
	const changed: FolderOperations = {
		/**
		 * The account's own folders, as imapflow lists them.
		 *
		 * @param options As listUnder has them.
		 * @return A promise of what is under the account's prefixes, and INBOX. Rejects as listUnder rejects.
		 */
		list: async (options) => {
			const listed = await listUnder(ownPrefix, options);
			await addMoreOwn(listed, options);
			remember(listed);
			return listed;
		},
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
