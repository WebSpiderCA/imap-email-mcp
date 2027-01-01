/**
 * IMAP Email MCP Server (Enterprise Fork): moving and removing messages, one UID at a time: UID EXPUNGE under UIDPLUS,
 * otherwise only the \Deleted flag, so no other message is ever purged.
 *
 * @license MIT
 */

import type { ImapFlow } from "imapflow";

import type { BulkMoveResult } from "../types/index.ts";
import { getErrorField, getErrorMessage, ImapError, InputError } from "./errors.ts";
import { openFolder } from "./folderCommands.ts";
import { hasFlag } from "./format.ts";
import { hasCap, searchUids } from "./imapClient.ts";
import {
	askedToWait,
	lostError,
	messageWithoutAdvice,
	saidOrWaits,
	serverSaid,
	wasLostWaiting,
	wasRefused,
	withWords,
} from "./refusals.ts";

/**
 * A failed tryMove as moveMany's catch reads it: tryMove's own errors are ImapErrors marked `isWorded: true`, and
 * imapflow rejects with Errors, but a caught value is unknown, so each field is read as unknown. Not null or undefined:
 * the catch reads `isWorded` without `?.`, so a thrown null or undefined throws TypeError there, as the JavaScript
 * did.
 */
type ErrorFields = Record<string, unknown>;

/**
 * The reason for a message whose move a lost connection cut short: it may have been copied or moved.
 *
 * @param uid The message's UID.
 * @param target The folder it was to be moved to.
 * @return The text, for the error (moveOne) or the bulk result (moveMany).
 */
const lostWhileMoving = (uid: number, target: string): string =>
	`The connection was lost while moving UID ${uid} to "${target}" (its state is unknown: check both folders before retrying)`;

/**
 * The error for a message that is gone from its folder while nothing says that the server moved it: it answers OK for a message
 * that another program has just taken away too, and does nothing.
 *
 * @param uid The message's UID.
 * @param target The folder it was to be moved to.
 * @return The error, which a bulk move reports for this UID before it goes on.
 */
const notSeenMoved = (uid: number, target: string): Error =>
	Object.assign(
		new ImapError(
			`UID ${uid} is gone from its folder, and the server didn't say that it moved it: another program may have moved or ` +
				`deleted it just before. It may be in "${target}": look there`,
		),
		{ isWorded: true, isGone: true },
	);

/**
 * Look whether a message is still in its folder, after an OK to its COPY that doesn't give the copy's UID: then it was there for the
 * COPY too.
 *
 * @param client The connected client, with the source folder open.
 * @param uid The message's UID.
 * @param target The folder it was copied to.
 * @return A promise that resolves when it is. Rejects with notSeenMoved's error when it is gone; and when it can't be looked up, with
 *   an ImapError that ends a bulk move: what nothing says to be copied must not be removed.
 */
async function assertCopied(client: ImapFlow, uid: number, target: string): Promise<void> {
	let isThere: unknown;
	try {
		isThere = await client.fetchOne(String(uid), { uid: true }, { uid: true });
	} catch (err) {
		const why = messageWithoutAdvice(lostError(client, err));
		throw Object.assign(
			new ImapError(
				`The server answered OK to the copy of UID ${uid}, but it couldn't be checked that the email was still there (${why}). ` +
					`Nothing was removed from its folder. The copy may be in "${target}": look there before you move it again`,
				{ cause: err },
			),
			{ isWorded: true, stop: true },
		);
	}
	if (!isThere) throw notSeenMoved(uid, target);
}

/** Whether an error of moveOne is notSeenMoved's. */
export const isNotSeenMoved = (err: unknown): boolean => getErrorField(err, "isGone") === true;

/** What moveOne resolves to: the message's UID in the target folder (null without COPYUID), and the original's state. */
type MoveOutcome = { newUid: number | null; original: OriginalState };

/**
 * Remove one message by UID without touching any other message.
 * With UIDPLUS this is UID EXPUNGE; without it the message is only flagged \Deleted,
 * because a plain EXPUNGE would also purge every other \Deleted message in the folder.
 *
 * @param client The connected client, with the message's folder open read-write.
 * @param uid The message's UID, already through parseUid (a single positive integer): the only UID a command names.
 * @return A promise that resolves to the message's state. With UIDPLUS: `removed` when imapflow's messageDelete (the
 *   \Deleted flag, then UID EXPUNGE of this one UID) succeeds; when it is refused part-way, what originalState finds
 *   (reported rather than thrown, so no caller, after a copy say, invites a retry). Without UIDPLUS: `flagged-deleted`
 *   when the STORE succeeds, `not-flagged` when it is refused. `not-checked` when the flag got an OK and couldn't be read afterwards. In place of `not-flagged`, `unknown` when the connection
 *   was lost. Rejects with imapflow's error when the STORE or EXPUNGE rejects.
 */
export async function removeOne(client: ImapFlow, uid: number): Promise<OriginalState> {
	const state = await tryRemove(client, uid);
	// imapflow gives a lost connection as a refusal too: the server may have done it before that.
	return state === "not-flagged" && !client.usable && !askedToWait(client, "STORE") ? "unknown" : state;
}

/**
 * removeOne's work, which takes a lost connection for a refusal.
 *
 * @param client As removeOne's.
 * @param uid As removeOne's.
 * @return As removeOne's, without `unknown`.
 */
async function tryRemove(client: ImapFlow, uid: number): Promise<Exclude<OriginalState, "unknown">> {
	if (hasCap(client, "UIDPLUS")) {
		// messageDelete flags \Deleted, then UID EXPUNGE of this one UID
		if (await client.messageDelete(String(uid), { uid: true })) return "removed";
		// Refused part-way: report what is left rather than throw, so no caller (after a copy, say) invites a retry
		// An EXPUNGE is only sent after an OK to the flag, which a message that is gone gets too
		return originalState(client, uid, wasRefused(client, "EXPUNGE") ? "not-checked" : "not-flagged");
	}
	const ok = await client.messageFlagsAdd(String(uid), ["\\Deleted"], { uid: true });
	if (!ok && (!client.usable || askedToWait(client, "STORE"))) return "not-flagged";
	// The server says OK to a STORE on a message that is gone too, and may say NO because it is.
	return originalState(client, uid, ok ? "not-checked" : "not-flagged");
}

/** purgeOne's outcomes: removeOne's; and `gone`, when the message wasn't there, or went without an OK to its removal. */
type PurgeOutcome = OriginalState | "gone";

/**
 * Remove one message for good, as removeOne does, once it is seen to have the \\Deleted flag. The server says OK to a flag and to an
 * EXPUNGE of a message that another program has just moved away too, and that one isn't deleted.
 *
 * @param client The connected client, with the message's folder open read-write, on a server with UIDPLUS.
 * @param uid The message's UID, already through parseUid.
 * @return A promise of what became of it. Rejects as removeOne rejects.
 */
export async function purgeOne(client: ImapFlow, uid: number): Promise<PurgeOutcome> {
	const isFlagged = await client.messageFlagsAdd(String(uid), ["\\Deleted"], { uid: true });
	if (!isFlagged && (askedToWait(client, "STORE") || !client.usable)) return "not-flagged";
	const state = await originalState(client, uid, "not-checked");
	if (state === "removed") return "gone";
	// A flag that was there already doesn't make up for a refusal: nothing is removed then.
	if (!isFlagged || state !== "flagged-deleted") {
		return isFlagged || state !== "not-checked" ? state : "not-flagged";
	}
	if (await expungeUid(client, uid)) return "removed";
	if (!client.usable && !askedToWait(client, "EXPUNGE")) return "unknown";
	const left = await originalState(client, uid, "not-checked");
	return left === "removed" ? "gone" : left;
}

/** imapflow's exec, which runs one command; imapflow marks it internal, so its published types leave it out. */
type ExecClient = { exec: (command: string, attributes: unknown) => Promise<{ next: () => void }> };

/**
 * Send UID EXPUNGE for one message that is flagged \\Deleted. Not by messageDelete, which sets the flag once more, and sends an
 * EXPUNGE for the whole folder when the server doesn't list UIDPLUS any more.
 *
 * @param client The connected client, with the message's folder open read-write.
 * @param uid The message's UID, already through parseUid.
 * @return A promise of whether the server said OK. It never rejects: askedToWait and serverSaid tell why it didn't.
 */
async function expungeUid(client: ImapFlow, uid: number): Promise<boolean> {
	try {
		const ended = await (client as unknown as ExecClient).exec("UID EXPUNGE", [
			{ type: "SEQUENCE", value: String(uid) },
		]);
		ended.next();
		return true;
	} catch {
		return false;
	}
}

/**
 * Where a refused delete or move left the message: gone, flagged \Deleted, or as it was.
 *
 * @param client The connected client, with the message's folder open.
 * @param uid The message's UID, already through parseUid.
 * @param unread The state when the fetch fails: `not-flagged` unless more is known, since its advice, do not retry, is
 *   safe either way.
 * @return A promise that resolves to `removed` when a UID FETCH of its flags finds no message, `flagged-deleted` when
 *   it has \Deleted, else `not-flagged`; and `unread` when the fetch fails. Never rejects.
 */
export async function originalState<Unread extends string = "not-flagged">(
	client: Pick<ImapFlow, "fetchOne">,
	uid: number,
	unread: Unread = "not-flagged" as Unread,
): Promise<Exclude<OriginalState, "unknown" | "not-checked"> | Unread> {
	try {
		const msg = await client.fetchOne(String(uid), { uid: true, flags: true }, { uid: true });
		if (!msg) return "removed";
		return hasFlag(msg.flags, "\\Deleted") ? "flagged-deleted" : "not-flagged";
	} catch {
		return unread;
	}
}

/**
 * move_email's and delete_email's source_message for each state moveOne returns. SOURCE_FLAGGED quotes the
 * 'flagged-deleted' entry through quotedKey at module scope, so without that entry the server doesn't start. Its keys
 * are OriginalState.
 */
export const SOURCE_MESSAGES = {
	removed: "removed",
	"flagged-deleted": "flagged \\Deleted in the source folder, not removed (your mail client will purge it)",
	"not-checked":
		"flagged \\Deleted in the source folder, or gone from there already: that couldn't be checked (your mail client will purge it if it is there)",
	"not-flagged":
		"still in the source folder: copied, but the server refused to flag the original as deleted (do not retry)",
	unknown:
		"may still be in the source folder: copied, but the connection was lost while the original was being removed (do not retry)",
};

/**
 * Where a delete or a move left the original message (removeOne and moveOne): `removed` (UID EXPUNGE under UIDPLUS, or
 * MOVE), `flagged-deleted` (only flagged \Deleted, for the user's mail client to purge: no other message is ever
 * expunged), `not-checked` (flagged, or gone already: the server said OK to the flag, and its flags couldn't be read), `not-flagged` (still there, unchanged: do not retry), or `unknown` (the connection was lost meanwhile, so it
 * may still be there: do not retry). SOURCE_MESSAGES' keys, derived from it, so a
 * state added there is one here. `src/types/index.ts` re-exports it.
 */
export type OriginalState = keyof typeof SOURCE_MESSAGES;

/**
 * Whether a message that was copied is still in its folder, or may be: the result is partial, and a retry would copy it again.
 *
 * @param original The original's state, as removeOne names it.
 * @return True when it is, or may be, left there without the \Deleted flag.
 */
export const mayBeLeft = (original: OriginalState): boolean => original === "not-flagged" || original === "unknown";

/**
 * What the mail server said when removeOne, just now, was refused: of the EXPUNGE, or of the \Deleted flag before it. Not by
 * the state: a message that had the flag already is `flagged-deleted` after a refused flag too.
 *
 * @param client The connection that the message was to be removed on.
 * @return saidOrWaits' text, also when the server asked to wait and the connection was lost then; "" where nothing was refused (only
 *   flagged, without UIDPLUS).
 */
export const removalWords = (client: ImapFlow): string =>
	saidOrWaits(client, "EXPUNGE") ||
	saidOrWaits(client, "STORE") ||
	(wasLostWaiting(client) ? " (the server asked to wait)" : "");

/**
 * What a result says of the original's state, with the mail server's words when it refused to remove it.
 *
 * @param client The connection that the original was to be removed on.
 * @param messages The text for each state: SOURCE_MESSAGES, or a tool's own for a draft.
 * @param state What became of the original: a key of `messages`.
 * @return The state's text, with removalWords before its advice.
 */
export const originalMessage = (
	client: ImapFlow,
	messages: Record<OriginalState, string>,
	state: OriginalState,
): string => {
	if (state === "removed") return messages[state];
	return askedToWait(client, "STORE")
		? withWords(
				messages[state].replace("the server refused to flag", "the server asked to wait and did not flag"),
				serverSaid(client, "STORE"),
			)
		: withWords(messages[state], removalWords(client));
};

/**
 * Move one message: MOVE where the session has it, else COPY and then removeOne (UID EXPUNGE under UIDPLUS,
 * otherwise only the \Deleted flag: a plain EXPUNGE would also purge every other \Deleted message in the folder).
 * A refused MOVE falls through to the copy: RFC 6851 §3.3 says each message SHOULD be moved or unaffected even
 * after a NO, and the original is checked first, so a move that did happen isn't copied again.
 * An OK alone doesn't say that the message was there. COPYUID does, which a server with UIDPLUS gives (RFC 6851 §4.3); else, for a
 * COPY, that it still is there afterwards. A MOVE without UIDPLUS leaves nothing to tell it by, and is believed.
 * UID COPY and UID STORE are core IMAP4rev1: RFC 3501 §6.4.8, "UID Command", prefixes COPY, FETCH, STORE
 * or SEARCH. UIDPLUS (RFC 4315) adds only UID EXPUNGE and the APPENDUID/COPYUID response codes. hasCap counts
 * IMAP4rev2's folded MOVE and UIDPLUS, so removeOne's flag-only path is for sessions without UIDPLUS, whether MOVE
 * is listed, folded or absent.
 *
 * @param client The connected client, with the source folder open read-write.
 * @param uid The message's UID, already through parseUid: every MOVE, COPY, STORE and EXPUNGE names it alone.
 * @param target The folder to move it to.
 * @return A promise that resolves to the new UID (null without COPYUID, or when its map has no entry for this UID)
 *   and the original's state, as removeOne names it: `removed` after a MOVE. Rejects with an ImapError marked `isWorded: true` when the
 *   message is gone and nothing says that it was moved (notSeenMoved), and when
 *   the COPY is refused ("Server refused to move or copy UID …" after a refused MOVE, "to copy" without MOVE; "nothing
 *   changed"); with imapflow's error when the MOVE or COPY rejects; and as removeOne rejects. Once the copy exists, a
 *   refused removal is reported as the original's state, never thrown, so a retry can't duplicate the message. With the
 *   connection lost, "nothing changed" isn't sure: moveOne and moveMany say so.
 */
async function tryMove(client: ImapFlow, uid: number, target: string): Promise<MoveOutcome> {
	const triedMove = hasCap(client, "MOVE");
	if (triedMove) {
		const res = await client.messageMove(String(uid), target, { uid: true });
		const newUid = (res && res.uidMap?.get?.(uid)) || null;
		if (res && (newUid || !hasCap(client, "UIDPLUS"))) return { newUid, original: "removed" };
		if (res) throw notSeenMoved(uid, target);
		// Read now, before the next command. A server that asks to wait would only do so again for the copy.
		const wait = askedToWait(client, "MOVE", `UID ${uid} was not moved`);
		if ((await originalState(client, uid)) === "removed") throw notSeenMoved(uid, target);
		if (wait) throw Object.assign(wait, { isWorded: true, stop: true });
	}
	const res = await client.messageCopy(String(uid), target, { uid: true });
	if (!res) {
		const wait = askedToWait(client, "COPY", `UID ${uid} was not moved`);
		if (wait) throw Object.assign(wait, { isWorded: true, stop: true });
		// isWorded: a bulk move reports this UID as failed and goes on with the next
		throw Object.assign(
			new ImapError(
				`Server refused to ${triedMove ? "move or copy" : "copy"} UID ${uid} to "${target}"${serverSaid(client, "COPY")}; nothing changed`,
			),
			{ isWorded: true },
		);
	}
	// The copy exists now: a refusal, or a connection lost from here on, is reported instead of thrown, so a retry can't
	// duplicate the message.
	const newUid = res.uidMap?.get?.(uid) || null;
	if (!newUid) await assertCopied(client, uid, target);
	try {
		return { newUid, original: await removeOne(client, uid) };
	} catch (err) {
		if (client.usable) throw err;
		return { newUid, original: "unknown" };
	}
}

/**
 * Move one message (tryMove), for move_email and delete_email with one uid. An error read off a lost connection never says
 * that nothing changed: the server may have copied or moved the message before it.
 *
 * @param client The connected client, with the source folder open read-write.
 * @param uid The message's UID, already through parseUid.
 * @param target The folder to move it to.
 * @return A promise that resolves as tryMove does. Rejects with an ImapError that names the unknown state
 *   (lostWhileMoving) when the connection is no longer usable, and as tryMove rejects otherwise.
 */
export async function moveOne(client: ImapFlow, uid: number, target: string): Promise<MoveOutcome> {
	try {
		return await tryMove(client, uid, target);
	} catch (err) {
		// A request to wait is an answer: nothing was done, also when the connection was lost after it.
		if (client.usable || (err as ErrorFields).stop) {
			if ((err as ErrorFields).isWorded || err instanceof InputError) throw err;
			throw new ImapError(`${getErrorMessage(err)} (its state is unknown: check both folders before retrying)`, {
				cause: err,
			});
		}
		throw new ImapError(lostWhileMoving(uid, target), { cause: err });
	}
}

/**
 * STORE and MOVE on a missing UID succeed silently, so every mutating tool checks first.
 *
 * @param client The connected client, with `folder` open.
 * @param uid The message's UID, already through parseUid: the UID SEARCH names it alone.
 * @param folder The open folder's name, for the errors.
 * @return A promise that resolves when the search lists the message. Rejects with InputError ("No message with UID …")
 *   when it doesn't, and as searchUids rejects.
 */
export async function assertExists(client: Pick<ImapFlow, "search">, uid: number, folder: string): Promise<void> {
	const found = await searchUids(client, { uid: String(uid) }, folder);
	if (!found.includes(uid)) throw new InputError(`No message with UID ${uid} in "${folder}"`);
}

/**
 * The bulk form's existence check: one UID SEARCH for the listed UIDs, each already through parseUid, so the set is
 * only those integers joined by commas. Only listed UIDs are taken from the answer. Returns the listed UIDs that are
 * in the folder and those that aren't, each in the order given; none found is an error.
 *
 * @param client The connected client, with `folder` open.
 * @param uids The listed UIDs, each already through parseUid (never a range or `*`).
 * @param folder The open folder's name, for the error.
 * @return A promise that resolves to `present` (the listed UIDs the search found) and `notFound` (the others), each in
 *   the order given. Rejects with InputError ("None of the listed UIDs is in …") when none is found, and as
 *   searchUids rejects.
 */
export async function partitionExisting(
	client: Pick<ImapFlow, "search">,
	uids: number[],
	folder: string,
): Promise<{ present: number[]; notFound: number[] }> {
	const found = new Set(await searchUids(client, { uid: uids.join(",") }, folder));
	const present = uids.filter((uid) => found.has(uid));
	if (!present.length) throw new InputError(`None of the listed UIDs is in "${folder}" (${uids.join(", ")})`);
	return { present, notFound: uids.filter((uid) => !found.has(uid)) };
}

/**
 * move_email and delete_email with uids: one existence check, then tryMove for each UID found, so every MOVE, COPY,
 * STORE and EXPUNGE names one validated UID and each message's outcome is its own. A UID whose original is, or may be, still in
 * the source folder after the copy is partial (do not retry it); one the server refused (tryMove's "nothing changed") is
 * failed and the rest go on. Any other error, or a connection lost, stops the run: that UID is failed with its state
 * unknown, and the UIDs after it are not_attempted.
 *
 * @param client The connected client.
 * @param uids The listed UIDs, each already through parseUid (parseUidTarget takes at most MAX_BULK and drops
 *   duplicates). The loop runs at most once per UID found, so the list bounds it.
 * @param source The folder to move them from, opened here.
 * @param target The folder to move them to.
 * @return A promise that resolves to move_email's bulk result: each UID found in `moved`, `partial_uids`, `failed` or
 *   `not_attempted`, the others in `not_found`, with `new_uids` and `source_message` for the moved and partial ones.
 *   Rejects, before anything is moved, as mailboxOpen and partitionExisting reject (InputError when none of the UIDs
 *   is in `source`); and with TypeError when tryMove rejects with null or undefined.
 */
export async function moveMany(
	client: ImapFlow,
	uids: number[],
	source: string,
	target: string,
): Promise<BulkMoveResult> {
	await openFolder(client, source);
	const { present, notFound } = await partitionExisting(client, uids, source);
	const moved: number[] = [];
	const partialUids: number[] = [];
	const failed: Record<number, string> = {};
	const newUids: Record<number, number> = {};
	const sourceMessage: Record<number, string> = {};
	let notAttempted: number[] = [];
	for (const [i, uid] of present.entries()) {
		if (!client.usable) {
			notAttempted = present.slice(i);
			break;
		}
		let res: MoveOutcome;
		try {
			res = await tryMove(client, uid, target);
		} catch (err) {
			const failure = err as ErrorFields;
			// "nothing changed" is only sure while the connection is up: a refusal read off a dropped one may not be one
			if (failure.isWorded && (client.usable || failure.stop)) {
				// Only tryMove's own errors are marked isWorded, and their message is text
				failed[uid] = failure.message as string;
				if (!failure.stop) continue;
				notAttempted = present.slice(i + 1);
				break;
			}
			// The state-unknown reason stands alone: a refusal's "nothing changed" is not repeated next to it
			failed[uid] = client.usable
				? `${failure.message} (its state is unknown: check both folders before retrying)`
				: lostWhileMoving(uid, target);
			notAttempted = present.slice(i + 1);
			break;
		}
		(mayBeLeft(res.original) ? partialUids : moved).push(uid);
		if (res.newUid) newUids[uid] = res.newUid;
		sourceMessage[uid] = originalMessage(client, SOURCE_MESSAGES, res.original);
		// The copy is made, but the server asks to wait: it would only do so again for the next one.
		if (res.original !== "removed" && (askedToWait(client, "STORE") || askedToWait(client, "EXPUNGE"))) {
			notAttempted = present.slice(i + 1);
			if (notAttempted.length) sourceMessage[uid] += "; try the ones in not_attempted again in a few minutes";
			break;
		}
	}
	return {
		moved,
		...(partialUids.length ? { partial: true, partial_uids: partialUids } : {}),
		not_found: notFound,
		...(Object.keys(failed).length ? { failed } : {}),
		...(notAttempted.length ? { not_attempted: notAttempted } : {}),
		from: source,
		to: target,
		new_uids: Object.keys(newUids).length ? newUids : null,
		source_message: sourceMessage,
	};
}
