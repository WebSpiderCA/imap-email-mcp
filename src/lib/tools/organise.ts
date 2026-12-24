/**
 * IMAP Email MCP Server: the organise group's tools (B16): move_email, mark_email, delete_email.
 *
 * @license MIT
 */

import type { ImapFlow } from "imapflow";

import type { AccountConfig, BulkMoveResult, ToolArgs, ToolConfig, ToolDefinition } from "../../types/index.ts";
import { InputError } from "../errors.ts";
import { hasCap, requireSpecialFolder, sameFolder, withImap } from "../imapClient.ts";
import { assertExists, moveMany, moveOne, partitionExisting, removeOne, SOURCE_MESSAGES } from "../move.ts";
import { MAX_BULK, parseFolder, parseUidTarget } from "../validation.ts";
import { flaggedHint, folderProp, partialHint, quotedKey, uidProp } from "./common.ts";

/** What organiseTools reads of the config: ALLOW_PERMANENT_DELETE (with several accounts, any account's). */
type OrganiseConfig = Pick<ToolConfig, "allowPermanentDelete">;

/** The JSON-schema list of UIDs the tool list publishes (uidsProp's): 1 to MAX_BULK integers, each from 1. */
type UidsProp = {
	type: "array";
	items: { type: "integer"; minimum: number };
	minItems: number;
	maxItems: number;
	description: string;
};

/** A flag mark_email adds or removes: \Seen for seen, \Flagged for flagged. */
type MarkFlag = "\\Seen" | "\\Flagged";

/**
 * move_email's result for one uid. `moved` is false, and `partial` true, only when the email was copied to the target
 * but is still in the source folder (moveOne's `not-flagged`: do not retry); `partial` is left out otherwise.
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
 * mark_email's result for uids: the UIDs `updated`, `not_found` (not in the folder, skipped), and, only when any,
 * `not_updated` (a change refused, or the connection lost during it) and `not_attempted` (not tried), each in the order
 * given; `flags_added` and `flags_removed` are the changes asked for.
 */
type MarkManyResult = {
	updated: number[];
	not_found: number[];
	not_updated?: number[];
	not_attempted?: number[];
	folder: string;
	flags_added: MarkFlag[];
	flags_removed: MarkFlag[];
};

/**
 * mark_email's result for one uid: the message's flags as fetched after the change ([] when the fetch finds none), and,
 * only when the server refused a change, `not_updated` with the UID, as MarkManyResult has it (the other change may
 * have been made: `flags` shows it).
 */
type MarkOneResult = { uid: number; folder: string; flags: string[]; not_updated?: number[] };

/** mark_email's result: MarkManyResult for uids, MarkOneResult for one uid. */
type MarkResult = MarkManyResult | MarkOneResult;

/** delete_email's result for uids: moveMany's with `to` given as `deleted_to`, the Trash folder. */
type DeleteManyResult = Omit<BulkMoveResult, "to"> & { deleted_to: string };

/** delete_email's result for permanent=true when the message was removed (UID EXPUNGE of its UID alone). */
type DeletedForGood = { deleted: true; permanent: true; uid: number; folder: string };

/**
 * delete_email's result for permanent=true when the message is still in the folder: `partial` true when it is flagged
 * \Deleted but not removed (do not retry), left out when the server refused to flag it (nothing changed).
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
 * 1, as parseUidTarget takes them.
 *
 * @param verb What is done to them, as the description says it ("move", "mark", "move to Trash").
 * @return A new schema object each call: type, items, minItems, maxItems and description, in that order.
 */
const uidsProp = (verb: string): UidsProp => ({
	type: "array",
	items: { type: "integer", minimum: 1 },
	minItems: 1,
	maxItems: MAX_BULK,
	description: `UIDs to ${verb}, each a single number (up to ${MAX_BULK}; duplicates count once); or give uid`,
});

/**
 * The organise group's tool definitions, in this order: move_email, mark_email, delete_email. delete_email's
 * description and its `permanent` parameter depend on ALLOW_PERMANENT_DELETE: without it (any falsy value) there is
 * no `permanent`, and the description says permanent deletion is disabled.
 *
 * @param config The tool list's config: ALLOW_PERMANENT_DELETE (with several accounts, true when any account allows it).
 * @return A new list each call, of the three definitions.
 */
export function organiseTools(config: OrganiseConfig): ToolDefinition[] {
	return [
		{
			name: "move_email",
			description:
				"Move one email (uid), or many (uids), to another folder (archive, junk, a custom folder)." +
				flaggedHint("moved", ...SOURCE_FLAGGED) +
				partialHint("moved is false: the email was copied to the target but is still in the source folder") +
				` With uids (up to ${MAX_BULK}), each email is moved on its own and the result reports each UID: moved lists ` +
				"the moved ones, not_found those not in the source folder (skipped), and source_message and new_uids are " +
				"keyed by UID. partial: true there means the UIDs in partial_uids were copied but are still in the source " +
				'folder: do not retry those; tell the user. failed gives a reason per UID: "nothing changed" where the server ' +
				'refused it, or "its state is unknown" where the connection was lost during it ("The connection was lost ' +
				'while moving UID <uid> to "<folder>" (its state is unknown: check both folders before retrying)": it may ' +
				"have been copied or moved). not_attempted lists the UIDs left untouched because the connection was lost.",
			inputSchema: {
				type: "object",
				properties: {
					uid: uidProp("Message UID (a single number from list_emails or search_emails); or give uids"),
					uids: uidsProp("move"),
					source_folder: folderProp("Folder the emails are in now (default: INBOX)"),
					target_folder: folderProp("Destination folder (see list_folders)"),
				},
				required: ["target_folder"],
			},
			annotations: { readOnlyHint: false, destructiveHint: false },
		},
		{
			name: "mark_email",
			description:
				"Mark one email (uid), or many (uids), read/unread and/or flagged/unflagged." +
				` With uids (up to ${MAX_BULK}) the result lists updated, not_found (not in the folder, skipped) and, when ` +
				"any, not_updated (the server refused a change for those, or the connection was lost during it; the other " +
				"change may have been made; marking them again is safe) and not_attempted (the connection was lost before " +
				"those, or another error stopped the run there; marking them again is safe). flags_added and flags_removed are the changes asked for, made on the " +
				"updated UIDs. With uid the result has the email's flags as they are now, and not_updated as above when the " +
				"server refused a change.",
			inputSchema: {
				type: "object",
				properties: {
					uid: uidProp("Message UID (a single number from list_emails or search_emails); or give uids"),
					uids: uidsProp("mark"),
					folder: folderProp(),
					seen: { type: "boolean", description: "true = read, false = unread" },
					flagged: { type: "boolean", description: "true = flagged/starred, false = not" },
				},
			},
			annotations: { readOnlyHint: false, destructiveHint: false },
		},
		{
			name: "delete_email",
			description:
				(config.allowPermanentDelete
					? "Move one email (uid), or many (uids), to Trash. With permanent=true, remove it for good (cannot be undone): there is no copy in Trash, and " +
						"deleted: false means nothing was removed; partial: true says it is flagged \\Deleted for the " +
						"user's mail client to purge: do not retry. permanent=true takes one uid only: with uids it is refused."
					: "Move one email (uid), or many (uids), to Trash (recoverable). Permanent deletion is disabled on this server.") +
				" For one uid:" +
				flaggedHint("deleted", ...SOURCE_FLAGGED) +
				partialHint(
					"deleted (one uid) is false: the email is still in its folder (source_message says what happened to the original)",
				) +
				` With uids (up to ${MAX_BULK}), each email is moved to Trash on its own and the result is move_email's for uids ` +
				"(moved, not_found, partial and partial_uids: copied to Trash but still in the folder, do not retry those; " +
				"failed, not_attempted, new_uids, source_message) with deleted_to, the Trash folder, in place of to. uids in " +
				"the Trash folder itself (by any spelling of its name) are refused: a delete with uids never deletes for good.",
			inputSchema: {
				type: "object",
				properties: {
					uid: uidProp("Message UID (a single number from list_emails or search_emails); or give uids"),
					uids: uidsProp("move to Trash"),
					folder: folderProp(),
					...(config.allowPermanentDelete
						? {
								permanent: {
									type: "boolean",
									description:
										"Delete for good instead of moving to Trash (default false); one uid only, not with uids",
								},
							}
						: {}),
				},
			},
			annotations: { readOnlyHint: false, destructiveHint: true },
		},
	];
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
	 *   "" or not valid; when the two are the same text ("source_folder and target_folder are the same"), all before
	 *   connecting; then as withImap's connect rejects; then with InputError when sameFolder finds them the same folder
	 *   on this server (its namespace prefix, case), before anything is opened, or as its LIST rejects. Then for uids as
	 *   moveMany rejects (InputError when none of them is in the source folder); for one uid as mailboxOpen rejects,
	 *   with InputError when the UID isn't in the source folder (assertExists), and as moveOne rejects (an Error marked
	 *   `unchanged: true` when the server refused the copy: nothing changed).
	 */
	async move_email(config: AccountConfig, args: ToolArgs): Promise<MoveResult> {
		const { uid, uids } = parseUidTarget(args);
		const source = parseFolder(args.source_folder, "INBOX", "source_folder");
		const target = parseFolder(args.target_folder, undefined, "target_folder");
		const same = (): InputError => new InputError("source_folder and target_folder are the same");
		if (source === target) throw same();
		return withImap(config, async (client: ImapFlow): Promise<MoveResult> => {
			// The same mailbox spelled another way (without its namespace prefix, or in another case): refused before anything
			// is opened, so no copy or expunge runs inside the one folder (R2.2, DG1).
			if (await sameFolder(client, source, target)) {
				throw new InputError(
					"source_folder and target_folder are the same folder on this server (compared as it opens them: its namespace " +
						"prefix added, and names that differ only in case taken as one folder unless list_folders shows both)",
				);
			}
			if (uids) return moveMany(client, uids, source, target);
			await client.mailboxOpen(source);
			await assertExists(client, uid, source);
			const moved = await moveOne(client, uid, target);
			const partial = moved.original === "not-flagged";
			return {
				moved: !partial,
				...(partial ? { partial: true } : {}),
				uid,
				from: source,
				to: target,
				new_uid: moved.newUid,
				source_message: SOURCE_MESSAGES[moved.original],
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
	 * @param args The call's arguments (untrusted): uid or uids, folder, and seen and/or flagged (only a boolean counts).
	 * @return A promise of MarkManyResult for uids; for one uid, MarkOneResult: the flags fetched after the change, []
	 *   when the fetch gives no flags, and `not_updated` when a STORE was refused (both are tried either way). Rejects,
	 *   in this order: with InputError as parseUidTarget throws, when folder isn't valid, and when neither seen nor
	 *   flagged is a boolean ("Give seen and/or flagged"), all before connecting; then as withImap's connect and
	 *   mailboxOpen reject. Then for uids as partitionExisting rejects (InputError when none of them is in the folder);
	 *   for one uid with InputError when the UID isn't in the folder (assertExists), then as either STORE or the fetch
	 *   rejects.
	 */
	async mark_email(config: AccountConfig, args: ToolArgs): Promise<MarkResult> {
		const { uid, uids } = parseUidTarget(args);
		const folder = parseFolder(args.folder, "INBOX");
		if (typeof args.seen !== "boolean" && typeof args.flagged !== "boolean") {
			throw new InputError("Give seen and/or flagged");
		}
		const add: MarkFlag[] = [];
		const remove: MarkFlag[] = [];
		if (args.seen === true) add.push("\\Seen");
		if (args.seen === false) remove.push("\\Seen");
		if (args.flagged === true) add.push("\\Flagged");
		if (args.flagged === false) remove.push("\\Flagged");
		return withImap(config, async (client: ImapFlow): Promise<MarkResult> => {
			await client.mailboxOpen(folder);
			if (uids) {
				const { present, notFound } = await partitionExisting(client, uids, folder);
				const updated: number[] = [];
				const notUpdated: number[] = [];
				let notAttempted: number[] = [];
				// One message at a time, each a single validated UID: a refusal is known per message. Both changes are
				// tried even when the first is refused, so the other isn't silently skipped. A lost connection (or any
				// other error: imapflow reports a refused STORE as false, so a throw on a live connection isn't expected)
				// stops the run with what was done so far: the UID in flight is not_updated, the rest not_attempted.
				for (const [i, one] of present.entries()) {
					if (!client.usable) {
						notAttempted = present.slice(i);
						break;
					}
					let added: boolean;
					let removed: boolean;
					try {
						added = !add.length || (await client.messageFlagsAdd(String(one), add, { uid: true }));
						removed = !remove.length || (await client.messageFlagsRemove(String(one), remove, { uid: true }));
					} catch {
						notUpdated.push(one);
						notAttempted = present.slice(i + 1);
						break;
					}
					(added && removed ? updated : notUpdated).push(one);
				}
				return {
					updated,
					not_found: notFound,
					...(notUpdated.length ? { not_updated: notUpdated } : {}),
					...(notAttempted.length ? { not_attempted: notAttempted } : {}),
					folder,
					flags_added: add,
					flags_removed: remove,
				};
			}
			await assertExists(client, uid, folder);
			// Both are tried even when the first is refused (imapflow's false), as with uids.
			const added = !add.length || (await client.messageFlagsAdd(String(uid), add, { uid: true }));
			const removed = !remove.length || (await client.messageFlagsRemove(String(uid), remove, { uid: true }));
			const msg = await client.fetchOne(String(uid), { uid: true, flags: true }, { uid: true });
			// fetchOne gives false for no message, so `&&` rather than `?.`: the same result for every value it can give
			const flags = msg && msg.flags ? [...msg.flags] : [];
			return { uid, folder, flags, ...(added && removed ? {} : { not_updated: [uid] }) };
		});
	},

	/**
	 * delete_email: move one message (uid) or up to MAX_BULK (uids) in folder (default INBOX) to Trash, or with
	 * permanent=true remove one uid for good. Bulk is to Trash only, whatever ALLOW_PERMANENT_DELETE says (D20), and
	 * never from Trash itself, by any spelling of its name (R2.2, DG1, DG3): a move from Trash to Trash is no deletion
	 * and the only one left would expunge, and the refusal names no other way to delete them (DG6). Permanent deletion
	 * needs ALLOW_PERMANENT_DELETE and UIDPLUS, so the UID EXPUNGE names this UID alone and no other \Deleted message is
	 * purged.
	 *
	 * @param config The account's config: ALLOW_PERMANENT_DELETE and the Trash folder's override.
	 * @param args The call's arguments (untrusted): uid or uids, folder, permanent (only the boolean true counts).
	 * @return A promise of DeleteManyResult for uids; DeletedForGood or NotDeletedForGood for permanent=true;
	 *   DeletedToTrash otherwise. Rejects, in this order: with InputError as parseUidTarget throws, when folder isn't
	 *   valid, and for uids with permanent=true ("uids are never deleted for good"), before the setting is read; all
	 *   before connecting. For uids then: as withImap's connect rejects; with InputError when no Trash folder is found
	 *   (requireSpecialFolder), or as its LIST rejects; with InputError when the folder is Trash by any spelling
	 *   ("These emails are already in Trash"), before anything is opened; then as moveMany rejects. For one uid: with
	 *   InputError for permanent=true without ALLOW_PERMANENT_DELETE, before connecting; then as connect and mailboxOpen
	 *   reject; with InputError when the UID isn't in the folder (assertExists). With permanent=true: with InputError
	 *   when the server lacks UIDPLUS, before any change; then as removeOne rejects. Without: as requireSpecialFolder
	 *   rejects; with InputError when the folder is Trash ("The email is already in Trash"); then as moveOne rejects.
	 */
	async delete_email(config: AccountConfig, args: ToolArgs): Promise<DeleteResult> {
		const { uid, uids } = parseUidTarget(args);
		const folder = parseFolder(args.folder, "INBOX");
		const permanent = args.permanent === true;
		// D20: bulk is to Trash only, whatever ALLOW_PERMANENT_DELETE says, so this comes before that setting's check
		if (uids && permanent) {
			throw new InputError(
				"uids are never deleted for good: permanent deletion takes one uid at a time (without permanent, uids are moved to Trash)",
			);
		}
		if (uids) {
			return withImap(config, async (client: ImapFlow): Promise<DeleteManyResult> => {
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
		}
		if (permanent && !config.allowPermanentDelete) {
			throw new InputError("Permanent deletion is disabled (set ALLOW_PERMANENT_DELETE=true to enable it)");
		}
		return withImap(config, async (client: ImapFlow): Promise<DeleteResult> => {
			await client.mailboxOpen(folder);
			await assertExists(client, uid, folder);
			if (permanent) {
				if (!hasCap(client, "UIDPLUS")) {
					throw new InputError(
						"This server lacks UIDPLUS, so permanent deletion would also purge other deleted messages. Refusing; move it to Trash instead.",
					);
				}
				// The UIDPLUS check above means removeOne expunges; its other outcomes are still reported, so a change to
				// either check can't turn into a "deleted" for a message that is still in the folder.
				const removed = await removeOne(client, uid);
				if (removed !== "removed") {
					// flagged but not purged is partial, like a copy whose original stayed; refused outright changed nothing
					return {
						deleted: false,
						...(removed === "flagged-deleted" ? { partial: true } : {}),
						permanent: true,
						uid,
						folder,
						source_message:
							removed === "flagged-deleted"
								? "flagged \\Deleted but not removed: your mail client will purge it (do not retry)"
								: "unchanged: the server refused to flag it as deleted",
					};
				}
				return { deleted: true, permanent: true, uid, folder };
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
			const partial = moved.original === "not-flagged";
			return {
				deleted: !partial,
				...(partial ? { partial: true } : {}),
				permanent: false,
				uid,
				folder,
				moved_to: trash,
				new_uid: moved.newUid,
				source_message: SOURCE_MESSAGES[moved.original],
			};
		});
	},
};
