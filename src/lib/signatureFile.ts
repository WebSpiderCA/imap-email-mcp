/**
 * IMAP Email MCP Server (Enterprise Fork): SIGNATURE_FILE, read from one handle: at startup to check it, and for every
 * message composed.
 *
 * @license MIT
 */

import type { BigIntStats, Dir } from "node:fs";
import {
	closeSync,
	constants as fsConstants,
	fstatSync,
	lstatSync,
	opendirSync,
	openSync,
	readSync,
	realpathSync,
} from "node:fs";
import { join, sep as pathSep } from "node:path";

import type { AccountConfig } from "../types/index.ts";
import { ConfigError, getErrorField } from "./errors.ts";
import { pathProblem } from "./fileNames.ts";

/**
 * What readSignature reads of an account's config (AccountConfig, made by config.ts): SIGNATURE_FILE as written, the
 * account's ATTACHMENT_DIR and, with several accounts, every other account's ATTACHMENT_DIR.
 */
type SignatureConfig = Pick<AccountConfig, "signatureFile" | "attachmentDir" | "otherAttachmentDirs">;

/**
 * readSignature's options: `showPath` (default false) names the path in an error, for the operator at startup
 * (validateConfig); a tool result's error names only SIGNATURE_FILE.
 */
type ReadSignatureOptions = { showPath?: boolean | undefined };

/** The largest SIGNATURE_FILE: 10 KB (10,240 bytes). */
const MAX_SIGNATURE_BYTES = 10 * 1024;

/** The most entries of one attachment folder searched for a hard link to SIGNATURE_FILE: five times received/'s cap. */
const MAX_LINK_ENTRIES = 50000;

/** SIGNATURE_FILE is opened read-only and never waits on a FIFO (where the platform has O_NONBLOCK). */
const READ_SIGNATURE = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK || 0);

/**
 * The signature from SIGNATURE_FILE, read now (every compose reads it, so edits apply without a restart): UTF-8,
 * a leading BOM dropped, line breaks as \n, trailing line breaks trimmed. Null when SIGNATURE_FILE is unset or the
 * file is empty. A file that is missing, unreadable, not UTF-8 or over 10 KB is an error naming SIGNATURE_FILE.
 * The path is the operator's; no tool argument or email content ever chooses it. It must be absolute (CR7) and not
 * inside ATTACHMENT_DIR (FS10: a downloaded attachment must never become the signature). The file is opened once and
 * checked and read from that handle (FS5): a file swapped in after the check is never read, at most 10 KB + 1 byte
 * is read, and a FIFO never blocks. showPath: the error names the path (startup, for the operator); a tool result's
 * error names only SIGNATURE_FILE (FS6).
 *
 * @param config The account's config: SIGNATURE_FILE (`signatureFile`), its ATTACHMENT_DIR (`attachmentDir`) and,
 *   with several accounts, the other accounts' (`otherAttachmentDirs`), none of which may hold the file (B21).
 * @param options `showPath`: name the path in an error (validateConfig, at startup); false by default
 *   (composeSignature, for a tool result).
 * @return The signature text, or null when SIGNATURE_FILE is unset (null or "") or the file holds nothing once the BOM
 *   and the trailing line breaks are dropped. Throws ConfigError naming SIGNATURE_FILE (and the path, with showPath)
 *   when the path isn't absolute, the file does not exist, can't be read (the system error's code in brackets: ENOTDIR,
 *   EACCES), isn't a file (a directory or FIFO that opened), is over 10 KB, is inside ATTACHMENT_DIR or another
 *   account's attachment folder (signatureInAttachmentDir), or isn't UTF-8 text; and, with an attachment folder set,
 *   when the path no longer leads to the file that was read. Throws TypeError when `config` is null or undefined or
 *   `options` is null, and Node's TypeError when `signatureFile` is truthy but isn't a string (a falsy one, such as 0
 *   or false, is taken as unset: null).
 */
export function readSignature(config: SignatureConfig, { showPath = false }: ReadSignatureOptions = {}): string | null {
	const file = config.signatureFile;
	if (!file) return null;
	const name = showPath ? `SIGNATURE_FILE "${file}"` : "SIGNATURE_FILE";
	const badPath = pathProblem(file);
	if (badPath) throw new ConfigError(`${name} ${badPath}`);
	/** The error for a file over MAX_SIGNATURE_BYTES. */
	const tooBig = (bytes: number): ConfigError =>
		new ConfigError(`${name} is ${bytes} bytes; the most is ${MAX_SIGNATURE_BYTES} (10 KB)`);
	let data: Buffer;
	let fd: number | undefined;
	try {
		fd = openSync(file, READ_SIGNATURE);
		const st = fstatSync(fd);
		if (!st.isFile()) throw new ConfigError(`${name} is not a file`);
		if (st.size > MAX_SIGNATURE_BYTES) throw tooBig(st.size);
		const buf = Buffer.alloc(MAX_SIGNATURE_BYTES + 1);
		let length = 0;
		// Bounded: each pass reads at least one byte into the 10 KB + 1 byte buffer, or ends the loop.
		while (length < buf.length) {
			const n = readSync(fd, buf, length, buf.length - length, length);
			if (n === 0) break;
			length += n;
		}
		// It may have grown between the fstat and the read: one byte more than the cap is enough to know.
		if (length > MAX_SIGNATURE_BYTES)
			throw new ConfigError(`${name} is over ${MAX_SIGNATURE_BYTES} bytes; the most is ${MAX_SIGNATURE_BYTES} (10 KB)`);
		data = buf.subarray(0, length);
		const { attachmentDir } = config;
		const otherDirs = config.otherAttachmentDirs || [];
		if (attachmentDir || otherDirs.length) {
			// The file judged is the one that was read: a path re-pointed since then is refused, not judged by where it leads now.
			const opened = fstatSync(fd, { bigint: true });
			const real = realPathOf(file, opened);
			if (real === null) throw new ConfigError(`${name} was replaced while it was read; try again`);
			if (attachmentDir && signatureInAttachmentDir(real, opened, attachmentDir, name)) {
				throw new ConfigError(`${name} is inside ATTACHMENT_DIR; keep the signature outside the attachment folder`);
			}
			// With several accounts, no other account's ATTACHMENT_DIR either (B21): the server-wide list of every one's.
			if (otherDirs.some((dir) => signatureInAttachmentDir(real, opened, dir, name))) {
				throw new ConfigError(
					`${name} is inside another account's attachment folder; keep the signature outside every attachment folder`,
				);
			}
		}
	} catch (err) {
		const code = getErrorField(err, "code");
		if (code === "ENOENT") throw new ConfigError(`${name} does not exist`, { cause: err });
		if (code) throw new ConfigError(`${name} can't be read (${code})`, { cause: err });
		throw err;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true }).decode(data);
	} catch {
		throw new ConfigError(`${name} is not UTF-8 text`);
	}
	text = text
		.replace(/^\uFEFF/, "")
		.replace(/\r\n?/g, "\n")
		.replace(/\n+$/, "");
	return text || null;
}

/**
 * Whether two bigint stats are of one file.
 *
 * @param a One file's stats.
 * @param b The other's.
 * @return True for the same device and file id, and so for any two files of a file system without file ids (0:
 *   FAT/exFAT, some shares); false otherwise.
 */
const isSameFile = (a: BigIntStats, b: BigIntStats): boolean => a.dev === b.dev && a.ino === b.ino;

/**
 * SIGNATURE_FILE's real path, when it still leads to the file that was read. On a file system without file ids that
 * can't be told (isSameFile), so there the path is judged by where it leads now.
 *
 * @param file SIGNATURE_FILE's path (absolute: readSignature has checked it).
 * @param opened The stats of the file that was read, from its handle.
 * @return The real path; null when it leads to another file or to none. Throws the file system's error when the path
 *   can't be followed for another reason (EACCES, say).
 */
function realPathOf(file: string, opened: BigIntStats): string | null {
	try {
		const real = realpathSync.native(file);
		return isSameFile(lstatSync(real, { bigint: true }), opened) ? real : null;
	} catch (err) {
		if (getErrorField(err, "code") === "ENOENT") return null;
		throw err;
	}
}

/**
 * Whether the signature file is in ATTACHMENT_DIR (any depth: outbox/, received/ or another folder there): its real
 * path is there, or it has other hard links and one of them is there. An ATTACHMENT_DIR that can't be resolved
 * (missing: validateConfig reports it) holds nothing. Both paths are resolved through every symlink, so a link outside
 * the folder to a file in it is inside, and a link in it to a file outside is not.
 *
 * @param real SIGNATURE_FILE's real path.
 * @param opened The stats of the file that was read, from its handle.
 * @param dir An ATTACHMENT_DIR: the account's own or another account's.
 * @param name SIGNATURE_FILE as an error names it: with its path only at startup.
 * @return True when the file's real path is the folder's or below it (compared without case on Windows), or
 *   hasLinkTo finds the file there; false when it is elsewhere or the folder can't be resolved. Throws as hasLinkTo.
 */
function signatureInAttachmentDir(real: string, opened: BigIntStats, dir: string, name: string): boolean {
	let root: string;
	try {
		root = realpathSync.native(dir);
	} catch {
		return false;
	}
	/** A path as compared: without case on Windows, whose paths ignore it (realpath gives each its real case). */
	const fold = (p: string): string => (process.platform === "win32" ? p.toLowerCase() : p);
	const r = fold(root);
	const p = fold(real);
	if (p === r || p.startsWith(r.endsWith(pathSep) ? r : r + pathSep)) return true;
	return opened.nlink > 1n && hasLinkTo(root, opened, name);
}

/**
 * Whether a folder holds a hard link to a file, at any depth; symlinks and junctions are not followed.
 *
 * @param root The folder's real path.
 * @param target The file's stats.
 * @param name SIGNATURE_FILE as an error names it (signatureInAttachmentDir's).
 * @return True when an entry is the same file; false when none is. Throws ConfigError when a folder or an entry can't
 *   be read (with the system error's code), past MAX_LINK_ENTRIES entries, and when the target's file system gives no
 *   file ids to compare: a file that can't be ruled out is never the signature.
 */
function hasLinkTo(root: string, target: BigIntStats, name: string): boolean {
	if (target.ino === 0n)
		throw new ConfigError(
			`${name} has another hard link, and its drive gives no file ids to rule it out in an attachment folder: use a copy`,
		);
	const folders = [root];
	let entries = 0;
	for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
		let dir: Dir | undefined;
		try {
			dir = opendirSync(folder);
			for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
				if (++entries > MAX_LINK_ENTRIES)
					throw new ConfigError(
						`${name} has another hard link, and an attachment folder holds too many files to rule it out there: use a copy`,
					);
				const path = join(folder, entry.name);
				if (entry.isDirectory()) folders.push(path);
				// undefined: the entry was removed meanwhile.
				else if (entry.isFile()) {
					const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
					if (st && isSameFile(st, target)) return true;
				}
			}
		} catch (err) {
			// Its own text: readSignature would give the code as SIGNATURE_FILE's ("does not exist").
			const code = getErrorField(err, "code");
			if (code)
				throw new ConfigError(
					`${name} has another hard link, and an attachment folder can't be searched for it (${code}): use a copy`,
					{ cause: err },
				);
			throw err;
		} finally {
			dir?.closeSync();
		}
	}
	return false;
}
