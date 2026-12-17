/**
 * IMAP Email MCP Server: SIGNATURE_FILE, read from one handle: at startup to check it, and for every message composed.
 *
 * @license MIT
 */

import { closeSync, constants as fsConstants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, sep as pathSep } from "node:path";

import type { AccountConfig } from "../types/index.ts";

/**
 * What readSignature reads of an account's config (AccountConfig, made by config.js): SIGNATURE_FILE as written, the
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

/** SIGNATURE_FILE is opened read-only and never waits on a FIFO (where the platform has O_NONBLOCK). */
const READ_SIGNATURE = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK || 0);

/**
 * The `code` of a value thrown while the file is opened, checked and read: Node's file system errors carry one
 * (ENOENT, EACCES, ENOTDIR), this module's own errors none. Nothing else is thrown there.
 *
 * @param err The thrown value.
 * @return Its `code` (own or inherited), or undefined when it has none or isn't an object.
 */
const errorCode = (err: unknown): unknown =>
	typeof err === "object" && err !== null && "code" in err ? err.code : undefined;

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
 *   and the trailing line breaks are dropped. Throws Error naming SIGNATURE_FILE (and the path, with showPath) when
 *   the path isn't absolute, the file does not exist, can't be read (the system error's code in brackets: ENOTDIR,
 *   EACCES), isn't a file (a directory or FIFO that opened), is over 10 KB, is inside ATTACHMENT_DIR or another
 *   account's attachment folder (their real paths compared), or isn't UTF-8 text. Throws TypeError when `config` is
 *   null or undefined or `options` is null, and Node's TypeError when `signatureFile` is truthy but isn't a string
 *   (a falsy one, such as 0 or false, is taken as unset: null).
 */
export function readSignature(config: SignatureConfig, { showPath = false }: ReadSignatureOptions = {}): string | null {
	const file = config.signatureFile;
	if (!file) return null;
	const name = showPath ? `SIGNATURE_FILE "${file}"` : "SIGNATURE_FILE";
	if (!isAbsolute(file)) throw new Error(`${name} must be an absolute path`);
	const tooBig = (bytes: number): Error =>
		new Error(`${name} is ${bytes} bytes; the most is ${MAX_SIGNATURE_BYTES} (10 KB)`);
	let data: Buffer;
	let fd: number | undefined;
	try {
		fd = openSync(file, READ_SIGNATURE);
		const st = fstatSync(fd);
		if (!st.isFile()) throw new Error(`${name} is not a file`);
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
			throw new Error(`${name} is over ${MAX_SIGNATURE_BYTES} bytes; the most is ${MAX_SIGNATURE_BYTES} (10 KB)`);
		data = buf.subarray(0, length);
		if (config.attachmentDir && signatureInAttachmentDir(file, config.attachmentDir)) {
			throw new Error(`${name} is inside ATTACHMENT_DIR; keep the signature outside the attachment folder`);
		}
		// With several accounts, no other account's ATTACHMENT_DIR either (B21): the server-wide list of every one's.
		if ((config.otherAttachmentDirs || []).some((dir) => signatureInAttachmentDir(file, dir))) {
			throw new Error(
				`${name} is inside another account's attachment folder; keep the signature outside every attachment folder`,
			);
		}
	} catch (err) {
		const code = errorCode(err);
		if (code === "ENOENT") throw new Error(`${name} does not exist`);
		if (code) throw new Error(`${name} can't be read (${code})`);
		throw err;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true }).decode(data);
	} catch {
		throw new Error(`${name} is not UTF-8 text`);
	}
	text = text
		.replace(/^\uFEFF/, "")
		.replace(/\r\n?/g, "\n")
		.replace(/\n+$/, "");
	return text || null;
}

/**
 * Whether the signature file's real path is ATTACHMENT_DIR's real path or inside it (any depth: outbox/, received/
 * or another folder there). An ATTACHMENT_DIR that can't be resolved (missing: validateConfig reports it) holds
 * nothing. Both paths are resolved through every symlink, so a link outside the folder to a file in it is inside, and
 * a link in it to a file outside is not.
 *
 * @param file SIGNATURE_FILE's path (absolute: readSignature has checked it).
 * @param dir An ATTACHMENT_DIR: the account's own or another account's.
 * @return True when the file's real path is the folder's or below it (compared without case on Windows); false when
 *   it is elsewhere or the folder can't be resolved. Throws the file system's error (ENOENT, say) when the file's own
 *   real path can't be resolved, which readSignature reports as it reports a failed read.
 */
function signatureInAttachmentDir(file: string, dir: string): boolean {
	let root: string;
	try {
		root = realpathSync.native(dir);
	} catch {
		return false;
	}
	// Windows paths are case-insensitive; realpath gives each its real case, but they are compared without case there.
	const fold = (p: string): string => (process.platform === "win32" ? p.toLowerCase() : p);
	const r = fold(root);
	const p = fold(realpathSync.native(file));
	return p === r || p.startsWith(r.endsWith(pathSep) ? r : r + pathSep);
}
