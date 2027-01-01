/**
 * IMAP Email MCP Server (Enterprise Fork): who sends the most mail (B78), for sender_stats: a count for each From address or
 * domain, from the envelopes alone.
 *
 * @license MIT
 */

import type { FetchMessageObject, ImapFlow, SearchObject } from "imapflow";

import type { AccountConfig } from "../types/index.ts";
import { getErrorMessage } from "./errors.ts";
import { openFolder } from "./folderCommands.ts";
import { isMadeUp, isoDate, shortText } from "./format.ts";
import type { FolderFailure } from "./headerThread.ts";
import { searchUids } from "./imapClient.ts";
import { DATE_BATCH } from "./matchScan.ts";
import { copyShape, messageIdOf } from "./messageIds.ts";
import { fetchByUid } from "./messageParts.ts";
import { searchableFolders } from "./search.ts";

/** What the emails are counted by. */
export type SenderGroup = "address" | "domain";

/** One sender: how many emails, and when the newest arrived. */
type SenderCount = { sender: string; messages: number; newest: string | undefined };

/** A sender's emails as they are counted: how many, and when the newest arrived, in ms; undefined when the server gives no date. */
type Tally = { messages: number; newest: number | undefined };

/**
 * sender_stats' result: `senders`, those with the most emails first; `senders_not_listed`, how many more there are;
 * `no_sender`, the emails without a From address (or domain); `total_matches`, or when not all were counted `scanned`
 * with `scan_limit_reached`. The folders as search_emails names them.
 */
export type SenderStats = {
	folder?: string;
	folders_searched?: string[];
	folder_limit_reached?: true;
	folders_failed?: FolderFailure[];
	folders_not_scanned?: string[];
	group_by: SenderGroup;
	total_matches?: number;
	scanned?: number;
	scan_limit_reached?: true;
	duplicates_skipped?: number;
	no_sender?: number;
	senders: SenderCount[];
	senders_not_listed?: number;
};

/** The most senders listed. */
export const MAX_SENDERS = 50;

/** The most emails counted in one call; config.senderScanLimit lowers it in tests. */
export const SENDER_SCAN_LIMIT = 10_000;

/** The most characters of a sender shown: an address has at most 320 (RFC 5321). */
const MAX_SENDER = 320;

/** An address's domain: what follows its last @, but for one in brackets (`user@[tag:a@b]`). */
const DOMAIN = /@(\[[^\]]*\]|[^@]*)$/;

/**
 * When an email arrived, as the server gives it: never the date that its sender wrote.
 *
 * @param msg The fetched message.
 * @return Its INTERNALDATE in ms; undefined without a valid one.
 */
function arrivedAt({ internalDate }: Pick<FetchMessageObject, "internalDate">): number | undefined {
	const time = internalDate === undefined ? NaN : new Date(internalDate).getTime();
	return Number.isNaN(time) ? undefined : time;
}

/** The later of two moments, where there can be none. */
const later = (a: number | undefined, b: number | undefined): number | undefined =>
	a === undefined || (b !== undefined && b > a) ? b : a;

/**
 * Whom an email is counted for.
 *
 * @param msg The fetched message: the first address of its envelope's From is read, as its sender wrote it. A group's name
 *   (`Team: ann@example.com;`) comes before it as an entry without an address, and a name alone can have a made-up one.
 * @param group Whether to give the address or its domain.
 * @return The address or domain in lower case; undefined without one.
 */
function senderOf(msg: Pick<FetchMessageObject, "envelope">, group: SenderGroup): string | undefined {
	const written = (msg.envelope?.from ?? []).map((from) => (from.address ?? "").trim().toLowerCase());
	const address = written.find((from) => from && !isMadeUp(from)) ?? "";
	// An address without an @ is its own domain.
	return (group === "domain" ? (DOMAIN.exec(address)?.[1] ?? address) : address) || undefined;
}

/**
 * SenderTally: the emails counted in one call, over all its folders. Make one for each account and call.
 */
class SenderTally {
	private readonly group: SenderGroup;
	/** Whether copies of an email in more than one folder count once. */
	private readonly isOnce: boolean;
	private readonly senders: Map<string, Tally>;
	/** What tells each counted email from others: its Message-ID, From, Subject and Date. */
	private readonly seen: Set<string>;
	private duplicates: number;
	private unnamed: number;

	/**
	 * Create it, with nothing counted.
	 *
	 * @param group What to count by.
	 * @param isOnce Whether copies of an email in more than one folder count once.
	 */
	public constructor(group: SenderGroup, isOnce: boolean) {
		this.group = group;
		this.isOnce = isOnce;
		this.senders = new Map();
		this.seen = new Set();
		this.duplicates = 0;
		this.unnamed = 0;
	}

	/**
	 * Count an email. Of one that was counted in another folder only the arrival here can count, as its newest.
	 *
	 * @param msg The fetched message, with its envelope and internal date.
	 */
	public add(msg: FetchMessageObject): void {
		const id = this.isOnce ? messageIdOf(msg) : "";
		const key = `${id} ${copyShape(msg)}`;
		const sender = senderOf(msg, this.group);
		const isCopy = id !== "" && this.seen.has(key);
		if (isCopy) this.duplicates++;
		else if (id) this.seen.add(key);
		if (sender === undefined) {
			if (!isCopy) this.unnamed++;
			return;
		}
		const counted = this.senders.get(sender) ?? { messages: 0, newest: undefined };
		if (!isCopy) counted.messages++;
		counted.newest = later(counted.newest, arrivedAt(msg));
		this.senders.set(sender, counted);
	}

	/**
	 * The counts as the result gives them.
	 *
	 * @return The senders with the most emails first, of equal ones the one with the newest email; each count besides them
	 *   only when it isn't 0.
	 */
	public getResult(): Pick<SenderStats, "duplicates_skipped" | "no_sender" | "senders" | "senders_not_listed"> {
		/** For the order: without a date comes last. The lowest whole number, as two infinities have no difference. */
		const newestOf = ({ newest }: Tally): number => newest ?? Number.MIN_SAFE_INTEGER;
		const sorted = [...this.senders].sort(([, a], [, b]) => b.messages - a.messages || newestOf(b) - newestOf(a));
		return {
			...(this.duplicates ? { duplicates_skipped: this.duplicates } : {}),
			...(this.unnamed ? { no_sender: this.unnamed } : {}),
			senders: sorted.slice(0, MAX_SENDERS).map(([sender, { messages, newest }]) => ({
				sender: shortText(sender, MAX_SENDER) as string,
				messages,
				newest: newest === undefined ? undefined : isoDate(new Date(newest)),
			})),
			...(sorted.length > MAX_SENDERS ? { senders_not_listed: sorted.length - MAX_SENDERS } : {}),
		};
	}
}

/**
 * sender_stats: who sent the emails in a folder, or in those that search_emails searches with all_folders. The newest
 * SENDER_SCAN_LIMIT are counted, folder by folder with INBOX first; only their envelopes are read, and every folder is
 * opened read-only.
 *
 * @param client The connected client.
 * @param config The account's config: its Trash override, and the tests' senderScanLimit.
 * @param query Which emails count.
 * @param options `folder`, or undefined for all folders, and `group`.
 * @return A promise of the counts. It rejects as openFolder, searchUids and fetchByUid reject for the one folder; with all
 *   folders as searchableFolders rejects, and with a folder's error when the connection is lost.
 */
export async function countSenders(
	client: ImapFlow,
	config: Pick<AccountConfig, "folders" | "senderScanLimit">,
	query: SearchObject,
	{ folder, group }: { folder: string | undefined; group: SenderGroup },
): Promise<SenderStats> {
	const tally = new SenderTally(group, folder === undefined);
	/** How many more emails may be read. */
	let left = config.senderScanLimit ?? SENDER_SCAN_LIMIT;
	let scanned = 0;
	let isCut = false;
	/**
	 * Counts the newest emails of a folder, as many as may still be read. A folder that fails counts for nothing, and neither does
	 * an email that is gone before it is read.
	 *
	 * @param path The folder.
	 * @return A promise that resolves once they are counted. Rejects as openFolder, searchUids and fetchByUid reject.
	 */
	const count = async (path: string): Promise<void> => {
		await openFolder(client, path, { readOnly: true });
		let isPart = false;
		/** Notes that the server left emails out. */
		const onPart = (): void => {
			isPart = true;
		};
		const uids = (await searchUids(client, query, path, { strict: true, onPart })).sort((a, b) => b - a);
		const rows: FetchMessageObject[] = [];
		/** How many of the UIDs were asked for. One that is gone takes nothing from the limit. */
		let asked = 0;
		while (asked < uids.length && rows.length < left) {
			const batch = uids.slice(asked, asked + Math.min(DATE_BATCH, left - rows.length));
			asked += batch.length;
			rows.push(...(await fetchByUid(client, batch, { envelope: true, internalDate: true })));
		}
		for (const msg of rows) tally.add(msg);
		left -= rows.length;
		scanned += rows.length;
		isCut ||= isPart || asked < uids.length;
	};
	const places: Partial<SenderStats> = {};
	if (folder !== undefined) {
		places.folder = folder;
		await count(folder);
	} else {
		const { folders, more } = await searchableFolders(client, config, false);
		const failed: FolderFailure[] = [];
		const notScanned: string[] = [];
		places.folders_searched = [];
		for (const path of folders) {
			if (left <= 0) {
				notScanned.push(path);
				continue;
			}
			try {
				await count(path);
				places.folders_searched.push(path);
			} catch (err) {
				if (!client.usable) throw err;
				failed.push({ folder: path, error: getErrorMessage(err) });
			}
		}
		if (more) places.folder_limit_reached = true;
		if (failed.length) places.folders_failed = failed;
		if (notScanned.length) places.folders_not_scanned = notScanned;
	}
	isCut ||= places.folders_not_scanned !== undefined;
	return {
		...places,
		group_by: group,
		...(isCut ? { scanned, scan_limit_reached: true } : { total_matches: scanned }),
		...tally.getResult(),
	};
}
