/**
 * IMAP Email MCP Server (Enterprise Fork): copying messages to another folder (B108), one UID at a time. Only COPY is sent, so the
 * original stays as it is.
 *
 * @license MIT
 */

import type { ImapFlow, ListResponse } from "imapflow";

import type { AccountConfig } from "../types/index.ts";
import { getErrorMessage, ImapError, InputError } from "./errors.ts";
import { openFolder } from "./folderCommands.ts";
import { hasFlag } from "./format.ts";
import { hasCap, listedFolder, sameFolder } from "./imapClient.ts";
import { assertExists, partitionExisting } from "./move.ts";
import { askedToWait, serverSaid } from "./refusals.ts";
import { ownerOf, resolveFolder } from "./sharedFolders.ts";

/** What a copy is on the server: an email of its own, or on Gmail one more label on the same email. */
export type CopyForm = "separate_email" | "gmail_label";

/** copy_email's result for one uid; `new_uid` is null when the server didn't give it. */
export type CopyOneResult = {
	copied: true;
	uid: number;
	from: string;
	to: string;
	new_uid: number | null;
	copied_as: CopyForm;
};

/**
 * copy_email's result for uids: each UID is in one list. `failed` has a reason for each: "nothing was copied", or that the copy may be
 * there; `not_attempted` those that weren't reached.
 */
export type CopyManyResult = {
	copied: number[];
	not_found: number[];
	failed?: Record<number, string>;
	not_attempted?: number[];
	from: string;
	to: string;
	new_uids: Record<number, number> | null;
	copied_as: CopyForm;
};

/** How one copy ended: made, refused so that nothing was copied, or not known. `isLast` says that the next ones aren't tried. */
type CopyOutcome = { newUid: number | null } | { reason: string; isLast: boolean };

/** The special uses that no email is copied to, and on Gmail none is copied out of, with the folder's name in words. */
const REFUSED_USES: Record<string, string> = { "\\Trash": "Trash", "\\Junk": "Spam" };

/**
 * Gmail's own folders but INBOX. A copy to one adds no label of the user's: to All Mail it does nothing, to Starred and Important it
 * marks the original, and Gmail refuses the others.
 */
const GMAIL_OWN = /^\[(gmail|google mail)\](\/|$)/i;

/**
 * Whether a folder is Trash or Spam, or is inside one.
 *
 * @param client The connected client.
 * @param config The account's config: IMAP_TRASH_FOLDER is Trash too, beside the one that is marked so.
 * @param listed The account's folders.
 * @param path The folder's path on the server.
 * @return A promise of "Trash" or "Spam"; undefined for any other. Rejects as resolveFolder rejects.
 */
async function refusedUse(
	client: ImapFlow,
	config: Pick<AccountConfig, "folders">,
	listed: readonly ListResponse[],
	path: string,
): Promise<string | undefined> {
	const uses = listed.map((box): [string, string | undefined] => [box.path, REFUSED_USES[box.specialUse ?? ""]]);
	const { trash } = config.folders;
	if (trash) uses.push([await resolveFolder(client, trash), "Trash"]);
	const separator = listed.find((box) => box.delimiter)?.delimiter;
	const name = path.toLowerCase();
	return uses.find(([special, use]) => {
		const top = special.toLowerCase();
		return use && (name === top || (separator && name.startsWith(top + separator)));
	})?.[1];
}

/**
 * Refuse a copy that would do harm or nothing, before any folder is opened.
 *
 * @param client The connected client.
 * @param config The account's config, for its Trash folder.
 * @param source The folder that the emails are in.
 * @param target The folder to copy them to.
 * @return A promise that resolves when the copy may be made. Rejects with InputError when both are one folder, when the target is, or
 *   is inside, Trash or Spam, when the account has no such folder, and on Gmail when the target is one of its own folders (GMAIL_OWN) or the source is Trash or Spam; and as LIST
 *   rejects. Whether a folder that others share is there is left to the server.
 */
async function checkCopy(
	client: ImapFlow,
	config: Pick<AccountConfig, "folders">,
	source: string,
	target: string,
): Promise<void> {
	if (await sameFolder(client, source, target)) {
		throw new InputError("folder and target_folder are the same folder on this server. Nothing was copied");
	}
	const listed = await client.list();
	const path = await resolveFolder(client, target);
	const use = await refusedUse(client, config, listed, path);
	if (use) {
		const instead = use === "Trash" ? "delete_email moves an email there" : "move_email moves an email there";
		throw new InputError(`"${target}" is ${use}, or inside it: ${instead}. Nothing was copied`);
	}
	const usable = listed.filter((box) => !hasFlag(box.flags, "\\Noselect") && !hasFlag(box.flags, "\\NonExistent"));
	const paths = usable.map((box) => box.path);
	if (!ownerOf(client, path) && (await listedFolder(client, paths, target)) === undefined) {
		throw new InputError(
			`There is no folder "${target}" (list_folders has them all, create_folder makes one). Nothing was copied`,
		);
	}
	if (!hasCap(client, "X-GM-EXT-1")) return;
	if (GMAIL_OWN.test(path)) {
		throw new InputError(
			`"${target}" is one of Gmail's own folders: a copy goes only to INBOX or a label of your own. Nothing was copied`,
		);
	}
	const from = await refusedUse(client, config, listed, await resolveFolder(client, source));
	if (from) {
		throw new InputError(
			`On Gmail a copy out of ${from} takes the email out of it: use move_email if that is meant. Nothing was copied`,
		);
	}
}

/**
 * Copy one message.
 *
 * @param client The connected client, with the source folder open.
 * @param uid The message's UID, already through parseUid: the COPY names it alone.
 * @param target The folder to copy it to.
 * @return A promise of how it ended. It never rejects: a refusal or a lost connection is a `reason`.
 */
async function tryCopy(client: ImapFlow, uid: number, target: string): Promise<CopyOutcome> {
	if (!client.usable)
		return { reason: `The connection was lost before UID ${uid} was copied. Nothing was copied`, isLast: true };
	let failure = "";
	try {
		const res = await client.messageCopy(String(uid), target, { uid: true });
		if (res) return { newUid: res.uidMap?.get(uid) ?? null };
	} catch (err) {
		failure = `: ${getErrorMessage(err)}`;
	}
	// Before the look at the connection: it may have been lost while imapflow waited, after the server's answer.
	const wait = askedToWait(client, "COPY", `UID ${uid} was not copied`);
	if (wait) return { reason: wait.message, isLast: true };
	if (!client.usable || failure) {
		const why = client.usable
			? `Copying UID ${uid} failed${failure}`
			: `The connection was lost while copying UID ${uid}`;
		return {
			reason: `${why}. The copy may be in "${target}": look there, and do not copy it again before that`,
			isLast: true,
		};
	}
	return {
		reason: `The server refused to copy UID ${uid} to "${target}"${serverSaid(client, "COPY")}; nothing was copied`,
		isLast: false,
	};
}

/** What a copy is on this connection's server. */
const copyForm = (client: ImapFlow): CopyForm => (hasCap(client, "X-GM-EXT-1") ? "gmail_label" : "separate_email");

/**
 * copy_email with one uid.
 *
 * @param client The connected client.
 * @param config The account's config, for its Trash folder.
 * @param uid The message's UID, already through parseUid.
 * @param source The folder it is in, opened here.
 * @param target The folder to copy it to.
 * @return A promise of the result. Rejects as checkCopy, openFolder and assertExists reject, before anything is copied, and with an
 *   ImapError when the server refuses the copy or asks to wait (nothing was copied) or the connection is lost (the copy may be
 *   there, unless it was lost before).
 */
export async function copyOne(
	client: ImapFlow,
	config: Pick<AccountConfig, "folders">,
	uid: number,
	source: string,
	target: string,
): Promise<CopyOneResult> {
	await checkCopy(client, config, source, target);
	await openFolder(client, source);
	await assertExists(client, uid, source);
	const outcome = await tryCopy(client, uid, target);
	if ("reason" in outcome) throw new ImapError(outcome.reason);
	return { copied: true, uid, from: source, to: target, new_uid: outcome.newUid, copied_as: copyForm(client) };
}

/**
 * copy_email with uids: one check that they are there, then a COPY for each, so that each has its own outcome.
 *
 * @param client The connected client.
 * @param config The account's config, for its Trash folder.
 * @param uids The UIDs, each already through parseUid; parseUidTarget takes at most MAX_BULK, so the loop is bounded.
 * @param source The folder they are in, opened here.
 * @param target The folder to copy them to.
 * @return A promise of the result. A refused copy is in `failed` and the rest go on; after a lost connection, or when the server asks to
 *   wait, the rest are `not_attempted`. Rejects as checkCopy, openFolder and partitionExisting reject, before anything is copied.
 */
export async function copyMany(
	client: ImapFlow,
	config: Pick<AccountConfig, "folders">,
	uids: number[],
	source: string,
	target: string,
): Promise<CopyManyResult> {
	await checkCopy(client, config, source, target);
	await openFolder(client, source);
	const { present, notFound } = await partitionExisting(client, uids, source);
	const copied: number[] = [];
	const failed: Record<number, string> = {};
	const newUids: Record<number, number> = {};
	let notAttempted: number[] = [];
	for (const [i, uid] of present.entries()) {
		// Never sent, so it isn't one that may be there.
		if (!client.usable) {
			notAttempted = present.slice(i);
			break;
		}
		const outcome = await tryCopy(client, uid, target);
		if ("newUid" in outcome) {
			copied.push(uid);
			if (outcome.newUid) newUids[uid] = outcome.newUid;
			continue;
		}
		failed[uid] = outcome.reason;
		if (!outcome.isLast) continue;
		notAttempted = present.slice(i + 1);
		break;
	}
	return {
		copied,
		not_found: notFound,
		...(Object.keys(failed).length ? { failed } : {}),
		...(notAttempted.length ? { not_attempted: notAttempted } : {}),
		from: source,
		to: target,
		new_uids: Object.keys(newUids).length ? newUids : null,
		copied_as: copyForm(client),
	};
}
