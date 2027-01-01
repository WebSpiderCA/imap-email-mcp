/**
 * IMAP Email MCP Server (Enterprise Fork): the organise group's tools (B16): move_email, mark_email, delete_email,
 * create_folder, copy_email.
 *
 * @license MIT
 */

import type { FetchMessageObject, ImapFlow, MailboxObject } from "imapflow";
import { z } from "zod";

import type { AccountConfig, ArgsOf, BulkMoveResult, ToolConfig, ToolSpec } from "../../types/index.ts";
import { MAX_REASON_CHARS } from "../auditLog.ts";
import { withAuditNotes } from "../auditNotes.ts";
import { accountName } from "../config.ts";
import { MAX_UID } from "../constants.ts";
import { copyMany, type CopyManyResult, copyOne, type CopyOneResult } from "../copy.ts";
import { ImapError, InputError } from "../errors.ts";
import { openFolder } from "../folderCommands.ts";
import { hasFlag } from "../format.ts";
import { hasCap, requireSpecialFolder, sameFolder, searchUids, withImapChange } from "../imapClient.ts";
import { checkChange, type KeywordChange, type KeywordForm, keywordForm, notKept, parseKeywords } from "../keywords.ts";
import type { LogFields } from "../logger.ts";
import { loggerOf } from "../logger.ts";
import { fetchByUid } from "../messageParts.ts";
import {
	assertExists,
	isNotSeenMoved,
	mayBeLeft,
	moveMany,
	moveOne,
	originalMessage,
	partitionExisting,
	removalWords,
	purgeOne,
	SOURCE_MESSAGES,
} from "../move.ts";
import { checkMoveTarget, moveTargetsHint } from "../moveTargets.ts";
import { createFolder, type NewFolder, parseNewFolder } from "../newFolder.ts";
import {
	askedToWait,
	messageWithoutAdvice,
	isAskingToWait,
	lostError,
	serverSaid,
	wasLostWaiting,
	whyRefused,
} from "../refusals.ts";
import { MAX_BULK, optionalBool, parseFolder, parseUidTarget } from "../validation.ts";
import {
	flaggedHint,
	folderProp,
	keywordsProp,
	partialHint,
	quotedKey,
	switchProp,
	textProp,
	uidProp,
} from "./common.ts";

/** What organiseTools reads of the config: ALLOW_PERMANENT_DELETE and MOVE_TARGETS (with several accounts, any account's). */
type OrganiseConfig = Pick<ToolConfig, "allowPermanentDelete" | "moveTargets" | "accountMoveTargets" | "auditDir">;

/** A flag mark_email adds or removes: \Seen for seen, \Flagged for flagged. */
type MarkFlag = "\\Seen" | "\\Flagged";

/** One STORE of mark_email: what it adds or removes, flags or on Gmail labels. */
type FlagChange = { isAdded: boolean; words: string[]; useLabels: boolean };

/**
 * What mark_email's result says of keywords, only when the call gave some: with uids those asked for, made on the updated UIDs, with one
 * uid those that were made; and what the server keeps for them.
 */
type KeywordsAsked = { keywords_added?: string[]; keywords_removed?: string[]; keywords_as?: KeywordForm };

/**
 * move_email's result for one uid. `moved` is false, and `partial` true, only when the email was copied to the target
 * but is still in the source folder or may be (mayBeLeft: do not retry); `partial` is left out otherwise.
 */
type MoveOneResult = {
	moved: boolean;
	partial?: true;
	uid: number;
	from: string;
	to: string;
	/** Its UID in the target folder (COPYUID); null when the server gave none. */
	new_uid: number | null;
	/** Where the original was left, as SOURCE_MESSAGES says it. */
	source_message: string;
};

/** move_email's result: moveMany's for uids, MoveOneResult for one uid. */
type MoveResult = BulkMoveResult | MoveOneResult;

/**
 * mark_email's result for uids: the UIDs `updated`, `not_found` (not in the folder, skipped), and, only when any, `not_checked`
 * (those of `updated` that the server said OK for, and that couldn't be looked up after it),
 * `not_updated` (a change refused, or the connection lost during it) and `not_attempted` (not tried), each in the order
 * given; `reason` is what the mail server said of the first change that it refused, when it said anything; `flags_added`
 * and `flags_removed` are the changes asked for.
 */
type MarkManyResult = {
	updated: number[];
	not_checked?: number[];
	not_found: number[];
	not_updated?: number[];
	reason?: string;
	not_attempted?: number[];
	folder: string;
	flags_added: MarkFlag[];
	flags_removed: MarkFlag[];
} & KeywordsAsked;

/**
 * mark_email's result for one uid: the message's flags as fetched after the change ([] when the fetch finds none), and,
 * only when the server refused a change, `not_updated` with the UID, as MarkManyResult has it (the other change may
 * have been made: `flags` shows it) and `reason`. When the flags couldn't be read, `flags` is null and `flags_error` says why.
 */
type MarkOneResult = {
	uid: number;
	folder: string;
	flags: string[] | null;
	/** Its Gmail labels, only when the call gave keywords; without the open folder's own, which Gmail leaves out. */
	labels?: string[];
	flags_error?: string;
	not_updated?: number[];
	reason?: string;
} & KeywordsAsked;

/** mark_email's result: MarkManyResult for uids, MarkOneResult for one uid. */
type MarkResult = MarkManyResult | MarkOneResult;

/** delete_email's result for uids: moveMany's with `to` given as `deleted_to`, the Trash folder. */
type DeleteManyResult = Omit<BulkMoveResult, "to"> & { deleted_to: string };

/**
 * delete_email's result for permanent=true when the message was removed (UID EXPUNGE of its UID alone; on Gmail in
 * Trash, expungeGmail).
 */
type DeletedForGood = { deleted: true; permanent: true; uid: number; folder: string };

/**
 * delete_email's result for permanent=true when the message still exists: `partial` true when it is flagged \Deleted
 * but not removed, or on Gmail is now in Trash (do not retry), left out when the server refused to flag it (nothing
 * changed). source_message says which.
 */
type NotDeletedForGood = {
	deleted: false;
	partial?: true;
	permanent: true;
	uid: number;
	folder: string;
	source_message: string;
};

/**
 * delete_email's result for one uid moved to Trash: `deleted` is false, and `partial` true, only when the email was
 * copied to Trash but is still in its folder (do not retry); `partial` is left out otherwise.
 */
type DeletedToTrash = {
	deleted: boolean;
	partial?: true;
	permanent: false;
	uid: number;
	folder: string;
	moved_to: string;
	/** Its UID in Trash (COPYUID); null when the server gave none. */
	new_uid: number | null;
	/** Where the original was left, as SOURCE_MESSAGES says it. */
	source_message: string;
};

/** delete_email's result: one of the four above. */
type DeleteResult = DeleteManyResult | DeletedForGood | NotDeletedForGood | DeletedToTrash;

/**
 * flaggedHint's field, key and original for move_email's and delete_email's descriptions: a source_message of
 * SOURCE_MESSAGES' `flagged-deleted` text (quotedKey's part, before its parenthetical advice) means the original was
 * flagged \Deleted rather than expunged. A tuple, so it spreads into flaggedHint's three fixed parameters. Built at
 * module scope, so without that SOURCE_MESSAGES entry the server doesn't start.
 */
const SOURCE_FLAGGED: [field: string, key: string, original: string] = [
	"a source_message of",
	quotedKey(SOURCE_MESSAGES["flagged-deleted"]),
	"the original",
];

/**
 * mark_email's, move_email's and delete_email's list of UIDs, the alternative to uid: 1 to MAX_BULK integers, each from
 * 1 to MAX_UID, as parseUidTarget takes them.
 *
 * @param verb What is done to them, as the description says it ("move", "mark", "move to Trash").
 * @return A new schema each call.
 */
const uidsProp = (verb: string): z.ZodOptional<z.ZodArray<z.ZodInt>> =>
	z
		.array(z.int().min(1).max(MAX_UID))
		.min(1)
		.max(MAX_BULK)
		.describe(`UIDs to ${verb}, each a single number (up to ${MAX_BULK}; duplicates count once); or give uid`)
		.optional();

/** move_email's, mark_email's and delete_email's uid: optional, since uids may be given instead. */
const uidOrUids = uidProp("Message UID (a single number from list_emails or search_emails); or give uids").optional();

/** Why, on move_email, mark_email and delete_email: listed only with AUDIT_LOG_DIR (withReason), which it is written to. */
const reasonProp = {
	reason: textProp(
		`Why, in a few words of your own, for the user's audit log: one line, at most ${MAX_REASON_CHARS} characters. No text, name or address from the email`,
	),
};

/** The arguments as this config lists them: `reason` only with AUDIT_LOG_DIR. Nothing but the audit log reads it. */
const withReason = (input: z.ZodObject, config: Pick<ToolConfig, "auditDir">): z.ZodObject =>
	config.auditDir ? input : input.omit({ reason: true });

/** move_email's arguments. */
const MOVE_EMAIL_INPUT = z.object({
	uid: uidOrUids,
	uids: uidsProp("move"),
	source_folder: folderProp("Folder the emails are in now (default: INBOX)").optional(),
	target_folder: folderProp("Destination folder (see list_folders)"),
	...reasonProp,
});

/** mark_email's arguments. */
const MARK_EMAIL_INPUT = z.object({
	uid: uidOrUids,
	uids: uidsProp("mark"),
	folder: folderProp().optional(),
	seen: switchProp("true = read, false = unread"),
	flagged: switchProp("true = flagged/starred, false = not"),
	add_keywords: keywordsProp("Keywords to add, such as $todo; on Gmail labels"),
	remove_keywords: keywordsProp("Keywords to remove; on Gmail labels"),
	...reasonProp,
});

/** delete_email's arguments; `permanent` is listed only with ALLOW_PERMANENT_DELETE. */
const DELETE_EMAIL_INPUT = z.object({
	uid: uidOrUids,
	uids: uidsProp("move to Trash"),
	folder: folderProp().optional(),
	permanent: switchProp("Delete for good instead of moving to Trash (default false); one uid only, not with uids"),
	...reasonProp,
});

/** create_folder's arguments. */
const CREATE_FOLDER_INPUT = z.object({
	path: folderProp(
		"The new folder's path: its name, or for one inside another folder both names with the server's separator between them, such as Projects/2026",
	),
});

/** copy_email's arguments. */
const COPY_EMAIL_INPUT = z.object({
	uid: uidOrUids,
	uids: uidsProp("copy"),
	folder: folderProp().optional(),
	target_folder: folderProp("Folder to copy to (see list_folders)"),
});

/**
 * Log what a delete_email call did: counts for uids, the outcome for one uid. The folder and the UIDs are the call's
 * arguments, so they aren't in it.
 *
 * @param config The account's config.
 * @param result The call's result.
 * @return The result, as it is.
 */
function logDelete(config: AccountConfig, result: DeleteResult): DeleteResult {
	loggerOf(config).write("info", "delete", (): LogFields => {
		const account = accountName(config);
		if ("permanent" in result) {
			return { account, permanent: result.permanent, deleted: result.deleted, partial: "partial" in result };
		}
		return {
			account,
			permanent: false,
			deleted: result.moved.length,
			partial: result.partial_uids?.length ?? 0,
			not_found: result.not_found.length,
			failed: Object.keys(result.failed ?? {}).length,
			not_attempted: result.not_attempted?.length ?? 0,
		};
	});
	return result;
}

/**
 * The organise group's tool definitions, in this order: move_email, mark_email, delete_email, create_folder, copy_email. delete_email's
 * description and its `permanent` parameter depend on ALLOW_PERMANENT_DELETE: without it (any falsy value) there is
 * no `permanent`, and the description says permanent deletion is disabled.
 *
 * @param config The tool list's config: ALLOW_PERMANENT_DELETE (with several accounts, true when any account allows it)
 *   and MOVE_TARGETS, which move_email's and copy_email's descriptions name.
 * @return A new list each call, of the five definitions.
 */
export function organiseTools(config: OrganiseConfig): ToolSpec[] {
	return [
		{
			name: "move_email",
			description:
				"Move one email (uid), or many (uids), to another folder (archive, junk, a custom folder)." +
				moveTargetsHint(config) +
				flaggedHint("moved", ...SOURCE_FLAGGED) +
				partialHint(
					"moved is false: the email was copied to the target, and is or may be still in the source folder (source_message)",
				) +
				` With uids (up to ${MAX_BULK}), each email is moved on its own and the result reports each UID: moved lists ` +
				"the moved ones, not_found those not in the source folder (skipped), and source_message and new_uids are " +
				"keyed by UID. partial: true there means the UIDs in partial_uids were copied but are, or may be, still in the source " +
				'folder: do not retry those; tell the user. failed gives a reason per UID: "nothing changed" where the server ' +
				'refused it, that it asks to wait (move it again in a few minutes), or "its state is unknown" where the connection was lost during it ("The connection was lost ' +
				'while moving UID <uid> to "<folder>" (its state is unknown: check both folders before retrying)": it may ' +
				'have been copied or moved), or "is gone from its folder" where the email was gone just before it, and may be in the other folder. ' +
				"not_attempted lists the UIDs left untouched because the connection was lost, " +
				"or because the server asked to wait (failed or source_message has that for the UID before them): move those again later.",
			input: withReason(MOVE_EMAIL_INPUT, config),
			annotations: { readOnlyHint: false, destructiveHint: false },
		},
		{
			name: "mark_email",
			description:
				"Mark one email (uid), or many (uids), read/unread, flagged/unflagged, or with keywords of your own." +
				" add_keywords and remove_keywords change IMAP keywords, which have no spaces; on Gmail, which keeps none, the email's labels, " +
				"which are its folders there too (labels in the result with uid). keywords_as says which: imap_keywords or gmail_labels. A " +
				"keyword that the folder doesn't keep is refused, or is an error or in not_updated when that only shows afterwards." +
				moveTargetsHint(config, "on Gmail only these labels to be added") +
				` With uids (up to ${MAX_BULK}) the result lists updated, not_found (not in the folder, skipped) and, when ` +
				"any, not_updated (the server refused a change for those or asked to wait, the connection was lost during it, or the email was gone; the other " +
				"change may have been made; marking them again is safe), not_checked (those of updated that it couldn't be checked for that they were still there: one that was gone isn't marked), reason (the server's words for the first refusal that had any, or that it asks to wait: then mark the rest again in a few minutes) and not_attempted (the connection was lost or the server asked to wait before " +
				"those, or another error stopped the run there; marking them again is safe). flags_added, flags_removed, keywords_added and keywords_removed are the changes asked for, made on the " +
				"updated UIDs. With uid the result has the email's flags as they are now (null when they couldn't be read after the change, with flags_error: it is marked if it was still there), and not_updated and reason as above when " +
				"the server refused a change or asked to wait; keywords_added and keywords_removed are then only those that were made.",
			input: withReason(MARK_EMAIL_INPUT, config),
			annotations: { readOnlyHint: false, destructiveHint: false },
		},
		{
			name: "delete_email",
			description:
				(config.allowPermanentDelete
					? "Move one email (uid), or many (uids), to Trash. With permanent=true, remove it for good (cannot be undone): there is no copy in Trash. " +
						"deleted: false means that it was not; partial: true then says it is flagged \\Deleted for the " +
						"user's mail client to purge, or on Gmail is now in Trash (source_message says which): do not retry. " +
						"permanent=true takes one uid only: with uids it is refused."
					: "Move one email (uid), or many (uids), to Trash (recoverable). Permanent deletion is disabled on this server.") +
				" For one uid:" +
				flaggedHint("deleted", ...SOURCE_FLAGGED) +
				partialHint(
					"deleted (one uid) is false: the email isn't gone, or may not be (source_message says where it is)",
				) +
				` With uids (up to ${MAX_BULK}), each email is moved to Trash on its own and the result is move_email's for uids ` +
				"(moved, not_found, partial and partial_uids: copied to Trash but are, or may be, still in the folder, do not retry those; " +
				"failed, not_attempted, new_uids, source_message) with deleted_to, the Trash folder, in place of to. uids in " +
				"the Trash folder itself (by any spelling of its name) are refused: a delete with uids never deletes for good.",
			input: withReason(
				config.allowPermanentDelete ? DELETE_EMAIL_INPUT : DELETE_EMAIL_INPUT.omit({ permanent: true }),
				config,
			),
			annotations: { readOnlyHint: false, destructiveHint: true },
		},
		{
			name: "create_folder",
			description:
				"Make a new folder; on Gmail that is a label. Look at list_folders first: its paths show the separator, which is / on some " +
				"servers and . on others (Projects/2026 or Projects.2026, also shown as INBOX.Projects.2026). The result has path, the folder as the " +
				"other tools take it, separator, and created: true, or created: false with already_existed: true when it was there (in any letter case), which is no error. " +
				"It can't be inside Trash. There is no tool to rename or delete a folder, so ask the user before you make one that they didn't name.",
			input: CREATE_FOLDER_INPUT,
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
		},
		{
			name: "copy_email",
			description:
				"Copy one email (uid), or many (uids), to another folder; the original stays where it is, unchanged." +
				moveTargetsHint(config) +
				" copied_as says what the copy is: separate_email, or on Gmail gmail_label: there the email is still one, now with that label too, so " +
				"deleting it in one folder deletes it in both. Not to Trash or Spam; on Gmail nor out of them, nor to its own folders ([Gmail]/...). Copying a separate_email again makes one more copy: " +
				`never repeat a copy whose result says that it may be there. With uids (up to ${MAX_BULK}) the result lists copied, not_found (not in the folder, skipped), ` +
				'failed with a reason per UID ("nothing was copied", "was not copied" when the server asks to wait, or that the copy may be there, also when the email was gone just before) and not_attempted (not reached, since the connection was ' +
				"lost or the server asked to wait). new_uid has the copy's UID, or null when the server doesn't give it; new_uids those it gave, by the original's UID, or null.",
			input: COPY_EMAIL_INPUT,
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
		},
	];
}

/**
 * Gmail's own ID of a message (X-GM-MSGID, or EMAILID), which it keeps in every folder; imapflow asks for it in each FETCH.
 *
 * @param client The connected client, with the message's folder open.
 * @param uid The message's UID.
 * @return A promise of the ID, or null when there is no such message, or it came without one. Rejects with imapflow's
 *   error.
 */
async function getEmailId(client: ImapFlow, uid: number): Promise<string | null> {
	const row = await client.fetchOne(String(uid), { uid: true }, { uid: true });
	return (row && row.emailId) || null;
}

/**
 * Delete one message for good on Gmail (B100). There an EXPUNGE only takes the folder's label off, and the message stays
 * in All Mail; only one in Trash (or Spam) is really deleted. So it is moved to Trash first, which takes it out of every
 * other folder, and then UID EXPUNGE there names the UID that the move gave, once the message there is seen to have the
 * same ID: with a wrong UID, or one from before Trash was numbered anew, another message would be gone for good.
 *
 * @param client The connected client, with `folder` open read-write.
 * @param uid The message's UID, already through parseUid, and in the folder.
 * @param folder The folder it is in.
 * @return A promise of DeletedForGood, or of NotDeletedForGood when the message is in Trash but wasn't removed there, or
 *   is still in its folder too (`partial`), or could not be flagged in Trash itself. Rejects with InputError when Gmail
 *   shows no Trash folder over IMAP, and with ImapError when it gives no ID, both before any change; as moveOne rejects;
 *   and with an ImapError that names the unknown state when the connection is lost after the move or the copy.
 */
async function expungeGmail(
	client: ImapFlow,
	uid: number,
	folder: string,
): Promise<DeletedForGood | NotDeletedForGood> {
	// Gmail's own Trash, not IMAP_TRASH_FOLDER's: nothing is deleted from a label that the user chose instead.
	// imapflow also gives the role to a folder that is only named so ("name"): a label called Trash isn't the real one.
	const trash = (await client.list()).find(
		(box) => box.specialUse === "\\Trash" && box.specialUseSource === "extension",
	)?.path;
	if (!trash) {
		throw new InputError(
			"Gmail deletes for good only from its Trash, which it doesn't show here: turn on Show in IMAP for Trash in Gmail's settings, under Labels. Nothing was changed.",
		);
	}
	if (await sameFolder(client, trash, folder)) return expunge(client, uid, folder);
	const emailId = await getEmailId(client, uid);
	if (emailId === null)
		throw new ImapError(
			`Gmail didn't give the ID of UID ${uid}, without which another email could be deleted for good. Nothing was changed.`,
		);
	/** The result when the message is still somewhere. */
	const left = (sourceMessage: string): NotDeletedForGood => ({
		deleted: false,
		partial: true,
		permanent: true,
		uid,
		folder,
		source_message: sourceMessage,
	});
	let moved: Awaited<ReturnType<typeof moveOne>>;
	try {
		moved = await moveOne(client, uid, trash);
	} catch (err) {
		if (!isNotSeenMoved(err)) throw err;
		return left(
			`gone from "${folder}", and maybe in "${trash}": Gmail didn't give its UID there, so nothing was removed there (do not retry)`,
		);
	}
	const { newUid, original } = moved;
	// Read off a lost connection, a refusal may not be one (as in expunge).
	if (original !== "removed" && !client.usable) {
		throw new ImapError(
			`The connection was lost while deleting UID ${uid} for good: it was copied to "${trash}", and may still be in "${folder}" too${wasLostWaiting(client) ? " (the server asked to wait)" : ""}`,
		);
	}
	if (original === "not-checked")
		return left(
			`copied to "${trash}", and flagged \\Deleted in "${folder}" or gone from there already: that couldn't be checked${removalWords(client)} (do not retry)`,
		);
	if (original !== "removed")
		return left(`copied to "${trash}", and still in "${folder}"${removalWords(client)} (do not retry)`);
	const uidNotKnown = `moved to "${trash}", but not removed there: its UID there isn't certain (do not retry)`;
	if (newUid === null) return left(uidNotKnown);
	let outcome: DeletedForGood | NotDeletedForGood;
	try {
		await openFolder(client, trash);
		if ((await getEmailId(client, newUid)) !== emailId) return left(uidNotKnown);
		const removed = await purgeOne(client, newUid);
		if (removed === "not-checked")
			return left(
				`moved to "${trash}" as UID ${newUid}, and flagged \\Deleted there or gone from there already: that couldn't be checked${removalWords(client)} (do not retry)`,
			);
		outcome = reportPurge(client, newUid, trash, removed);
	} catch (err) {
		if (isNotSeenMoved(err)) {
			throw new ImapError(
				`UID ${uid} was moved to "${trash}", and is gone from there too: another program moved or deleted it. It wasn't deleted for good by this call, and may be in another folder`,
				{ cause: err },
			);
		}
		if (client.usable || isAskingToWait(lostError(client, err))) {
			const why = whyRefused(client, err);
			return left(`moved to "${trash}" as UID ${newUid}, but not removed there${why} (do not retry)`);
		}
		throw new ImapError(
			`The connection was lost while deleting UID ${uid} for good: it was moved to "${trash}" as UID ${newUid}, and may still be there`,
			{ cause: err },
		);
	}
	return outcome.deleted
		? { deleted: true, permanent: true, uid, folder }
		: left(`moved to "${trash}" as UID ${newUid}, but not removed there${removalWords(client)} (do not retry)`);
}

/**
 * A change of flags that the server refused: the result's `reason` ("" when it gave none), whether it asks to wait, and the flags
 * and keywords that weren't changed for it.
 */
type FlagRefusal = { reason: string; stop: boolean; words: string[] };

/**
 * Add and remove flags and keywords on one message. All changes are tried even when one is refused (imapflow's false), so the
 * others aren't silently skipped, unless the server asks to wait.
 *
 * @param client The connected client, with the folder open read-write.
 * @param uid The message's UID, already through parseUid.
 * @param changes The changes, each one STORE.
 * @return A promise of null when nothing was refused, else the refusal to report: the one that asks to wait, or the first with
 *   words. Rejects with imapflow's error, as on a lost connection.
 */
async function changeFlags(client: ImapFlow, uid: number, changes: readonly FlagChange[]): Promise<FlagRefusal | null> {
	let reason = "";
	const undone: string[] = [];
	for (const [i, { isAdded, words, useLabels }] of changes.entries()) {
		const options = { uid: true, useLabels };
		const isDone = isAdded
			? await client.messageFlagsAdd(String(uid), words, options)
			: await client.messageFlagsRemove(String(uid), words, options);
		if (isDone) continue;
		// Read now: the next change starts afresh. That the server asks to wait is what the caller must know, whatever it said before.
		const wait = askedToWait(client, "STORE");
		if (wait) {
			undone.push(...changes.slice(i).flatMap((change) => change.words));
			return { reason: wait.message, stop: true, words: undone };
		}
		undone.push(...words);
		const said = serverSaid(client, "STORE");
		reason ||= said && `the server refused${said}`;
	}
	return undone.length ? { reason, stop: false, words: undone } : null;
}

/** Why an email isn't counted as marked, though the server said OK. */
const GONE_AFTER = "the email wasn't there any more after the change";

/**
 * changeFlags for mark_email with one uid, whose error says that a change may have been made when the connection is lost.
 *
 * @param client As changeFlags's.
 * @param uid As changeFlags's.
 * @param changes As changeFlags's.
 * @return changeFlags's promise. Rejects with an ImapError when the connection is lost, unless the server asked to wait.
 */
async function changeOne(client: ImapFlow, uid: number, changes: readonly FlagChange[]): Promise<FlagRefusal | null> {
	/** The error for a lost connection. */
	const lost = (cause?: unknown): Error =>
		new ImapError(
			`The connection was lost while UID ${uid} was marked. The change may have been made; marking it again is safe`,
			{ cause },
		);
	let refused: FlagRefusal | null;
	try {
		refused = await changeFlags(client, uid, changes);
	} catch (err) {
		throw client.usable ? err : lost(err);
	}
	// imapflow gives a lost connection as a refusal too.
	if (refused && !refused.stop && !client.usable) throw lost();
	return refused;
}

/**
 * Which of the emails that were marked aren't in the folder any more: the server says OK to a change of those too.
 *
 * @param client The connected client, with the folder open.
 * @param uids The emails' UIDs.
 * @param folder The folder, for an error.
 * @return A promise of them, and why they aren't counted as marked; none, and `isUnread`, when it can't be looked up: the server did
 *   say OK. It never rejects.
 */
async function vanished(
	client: ImapFlow,
	uids: number[],
	folder: string,
): Promise<{ uids: Set<number>; reason: string; isUnread?: true }> {
	try {
		const there = new Set(await searchUids(client, { uid: uids.join(",") }, folder));
		const gone = uids.filter((uid) => !there.has(uid));
		return { uids: new Set(gone), reason: gone.length ? GONE_AFTER : "" };
	} catch (err) {
		// The change itself was answered with OK.
		return {
			uids: new Set(),
			reason: `it couldn't be checked that the emails were still there: ${messageWithoutAdvice(lostError(client, err))}`,
			isUnread: true,
		};
	}
}

/** What to say of keywords that the server took but didn't keep. */
const notKeptText = (words: readonly string[]): string =>
	`the server answered OK but didn't make the change of ${words.map((word) => `"${word}"`).join(", ")}`;

/**
 * Look whether the server kept the keywords it answered with OK for.
 *
 * @param client The connected client.
 * @param box The open folder.
 * @param uids The messages that were changed.
 * @param change The change, as checkChange gave it.
 * @return A promise of the UIDs without the whole change, and why: the first one's reason. All of them when they can't be looked at.
 */
async function unkept(
	client: ImapFlow,
	box: MailboxObject,
	uids: number[],
	change: KeywordChange,
): Promise<{ uids: Set<number>; reason: string }> {
	let rows: FetchMessageObject[];
	try {
		rows = await fetchByUid(client, uids, { flags: true, labels: true });
	} catch (err) {
		return {
			uids: new Set(uids),
			reason: `the keywords couldn't be checked after the change: ${messageWithoutAdvice(lostError(client, err))}`,
		};
	}
	const missing = new Map(uids.map((uid) => [uid, GONE_AFTER]));
	for (const msg of rows) {
		const words = notKept(client, box, msg, change);
		if (words.length) missing.set(msg.uid, notKeptText(words));
		else missing.delete(msg.uid);
	}
	return { uids: new Set(missing.keys()), reason: [...missing.values()][0] ?? "" };
}

/**
 * Delete one message for good from the open folder, by UID EXPUNGE of its UID alone (purgeOne).
 *
 * @param client The connected client, with `folder` open read-write, on a server with UIDPLUS.
 * @param uid The message's UID, already through parseUid.
 * @param folder The folder's path, for the result.
 * @return A promise of DeletedForGood, or of NotDeletedForGood when the server refused: flagged \Deleted (`partial`), or
 *   unchanged. Rejects with an ImapError that names the unknown state when the connection was lost, or that it is gone, and as purgeOne
 *   rejects.
 */
async function expunge(client: ImapFlow, uid: number, folder: string): Promise<DeletedForGood | NotDeletedForGood> {
	return reportPurge(client, uid, folder, await purgeOne(client, uid));
}

/**
 * expunge's result for what became of the message.
 *
 * @param client As expunge's, right after purgeOne.
 * @param uid As expunge's.
 * @param folder As expunge's.
 * @param removed What purgeOne gave.
 * @return As expunge's. Throws its ImapErrors.
 */
function reportPurge(
	client: ImapFlow,
	uid: number,
	folder: string,
	removed: Awaited<ReturnType<typeof purgeOne>>,
): DeletedForGood | NotDeletedForGood {
	// The caller's UIDPLUS check means purgeOne expunges; its other outcomes are still reported, so a change to either
	// check can't turn into a "deleted" for a message that is still in the folder.
	if (removed === "removed") return { deleted: true, permanent: true, uid, folder };
	if (removed === "gone") {
		throw Object.assign(
			new ImapError(
				`UID ${uid} is gone from "${folder}": another program moved or deleted it just before. It wasn't deleted for good by this call, and may be in another folder`,
			),
			{ isGone: true },
		);
	}
	if (removed === "not-checked") {
		return {
			deleted: false,
			partial: true,
			permanent: true,
			uid,
			folder,
			source_message: `flagged \\Deleted but not removed${removalWords(client)}: the server didn't say whether it was still there, and your mail client will purge it (do not retry)`,
		};
	}
	const waitAt = askedToWait(client, removed === "flagged-deleted" ? "EXPUNGE" : "STORE");
	// Read off a lost connection, a refusal may not be one: the server may have done it before that. A request to wait is one.
	if (!client.usable && !waitAt) {
		throw new ImapError(
			`The connection was lost while deleting UID ${uid} for good (its state is unknown: check "${folder}" before retrying)`,
		);
	}
	// flagged but not purged is partial, like a copy whose original stayed; refused outright changed nothing
	return {
		deleted: false,
		...(removed === "flagged-deleted" ? { partial: true } : {}),
		permanent: true,
		uid,
		folder,
		source_message:
			removed === "flagged-deleted"
				? `flagged \\Deleted but not removed${removalWords(client)}: your mail client will purge it (do not retry)`
				: `unchanged: ${waitAt?.message ?? `the server refused to flag it as deleted${removalWords(client)}`}`,
	};
}

/**
 * The organise group's handlers, by tool name (server.ts calls each with the chosen account's config and the call's
 * arguments). Every UID comes from parseUidTarget (one validated UID, or a list of up to MAX_BULK, duplicates dropped),
 * every argument is checked before anything is sent to the server, and every STORE, MOVE, COPY and EXPUNGE names one
 * validated UID, never a range or `*`; no EXPUNGE purges another message (UID EXPUNGE under UIDPLUS, else only the
 * \Deleted flag). Bulk loops run at most once per UID found.
 */
export const organiseHandlers = {
	/**
	 * move_email: move one message (uid) or up to MAX_BULK (uids) from source_folder (default INBOX) to target_folder.
	 * The same mailbox spelled another way is refused before anything is opened, so no copy or expunge runs inside one
	 * folder (R2.2, DG1).
	 *
	 * @param config The account's config.
	 * @param args The call's arguments (untrusted): uid or uids, source_folder, target_folder.
	 * @return A promise of moveMany's result for uids; for one uid, MoveOneResult (`moved` false and `partial` true
	 *   when it was copied but is still in the source folder). Rejects, in this order, with InputError: as
	 *   parseUidTarget throws (both or neither of uid and uids, uids not a list or not 1 to MAX_BULK entries, a UID that
	 *   isn't one positive integer); when source_folder isn't valid (parseFolder); when target_folder is missing, null,
	 *   "" or not valid, or isn't in MOVE_TARGETS (checkMoveTarget); when the two are the same text ("source_folder and target_folder are the same"), all before
	 *   connecting; then as withImap's connect rejects; then with InputError when sameFolder finds them the same folder
	 *   on this server (its namespace prefix, case), before anything is opened, or as its LIST rejects. Then for uids as
	 *   moveMany rejects (InputError when none of them is in the source folder); for one uid as mailboxOpen rejects,
	 *   with InputError when the UID isn't in the source folder (assertExists), and as moveOne rejects (an ImapError:
	 *   nothing changed when the server refused the copy, the state unknown when the connection was lost).
	 */
	async move_email(config: AccountConfig, args: ArgsOf<typeof MOVE_EMAIL_INPUT>): Promise<MoveResult> {
		const { uid, uids } = parseUidTarget(args);
		const source = parseFolder(args.source_folder, "INBOX", "source_folder");
		const target = parseFolder(args.target_folder, undefined, "target_folder");
		checkMoveTarget(config, target, "target_folder");
		/** The error for a move whose source and target are given alike. */
		const same = (): InputError => new InputError("source_folder and target_folder are the same");
		if (source === target) throw same();
		return withImapChange(config, async (client: ImapFlow): Promise<MoveResult> => {
			// The same mailbox spelled another way (without its namespace prefix, or in another case): refused before anything
			// is opened, so no copy or expunge runs inside the one folder (R2.2, DG1).
			if (await sameFolder(client, source, target)) {
				throw new InputError(
					"source_folder and target_folder are the same folder on this server (compared as it opens them: its namespace " +
						"prefix added, and names that differ only in case taken as one folder unless list_folders shows both)",
				);
			}
			if (uids) return moveMany(client, uids, source, target);
			await openFolder(client, source);
			await assertExists(client, uid, source);
			const moved = await moveOne(client, uid, target);
			const partial = mayBeLeft(moved.original);
			return {
				moved: !partial,
				...(partial ? { partial: true } : {}),
				uid,
				from: source,
				to: target,
				new_uid: moved.newUid,
				source_message: originalMessage(client, SOURCE_MESSAGES, moved.original),
			};
		});
	},

	/**
	 * mark_email: set or clear \Seen (seen) and \Flagged (flagged) on one message (uid) or up to MAX_BULK (uids) in
	 * folder (default INBOX). With uids, one message at a time, each STORE naming one validated UID, so each UID's
	 * outcome is its own: a refused STORE (imapflow's false) makes that UID not_updated and the run goes on (both
	 * changes are tried); a STORE that rejects (a lost connection, or any other error) stops the run there, that UID
	 * not_updated and the rest not_attempted; a connection found lost before a UID leaves it and the rest not_attempted.
	 *
	 * @param config The account's config.
	 * @param args The call's arguments (untrusted): uid or uids, folder, and seen, flagged, add_keywords or remove_keywords.
	 * @return A promise of MarkManyResult for uids; for one uid, MarkOneResult: the flags fetched after the change, []
	 *   when the fetch gives no flags and null when it fails, and `not_updated` when a STORE was refused (all are tried either way). Rejects,
	 *   in this order: with InputError as parseUidTarget throws, when folder isn't valid, when seen, then flagged, isn't
	 *   true or false, as parseKeywords throws, for a word both added and removed, and when nothing is given, all before connecting; then as withImap's
	 *   connect and mailboxOpen reject, and as checkChange throws, and on Gmail for a label that isn't in MOVE_TARGETS, before any change. Then for uids as partitionExisting rejects (InputError when none of them is in
	 *   the folder); for one uid with InputError when the UID isn't in the folder (assertExists), then as either STORE
	 *   rejects, and with an ImapError when the server answered OK but didn't keep a keyword (for uids that is in `not_updated`). A fetch that rejects is in `flags_error`.
	 */
	async mark_email(config: AccountConfig, args: ArgsOf<typeof MARK_EMAIL_INPUT>): Promise<MarkResult> {
		const { uid, uids } = parseUidTarget(args);
		const folder = parseFolder(args.folder, "INBOX");
		const seen = optionalBool(args, "seen");
		const flagged = optionalBool(args, "flagged");
		const asked: KeywordChange = {
			add: parseKeywords(args, "add_keywords"),
			remove: parseKeywords(args, "remove_keywords"),
		};
		const both = asked.add.filter((word) => hasFlag(asked.remove, word));
		if (both.length) throw new InputError(`add_keywords and remove_keywords both have "${both.join('", "')}"`);
		const hasKeywords = asked.add.length + asked.remove.length > 0;
		if (seen === undefined && flagged === undefined && !hasKeywords)
			throw new InputError("Give seen, flagged, add_keywords or remove_keywords");
		const add: MarkFlag[] = [];
		const remove: MarkFlag[] = [];
		if (seen === true) add.push("\\Seen");
		if (seen === false) remove.push("\\Seen");
		if (flagged === true) add.push("\\Flagged");
		if (flagged === false) remove.push("\\Flagged");
		return withImapChange(config, async (client: ImapFlow): Promise<MarkResult> => {
			const box = await openFolder(client, folder);
			const change = checkChange(client, box, asked);
			const form = keywordForm(client);
			const useLabels = form === "gmail_labels";
			// A label puts the email in that folder too, so it is a way to file it (B105).
			if (useLabels) for (const label of change.add) checkMoveTarget(config, label, "add_keywords: the label");
			const changes: FlagChange[] = [
				{ isAdded: true, words: add, useLabels: false },
				{ isAdded: false, words: remove, useLabels: false },
				{ isAdded: true, words: change.add, useLabels },
				{ isAdded: false, words: change.remove, useLabels },
			].filter(({ words }) => words.length);
			const keywords: KeywordsAsked = {
				...(change.add.length ? { keywords_added: change.add } : {}),
				...(change.remove.length ? { keywords_removed: change.remove } : {}),
				...(hasKeywords ? { keywords_as: form } : {}),
			};
			if (uids) {
				const { present, notFound } = await partitionExisting(client, uids, folder);
				let updated: number[] = [];
				let notUpdated: number[] = [];
				let notAttempted: number[] = [];
				let reason = "";
				let isPartial = false; // whether one of an email's changes was made and another refused
				// One message at a time, each a single validated UID: a refusal is known per message. Both changes are
				// tried even when the first is refused, so the other isn't silently skipped. A lost connection (or any
				// other error: imapflow reports a refused STORE as false, so a throw on a live connection isn't expected)
				// stops the run with what was done so far: the UID in flight is not_updated, the rest not_attempted.
				for (const [i, one] of present.entries()) {
					if (!client.usable) {
						notAttempted = present.slice(i);
						break;
					}
					let refused: FlagRefusal | null;
					try {
						refused = await changeFlags(client, one, changes);
					} catch {
						notUpdated.push(one);
						notAttempted = present.slice(i + 1);
						break;
					}
					(refused === null ? updated : notUpdated).push(one);
					isPartial ||= refused !== null && refused.words.length < changes.flatMap(({ words }) => words).length;
					if (refused && (!reason || refused.stop)) reason = refused.reason;
					if (refused?.stop) {
						notAttempted = present.slice(i + 1);
						break;
					}
				}
				// Those that the server said OK for, as it also does for an email that is gone.
				let isUnchecked = updated.length > 0;
				if (updated.length && client.usable && !askedToWait(client, "STORE")) {
					const missing: Awaited<ReturnType<typeof vanished>> = hasKeywords
						? await unkept(client, box, updated, change)
						: await vanished(client, updated, folder);
					isUnchecked = missing.isUnread === true;
					updated = updated.filter((one) => !missing.uids.has(one));
					notUpdated = present.filter((one) => missing.uids.has(one) || notUpdated.includes(one));
					reason ||= missing.reason;
				}
				const result: MarkManyResult = {
					updated,
					...(isUnchecked && updated.length ? { not_checked: updated } : {}),
					not_found: notFound,
					...(notUpdated.length ? { not_updated: notUpdated } : {}),
					...(reason ? { reason } : {}),
					...(notAttempted.length ? { not_attempted: notAttempted } : {}),
					folder,
					flags_added: add,
					flags_removed: remove,
					...keywords,
				};
				return withAuditNotes(result, { isPartial });
			}
			await assertExists(client, uid, folder);
			const refused = await changeOne(client, uid, changes);
			let flags: string[] | null = null;
			let labels: string[] | undefined;
			// Until the email is read again, only the changes that were refused are known not to be made.
			let missing: string[] = refused?.words ?? [];
			let flagsError: string | undefined;
			let isGone = false;
			try {
				const msg = await client.fetchOne(String(uid), { uid: true, flags: true, labels: hasKeywords }, { uid: true });
				isGone = !msg;
				// fetchOne gives false for no message, so `&&` rather than `?.`: the same result for every value it can give
				flags = msg && msg.flags ? [...msg.flags] : [];
				if (msg && hasKeywords) {
					missing = notKept(client, box, msg, change);
					if (useLabels) labels = [...(msg.labels ?? [])];
				}
			} catch (err) {
				// The change is made (or refused, below) by now, so the call doesn't fail for this (B114).
				flagsError = messageWithoutAdvice(lostError(client, err));
			}
			// The server says OK to a change of an email that is gone too.
			if (isGone) {
				throw new ImapError(
					`UID ${uid} is gone from "${folder}": another program moved or deleted it. The change may have been made before that, or not`,
				);
			}
			const notMade = missing.filter((word) => !refused?.words.includes(word));
			if (notMade.length) {
				const others = refused
					? `. Another change was not made either: ${refused.reason || "the server refused it"}`
					: add.length + remove.length
						? ". seen and flagged were changed"
						: "";
				throw new ImapError(`UID ${uid} in "${folder}": ${notKeptText(notMade)}${others}`);
			}
			// A refused word may look kept: the email was that way before.
			const undone = new Set([...missing, ...(refused?.words ?? [])]);
			/** Those of the words asked for that were changed. */
			const made = (words: readonly string[]): string[] => words.filter((word) => !undone.has(word));
			// Each STORE that the server took, whatever the flags were before.
			const isPart =
				refused !== null && changes.some(({ words }) => words.some((word) => !refused.words.includes(word)));
			const result = {
				uid,
				folder,
				flags,
				...(labels ? { labels } : {}),
				...(flagsError === undefined
					? {}
					: { flags_error: `not read after the change, so the email may have been gone before it: ${flagsError}` }),
				...(refused === null ? {} : { not_updated: [uid] }),
				...(refused?.reason ? { reason: refused.reason } : {}),
				...(made(change.add).length ? { keywords_added: made(change.add) } : {}),
				...(made(change.remove).length ? { keywords_removed: made(change.remove) } : {}),
				...(hasKeywords ? { keywords_as: form } : {}),
			};
			return withAuditNotes(result, { isPartial: isPart });
		});
	},

	/**
	 * delete_email: move one message (uid) or up to MAX_BULK (uids) in folder (default INBOX) to Trash, or with
	 * permanent=true remove one uid for good. Bulk is to Trash only, whatever ALLOW_PERMANENT_DELETE says (D20), and
	 * never from Trash itself, by any spelling of its name (R2.2, DG1, DG3): a move from Trash to Trash is no deletion
	 * and the only one left would expunge, and the refusal names no other way to delete them (DG6). Permanent deletion
	 * needs ALLOW_PERMANENT_DELETE and UIDPLUS, so the UID EXPUNGE names this UID alone and no other \Deleted message is
	 * purged. On Gmail it goes by way of Trash (expungeGmail).
	 *
	 * @param config The account's config: ALLOW_PERMANENT_DELETE and the Trash folder's override.
	 * @param args The call's arguments (untrusted): uid or uids, folder, permanent (default false).
	 * @return A promise of DeleteManyResult for uids; DeletedForGood or NotDeletedForGood for permanent=true;
	 *   DeletedToTrash otherwise. Rejects, in this order: with InputError as parseUidTarget throws, when folder isn't
	 *   valid, when permanent isn't true or false, and for uids with permanent=true ("uids are never deleted for good"),
	 *   before the setting is read; all before connecting. For uids then: as withImap's connect rejects; with InputError
	 *   when no Trash folder is found (requireSpecialFolder), or as its LIST rejects; with InputError when the folder is
	 *   Trash by any spelling ("These emails are already in Trash"), before anything is opened; then as moveMany
	 *   rejects. For one uid: with InputError for permanent=true without ALLOW_PERMANENT_DELETE, before connecting;
	 *   then as connect and mailboxOpen reject; with InputError when the UID isn't in the folder (assertExists). With
	 *   permanent=true: with InputError when the server lacks UIDPLUS, before any change; then as expunge or expungeGmail
	 *   rejects.
	 *   Without: as requireSpecialFolder rejects; with InputError when the folder is Trash ("The email is already in
	 *   Trash"); then as moveOne rejects.
	 */
	async delete_email(config: AccountConfig, args: ArgsOf<typeof DELETE_EMAIL_INPUT>): Promise<DeleteResult> {
		const { uid, uids } = parseUidTarget(args);
		const folder = parseFolder(args.folder, "INBOX");
		const permanent = optionalBool(args, "permanent") === true;
		// D20: bulk is to Trash only, whatever ALLOW_PERMANENT_DELETE says, so this comes before that setting's check
		if (uids && permanent) {
			throw new InputError(
				"uids are never deleted for good: permanent deletion takes one uid at a time (without permanent, uids are moved to Trash)",
			);
		}
		if (uids) {
			const work = withImapChange(config, async (client: ImapFlow): Promise<DeleteManyResult> => {
				const trash = await requireSpecialFolder(client, config, "trash");
				// A move from Trash to Trash is no deletion, and the only one left would expunge: refused before anything, for
				// any spelling of the Trash folder (R2.2, DG1, DG3). The error names no other way to delete them (DG6).
				if (await sameFolder(client, trash, folder)) {
					throw new InputError(
						`These emails are already in Trash ("${trash}"); a delete with uids never deletes for good.`,
					);
				}
				// B7's loop: one existence check, then moveOne for each UID found, every command naming one validated UID
				const {
					from,
					to,
					new_uids: newUids,
					source_message: sourceMessage,
					...outcome
				} = await moveMany(client, uids, folder, trash);
				return { ...outcome, from, deleted_to: to, new_uids: newUids, source_message: sourceMessage };
			});
			return logDelete(config, await work);
		}
		if (permanent && !config.allowPermanentDelete) {
			throw new InputError("Permanent deletion is disabled (set ALLOW_PERMANENT_DELETE=true to enable it)");
		}
		const work = withImapChange(config, async (client: ImapFlow): Promise<DeleteResult> => {
			await openFolder(client, folder);
			await assertExists(client, uid, folder);
			if (permanent) {
				if (!hasCap(client, "UIDPLUS")) {
					throw new InputError(
						"This server lacks UIDPLUS, so permanent deletion would also purge other deleted messages. Refusing; move it to Trash instead.",
					);
				}
				return hasCap(client, "X-GM-EXT-1") ? expungeGmail(client, uid, folder) : expunge(client, uid, folder);
			}
			const trash = await requireSpecialFolder(client, config, "trash");
			if (await sameFolder(client, trash, folder)) {
				throw new InputError(
					`The email is already in Trash ("${trash}").` +
						(config.allowPermanentDelete
							? " Use permanent=true to remove it for good."
							: " Permanent deletion is disabled."),
				);
			}
			const moved = await moveOne(client, uid, trash);
			const partial = mayBeLeft(moved.original);
			return {
				deleted: !partial,
				...(partial ? { partial: true } : {}),
				permanent: false,
				uid,
				folder,
				moved_to: trash,
				new_uid: moved.newUid,
				source_message: originalMessage(client, SOURCE_MESSAGES, moved.original),
			};
		});
		return logDelete(config, await work);
	},

	/**
	 * create_folder: make one folder, or say that it is there already.
	 *
	 * @param config The account's config, for its Trash folder.
	 * @param args The call's arguments (untrusted): path.
	 * @return A promise of the result. Rejects with InputError as parseNewFolder throws, before connecting; then as withImap's
	 *   connect and as createFolder reject.
	 */
	async create_folder(config: AccountConfig, args: ArgsOf<typeof CREATE_FOLDER_INPUT>): Promise<NewFolder> {
		const path = parseNewFolder(args.path);
		return withImapChange(config, (client) => createFolder(client, config, path));
	},

	/**
	 * copy_email: copy one message (uid) or up to MAX_BULK (uids) from folder (default INBOX) to target_folder.
	 *
	 * @param config The account's config: MOVE_TARGETS and the Trash folder's override.
	 * @param args The call's arguments (untrusted): uid or uids, folder, target_folder.
	 * @return A promise of the result. Rejects with InputError as parseUidTarget and parseFolder throw, and for a target that isn't in
	 *   MOVE_TARGETS, all before connecting; then as withImap's connect and as copyOne or copyMany reject.
	 */
	async copy_email(
		config: AccountConfig,
		args: ArgsOf<typeof COPY_EMAIL_INPUT>,
	): Promise<CopyOneResult | CopyManyResult> {
		const { uid, uids } = parseUidTarget(args);
		const source = parseFolder(args.folder, "INBOX");
		const target = parseFolder(args.target_folder, undefined, "target_folder");
		checkMoveTarget(config, target, "target_folder");
		return withImapChange(config, (client): Promise<CopyOneResult | CopyManyResult> =>
			uids ? copyMany(client, config, uids, source, target) : copyOne(client, config, uid, source, target),
		);
	},
};
