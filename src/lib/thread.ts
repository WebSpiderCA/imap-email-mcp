/**
 * IMAP Email MCP Server: get_thread (B15, D22): by X-GM-THRID in Gmail's All Mail, otherwise by message IDs and
 * subject.
 *
 * @license MIT
 */

import type { FetchMessageObject, FetchQueryObject, ImapFlow, MessageAddressObject, SearchObject } from "imapflow";
import { simpleParser } from "mailparser";

import type { AccountConfig } from "../types/index.ts";
import { fromOwner, ownAddresses } from "./compose.ts";
import { InputError } from "./errors.ts";
import { hasFlag } from "./format.ts";
import { hasCap, resolveSpecialFolder, searchUids } from "./imapClient.ts";
import { messageText } from "./message.ts";
import { copyShape, extractMessageIds, firstId, messageIdOf } from "./messageIds.ts";
import { fetchByUid, fetchPreviews } from "./messageParts.ts";
import { arrival, LIST_FETCH, SCAN_BATCH, summarize } from "./search.ts";

/** The client fetchThreadRows FETCHes with: imapflow's, of which only fetchAll is used (fetchByUid). */
type FetchClient = Pick<ImapFlow, "fetchAll">;

/**
 * The client the two paths search with: imapflow's, of which mailboxOpen, search (searchUids), fetchAll (fetchByUid)
 * and usable (whether a failure lost the connection) are used.
 */
type SearchClient = Pick<ImapFlow, "mailboxOpen" | "search" | "fetchAll" | "usable">;

/** The client include_text reads with: imapflow's, of which mailboxOpen, fetchAll (fetchByUid) and usable are used. */
type TextClient = Pick<ImapFlow, "mailboxOpen" | "fetchAll" | "usable">;

/**
 * A caught failure's fields as this module reads them (its `message`): imapflow rejects with Errors, but a caught
 * value is unknown, so the field is read as unknown; null and undefined have no fields.
 */
type ErrorFields = Record<string, unknown> | null | undefined;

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
type ThreadRow = FetchMessageObject & { links?: LinkIds };

/** A folder that couldn't be opened or searched, and its error's message (imapflow's errors carry text). */
type FolderFailure = { folder: string; error: unknown };

/** threadByGmailId's result: the messages read (UID to message), and whether more were found than read. */
type GmailThread = { msgs: Map<number, ThreadRow>; incomplete: boolean };

/** startIds' result: the start message's IDs to search for, and whether some were left out. */
type StartIds = { ids: string[]; dropped: boolean };

/**
 * One candidate of the header path, kept or not: its folder, the message, its link IDs, whether it is kept, and
 * `partial` (its IDs were capped or couldn't all be searched; never set for the start message).
 */
type Candidate = { folder: string; row: ThreadRow; ids: string[]; kept: boolean; partial?: boolean };

/** How findThread found the conversation: by message IDs and subject, or by Gmail's X-GM-THRID. */
type ThreadMethod = "headers" | "gmail_thread_id";

/**
 * One message findThread found: its folder, the folder's place in the found order, and the message. `duplicate` is
 * set only by readThread, on the copies of a Message-ID that differ.
 */
type ThreadMessage = { folder: string; order: number; msg: ThreadRow; duplicate?: true };

/** findThread's result (see findThread). */
type FoundThread = {
	start: FetchMessageObject;
	method: ThreadMethod;
	searched: Set<string>;
	failed: FolderFailure[];
	incomplete: boolean;
	unlinked: boolean;
	all: ThreadMessage[];
};

/** include_text's options (B26): `trim`, the texts trimmed; `budget`, the characters all texts share. */
type TextOptions = { trim: boolean; budget: number };

/** readThread's options: `previews`, each message's preview; `text`, include_text's options (undefined without it). */
type ThreadOptions = { previews: boolean; text: TextOptions | undefined };

/** A text's trim fields, as messageText gives them (none when it isn't trimmed). */
type TextFields = ReturnType<typeof messageText>["fields"];

/**
 * Why a message's text was left out: over MAX_THREAD_TEXT_BYTES, past the budget, or a read that failed and why.
 * Never empty, so a text_omitted that is set is always true.
 */
type OmittedReason = "too large" | "result limit" | `failed: ${string}`;

/**
 * batchTexts' read of one message: why its text was left out, or the text (cut to the budget), its whole length and
 * its trim fields. Each variant's keys are `never` in the other, so text_omitted tells them apart.
 */
type ReadText =
	| { text_omitted: OmittedReason; text?: never; chars?: never; fields?: never }
	| { text_omitted?: never; text: string; chars: number; fields: TextFields };

/** The fields a listed message gains from include_text: why its text was left out, or the text and its fields. */
type ShownText = { text_omitted: OmittedReason } | ({ text: string; text_truncated?: true } & TextFields);

/** threadTexts' result: each listed message's include_text fields, and whether the budget was reached. */
type ThreadTexts = { shown: Map<ThreadMessage, ShownText>; reached: boolean };

/**
 * One message of get_thread's `messages`: its summary (with its folder), its first Message-ID and In-Reply-To,
 * duplicate_message_id (true) only when set, and include_text's fields (none without include_text).
 */
type ThreadListedMessage = ReturnType<typeof summarize> & {
	message_id: string | undefined;
	in_reply_to: string | undefined;
	duplicate_message_id?: true;
} & (ShownText | Record<never, never>);

/** readThread's result (see readThread): each key with `?` present only when it applies. */
type ThreadListing = {
	folder: string;
	uid: number;
	method: ThreadMethod;
	folders_searched: string[];
	folders_failed?: FolderFailure[];
	total: number;
	truncated?: true;
	links_not_followed?: true;
	text_budget_reached?: true;
	messages: ThreadListedMessage[];
};

/** B25's check's status: "checked", or "not checked: <why>". */
type ReplyStatus = "checked" | `not checked: ${string}`;

/**
 * The newer message B25's check found, as a listing shows it (folder, uid, date, from, subject; the folder is always
 * the one it was found in, though summarize's type leaves it optional), where a reply to it would go (`replyTo`),
 * whether that Reply-To isn't its From, and whether a reply would go only to the owner's own addresses (`ownOnly`).
 * Its text is the sender's: untrusted.
 */
type NewerMessage = Pick<ReturnType<typeof summarize>, "uid" | "date" | "from" | "subject"> & {
	folder: string | undefined;
	replyTo: string[];
	replyToDiffers: boolean;
	ownOnly: boolean;
};

/** newerInThread's result: the status, or the newer message (each without the other). */
type NewerCheck = { status: ReplyStatus; newer?: never } | { newer: NewerMessage; status?: never };

/** The most messages get_thread returns. */
export const MAX_THREAD = 50;

/** Message IDs looked for in one UID SEARCH, each as one HEADER criterion per THREAD_HEADERS field, OR-ed. */
const THREAD_ID_GROUP = 10;

// The header path's bounds (threadByHeaders), so a conversation of any size, or a message with any number of IDs, is
// read in bounded work; reaching one sets links_not_followed.

/** The most message IDs the header path follows. */
export const MAX_THREAD_IDS = 500;

/**
 * The most messages the header path keeps, and the most its ID searches read; also the most of a Gmail thread read
 * (threadByGmailId: the newest by UID).
 */
export const MAX_THREAD_SCAN = 1000;

/** The most same-subject candidates the header path reads per folder (the newest by UID). */
export const MAX_SUBJECT_SCAN = 1000;

/** The most ID searches the header path runs per folder. */
export const MAX_THREAD_SEARCHES = 100;

/** The most characters (code points) of a normalized subject a SUBJECT search sends. */
const MAX_SUBJECT_SEARCH = 200;

/** A reply's or forward's prefixes, any case and repeated: Re:, Fwd:, Fw:, AW:, SV:, Antw: (B17). */
const SUBJECT_PREFIX = /^(?:(?:re|fwd?|aw|sv|antw)\s*:\s*)+/i;

/** The fields whose message IDs link a conversation; X-Forwarded-Message-Id is a forward's (B14). */
const THREAD_HEADERS: string[] = ["message-id", "in-reply-to", "references", "x-forwarded-message-id"];

/** What get_thread fetches per message: a listing's fields and the linking headers (BODY.PEEK, nothing marked read). */
const THREAD_FETCH: FetchQueryObject = { ...LIST_FETCH, headers: THREAD_HEADERS };

/**
 * A message ID that may reach a search: one <id> of printable ASCII without quotes, backslashes or angle brackets, at
 * most 900 characters. extractMessageIds already drops an ID with whitespace (a CRLF) in it; this drops the rest.
 */
export const THREAD_ID = /^<[\x21\x23-\x3b\x3d\x3f-\x5b\x5d-\x7e]{1,898}>$/;

/** An X-GM-THRID as Gmail gives it: an unsigned 64-bit number. */
const GMAIL_THREAD_ID = /^\d{1,20}$/;

/**
 * The most of a message's header IDs the header path takes from a message other than the start (R2.2, SE3): its
 * References root and its newest MAX_LINK_IDS, as RFC 5322 §3.6.4 lets References be trimmed.
 */
export const MAX_LINK_IDS = 50;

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
	const text = msg.headers ? msg.headers.toString() : "";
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
 * row's link IDs are read (linkIds, capped) into row.links and its linking headers dropped, so what is kept of a
 * message is bounded however long its headers were (R2.2, SE3); at most one batch's headers are held at a time.
 *
 * @param client The IMAP client, with the folder open.
 * @param uids The UIDs to fetch (each one a SEARCH returned).
 * @param into The map each row is put in, by UID.
 * @return A promise of the rows, in the order fetched: only the UIDs asked for that the server returned. It rejects
 *   as fetchByUid rejects (imapflow's error when a FETCH fails).
 */
async function fetchThreadRows(
	client: FetchClient,
	uids: readonly number[],
	into: Map<number, ThreadRow>,
): Promise<ThreadRow[]> {
	const rows: ThreadRow[] = [];
	for (let i = 0; i < uids.length; i += SCAN_BATCH) {
		// Typed as the rows they become (a FetchMessageObject is a ThreadRow without links).
		for (const row of (await fetchByUid(client, uids.slice(i, i + SCAN_BATCH), THREAD_FETCH)) as ThreadRow[]) {
			row.links = linkIds(row, { cap: true });
			delete row.headers;
			into.set(row.uid, row);
			rows.push(row);
		}
	}
	return rows;
}

/**
 * Gmail's path (X-GM-EXT-1): one UID SEARCH X-GM-THRID in All Mail (`allMail`, the \All folder), opened read-only,
 * and the newest MAX_THREAD_SCAN of what it finds read. `{ msgs, incomplete }` (msgs a map of UID to message,
 * incomplete when more were found than read), or null when All Mail can't be searched (`failed` says why) or the
 * search finds nothing (the start message may be in Trash or Spam, which All Mail leaves out).
 *
 * @param client The IMAP client, connected.
 * @param allMail All Mail's path.
 * @param threadId The start message's X-GM-THRID (GMAIL_THREAD_ID passed: digits only).
 * @param failed Where a failure is recorded: `{ folder, error }`, the error's message.
 * @return A promise of the thread, or null (see above). An open, search or FETCH that fails, and searchUids'
 *   undefined (no folder open, which can't follow a successful open: its TypeError), are recorded in `failed`; it
 *   rejects with that error instead when the connection is no longer usable after it.
 */
async function threadByGmailId(
	client: SearchClient,
	allMail: string,
	threadId: string,
	failed: FolderFailure[],
): Promise<GmailThread | null> {
	const msgs = new Map<number, ThreadRow>();
	let incomplete = false;
	try {
		await client.mailboxOpen(allMail, { readOnly: true });
		// A list once a folder is open: asserted rather than checked, so the TypeError without one is as it was.
		let uids = ((await searchUids(client, { threadId }, allMail)) as number[]).sort((a, b) => a - b);
		if (uids.length > MAX_THREAD_SCAN) {
			incomplete = true;
			uids = uids.slice(-MAX_THREAD_SCAN);
		}
		await fetchThreadRows(client, uids, msgs);
	} catch (err) {
		if (!client.usable) throw err;
		failed.push({ folder: allMail, error: (err as ErrorFields)?.message || String(err) });
		return null;
	}
	return msgs.size ? { msgs, incomplete } : null;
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
	const refs = start.headers ? referencesField(start.headers.toString()) : "";
	const own = [messageIdOf(start), String(start.envelope?.inReplyTo ?? "").trim(), extractMessageIds(refs)[0] ?? ""];
	const links = linkIds(start);
	const ids = [...new Set([...own, ...links.ids].filter((id) => THREAD_ID.test(id)))];
	return { ids: ids.slice(0, MAX_THREAD_IDS), dropped: ids.length > MAX_THREAD_IDS || links.dropped };
}

/**
 * A subject as the header path searches for it (B17): control characters (CR, LF and the rest) made spaces,
 * whitespace collapsed, the leading Re:/Fwd:/Fw:/AW:/SV:/Antw: prefixes removed. '' for none. Compared without case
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
 * The other servers' path (D22, D30, B17): the start message's folder, Sent and INBOX (only those), each opened
 * read-only. Candidates: the messages whose normalized subject is the start message's (a SUBJECT search, the newest
 * MAX_SUBJECT_SCAN by UID read, then filtered to exact equality; best effort, as the ID searches find the same
 * messages), and the messages the ID searches find (linkQuery, for every ID a kept message carries, the thread's root
 * included). Kept: the start message, every message an ID search finds (it carries a kept ID as the server compares
 * them, which RFC 3501 makes without case), and every candidate whose linking headers share an ID with a message
 * already kept, repeated until nothing joins, so a same-subject message of another conversation never does. The ID
 * searches repeat while kept messages bring new IDs, bounded by MAX_THREAD_IDS, MAX_THREAD_SCAN and MAX_THREAD_SEARCHES.
 * `found` maps each folder to its kept messages (UID to message), the start message already in it; `searched` gets
 * each folder once a search in it has run. A folder that can't be opened or searched by ID goes to `failed` and is
 * left out after. `first` is startIds(start), when the caller already has it. Returns whether links were left
 * unfollowed (a cap was reached). Only IDs THREAD_ID passed reach a SEARCH.
 *
 * @param client The IMAP client, connected.
 * @param folders The folders to search, the start message's first (findThread's list, never empty).
 * @param start The start message as fetched.
 * @param found Each folder of `folders` to its kept messages (UID to message), the start message in its folder's.
 * @param failed Where a folder's failure is recorded: `{ folder, error }`, the error's message.
 * @param searched Gets each folder once a search in it has run.
 * @param first startIds(start), when the caller already has it.
 * @return A promise of whether links were left unfollowed. A SUBJECT search or its FETCH that fails (searchUids'
 *   undefined too: no folder open, its TypeError) is skipped; an open, an ID search (searchUids' undefined too) or its
 *   FETCH that fails puts the folder in `failed`. It rejects with that error instead when the connection is no longer
 *   usable after it.
 */
async function threadByHeaders(
	client: SearchClient,
	folders: readonly [string, ...string[]],
	start: ThreadRow,
	found: Map<string, Map<number, ThreadRow>>,
	failed: FolderFailure[],
	searched: Set<string>,
	first: StartIds = startIds(start),
): Promise<boolean> {
	let incomplete = first.dropped;
	const keptIds = new Set<string>();
	const searchedIds = new Set<string>();
	// pool, found and searches hold every folder of `folders` (pool and searches are built from it, found by findThread
	// from the same list), and only those folders are looked up in them, so each get below gives the folder's entry.
	/** Each folder's candidates read so far, kept or not: UID to { folder, row, ids, kept }. */
	const pool = new Map<string, Map<number, Candidate>>(folders.map((f) => [f, new Map()]));
	/** The candidates not yet kept, by each ID they carry. */
	const waiting = new Map<string, Candidate[]>();
	let keptCount = 0;
	const keep = (entry: Candidate): void => {
		const queue = [entry];
		while (queue.length) {
			// The loop's condition: the queue holds one.
			const e = queue.pop()!;
			if (e.kept) continue;
			if (keptCount >= MAX_THREAD_SCAN) {
				incomplete = true;
				continue;
			}
			e.kept = true;
			keptCount++;
			// A kept message whose IDs were capped or couldn't all be searched may link to messages not found (SE3, SE6)
			if (e.partial) incomplete = true;
			found.get(e.folder)!.set(e.row.uid, e.row);
			for (const id of e.ids) {
				if (keptIds.has(id)) continue;
				if (keptIds.size >= MAX_THREAD_IDS) {
					incomplete = true;
					continue;
				}
				keptIds.add(id);
				for (const other of waiting.get(id) ?? []) if (!other.kept) queue.push(other);
				waiting.delete(id);
			}
		}
	};
	/** Pool a candidate (once), kept at once when it carries a kept ID; its entry. */
	const add = (folder: string, row: ThreadRow): Candidate => {
		if (pool.get(folder)!.has(row.uid)) return pool.get(folder)!.get(row.uid)!;
		const { ids, cut, dropped } = row.links ?? linkIds(row, { cap: true });
		const entry = { folder, row, ids, kept: false, partial: cut || dropped };
		pool.get(folder)!.set(row.uid, entry);
		if (ids.some((id) => keptIds.has(id))) {
			keep(entry);
			return entry;
		}
		for (const id of ids) {
			if (!waiting.has(id)) waiting.set(id, []);
			waiting.get(id)!.push(entry);
		}
		return entry;
	};
	const startEntry = { folder: folders[0], row: start, ids: first.ids, kept: false };
	pool.get(folders[0])!.set(start.uid, startEntry);
	found.get(folders[0])!.delete(start.uid);
	keep(startEntry);
	if (!keptIds.size) return incomplete; // Nothing can link to a message with no IDs.
	// The folders this path couldn't search: its own list, so a folder the Gmail path failed in (All Mail, when its
	// X-GM-THRID search was refused) is still searched by ID here (R2.2, CO2). Every failure also goes to `failed`.
	const failedHere = new Set<string>();
	const failure = (folder: string, err: unknown): void => {
		failedHere.add(folder);
		failed.push({ folder, error: (err as ErrorFields)?.message || String(err) });
	};
	const usable = (folder: string): boolean => !failedHere.has(folder);

	// Same-subject candidates, once per folder.
	const subject = normalizeSubject(start.envelope?.subject);
	const key = subject.toLowerCase();
	if (subject) {
		for (const folder of folders) {
			try {
				await client.mailboxOpen(folder, { readOnly: true });
			} catch (err) {
				if (!client.usable) throw err;
				failure(folder, err);
				continue;
			}
			try {
				// A list once a folder is open: asserted rather than checked, so the TypeError without one is as it was.
				let uids = ((await searchUids(client, { subject: subjectSearchText(subject) }, folder)) as number[]).sort(
					(a, b) => b - a,
				);
				searched.add(folder);
				if (uids.length > MAX_SUBJECT_SCAN) {
					incomplete = true;
					uids = uids.slice(0, MAX_SUBJECT_SCAN);
				}
				const fresh = uids.filter((uid) => !pool.get(folder)!.has(uid)).sort((a, b) => a - b);
				for (const row of await fetchThreadRows(client, fresh, new Map())) {
					if (subjectKey(row.envelope?.subject) === key) add(folder, row);
				}
			} catch (err) {
				if (!client.usable) throw err;
				// Best effort: a server that refuses this search still gets the ID searches, which find the same messages.
			}
		}
	}

	// The ID searches, while kept messages bring IDs not yet searched for.
	let scanned = 1;
	const searches = new Map<string, number>(folders.map((f) => [f, 0]));
	for (;;) {
		const pending = [...keptIds].filter((id) => !searchedIds.has(id));
		if (!pending.length) break;
		for (const id of pending) searchedIds.add(id);
		for (const folder of folders) {
			if (!usable(folder)) continue;
			const have = pool.get(folder)!;
			try {
				await client.mailboxOpen(folder, { readOnly: true });
				const uids = new Set<number>();
				for (let i = 0; i < pending.length; i += THREAD_ID_GROUP) {
					if (searches.get(folder)! >= MAX_THREAD_SEARCHES) {
						incomplete = true;
						break;
					}
					searches.set(folder, searches.get(folder)! + 1);
					// A list once a folder is open: asserted rather than checked, so the TypeError without one is as it was.
					for (const uid of (await searchUids(
						client,
						linkQuery(pending.slice(i, i + THREAD_ID_GROUP)),
						folder,
					)) as number[])
						uids.add(uid);
					searched.add(folder);
				}
				// What an ID search finds is linked, even when its copy of the ID differs in case: kept, not left waiting.
				for (const uid of uids) if (have.has(uid)) keep(have.get(uid)!);
				let fresh = [...uids].filter((uid) => !have.has(uid)).sort((a, b) => a - b);
				if (scanned + fresh.length > MAX_THREAD_SCAN) {
					incomplete = true;
					fresh = fresh.slice(0, Math.max(0, MAX_THREAD_SCAN - scanned));
				}
				scanned += fresh.length;
				for (const row of await fetchThreadRows(client, fresh, new Map())) keep(add(folder, row));
			} catch (err) {
				if (!client.usable) throw err;
				failure(folder, err);
			}
		}
	}
	return incomplete;
}

/**
 * The conversation `uid` in `folder` is in (D22), as get_thread and B25's reply check find it. On Gmail (X-GM-EXT-1
 * and a \All folder) its X-GM-THRID searched in All Mail (the start message added from its own folder when All Mail
 * doesn't hold it); otherwise, or when that finds nothing, threadByHeaders. Every folder is opened read-only. Returns
 * the start message, the method, the folders searched and failed, whether links were left unfollowed (`incomplete`),
 * whether the start message had no ID to look for (`unlinked`, headers path only) and `all`: every message found, each
 * `{ folder, order, msg }`, oldest first by INTERNALDATE (then folder order, then UID), copies of one Message-ID
 * included.
 *
 * @param client The IMAP client, connected.
 * @param config The account's config, for its Sent override (resolveSpecialFolder).
 * @param folder The start message's folder (a parsed folder name).
 * @param uid The start message's UID: one UID, as parseUid validated it.
 * @return A promise of the conversation (see above). It rejects with InputError ("No message with UID <uid> in
 *   "<folder>"") when the folder holds no such message; with imapflow's error when the folder can't be opened, the
 *   start message's FETCH fails, or a LIST fails (All Mail's, or Sent's in resolveSpecialFolder); and as
 *   threadByGmailId and threadByHeaders reject (a failure that leaves the connection unusable).
 */
async function findThread(
	client: ImapFlow,
	config: Pick<AccountConfig, "folders">,
	folder: string,
	uid: number,
): Promise<FoundThread> {
	await client.mailboxOpen(folder, { readOnly: true });
	const gmail = hasCap(client, "X-GM-EXT-1");
	const start = await client.fetchOne(
		String(uid),
		{ ...THREAD_FETCH, ...(gmail ? { threadId: true } : {}) },
		{ uid: true },
	);
	if (!start) throw new InputError(`No message with UID ${uid} in "${folder}"`);
	const failed: FolderFailure[] = [];
	const searched = new Set<string>();
	let found: Map<string, Map<number, ThreadRow>> | null = null;
	let method: ThreadMethod = "headers";
	let incomplete = false;
	let unlinked = false;
	if (gmail && GMAIL_THREAD_ID.test(String(start.threadId ?? ""))) {
		const allMail = (await client.list()).find(
			(b) => b.specialUse === "\\All" && !hasFlag(b.flags, "\\Noselect"),
		)?.path;
		const res = allMail ? await threadByGmailId(client, allMail, String(start.threadId), failed) : null;
		// allMail is set whenever res is (All Mail is searched only then): the check says so to TypeScript.
		if (res && allMail) {
			// The start message is always listed: from All Mail when it is there (even past the newest MAX_THREAD_SCAN),
			// else from its own folder (All Mail leaves out Spam and Trash).
			const id = messageIdOf(start);
			const holdsStart =
				folder === allMail
					? res.msgs.has(start.uid)
					: Boolean(id) && [...res.msgs.values()].some((m) => messageIdOf(m) === id);
			if (!holdsStart && folder === allMail) res.msgs.set(start.uid, start);
			const own: [string, Map<number, ThreadRow>][] =
				holdsStart || folder === allMail ? [] : [[folder, new Map([[start.uid, start]])]];
			found = new Map([...own, [allMail, res.msgs]]);
			searched.add(allMail);
			method = "gmail_thread_id";
			incomplete = res.incomplete;
		}
	}
	if (!found) {
		// D30: the message's folder, Sent and INBOX, each once (INBOX in any case).
		const sent = await resolveSpecialFolder(client, config, "sent");
		const key = (f: string): string => (/^inbox$/i.test(f) ? "INBOX" : f);
		const folders: string[] = [];
		for (const f of [folder, sent, "INBOX"]) if (f && !folders.some((x) => key(x) === key(f))) folders.push(f);
		found = new Map(folders.map((f) => [f, new Map()]));
		// The folder is the first of folders: a parsed folder name is never empty.
		found.get(folder)!.set(start.uid, start);
		const first = startIds(start);
		unlinked = !first.ids.length;
		// Never empty: INBOX is pushed unless a folder named INBOX in any case is there already.
		incomplete = await threadByHeaders(client, folders as [string, ...string[]], start, found, failed, searched, first);
	}
	const all: ThreadMessage[] = [];
	for (const [order, [f, msgs]] of [...found].entries())
		for (const msg of msgs.values()) all.push({ folder: f, order, msg });
	all.sort((a, b) => arrival(a.msg) - arrival(b.msg) || a.order - b.order || a.msg.uid - b.msg.uid);
	return { start, method, searched, failed, incomplete, unlinked, all };
}

/**
 * get_thread: the conversation `uid` in `folder` is in (findThread). A message in two folders (same Message-ID) is
 * listed once, the copy that arrived first (SE1); oldest first by INTERNALDATE (then folder, then UID), and with more
 * than MAX_THREAD the newest MAX_THREAD with truncated: true. Every folder is opened read-only and previews use
 * BODY.PEEK, so nothing is marked read. The messages' headers and texts are the senders': passed on as data.
 *
 * @param client The IMAP client, connected (withImap's).
 * @param config The account's config, for its Sent override.
 * @param folder The start message's folder (a parsed folder name).
 * @param uid The start message's UID: one UID, as parseUid validated it.
 * @param options `previews` (each message's preview) and `text` (include_text's trim and budget; undefined without).
 * @return A promise of the listing: folder, uid, method, folders_searched, folders_failed (when a folder failed),
 *   total, truncated, links_not_followed and text_budget_reached (each only when true), and messages, each its summary,
 *   message_id and in_reply_to (each the first ID its header holds that a reply can name, at most 900 bytes; undefined
 *   without one), duplicate_message_id (only when true) and include_text's fields. It rejects as findThread rejects;
 *   with imapflow's error when a folder can't be opened for the previews or their FETCH fails; as threadTexts rejects;
 *   and with TypeError when `options` is null or undefined.
 */
export async function readThread(
	client: ImapFlow,
	config: Pick<AccountConfig, "folders">,
	folder: string,
	uid: number,
	{ previews, text }: ThreadOptions,
): Promise<ThreadListing> {
	const { method, searched, failed, incomplete, all } = await findThread(client, config, folder, uid);
	// One entry per Message-ID (R2.2, SE1): the copy that arrived first (then folder order, then UID). A stranger who
	// reuses an ID learns it only once the real message exists, so a later copy (in INBOX, say) never stands in for the
	// owner's in Sent. Copies that differ in From, Subject or Date are flagged duplicate_message_id, and the start message,
	// when it is such a later copy, is listed as well: it is the one asked about.
	const groups = new Map<string, { shape: string; listed: ThreadMessage[] }>();
	const candidates: ThreadMessage[] = [];
	for (const c of all) {
		const id = messageIdOf(c.msg);
		const group = id ? groups.get(id) : undefined;
		if (!group) {
			if (id) groups.set(id, { shape: copyShape(c.msg), listed: [c] });
			candidates.push(c);
		} else if (copyShape(c.msg) !== group.shape) {
			for (const listed of group.listed) listed.duplicate = true;
			c.duplicate = true;
			if (c.folder === folder && c.msg.uid === uid) {
				group.listed.push(c);
				candidates.push(c);
			}
		}
	}
	const total = candidates.length;
	const chosen = candidates.slice(-MAX_THREAD);
	const shown = new Map<string, Map<number, string>>();
	if (previews) {
		for (const f of new Set(chosen.map((c) => c.folder))) {
			await client.mailboxOpen(f, { readOnly: true });
			shown.set(
				f,
				await fetchPreviews(
					client,
					chosen.filter((c) => c.folder === f).map((c) => c.msg),
				),
			);
		}
	}
	const texts = text ? await threadTexts(client, chosen, text) : null;
	return {
		folder,
		uid,
		method,
		folders_searched: [...searched],
		...(failed.length ? { folders_failed: failed } : {}),
		total,
		...(total > chosen.length ? { truncated: true } : {}),
		...(incomplete ? { links_not_followed: true } : {}),
		...(texts?.reached ? { text_budget_reached: true } : {}),
		messages: chosen.map((c) => ({
			...summarize(c.msg, {
				folder: c.folder,
				preview: previews ? (shown.get(c.folder)?.get(c.msg.uid) ?? "") : undefined,
			}),
			// The first ID each header holds, at most 900 bytes, not the header as the sender wrote it (R2.2, SE7)
			message_id: firstId(c.msg.envelope?.messageId),
			in_reply_to: firstId(c.msg.envelope?.inReplyTo),
			...(c.duplicate ? { duplicate_message_id: true } : {}),
			...(texts ? texts.shown.get(c) : {}),
		})),
	};
}

// include_text's bounds (B26): what one message's read and one batch may hold.

/** The most of a message's source include_text reads (B26); a larger message is left to get_email. */
export const MAX_THREAD_TEXT_BYTES = 1024 * 1024;

/** How many sources include_text fetches at once: at most this many MAX_THREAD_TEXT_BYTES are held. */
const TEXT_BATCH = 10;

/**
 * include_text's read of `batch` (at most TEXT_BATCH entries of `chosen`): each message's text, read as get_email reads
 * it (messageText, trimmed with `trim`), one folder at a time, each opened read-only (BODY.PEEK, nothing marked read).
 * The sizes are fetched first, and a message over MAX_THREAD_TEXT_BYTES gets text_omitted: "too large" without its
 * source fetched; then at most MAX_THREAD_TEXT_BYTES + 1 bytes of each other source. One that can't be read gets
 * text_omitted: "failed: <why>" and the others still come back; a lost connection is an error. Each text is kept to
 * `budget` characters (no message gets more), with its length in `chars` to tell a cut. The source is the sender's:
 * parsed as data, never acted on.
 *
 * @param client The IMAP client, connected.
 * @param batch The listed messages to read.
 * @param options `trim` (the texts trimmed) and `budget` (the most characters of each text kept).
 * @return A promise of a map with an entry for every message of the batch. An open, a FETCH or a parse that fails
 *   gives its messages text_omitted: "failed: <its message>" (a message the server gave no source for, "failed: the
 *   server gave no source for it"); it rejects with the open's or FETCH's error instead when the connection is no
 *   longer usable after it.
 */
async function batchTexts(
	client: TextClient,
	batch: readonly ThreadMessage[],
	{ trim, budget }: TextOptions,
): Promise<Map<ThreadMessage, ReadText>> {
	const read = new Map<ThreadMessage, ReadText>();
	const failed = (c: ThreadMessage, err: unknown): Map<ThreadMessage, ReadText> =>
		read.set(c, { text_omitted: `failed: ${(err as ErrorFields)?.message || String(err)}` });
	for (const f of new Set(batch.map((c) => c.folder))) {
		const here = batch.filter((c) => c.folder === f);
		try {
			await client.mailboxOpen(f, { readOnly: true });
			const sizes = new Map<number, number | undefined>();
			for (const row of await fetchByUid(
				client,
				here.map((c) => c.msg.uid),
				{ size: true },
			)) {
				sizes.set(row.uid, row.size);
			}
			const wanted: ThreadMessage[] = [];
			for (const c of here) {
				// imapflow leaves the size out when the server gives none: undefined is never over the limit.
				if ((sizes.get(c.msg.uid) ?? 0) > MAX_THREAD_TEXT_BYTES) read.set(c, { text_omitted: "too large" });
				else wanted.push(c);
			}
			const rows = new Map<number, FetchMessageObject>();
			if (wanted.length) {
				const query = { size: true, source: { maxLength: MAX_THREAD_TEXT_BYTES + 1 } };
				for (const row of await fetchByUid(
					client,
					wanted.map((c) => c.msg.uid),
					query,
				))
					rows.set(row.uid, row);
			}
			for (const c of wanted) {
				const row = rows.get(c.msg.uid);
				if (!row?.source) {
					failed(c, "the server gave no source for it");
				} else if (
					(row.size !== undefined && row.size > MAX_THREAD_TEXT_BYTES) ||
					row.source.length > MAX_THREAD_TEXT_BYTES
				) {
					read.set(c, { text_omitted: "too large" });
				} else {
					try {
						const { text, fields } = messageText(await simpleParser(row.source), { trim });
						read.set(c, { text: text.slice(0, budget), chars: text.length, fields });
					} catch (err) {
						failed(c, err);
					}
				}
				rows.delete(c.msg.uid);
			}
		} catch (err) {
			if (!client.usable) throw err;
			for (const c of here) if (!read.has(c)) failed(c, err);
		}
	}
	return read;
}

/**
 * get_thread's include_text (B26): each listed message's text (`chosen`, oldest first; batchTexts) over the connection
 * get_thread holds. The texts share `budget` characters (MAX_BODY_CHARS), filled newest first: the message that
 * overflows it is cut to fit (text_truncated: true), every older one gets text_omitted: "result limit" (even one
 * batchTexts found too large or failed: the limit comes first), and `reached` says so. The messages are read newest
 * first, TEXT_BATCH at a time (at most TEXT_BATCH MAX_THREAD_TEXT_BYTES held), and no further batch once the budget is
 * spent (the batch that spends it was read whole). `shown` maps each entry of `chosen` to the fields its message gains.
 *
 * @param client The IMAP client, connected.
 * @param chosen The listed messages, oldest first.
 * @param options `trim` (the texts trimmed) and `budget` (the characters all texts share).
 * @return A promise of `{ shown, reached }`. It rejects as batchTexts rejects (a failure that leaves the connection
 *   unusable).
 */
async function threadTexts(
	client: TextClient,
	chosen: readonly ThreadMessage[],
	{ trim, budget }: TextOptions,
): Promise<ThreadTexts> {
	const shown = new Map<ThreadMessage, ShownText>();
	let left = budget;
	let reached = false;
	const newest = [...chosen].reverse();
	for (let i = 0; i < newest.length; i += TEXT_BATCH) {
		const batch = newest.slice(i, i + TEXT_BATCH);
		const read = left > 0 ? await batchTexts(client, batch, { trim, budget }) : new Map<ThreadMessage, ReadText>();
		for (const c of batch) {
			if (left === 0) {
				shown.set(c, { text_omitted: "result limit" });
				reached = true;
				continue;
			}
			// Defensive: batchTexts sets every entry of its batch, or throws.
			const r: ReadText = read.get(c) ?? { text_omitted: "failed: not read" };
			if (r.text_omitted) shown.set(c, r);
			else if (r.chars <= left) {
				shown.set(c, { text: r.text, ...r.fields });
				left -= r.chars;
			} else {
				shown.set(c, { text: r.text.slice(0, left), text_truncated: true, ...r.fields });
				left = 0;
				reached = true;
			}
		}
	}
	return { shown, reached };
}

/**
 * B25's check before a reply to `uid` in `folder` is sent or saved: whether a newer message in its conversation, from
 * anyone but the owner, is there to reply to instead. The conversation is found as get_thread finds it (findThread),
 * within its bounds, on the reply's own connection. Every message found counts except the original (and its copies,
 * by Message-ID), the owner's own (From one of ownAddresses: a follow-up after the owner's reply is the usual case) and
 * drafts; the newest of them by get_thread's order (INTERNALDATE, else the Date header) that arrived after the
 * original is `newer`, as a listing shows it (folder, uid, date, from, subject). A check that can't decide never
 * refuses: when the lookup fails, a folder can't be searched, a bound left links unfollowed or the original has no ID
 * to link by, `status` is "not checked: <why>"; with nothing newer, "checked". The newer message's addresses and text
 * are the sender's: reported, never used to choose a recipient.
 *
 * @param client The reply's IMAP client, connected.
 * @param config The account's config: its Sent override, and the owner's addresses (ownAddresses).
 * @param folder The original's folder.
 * @param uid The original's UID: one UID, as parseUid validated it.
 * @return A promise of `{ status }` or `{ newer }`. A lookup that rejects (findThread) becomes a status ("not checked:
 *   the conversation could not be read (<its message>)"); it rejects only with TypeError when `config` has no `smtp`
 *   or `imap` (ownAddresses reads their logins), which a loaded config always has.
 */
export async function newerInThread(
	client: ImapFlow,
	config: Pick<AccountConfig, "folders"> & Parameters<typeof ownAddresses>[0],
	folder: string,
	uid: number,
): Promise<NewerCheck> {
	let found: FoundThread;
	try {
		found = await findThread(client, config, folder, uid);
	} catch (err) {
		return {
			status: `not checked: the conversation could not be read (${(err as ErrorFields)?.message || String(err)})`,
		};
	}
	if (found.unlinked)
		return {
			status:
				"not checked: the message has no usable Message-ID, In-Reply-To or References to find its conversation by",
		};
	if (found.incomplete) {
		return {
			status:
				"not checked: the conversation reached a bound get_thread follows (links_not_followed), so a newer message may be missing",
		};
	}
	if (found.failed.length) {
		return {
			status: `not checked: ${found.failed.map((f) => JSON.stringify(f.folder)).join(", ")} could not be searched`,
		};
	}
	const own = ownAddresses(config);
	const id = messageIdOf(found.start);
	const after = arrival(found.start);
	// The original's UID in each folder it is in (its copies by Message-ID: Gmail's All Mail), to order a message that
	// arrived in the same second (2.3 audit, RS4).
	const startUid = new Map([[folder, uid]]);
	for (const c of found.all)
		if (id && messageIdOf(c.msg) === id && !startUid.has(c.folder)) startUid.set(c.folder, c.msg.uid);
	let newest: ThreadMessage | null = null;
	let tie: ThreadMessage | null = null;
	// Oldest first, so the last one that counts is the newest.
	for (const c of found.all) {
		if ((c.folder === folder && c.msg.uid === uid) || (id && messageIdOf(c.msg) === id)) continue;
		if (fromOwner(c.msg, own) || hasFlag(c.msg.flags, "\\Draft")) continue;
		const t = arrival(c.msg);
		if (t > after) newest = c;
		else if (t === after) {
			// INTERNALDATE counts whole seconds: in one folder a higher UID arrived later; across folders it can't be told.
			const mine = startUid.get(c.folder);
			if (mine === undefined) tie = c;
			else if (c.msg.uid > mine) newest = c;
		}
	}
	if (!newest) {
		if (tie) {
			return {
				status: `not checked: UID ${tie.msg.uid} in ${JSON.stringify(tie.folder)} arrived in the same second as this message, in another folder, so which is newer can't be told`,
			};
		}
		return { status: "checked" };
	}
	const { folder: f, uid: u, date, from, subject } = summarize(newest.msg, { folder: newest.folder });
	const env = newest.msg.envelope || {};
	const addresses = (list: MessageAddressObject[] | undefined): string[] =>
		(list || []).filter((a) => a?.address).map((a) => String(a.address));
	const fromAddresses = addresses(env.from);
	const replyTo = addresses(env.replyTo);
	// Where a reply to it would go (compose.ts's rule: its Reply-To, else its From, less the owner's own addresses and
	// repeats, as replyRecipients takes them; 2.3 review), and whether that Reply-To isn't its From (as sets).
	const taken = new Set(own);
	const to = (replyTo.length ? replyTo : fromAddresses).filter(
		(a) => !taken.has(a.toLowerCase()) && taken.add(a.toLowerCase()),
	);
	const lower = (list: readonly string[]): Set<string> => new Set(list.map((a) => a.toLowerCase()));
	const [fromSet, replySet] = [lower(fromAddresses), lower(replyTo)];
	const differs = replySet.size > 0 && (replySet.size !== fromSet.size || [...replySet].some((a) => !fromSet.has(a)));
	const ownOnly = !to.length && (replyTo.length > 0 || fromAddresses.length > 0);
	return { newer: { folder: f, uid: u, date, from, subject, replyTo: to, replyToDiffers: differs, ownOnly } };
}
