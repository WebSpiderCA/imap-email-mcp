/**
 * IMAP Email MCP Server (Enterprise Fork): one lookup of a conversation by message IDs and subject (D22, D30, B17), the
 * path get_thread takes on every server without X-GM-THRID. thread.ts, which chooses the path, also reads Gmail's
 * messages with what is here (fetchThreadRows).
 *
 * @license MIT
 */

import type { FetchMessageObject, FetchQueryObject, ImapFlow, SearchObject } from "imapflow";

import { getErrorMessage, RebuiltError } from "./errors.ts";
import { openFolder } from "./folderCommands.ts";
import { searchUids } from "./imapClient.ts";
import { SCAN_BATCH } from "./matchScan.ts";
import { extractMessageIds, messageIdOf } from "./messageIds.ts";
import { fetchByUid } from "./messageParts.ts";
import { AUTOMATED_FIELDS, bulkKind, headerFields } from "./automated.ts";
import { type BulkMark, LIST_FETCH } from "./search.ts";

/** The client fetchThreadRows FETCHes with: imapflow's, of which only fetchAll is used (fetchByUid). */
type FetchClient = Pick<ImapFlow, "fetchAll">;

/**
 * The client the two paths search with: imapflow's, of which mailboxOpen, search (searchUids), fetchAll (fetchByUid)
 * and usable (whether a failure lost the connection) are used.
 */
export type SearchClient = Pick<ImapFlow, "mailboxOpen" | "search" | "fetchAll" | "usable">;

/**
 * A message's link IDs (linkIds): the IDs that may reach a search; `cut`, the cap left some out; `dropped`, some are
 * IDs no search can take.
 */
type LinkIds = { ids: string[]; cut: boolean; dropped: boolean };

/** linkIds' options: `cap` (default false) keeps at most the References root and the newest MAX_LINK_IDS. */
type LinkOptions = { cap?: boolean | undefined };

/**
 * A message as get_thread keeps it: imapflow's fetched row (THREAD_FETCH's fields, and the start message's threadId on
 * Gmail). A row fetchThreadRows read has its link IDs in `links` and its linking headers dropped; the start message
 * keeps its headers and has no `links`. The envelope and headers are the sender's text: untrusted, only compared.
 */
export type ThreadRow = FetchMessageObject & BulkMark & { links?: LinkIds };

/** A folder that couldn't be opened or searched, and its error's message (imapflow's errors carry text). */
export type FolderFailure = { folder: string; error: unknown };

/** startIds' result: the start message's IDs to search for, and whether some were left out. */
type StartIds = { ids: string[]; dropped: boolean };

/**
 * One message a lookup has read, kept or not: its folder, the message, its link IDs, whether it is kept, and
 * `partial` (its IDs were capped or couldn't all be searched; never set for the start message).
 */
type Candidate = { folder: string; row: ThreadRow; ids: string[]; kept: boolean; partial?: boolean };

/**
 * What a lookup found (HeaderThread.run): `found`, each folder's kept messages by UID, the start message in the first
 * folder's; `searched`, the folders a search has run in; `failed`, those that couldn't be opened or searched by ID;
 * `incomplete`, whether links were left unfollowed; `unlinked`, whether the start message has no ID to look for.
 */
type HeaderLookup = {
	found: Map<string, Map<number, ThreadRow>>;
	searched: Set<string>;
	failed: FolderFailure[];
	incomplete: boolean;
	unlinked: boolean;
};

/** Message IDs looked for in one UID SEARCH, each as one HEADER criterion per THREAD_HEADERS field, OR-ed. */
const THREAD_ID_GROUP = 10;

// The header path's bounds (HeaderThread), so a conversation of any size, or a message with any number of IDs, is
// read in bounded work; reaching one sets links_not_followed.

/** The most message IDs the header path follows. */
export const MAX_THREAD_IDS = 500;

/**
 * The most messages the header path keeps, and the most its ID searches read; also the most of a Gmail thread read
 * (thread.ts's threadByGmailId: the newest by UID).
 */
export const MAX_THREAD_SCAN = 1000;

/** The most same-subject candidates the header path reads per folder (the newest by UID). */
export const MAX_SUBJECT_SCAN = 1000;

/** The most ID searches the header path runs per folder. */
export const MAX_THREAD_SEARCHES = 100;

/** The most characters (code points) of a normalized subject a SUBJECT search sends. */
const MAX_SUBJECT_SEARCH = 200;

/** A reply's or forward's prefixes, any case and repeated: Re:, Fwd:, Fw:, AW:, WG:, SV:, Antw: (B17, B106). */
const SUBJECT_PREFIX = /^(?:(?:re|fwd?|aw|wg|sv|antw)\s*:\s*)+/i;

/** The fields whose message IDs link a conversation; X-Forwarded-Message-Id is a forward's (B14). */
const THREAD_HEADERS: string[] = ["message-id", "in-reply-to", "references", "x-forwarded-message-id"];

/** What get_thread fetches per message: a listing's fields and the linking headers (BODY.PEEK, nothing marked read). */
export const THREAD_FETCH: FetchQueryObject = { ...LIST_FETCH, headers: [...THREAD_HEADERS, ...AUTOMATED_FIELDS] };

/**
 * A message ID that may reach a search: one <id> of printable ASCII without quotes, backslashes or angle brackets, at
 * most 900 characters. extractMessageIds already drops an ID with whitespace (a CRLF) in it; this drops the rest.
 */
export const THREAD_ID = /^<[\x21\x23-\x3b\x3d\x3f-\x5b\x5d-\x7e]{1,898}>$/;

/**
 * The most of a message's header IDs the header path takes from a message other than the start (R2.2, SE3): its
 * References root and its newest MAX_LINK_IDS, as RFC 5322 §3.6.4 lets References be trimmed.
 */
export const MAX_LINK_IDS = 50;

/**
 * The linking headers of a fetched message, without the others that THREAD_FETCH asks for: a List-Id and a List-Unsubscribe have
 * their text in angle brackets too, and would pass for message IDs.
 *
 * @param msg The fetched message.
 * @return The headers of THREAD_HEADERS as lines, each unfolded; "" for none.
 */
const linkingHeaders = (msg: Pick<FetchMessageObject, "headers">): string =>
	headerFields(msg)
		.filter(({ name }) => THREAD_HEADERS.includes(name))
		.map(({ name, value }) => `${name}: ${value}`)
		.join("\r\n");

/**
 * The text of a header block's References field (folded lines included), or ''.
 *
 * @param text The header block as fetched (the sender's text).
 * @return The field's value after `References:` (the first such field, any case), its folded lines as written; ''
 *   when the block has none.
 */
const referencesField = (text: string): string => text.match(/^references:(.*(?:\r?\n[ \t].*)*)/im)?.[1] ?? "";

/**
 * A fetched message's link IDs: its envelope's Message-ID and In-Reply-To and the IDs in its linking headers
 * (THREAD_HEADERS), each one that may reach a search (THREAD_ID). With `cap` (every message but the start), at most its
 * References root and the newest MAX_LINK_IDS of its header IDs, so a stranger's message with thousands of IDs holds a
 * bounded number (R2.2, SE3). `cut`: the cap left some out; `dropped`: some are IDs no search can take (a quote, a
 * backslash, a non-ASCII character, over 900 characters; R2.2, SE6). Either may leave links unfollowed. The IDs are
 * the sender's text: only validated and compared, never interpreted.
 *
 * @param msg The fetched message (its headers and envelope are read).
 * @param options `cap` (default false).
 * @return `{ ids, cut, dropped }`, the IDs once each, the envelope's first. Throws TypeError when `msg` is null or
 *   undefined, or `options` is null; a fetched row never is, and this module never passes null.
 */
function linkIds(msg: Pick<FetchMessageObject, "headers" | "envelope">, { cap = false }: LinkOptions = {}): LinkIds {
	const text = linkingHeaders(msg);
	const all = extractMessageIds(text);
	const env = msg.envelope || {};
	const own = extractMessageIds([env.messageId, env.inReplyTo].filter(Boolean).join(" "));
	const cut = cap && all.length > MAX_LINK_IDS + 1;
	const picked = [
		...own,
		...(cut ? [...extractMessageIds(referencesField(text)).slice(0, 1), ...all.slice(-MAX_LINK_IDS)] : all),
	];
	return {
		ids: [...new Set(picked.filter((id) => THREAD_ID.test(id)))],
		cut,
		dropped: own.some((id) => !THREAD_ID.test(id)) || all.some((id) => !THREAD_ID.test(id)),
	};
}

/**
 * A UID SEARCH for messages that are, reply to, refer to or forward any of `ids` (each already a THREAD_ID).
 *
 * @param ids The message IDs, each one THREAD_ID passed, so no quote, backslash or line break reaches the SEARCH.
 * @return The search: one HEADER criterion per ID and THREAD_HEADERS field, OR-ed.
 */
const linkQuery = (ids: readonly string[]): SearchObject => ({
	or: ids.flatMap((id) => THREAD_HEADERS.map((field) => ({ header: { [field]: id } }))),
});

/**
 * Fetch `uids` (THREAD_FETCH) in the open folder, SCAN_BATCH at a time, into `into` (a map of UID to message). Each
 * row's link IDs are read (linkIds, capped) into row.links, its kind of bulk mail into row.bulk, and its headers dropped, so what is kept of a
 * message is bounded however long its headers were (R2.2, SE3); at most one batch's headers are held at a time.
 *
 * @param client The IMAP client, with the folder open.
 * @param uids The UIDs to fetch (each one a SEARCH returned).
 * @param into The map each row is put in, by UID.
 * @return A promise of the rows, in the order fetched: only the UIDs asked for that the server returned. It rejects
 *   as fetchByUid rejects (imapflow's error when a FETCH fails).
 */
export async function fetchThreadRows(
	client: FetchClient,
	uids: readonly number[],
	into: Map<number, ThreadRow>,
): Promise<ThreadRow[]> {
	const rows: ThreadRow[] = [];
	for (let i = 0; i < uids.length; i += SCAN_BATCH) {
		// Typed as the rows they become (a FetchMessageObject is a ThreadRow without links).
		for (const row of (await fetchByUid(client, uids.slice(i, i + SCAN_BATCH), THREAD_FETCH)) as ThreadRow[]) {
			row.links = linkIds(row, { cap: true });
			row.bulk = bulkKind(headerFields(row));
			delete row.headers;
			into.set(row.uid, row);
			rows.push(row);
		}
	}
	return rows;
}

/**
 * The start message's IDs to search for, at most MAX_THREAD_IDS: its own Message-ID, its In-Reply-To and the thread's
 * root (the first ID in its References) first, then the rest of its linking headers in order (not capped by
 * MAX_LINK_IDS: it is the one message asked about). `dropped` says whether some were left out: past MAX_THREAD_IDS, or
 * IDs no search can take (R2.2, SE6).
 *
 * @param start The start message as fetched (its headers and envelope are read).
 * @return `{ ids, dropped }`, each ID one THREAD_ID passed, once. Throws TypeError when `start` is null or undefined;
 *   a fetched message never is.
 */
function startIds(start: Pick<FetchMessageObject, "headers" | "envelope">): StartIds {
	const refs = referencesField(linkingHeaders(start));
	const own = [messageIdOf(start), String(start.envelope?.inReplyTo ?? "").trim(), extractMessageIds(refs)[0] ?? ""];
	const links = linkIds(start);
	const ids = [...new Set([...own, ...links.ids].filter((id) => THREAD_ID.test(id)))];
	return { ids: ids.slice(0, MAX_THREAD_IDS), dropped: ids.length > MAX_THREAD_IDS || links.dropped };
}

/**
 * A subject as the header path searches for it (B17): control characters (CR, LF and the rest) made spaces,
 * whitespace collapsed, the leading Re:/Fwd:/Fw:/AW:/WG:/SV:/Antw: prefixes removed. '' for none. Compared without case
 * (subjectKey).
 *
 * @param subject The envelope's subject (the sender's text), or undefined.
 * @return The normalized subject; '' when there is none or nothing is left.
 */
const normalizeSubject = (subject: string | undefined): string =>
	String(subject ?? "")
		.replace(/\p{Cc}/gu, " ")
		.replace(/\s+/g, " ")
		.trim()
		.replace(SUBJECT_PREFIX, "")
		.trim();

/**
 * A subject as two are compared: normalized (normalizeSubject), in lower case.
 *
 * @param subject The envelope's subject (the sender's text), or undefined.
 * @return The key; '' when there is no subject.
 */
const subjectKey = (subject: string | undefined): string => normalizeSubject(subject).toLowerCase();

/**
 * The text a SUBJECT search sends for a normalized subject: its first MAX_SUBJECT_SEARCH code points.
 *
 * @param normalized A subject normalizeSubject gave (no control character, so no line break reaches the SEARCH).
 * @return Its first MAX_SUBJECT_SEARCH code points, trimmed.
 */
const subjectSearchText = (normalized: string): string => [...normalized].slice(0, MAX_SUBJECT_SEARCH).join("").trim();

/**
 * HeaderThread: one lookup of the conversation a message is in, by message IDs and subject, in the folders given (D22,
 * D30, B17). Make one for each lookup and run it once.
 *
 * Kept, so in the conversation: the start message, every message an ID search finds (it carries a kept ID as the server
 * compares them, which RFC 3501 makes without case), and every same-subject message whose linking headers share an ID
 * with a message already kept, repeated until nothing joins, so a same-subject message of another conversation never
 * does. The ID searches repeat while kept messages bring new IDs, bounded by MAX_THREAD_IDS, MAX_THREAD_SCAN and
 * MAX_THREAD_SEARCHES. Every folder is opened read-only, and only IDs THREAD_ID passed reach a SEARCH.
 */
export class HeaderThread {
	private readonly client: SearchClient;
	/** The folders to search, the start message's first. Each map below by folder has an entry for every one of them. */
	private readonly folders: readonly [string, ...string[]];
	private readonly start: ThreadRow;
	/** Each folder's kept messages, by UID. */
	private readonly found: Map<string, Map<number, ThreadRow>>;
	/** The folders a search has run in. */
	private readonly searched: Set<string>;
	/**
	 * The folders this lookup couldn't open or search by ID; each is left out from then on. The caller's failures aren't in it:
	 * a folder the Gmail path failed in (All Mail, when it refused the X-GM-THRID search) is still searched here (R2.2, CO2).
	 */
	private readonly failed: FolderFailure[];
	/** Whether links were left unfollowed: a bound was reached, or an ID can't be searched for. Never false again. */
	private incomplete: boolean;
	/** Each folder's messages read so far, kept or not, by UID. */
	private readonly pool: Map<string, Map<number, Candidate>>;
	/** The messages not yet kept, by each ID they carry. */
	private readonly waiting: Map<string, Candidate[]>;
	/** The IDs the kept messages carry, at most MAX_THREAD_IDS. */
	private readonly keptIds: Set<string>;
	/** How many messages are kept, at most MAX_THREAD_SCAN. */
	private keptCount: number;
	/** How many messages the ID searches have read, the start message counted: at most MAX_THREAD_SCAN. */
	private scanned: number;
	/** How many ID searches have run in each folder, at most MAX_THREAD_SEARCHES. */
	private readonly searches: Map<string, number>;

	/**
	 * Create it, with nothing looked up.
	 *
	 * @param client The IMAP client, connected.
	 * @param folders The folders to search, each once, the start message's first.
	 * @param start The start message as fetched (THREAD_FETCH).
	 */
	public constructor(client: SearchClient, folders: readonly [string, ...string[]], start: ThreadRow) {
		this.client = client;
		this.folders = folders;
		this.start = start;
		this.found = new Map(folders.map((f) => [f, new Map()]));
		this.searched = new Set();
		this.failed = [];
		this.incomplete = false;
		this.pool = new Map(folders.map((f) => [f, new Map()]));
		this.waiting = new Map();
		this.keptIds = new Set();
		this.keptCount = 0;
		this.scanned = 1;
		this.searches = new Map(folders.map((f) => [f, 0]));
	}

	/**
	 * Look the conversation up: the start message, then the same-subject candidates, then the ID searches. With a start
	 * message that has no ID nothing is searched, as nothing can link to it.
	 *
	 * @return A promise of what was found. An open, an ID search or its FETCH that fails puts the folder in `failed`; it
	 *   rejects with that error instead when the connection is no longer usable after it.
	 */
	public async run(): Promise<HeaderLookup> {
		const { ids, dropped } = startIds(this.start);
		this.incomplete = dropped;
		const [folder] = this.folders;
		const entry = { folder, row: this.start, ids, kept: false };
		this.pool.get(folder)!.set(this.start.uid, entry);
		this.keep(entry);
		if (ids.length) {
			await this.addSameSubject();
			await this.followIds();
		}
		const { found, searched, failed, incomplete } = this;
		return { found, searched, failed, incomplete, unlinked: !ids.length };
	}

	/**
	 * Pool the same-subject candidates of every folder, so that a long conversation takes few rounds of ID searches. Best
	 * effort: a server that refuses the SUBJECT search still gets the ID searches, which find the same messages.
	 *
	 * @return A promise that resolves when every folder is done. It rejects as run rejects.
	 */
	private async addSameSubject(): Promise<void> {
		const subject = normalizeSubject(this.start.envelope?.subject);
		if (!subject) return;
		for (const folder of this.folders) {
			try {
				await openFolder(this.client, folder, { readOnly: true });
			} catch (err) {
				this.fail(folder, err);
				continue;
			}
			try {
				await this.readSameSubject(folder, subject);
			} catch (err) {
				if (!this.client.usable) throw err;
				// Not a failure of the folder: see above.
			}
		}
	}

	/**
	 * Pool the open folder's messages whose normalized subject is the start message's: a SUBJECT search, the newest
	 * MAX_SUBJECT_SCAN by UID read, then filtered to exact equality.
	 *
	 * @param folder The open folder.
	 * @param subject The start message's subject (normalizeSubject), not empty.
	 * @return A promise that resolves when they are pooled. It rejects when the search or a FETCH fails.
	 */
	private async readSameSubject(folder: string, subject: string): Promise<void> {
		const key = subject.toLowerCase();
		const have = this.pool.get(folder)!;
		let uids = (await searchUids(this.client, { subject: subjectSearchText(subject) }, folder)).sort((a, b) => b - a);
		this.searched.add(folder);
		if (uids.length > MAX_SUBJECT_SCAN) {
			this.incomplete = true;
			uids = uids.slice(0, MAX_SUBJECT_SCAN);
		}
		const fresh = uids.filter((uid) => !have.has(uid)).sort((a, b) => a - b);
		for (const row of await fetchThreadRows(this.client, fresh, new Map())) {
			if (subjectKey(row.envelope?.subject) === key) this.add(folder, row);
		}
	}

	/**
	 * Search every folder for the kept IDs, round after round, while kept messages bring IDs not yet searched for.
	 *
	 * @return A promise that resolves when no ID is left. It rejects as run rejects.
	 */
	private async followIds(): Promise<void> {
		const searchedIds = new Set<string>();
		for (;;) {
			const pending = [...this.keptIds].filter((id) => !searchedIds.has(id));
			if (!pending.length) return;
			for (const id of pending) searchedIds.add(id);
			for (const folder of this.folders) {
				if (this.failed.some((f) => f.folder === folder)) continue;
				try {
					await openFolder(this.client, folder, { readOnly: true });
					await this.keepLinked(folder, await this.searchIds(folder, pending));
				} catch (err) {
					this.fail(folder, err);
				}
			}
		}
	}

	/**
	 * Search the open folder for messages linked to any of `ids`, THREAD_ID_GROUP to a search, while the folder has
	 * searches left.
	 *
	 * @param folder The open folder.
	 * @param ids The IDs, each one THREAD_ID passed.
	 * @return A promise of the UIDs found, each once. It rejects as searchUids rejects.
	 */
	private async searchIds(folder: string, ids: readonly string[]): Promise<Set<number>> {
		const uids = new Set<number>();
		for (let i = 0; i < ids.length; i += THREAD_ID_GROUP) {
			const count = this.searches.get(folder)!;
			if (count >= MAX_THREAD_SEARCHES) {
				this.incomplete = true;
				break;
			}
			this.searches.set(folder, count + 1);
			for (const uid of await searchUids(this.client, linkQuery(ids.slice(i, i + THREAD_ID_GROUP)), folder))
				uids.add(uid);
			this.searched.add(folder);
		}
		return uids;
	}

	/**
	 * Keep what an ID search found in the open folder, reading what isn't pooled yet: the lowest UIDs, while the lookup may
	 * read more. It is linked even when its copy of the ID differs in case, so it is kept, never left waiting.
	 *
	 * @param folder The open folder.
	 * @param uids The UIDs found.
	 * @return A promise that resolves when they are kept. It rejects as fetchThreadRows rejects.
	 */
	private async keepLinked(folder: string, uids: ReadonlySet<number>): Promise<void> {
		const have = this.pool.get(folder)!;
		for (const uid of uids) if (have.has(uid)) this.keep(have.get(uid)!);
		let fresh = [...uids].filter((uid) => !have.has(uid)).sort((a, b) => a - b);
		if (this.scanned + fresh.length > MAX_THREAD_SCAN) {
			this.incomplete = true;
			fresh = fresh.slice(0, Math.max(0, MAX_THREAD_SCAN - this.scanned));
		}
		this.scanned += fresh.length;
		for (const row of await fetchThreadRows(this.client, fresh, new Map())) this.keep(this.add(folder, row));
	}

	/**
	 * Pool a message (once), kept at once when it carries a kept ID, else waiting for one of its IDs to be kept.
	 *
	 * @param folder The message's folder.
	 * @param row The message as fetchThreadRows read it.
	 * @return Its entry in the pool: the one already there, when it was pooled before.
	 */
	private add(folder: string, row: ThreadRow): Candidate {
		const have = this.pool.get(folder)!;
		if (have.has(row.uid)) return have.get(row.uid)!;
		const { ids, cut, dropped } = row.links ?? linkIds(row, { cap: true });
		const entry = { folder, row, ids, kept: false, partial: cut || dropped };
		have.set(row.uid, entry);
		if (ids.some((id) => this.keptIds.has(id))) {
			this.keep(entry);
			return entry;
		}
		for (const id of ids) {
			if (!this.waiting.has(id)) this.waiting.set(id, []);
			this.waiting.get(id)!.push(entry);
		}
		return entry;
	}

	/**
	 * Keep a message, and every waiting one its IDs link, directly or through another. They go through a queue, not by a call
	 * for each, so the stack stays flat however many join. Past MAX_THREAD_SCAN messages or MAX_THREAD_IDS IDs, the rest is
	 * left out and the lookup is incomplete.
	 *
	 * @param entry The message's entry in the pool.
	 */
	private keep(entry: Candidate): void {
		const queue = [entry];
		while (queue.length) {
			// The loop's condition: the queue holds one.
			const e = queue.pop()!;
			if (e.kept) continue;
			if (this.keptCount >= MAX_THREAD_SCAN) {
				this.incomplete = true;
				continue;
			}
			e.kept = true;
			this.keptCount++;
			// A kept message whose IDs were capped or couldn't all be searched may link to messages not found (SE3, SE6)
			if (e.partial) this.incomplete = true;
			this.found.get(e.folder)!.set(e.row.uid, e.row);
			for (const id of e.ids) {
				if (this.keptIds.has(id)) continue;
				if (this.keptIds.size >= MAX_THREAD_IDS) {
					this.incomplete = true;
					continue;
				}
				this.keptIds.add(id);
				for (const other of this.waiting.get(id) ?? []) if (!other.kept) queue.push(other);
				this.waiting.delete(id);
			}
		}
	}

	/**
	 * Note that a folder couldn't be opened or searched by ID, so it is left out from then on. Throws `err` instead when
	 * the connection was lost: no other folder can be searched either; and when the folder was rebuilt: what was found in it is wrong.
	 *
	 * @param folder The one that failed.
	 * @param err What was thrown.
	 */
	private fail(folder: string, err: unknown): void {
		if (!this.client.usable || err instanceof RebuiltError) throw err;
		this.failed.push({ folder, error: getErrorMessage(err) });
	}
}
