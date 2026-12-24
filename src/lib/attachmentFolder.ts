/**
 * IMAP Email MCP Server (Enterprise Fork): one account's attachment folder (ATTACHMENT_DIR, D3) on disk: outbox/ (the
 * files a message attaches, B10) and received/ (download_attachment's saves). It is checked and made at startup, and
 * checked again before every use.
 *
 * @license MIT
 */

import type { Stats } from "node:fs";
import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

import { ConfigError, getErrorField, InputError } from "./errors.ts";
import type { AccountConfig } from "../types/index.ts";

/** One of ATTACHMENT_DIR's two folders, from ATTACHMENT_SUBFOLDERS: `outbox` or `received`. */
export type AttachmentSubfolder = (typeof ATTACHMENT_SUBFOLDERS)[number];

/**
 * ATTACHMENT_DIR's folders as prepareAttachmentDir found them (at startup): `rootPath`, `outboxPath` and
 * `receivedPath` as configured (ATTACHMENT_DIR, and it joined with each subfolder's name), and `root`, `outbox` and
 * `received` their real paths, which checkFolder compares against before every use.
 */
export type AttachmentFolders = { rootPath: string; root: string } & Record<
	AttachmentSubfolder | `${AttachmentSubfolder}Path`,
	string
>;

/** What attachmentFolders reads of an account's config: ATTACHMENT_DIR. Its folders are kept per config object. */
export type FolderConfig = Pick<AccountConfig, "attachmentDir">;

/** checkAttachmentDir's options: `subfolders` (default false) checks an outbox/ or received/ already there too. */
type CheckAttachmentDirOptions = { subfolders?: boolean };

// Attachments go through one folder the operator chose: outbox/ (files the owner put there, which B10 may attach)
// and received/ (where download_attachment saves). No tool takes a path or a file name: a saved file's name is
// made from the attachment's filename, which is the sender's text, by safeFileName.

/** ATTACHMENT_DIR's two folders, made at startup when missing: outbox/ (files to attach) and received/ (saves). */
export const ATTACHMENT_SUBFOLDERS = ["outbox", "received"] as const;

/** The error every attachment tool and argument gives when the account has no ATTACHMENT_DIR. */
export const ATTACHMENTS_DISABLED =
	"Attachments are disabled on this server (set ATTACHMENT_DIR to the folder for them).";

/** The folders each config resolved, so the real paths are found once (at startup, by prepareAttachments). */
const preparedFolders = new WeakMap<FolderConfig, AttachmentFolders>();

/**
 * `path` is a real folder: not a link or junction (lstat), not a file.
 *
 * @param path The folder's path.
 * @param label How an error names it ("ATTACHMENT_DIR", `ATTACHMENT_DIR "<dir>": outbox`, "received", ...).
 * Throws ConfigError starting with `label` when nothing is there ("does not exist"), it can't be read (the system
 * error's code, else its message, in brackets), it is a symbolic link or junction, or it is not a folder.
 */
export function requireRealFolder(path: string, label: string): void {
	let st: Stats;
	try {
		st = lstatSync(path);
	} catch (err) {
		if (getErrorField(err, "code") === "ENOENT") throw new ConfigError(`${label} does not exist`, { cause: err });
		throw new ConfigError(`${label} can't be read (${getErrorField(err, "code") || getErrorField(err, "message")})`, {
			cause: err,
		});
	}
	if (st.isSymbolicLink()) throw new ConfigError(`${label} is a symbolic link or junction; it must be a real folder`);
	if (!st.isDirectory()) throw new ConfigError(`${label} is not a folder`);
}

/**
 * ATTACHMENT_DIR is an absolute path to a real folder (nothing is created); returns its label for messages. With
 * `subfolders`, an outbox/ or received/ already there is checked as prepareAttachmentDir checks it (B12, CO12), so
 * startup reports it before the passwords are read.
 *
 * @param dir ATTACHMENT_DIR as configured (config.ts: validateConfig, at startup).
 * @param options `subfolders`: also check an outbox/ or received/ already there; false by default.
 * @return Its label for messages: `ATTACHMENT_DIR "<dir>"`. Throws ConfigError starting with that label when the path
 *   isn't absolute or isn't a real folder (requireRealFolder), and, with `subfolders`, when a subfolder there isn't a
 *   real folder whose real path is directly inside ATTACHMENT_DIR's (checkSubfolder); a file system error from finding
 *   a real path is thrown as it is. Throws TypeError when `options` is null.
 */
export function checkAttachmentDir(dir: string, { subfolders = false }: CheckAttachmentDirOptions = {}): string {
	const label = `ATTACHMENT_DIR "${dir}"`;
	if (!isAbsolute(dir)) throw new ConfigError(`${label} must be an absolute path`);
	requireRealFolder(dir, label);
	if (subfolders) {
		const root = realpathSync.native(dir);
		for (const sub of ATTACHMENT_SUBFOLDERS) if (!missing(join(dir, sub))) checkSubfolder(dir, root, sub, label);
	}
	return label;
}

/**
 * Nothing is at `path`, not even a dangling link (any other lstat failure is left to requireRealFolder to report).
 *
 * @param path The path to look at.
 * @return True only when lstat fails with ENOENT; false when anything is there or lstat fails otherwise.
 */
function missing(path: string): boolean {
	try {
		lstatSync(path);
		return false;
	} catch (err) {
		return getErrorField(err, "code") === "ENOENT";
	}
}

/**
 * `sub` of `dir` is a real folder whose real path is directly inside `root` (ATTACHMENT_DIR's); returns that path.
 *
 * @param dir ATTACHMENT_DIR as configured.
 * @param root ATTACHMENT_DIR's real path.
 * @param sub The subfolder: outbox or received.
 * @param label ATTACHMENT_DIR's label for messages (checkAttachmentDir's).
 * @return The subfolder's real path. Throws ConfigError starting with `<label>: <sub>` when it isn't a real folder
 *   (requireRealFolder) or doesn't resolve to a folder directly inside ATTACHMENT_DIR; a file system error from
 *   finding its real path is thrown as it is.
 */
function checkSubfolder(dir: string, root: string, sub: AttachmentSubfolder, label: string): string {
	const path = join(dir, sub);
	const subLabel = `${label}: ${sub}`;
	requireRealFolder(path, subLabel);
	const real = realpathSync.native(path);
	if (dirname(real) !== root) throw new ConfigError(`${subLabel} does not resolve to a folder inside ATTACHMENT_DIR`);
	return real;
}

/**
 * ATTACHMENT_DIR checked and its outbox/ and received/ created if missing: each must be a real folder (lstat: not a
 * link or junction), and the subfolders' real paths must be directly inside ATTACHMENT_DIR's. ATTACHMENT_DIR itself is
 * never created, so a typo doesn't make a new tree. Returns the paths as configured and as resolved.
 *
 * @param dir ATTACHMENT_DIR as configured.
 * @return Its folders, as configured and as resolved. Throws ConfigError as checkAttachmentDir and checkSubfolder do,
 *   and `<label>: <sub> can't be created (<code or message>)` when a subfolder can't be made (any failure but EEXIST).
 */
function prepareAttachmentDir(dir: string): AttachmentFolders {
	const label = checkAttachmentDir(dir);
	// Each subfolder's two fields are set by the loop below before the object is returned (or the loop throws).
	const folders = { rootPath: dir, root: realpathSync.native(dir) } as AttachmentFolders;
	for (const sub of ATTACHMENT_SUBFOLDERS) {
		const path = join(dir, sub);
		try {
			// Owner-only where the platform has modes (2.1.1, FS8).
			mkdirSync(path, { mode: 0o700 });
		} catch (err) {
			if (getErrorField(err, "code") !== "EEXIST")
				throw new ConfigError(
					`${label}: ${sub} can't be created (${getErrorField(err, "code") || getErrorField(err, "message")})`,
					{ cause: err },
				);
		}
		const pathKey: `${AttachmentSubfolder}Path` = `${sub}Path`;
		folders[pathKey] = path;
		folders[sub] = checkSubfolder(dir, folders.root, sub, label);
	}
	return folders;
}

/**
 * The attachment folders for this config, resolved on first use (prepareAttachments, at startup); an error when unset.
 *
 * @param config The account's config: its ATTACHMENT_DIR. The folders are kept per config object, so they are found
 *   once.
 * @return The folders, as configured and as resolved at the first call. Throws InputError (ATTACHMENTS_DISABLED)
 *   when ATTACHMENT_DIR is unset, and prepareAttachmentDir's errors at the first call.
 */
export function attachmentFolders(config: FolderConfig): AttachmentFolders {
	if (!config.attachmentDir) throw new InputError(ATTACHMENTS_DISABLED);
	let folders = preparedFolders.get(config);
	if (!folders) {
		folders = prepareAttachmentDir(config.attachmentDir);
		preparedFolders.set(config, folders);
	}
	return folders;
}
