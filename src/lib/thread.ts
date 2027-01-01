/**
 * IMAP Email MCP Server (Enterprise Fork): get_thread (B15, D22): by X-GM-THRID in Gmail's All Mail, otherwise by
 * message IDs and subject (headerThread.ts).
 *
 * @license MIT
 */

import type { FetchMessageObject, ImapFlow, MessageAddressObject } from "imapflow";

import type { AccountConfig } from "../types/index.ts";
import { bulkKind, headerFields } from "./automated.ts";
import { fromOwner, ownAddresses, ownerAddresses } from "./compose.ts";
import { getErrorMessage, InputError, RebuiltError } from "./errors.ts";
import { openFolder } from "./folderCommands.ts";
import { hasFlag } from "./format.ts";
import {
	fetchThreadRows,
	type FolderFailure,
	HeaderThread,
	MAX_THREAD_SCAN,
	type SearchClient,
	THREAD_FETCH,
	type ThreadRow,
} from "./headerThread.ts";
import { hasCap, resolveSpecialFolder, searchUids } from "./imapClient.ts";
import { copyShape, firstId, messageIdOf } from "./messageIds.ts";
import { readListedPreviews } from "./listedPreviews.ts";
import { messageTexts, type ShownText, type TextOptions } from "./messageTexts.ts";
import { ownForm } from "./recipients.ts";
import { messageWithoutAdvice } from "./refusals.ts";
import { arrival, summarize } from "./search.ts";
import { NO_HEADERS, readSenderChecks, type SenderCheckConfig, type SenderChecks } from "./senderChecks.ts";

/** threadByGmailId's result: the messages read (UID to message), and whether more were found than read. */
type GmailThread = { msgs: Map<number, ThreadRow>; incomplete: boolean };

/** How findThread found the conversation: by message IDs and subject, or by Gmail's X-GM-THRID. */
type ThreadMethod = "headers" | "gmail_thread_id";

/**
 * One message findThread found: its folder, the folder's place in the found order, and the message. `duplicate` is
 * set only by readThread, on the copies of a Message-ID that differ, and so are `others`, the copies that aren't listed, and `preview`.
 */
type ThreadMessage = {
	folder: string;
	order: number;
	msg: ThreadRow;
	duplicate?: true;
	others?: ThreadMessage[];
	preview?: string;
};

/** The order of a conversation: by when each message arrived, then by folder, then by UID. */
const byArrival = (a: ThreadMessage, b: ThreadMessage): number =>
	arrival(a.msg) - arrival(b.msg) || a.order - b.order || a.msg.uid - b.msg.uid;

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

/** readThread's options: `previews`, each message's preview; `text`, include_text's options (undefined without it). */
type ThreadOptions = { previews: boolean; text: TextOptions | undefined };

/**
 * One message of get_thread's `messages`: its summary (with its folder), its first Message-ID and In-Reply-To,
 * duplicate_message_id (true) only when set, what its headers say about its sender (senderChecks), and include_text's
 * fields (none without include_text).
 */
type ThreadListedMessage = ReturnType<typeof summarize> & {
	message_id: string | undefined;
	in_reply_to: string | undefined;
	duplicate_message_id?: true;
} & SenderChecks &
	(ShownText | Record<never, never>);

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

/** An X-GM-THRID as Gmail gives it: an unsigned 64-bit number. */
const GMAIL_THREAD_ID = /^\d{1,20}$/;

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
 * @return A promise of the thread, or null (see above). An open, search or FETCH that fails is recorded in
 *   `failed`; it rejects with that error instead when the connection is no longer usable after it.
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
		await openFolder(client, allMail, { readOnly: true });
		let uids = (await searchUids(client, { threadId }, allMail)).sort((a, b) => a - b);
		if (uids.length > MAX_THREAD_SCAN) {
			incomplete = true;
			uids = uids.slice(-MAX_THREAD_SCAN);
		}
		await fetchThreadRows(client, uids, msgs);
	} catch (err) {
		if (!client.usable || err instanceof RebuiltError) throw err;
		failed.push({ folder: allMail, error: getErrorMessage(err) });
		return null;
	}
	return msgs.size ? { msgs, incomplete } : null;
}

/**
 * The conversation `uid` in `folder` is in (D22), as get_thread and B25's reply check find it. On Gmail (X-GM-EXT-1
 * and a \All folder) its X-GM-THRID searched in All Mail (the start message added from its own folder when All Mail
 * doesn't hold it); otherwise, or when that finds nothing, by its headers (HeaderThread). Every folder is opened
 * read-only. Returns the start message, the method, the folders searched and failed, whether links were left unfollowed
 * (`incomplete`), whether the start message had no ID to look for (`unlinked`, headers path only) and `all`: every
 * message found, each `{ folder, order, msg }`, oldest first by INTERNALDATE (then folder order, then UID), copies of
 * one Message-ID included.
 *
 * @param client The IMAP client, connected.
 * @param config The account's config, for its Sent override (resolveSpecialFolder).
 * @param folder The start message's folder (a parsed folder name).
 * @param uid The start message's UID: one UID, as parseUid validated it.
 * @return A promise of the conversation (see above). It rejects with InputError ("No message with UID <uid> in
 *   "<folder>"") when the folder holds no such message; with imapflow's error when the folder can't be opened, the
 *   start message's FETCH fails, or a LIST fails (All Mail's, or Sent's in resolveSpecialFolder); and as
 *   threadByGmailId and HeaderThread's run reject (a failure that leaves the connection unusable).
 */
async function findThread(
	client: ImapFlow,
	config: Pick<AccountConfig, "folders">,
	folder: string,
	uid: number,
): Promise<FoundThread> {
	await openFolder(client, folder, { readOnly: true });
	const gmail = hasCap(client, "X-GM-EXT-1");
	const start: ThreadRow | false = await client.fetchOne(
		String(uid),
		{ ...THREAD_FETCH, ...(gmail ? { threadId: true } : {}) },
		{ uid: true },
	);
	if (!start) throw new InputError(`No message with UID ${uid} in "${folder}"`);
	start.bulk = bulkKind(headerFields(start));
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
		/** A folder's name as compared: INBOX is one folder in any case. */
		const key = (f: string): string => (/^inbox$/i.test(f) ? "INBOX" : f);
		const folders: string[] = [];
		for (const f of [folder, sent, "INBOX"]) if (f && !folders.some((x) => key(x) === key(f))) folders.push(f);
		// The message's folder is the first: a parsed folder name is never empty, so it is always pushed.
		const lookup = await new HeaderThread(client, folders as [string, ...string[]], start).run();
		({ found, incomplete, unlinked } = lookup);
		failed.push(...lookup.failed);
		for (const f of lookup.searched) searched.add(f);
	}
	const all: ThreadMessage[] = [];
	for (const [order, [f, msgs]] of [...found].entries())
		for (const msg of msgs.values()) all.push({ folder: f, order, msg });
	all.sort(byArrival);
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
 * @param options `previews` (each message's preview) and `text` (include_text's options; undefined without).
 * @return A promise of the listing: folder, uid, method, folders_searched, folders_failed (when a folder failed),
 *   total, truncated, links_not_followed and text_budget_reached (each only when true), and messages, each its summary,
 *   message_id and in_reply_to (each the first ID its header holds that a reply can name, at most 900 bytes; undefined
 *   without one), duplicate_message_id (only when true), senderChecks' fields and include_text's. It rejects as findThread rejects;
 *   with a RebuiltError when a folder was rebuilt, and as openFolder rejects when one can't be opened again for the previews; with imapflow's error when the previews' FETCH fails, and
 *   with the error of the headers' only when the connection is lost; as messageTexts rejects;
 *   and with TypeError when `options` is null or undefined.
 */
export async function readThread(
	client: ImapFlow,
	config: Pick<AccountConfig, "folders"> & SenderCheckConfig,
	folder: string,
	uid: number,
	{ previews, text }: ThreadOptions,
): Promise<ThreadListing> {
	const { start, method, searched, failed, incomplete, all } = await findThread(client, config, folder, uid);
	// One entry per Message-ID (R2.2, SE1): the copy that arrived first (then folder order, then UID). A stranger who
	// reuses an ID learns it only once the real message exists, so a later copy (in INBOX, say) never stands in for the
	// owner's in Sent. Copies that differ in From, Subject or Date are flagged duplicate_message_id, and the start message,
	// when it is such a later copy, is listed as well: it is the one asked about.
	const groups = new Map<string, { shape: string; listed: ThreadMessage[]; rest: ThreadMessage[] }>();
	const candidates: ThreadMessage[] = [];
	for (const c of all) {
		const id = messageIdOf(c.msg);
		const group = id ? groups.get(id) : undefined;
		if (!group) {
			if (id) groups.set(id, { shape: copyShape(c.msg), listed: [c], rest: [] });
			candidates.push(c);
			continue;
		}
		const isOther = copyShape(c.msg) !== group.shape;
		if (isOther) for (const one of [...group.listed, c]) one.duplicate = true;
		if (isOther && c.folder === folder && c.msg.uid === uid) {
			group.listed.push(c);
			candidates.push(c);
		} else group.rest.push(c);
	}
	// On Gmail, All Mail's copy is listed in place of the start message, which stands in for it.
	if (!all.some((c) => c.folder === folder && c.msg.uid === uid))
		groups.get(messageIdOf(start))?.rest.push({ folder, order: searched.size, msg: start });
	for (const { listed, rest } of groups.values())
		for (const one of listed) one.others = rest.filter(({ msg }) => copyShape(msg) === copyShape(one.msg));
	let total = candidates.length;
	let chosen = candidates.slice(-MAX_THREAD);
	const checks = new Map<string, Map<number, SenderChecks>>();
	/**
	 * Reads the sender checks of messages in the open folder. The conversation is worth having without them.
	 *
	 * @param f The folder.
	 * @param uids The messages' UIDs.
	 * @return A promise that resolves when they are read, or can't be. It rejects when the connection is lost.
	 */
	const check = async (f: string, uids: number[]): Promise<void> => {
		try {
			checks.set(f, new Map([...(checks.get(f) ?? []), ...(await readSenderChecks(client, config, uids))]));
		} catch (err) {
			if (!client.usable) throw err;
		}
	};
	if (previews) {
		// One that is gone since is left out, and not counted.
		const { listed } = await readListedPreviews(client, chosen, check);
		total -= chosen.length - listed.length;
		// Again, since a copy that stands in has a time of its own.
		chosen = listed.sort(byArrival);
	} else {
		for (const f of new Set(chosen.map((c) => c.folder))) {
			try {
				await openFolder(client, f, { readOnly: true });
			} catch (err) {
				// As above, but the UIDs of a folder that was made anew name other emails.
				if (!client.usable || err instanceof RebuiltError) throw err;
				continue;
			}
			await check(
				f,
				chosen.filter((c) => c.folder === f).map((c) => c.msg.uid),
			);
		}
	}
	const texts = text ? await messageTexts(client, [...chosen].reverse(), text) : null;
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
				preview: c.preview,
			}),
			// The first ID each header holds, at most 900 bytes, not the header as the sender wrote it (R2.2, SE7)
			message_id: firstId(c.msg.envelope?.messageId),
			in_reply_to: firstId(c.msg.envelope?.inReplyTo),
			...(c.duplicate ? { duplicate_message_id: true } : {}),
			...(checks.get(c.folder)?.get(c.msg.uid) ?? NO_HEADERS),
			...(texts ? texts.shown.get(c) : {}),
		})),
	};
}

/**
 * B25's check before a reply to `uid` in `folder` is sent or saved: whether a newer message in its conversation, from
 * anyone but the owner, is there to reply to instead. The conversation is found as get_thread finds it (findThread),
 * within its bounds, on the reply's own connection. Every message found counts except the original (and its copies,
 * by Message-ID), the owner's own (From one of ownerAddresses, every account's: a follow-up after the owner's reply is
 * the usual case; judged here, so no server is told another account's address) and drafts; the newest of them by get_thread's order (INTERNALDATE, else the Date header) that arrived after the
 * original is `newer`, as a listing shows it (folder, uid, date, from, subject). A check that can't decide never
 * refuses: when the lookup fails, a folder can't be searched, a bound left links unfollowed or the original has no ID
 * to link by, `status` is "not checked: <why>"; with nothing newer, "checked". The newer message's addresses and text
 * are the sender's: reported, never used to choose a recipient.
 *
 * @param client The reply's IMAP client, connected.
 * @param config The account's config: its Sent override, and the owner's addresses (ownerAddresses).
 * @param folder The original's folder.
 * @param uid The original's UID: one UID, as parseUid validated it.
 * @return A promise of `{ status }` or `{ newer }`. A lookup that rejects (findThread) becomes a status ("not checked:
 *   the conversation could not be read (<its message>)"), but for a RebuiltError, with which it rejects; and it rejects with
 *   TypeError when `config` has no `smtp` or `imap` (ownAddresses reads their logins), which a loaded config always has.
 */
export async function newerInThread(
	client: ImapFlow,
	config: Pick<AccountConfig, "folders"> & Parameters<typeof ownerAddresses>[0],
	folder: string,
	uid: number,
): Promise<NewerCheck> {
	let found: FoundThread;
	try {
		found = await findThread(client, config, folder, uid);
	} catch (err) {
		// The original's UID may be another email's by now: nothing may be saved or sent as a reply to it.
		if (err instanceof RebuiltError) throw err;
		return {
			status: `not checked: the conversation could not be read (${messageWithoutAdvice(err)})`,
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
	const own = ownerAddresses(config);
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
	/** The bare addresses of a header's entries, those without one left out. */
	const addresses = (list: MessageAddressObject[] | undefined): string[] =>
		(list || []).filter((a) => a?.address).map((a) => String(a.address));
	const fromAddresses = addresses(env.from);
	const replyTo = addresses(env.replyTo);
	// Where a reply to it would go (compose.ts's rule: its Reply-To, else its From, less this account's own addresses and
	// repeats, as replyRecipients takes them; 2.3 review), and whether that Reply-To isn't its From (as sets).
	const taken = ownAddresses(config);
	const to = (replyTo.length ? replyTo : fromAddresses).filter((a) => !taken.has(ownForm(a)) && taken.add(ownForm(a)));
	/** Addresses as a set, in lower case, to compare two lists whatever their order and case. */
	const lower = (list: readonly string[]): Set<string> => new Set(list.map((a) => a.toLowerCase()));
	const [fromSet, replySet] = [lower(fromAddresses), lower(replyTo)];
	const differs = replySet.size > 0 && (replySet.size !== fromSet.size || [...replySet].some((a) => !fromSet.has(a)));
	const ownOnly = !to.length && (replyTo.length > 0 || fromAddresses.length > 0);
	return { newer: { folder: f, uid: u, date, from, subject, replyTo: to, replyToDiffers: differs, ownOnly } };
}
