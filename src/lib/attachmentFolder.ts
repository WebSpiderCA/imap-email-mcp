/**
 * IMAP Email MCP Server (Enterprise Fork): one account's attachment folder (ATTACHMENT_DIR, D3) on disk: outbox/ (the
 * files a message attaches, B10) and received/ (download_attachment's saves, with their Mark-of-the-Web). It is checked
 * and made at startup, and every use after that goes through its AttachmentFolder, which checks it again first.
 *
 * @license MIT
 */

import type { BigIntStats, Stats } from "node:fs";
import {
	closeSync,
	constants as fsConstants,
	fstatSync,
	lstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	readSync,
	realpathSync,
	statSync,
	unlinkSync,
	writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { execFile as nodeExecFile } from "node:child_process";

import { childEnvironment } from "./credentials.ts";
import { ConfigError, EmailMcpError, FolderChanged, getErrorField, InputError } from "./errors.ts";
import { outboxNameProblem, pathProblem, showName, splitExtension } from "./fileNames.ts";
import type { AccountConfig, FileId } from "../types/index.ts";

/** One of ATTACHMENT_DIR's two folders, from ATTACHMENT_SUBFOLDERS: `outbox` or `received`. */
export type AttachmentSubfolder = (typeof ATTACHMENT_SUBFOLDERS)[number];

/**
 * ATTACHMENT_DIR's folders as prepareAttachmentDir found them (at startup): `rootPath`, `outboxPath` and
 * `receivedPath` as configured (ATTACHMENT_DIR, and it joined with each subfolder's name), and `root`, `outbox` and
 * `received` their real paths, which AttachmentFolder.check compares against before every use.
 */
type FolderPaths = { rootPath: string; root: string } & Record<
	AttachmentSubfolder | `${AttachmentSubfolder}Path`,
	string
>;

/** What attachmentFolders reads of an account's config: ATTACHMENT_DIR. Its folders are kept per config object. */
export type FolderConfig = Pick<AccountConfig, "attachmentDir">;

/** checkAttachmentDir's options: `subfolders` (default false) checks an outbox/ or received/ already there too. */
type CheckAttachmentDirOptions = { subfolders?: boolean };

/** folderChanged's options: `root` (default false) when the reason is ATTACHMENT_DIR itself, not the subfolder. */
type FolderChangedOptions = { root?: boolean };

/** markFromInternet's options (AccountConfig's `markOptions`, set only by tests): the platform and the execFile. */
type MarkOptions = NonNullable<AccountConfig["markOptions"]>;

/** One file as list_attachments lists it: its name, its size in bytes and when it was modified (ISO 8601). */
type ListedFile = { name: string; size: number; modified: string };

/** AttachmentFolder.listFiles' result: how many files there are, how many outbox/ names were left out, and the files listed. */
type FolderListing = { total: number; skipped: number; files: ListedFile[] };

/** What received/ holds: its regular files' count and bytes. */
export type ReceivedUsage = { files: number; bytes: number };

/** What readOutboxFile reads of an account's config: the outbox test hook and the accounts file's path and id. */
export type OutboxFileConfig = Pick<AccountConfig, "outboxHook" | "accountsFile" | "accountsFileId">;

/** One file read from outbox/: the name asked for, the file's real name, its bytes and their count. */
export type OutboxFile = { name: string; filename: string; content: Buffer; size: number };

// Attachments go through one folder the operator chose: outbox/ (files the owner put there, which B10 may attach)
// and received/ (where download_attachment saves). No tool takes a path or a file name: a saved file's name is
// made from the attachment's filename, which is the sender's text, by safeFileName.

/** ATTACHMENT_DIR's two folders, made at startup when missing: outbox/ (files to attach) and received/ (saves). */
export const ATTACHMENT_SUBFOLDERS = ["outbox", "received"] as const;

/** The most files list_attachments lists per folder. */
export const MAX_LISTED_FILES = 500;

/** The most names download_attachment tries for one file: the name, then " (2)" to " (1000)". */
export const MAX_NAME_TRIES = 1000;

/** Create only: fail if the name exists (a file, folder or link), never follow a link at the name. */
const CREATE_NEW = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW || 0);

/** Read only; never through a link at the name (where the platform has O_NOFOLLOW), never waiting on a FIFO swapped in. */
const READ_OUTBOX = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0) | (fsConstants.O_NONBLOCK || 0);

/** Bytes per read while a file is read from outbox/. */
const READ_CHUNK = 1024 * 1024;

/** The error that listing, saving and attaching files give when the account has no ATTACHMENT_DIR. */
export const ATTACHMENTS_DISABLED =
	"Attachments are disabled on this server (set ATTACHMENT_DIR to the folder for them).";

/** The Windows Mark-of-the-Web: Internet zone (3), so SmartScreen, Protected View and the macro block apply. */
const ZONE_IDENTIFIER = "[ZoneTransfer]\r\nZoneId=3\r\n";

/**
 * `path` is a real folder: not a link or junction (lstat), not a file.
 * Throws ConfigError starting with `label` when nothing is there ("does not exist"), it can't be read (the system
 * error's code, else its message, in brackets), it is a symbolic link or junction, or it is not a folder.
 *
 * @param path The folder to look at.
 * @param label How an error names it ("ATTACHMENT_DIR", `ATTACHMENT_DIR "<dir>": outbox`, "received", ...).
 */
function requireRealFolder(path: string, label: string): void {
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
	const badPath = pathProblem(dir);
	if (badPath) throw new ConfigError(`${label} ${badPath}`);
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
 * The error for a changed folder. `root`: the reason is ATTACHMENT_DIR itself, so the advice names it, not `sub`/.
 *
 * @param sub The subfolder the call was using: outbox or received.
 * @param reason Why it is no longer the folder found at startup.
 * @param options `root`: the reason is ATTACHMENT_DIR itself; false by default.
 * @return The message, with the advice to put the real folder back or fix ATTACHMENT_DIR and restart.
 */
const folderChanged = (
	sub: AttachmentSubfolder,
	reason: string,
	{ root = false }: FolderChangedOptions = {},
): string =>
	root
		? `ATTACHMENT_DIR is no longer the folder the server started with (${reason}), so nothing more was done with its ` +
			`${sub}/. Put the real folder back at ATTACHMENT_DIR's path (the server takes it again there), or fix ` +
			"ATTACHMENT_DIR and restart the server."
		: `The attachment folder's ${sub}/ is no longer the folder the server started with (${reason}), so nothing more was ` +
			`done with it. Put the real folder back at ATTACHMENT_DIR's ${sub}/ (the server takes it again at the same path), ` +
			"or fix ATTACHMENT_DIR and restart the server.";

/**
 * Marks a file download_attachment saved as come from the internet (2.1.1, FS1): on Windows the Zone.Identifier
 * stream (ZoneId=3), on macOS the com.apple.quarantine attribute, set by the fixed /usr/bin/xattr through execFile (no
 * shell, and none of the environment's password variables: childEnvironment; Node can't set an extended attribute
 * itself). Elsewhere there is no such mark. Resolves true when marked,
 * false when the platform has none, or the reason it failed (a FAT/exFAT drive has no streams, say; a stream made but
 * not written is removed again); a failed mark never throws (what rejects is in the return). `platform`
 * and `execFile` are injectable for tests.
 *
 * @param path The saved file's path (in received/; never chosen by email content).
 * @param options `platform` (default process.platform) and `execFile` (default Node's), for tests.
 * @return A promise of true when marked, false when the platform has no such mark, or the reason it failed (with the
 *   error's code, or the exit code). It rejects with a TypeError when `options` is null and, on Windows, with the
 *   system's error when the stream can't be closed; an execFile that throws or calls back with an error gives the reason.
 */
export async function markFromInternet(
	path: string,
	{ platform = process.platform, execFile = nodeExecFile }: MarkOptions = {},
): Promise<boolean | string> {
	if (platform === "win32") {
		const stream = `${path}:Zone.Identifier`;
		let fd: number | undefined;
		let failed: string | undefined;
		try {
			fd = openSync(stream, "w", 0o600);
			writeAll(fd, [Buffer.from(ZONE_IDENTIFIER, "latin1")]);
		} catch (err) {
			failed = `the Zone.Identifier mark could not be written (${getErrorField(err, "code") || "error"})`;
		} finally {
			if (fd !== undefined) closeSync(fd);
		}
		if (failed === undefined) return true;
		try {
			// Only the stream: the file it is on stays.
			if (fd !== undefined) unlinkSync(stream);
		} catch {
			// The stream stays, empty or part-written; the result says the mark failed either way.
		}
		return failed;
	}
	if (platform === "darwin") {
		// flags 0081 (downloaded; the user hasn't opened it yet), the time in hex seconds, the agent's name.
		const value = `0081;${Math.floor(Date.now() / 1000).toString(16)};imap-email-mcp;`;
		return new Promise((resolve) => {
			try {
				execFile(
					"/usr/bin/xattr",
					["-w", "com.apple.quarantine", value, path],
					{ timeout: 10000, windowsHide: true, env: childEnvironment(process.env) },
					(err) =>
						resolve(
							err
								? `the quarantine attribute could not be set (${typeof err.code === "number" ? `exit ${err.code}` : err.code || "error"})`
								: true,
						),
				);
			} catch (err) {
				resolve(`the quarantine attribute could not be set (${getErrorField(err, "code") || "error"})`);
			}
		});
	}
	return false;
}

/**
 * Every byte of each chunk written to `fd`, in order.
 *
 * @param fd The open file.
 * @param chunks The bytes to write. Bounded: each pass writes at least one byte or writeSync throws.
 */
function writeAll(fd: number, chunks: readonly Buffer[]): void {
	for (const data of chunks) {
		for (let done = 0; done < data.length;) done += writeSync(fd, data, done, data.length - done);
	}
}

/**
 * Removes the file this call created and still holds open (`fd`) at `target`, only when the entry at `target` is that
 * same file (device and file id): a path that may lead somewhere else since is never used to remove anything else.
 * Called before `fd` is closed. Returns '' when the file was removed (or is gone), otherwise a sentence for the error
 * naming the file left (`shown`, e.g. "received/x.pdf") and why. On a file system that reports no file ids (inode 0:
 * FAT/exFAT, some network shares) the server can't prove the file is the one it created, so it is left (D16).
 * The check and the unlink are two steps by path (Node can't remove a file by its handle), so a file put at the name
 * between them would be removed instead: that needs a local process racing the server inside received/, which the
 * owner's own account controls (2.1.1, FS7: documented, not closed).
 *
 * @param fd The handle of the file this call created.
 * @param target The path it was created at.
 * @param shown How the sentence names it ("received/<name>").
 * @return '' when removed or gone; otherwise " <shown> was left: <why>." (with a leading space). Never throws.
 */
function removeCreated(fd: number, target: string, shown: string): string {
	let mine: BigIntStats;
	let there: BigIntStats;
	try {
		mine = fstatSync(fd, { bigint: true });
		there = lstatSync(target, { bigint: true });
	} catch (err) {
		if (getErrorField(err, "code") === "ENOENT") return "";
		return ` ${shown} was left: it could not be checked (${getErrorField(err, "code") || getErrorField(err, "message")}); remove it yourself if it is incomplete.`;
	}
	if (mine.ino === 0n) {
		return ` ${shown} was left: this file system gives no file ids, so the server can't prove it is the file it created; remove it yourself if it is incomplete.`;
	}
	if (!there.isFile() || there.ino !== mine.ino || there.dev !== mine.dev) {
		return ` ${shown} was left: it is no longer the file the server created.`;
	}
	try {
		unlinkSync(target);
		return "";
	} catch (err) {
		if (getErrorField(err, "code") === "ENOENT") return "";
		return ` ${shown} was left: it could not be removed (${getErrorField(err, "code") || getErrorField(err, "message")}); remove it yourself if it is incomplete.`;
	}
}

/**
 * The `size` bytes of `fd` (its fstat size, already checked against the limit), read into one buffer from the start,
 * with one byte of room to see the file grow; null when the handle didn't give exactly `size` bytes: a file whose size
 * changes (it grew or was cut after the check) is never attached half-written. A rewrite that keeps the same length
 * during the read is not detected.
 *
 * @param fd The handle that was checked.
 * @param size Its fstat size in bytes.
 * @return The bytes, or null when the handle gave fewer or more than `size`. Bounded: each pass reads at least one
 *   byte into the size + 1 byte buffer, or ends the loop.
 */
function readHandle(fd: number, size: number): Buffer | null {
	const buf = Buffer.allocUnsafe(size + 1);
	let length = 0;
	while (length < buf.length) {
		// readSync(fd, buffer, offset in the buffer, length, position in the file)
		const n = readSync(fd, buf, length, Math.min(READ_CHUNK, buf.length - length), length);
		if (n === 0) break;
		length += n;
	}
	return length === size ? buf.subarray(0, size) : null;
}

/**
 * Whether the file the handle holds (`fst`, its bigint fstat) is IMAP_ACCOUNTS_FILE (2.3 audit, AC3): the device and
 * file id of the file read at startup, or of the file at that path now. Startup refuses the path inside any
 * ATTACHMENT_DIR; this catches the file moved or renamed into outbox/ later (a hard link is refused anyway). A copy is
 * another file, and only the user can put one there.
 *
 * @param config The account's config: the accounts file's path and its id as read at startup (several accounts from
 *   a file only).
 * @param fst The handle's fstat, with bigint ids.
 * @return True when the device and file id match either; false otherwise, and when the path can't be read now.
 */
function isAccountsFile(config: Pick<AccountConfig, "accountsFile" | "accountsFileId">, fst: BigIntStats): boolean {
	/** Whether an id is the handle's file; false when there is none to compare. */
	const same = (id: FileId | undefined): boolean => id?.ino !== undefined && id.dev === fst.dev && id.ino === fst.ino;
	if (same(config.accountsFileId)) return true;
	if (!config.accountsFile) return false;
	try {
		return same(statSync(config.accountsFile, { bigint: true }));
	} catch {
		return false;
	}
}

/** What this process has written to each received/, by its real path: servers in one process may share it (two accounts can't). */
const writtenHere = new Map<string, ReceivedUsage>();

/**
 * AttachmentFolder: one account's attachment folder, as it was found at startup. attachmentFolders gives an account's.
 *
 * It holds the real paths found then, and no method gives them out or takes a path: a caller names outbox/ or received/,
 * or a file in one of them. Whatever lists the folder or opens a file in it checks first that the folder is still the one
 * found (check).
 */
export class AttachmentFolder {
	private readonly paths: Readonly<FolderPaths>;
	/** What this process has written to this received/ so far (writtenHere), whatever became of the files. */
	private readonly written: ReceivedUsage;

	/**
	 * Create it from the paths found.
	 *
	 * @param paths The folders as configured and as resolved (prepareAttachmentDir has checked them).
	 */
	public constructor(paths: Readonly<FolderPaths>) {
		this.paths = paths;
		const written = writtenHere.get(paths.received) ?? { files: 0, bytes: 0 };
		writtenHere.set(paths.received, written);
		this.written = written;
	}

	/**
	 * Check that `sub` (outbox or received) is still a real folder at the real path found at startup, and that
	 * ATTACHMENT_DIR is.
	 * Throws FolderChanged (folderChanged's message) when ATTACHMENT_DIR or `sub` is no longer a real folder at its
	 * configured path, its real path is not the one found at startup, or the check fails in any other way.
	 *
	 * @param sub The subfolder to check.
	 */
	public check(sub: AttachmentSubfolder): void {
		const { paths } = this;
		// unknown: a caught error's message is used as it is, as before (only requireRealFolder's ConfigErrors and Node's reach it).
		let reason: unknown;
		let cause: unknown;
		let root = true;
		try {
			requireRealFolder(paths.rootPath, "ATTACHMENT_DIR");
			if (realpathSync.native(paths.rootPath) !== paths.root)
				reason = "ATTACHMENT_DIR's real path is not the one found at startup";
			else {
				root = false;
				const pathKey: `${AttachmentSubfolder}Path` = `${sub}Path`;
				requireRealFolder(paths[pathKey], sub);
				if (realpathSync.native(paths[pathKey]) !== paths[sub])
					reason = `${sub}'s real path is not the one found at startup`;
			}
		} catch (err) {
			// requireRealFolder's own errors name only a label; a file-system error's message names the path, so only its
			// code is shown (2.1.1, FS6).
			cause = err;
			reason = getErrorField(err, "code")
				? `its real path can't be found (${getErrorField(err, "code")})`
				: getErrorField(err, "message") || "it could not be checked";
		}
		if (reason) throw new FolderChanged(folderChanged(sub, `${reason}`, { root }), { cause });
	}

	/**
	 * List outbox/ or received/ for list_attachments: the regular files directly in it (lstat: links, junctions, folders
	 * and anything else skipped), newest first, at most MAX_LISTED_FILES. In outbox/ a name that can never be attached
	 * (outboxNameProblem: a hidden file, a device name, ...) is left out and counted in skipped (2.1.1, FS9).
	 *
	 * @param sub The subfolder to list.
	 * @return `total` (the regular files counted), `skipped` (outbox/ names left out) and `files` (name, size, modified;
	 *   newest first, then by name). Throws FolderChanged as readNames does.
	 */
	public listFiles(sub: AttachmentSubfolder): FolderListing {
		const files: (ListedFile & { time: number })[] = [];
		let skipped = 0;
		for (const name of this.readNames(sub)) {
			let st: Stats;
			try {
				st = lstatSync(join(this.paths[sub], name));
			} catch {
				continue; // removed meanwhile
			}
			if (!st.isFile()) continue;
			if (sub === "outbox" && outboxNameProblem(name)) {
				skipped++;
				continue;
			}
			files.push({ name, size: st.size, modified: st.mtime.toISOString(), time: st.mtimeMs });
		}
		files.sort((a, b) => b.time - a.time || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		return { total: files.length, skipped, files: files.slice(0, MAX_LISTED_FILES).map(({ time, ...f }) => f) };
	}

	/**
	 * Count what received/ holds now: its regular files and their bytes (FS2's quota).
	 *
	 * @return The count and bytes of the regular files directly in received/. Throws FolderChanged as readNames does.
	 */
	public receivedUsage(): ReceivedUsage {
		let files = 0;
		let bytes = 0;
		for (const name of this.readNames("received")) {
			try {
				const st = lstatSync(join(this.paths.received, name));
				if (st.isFile()) {
					files++;
					bytes += st.size;
				}
			} catch {
				// removed meanwhile
			}
		}
		return { files, bytes };
	}

	/**
	 * Give what this process has saved in received/ since it started, so that a call which counted the folder knows what
	 * other calls have added since.
	 *
	 * @return The files and their bytes, removed ones too.
	 */
	public savedUsage(): ReceivedUsage {
		return { ...this.written };
	}

	/**
	 * Save `chunks` as a new file in received/, named `name` or, when that is taken, "<stem> (2)<ext>" up to " (1000)".
	 * Each try checks received/ is still the folder found at startup, creates the file exclusively (never overwriting,
	 * never following a link at the name) and checks the created file's real directory is received/'s real path before
	 * writing, and then (2.1.1, FS3) that the entry at that real path is the file the handle holds (device and file id), so
	 * received/ swapped for a junction and back between the create and the check can't send the bytes to a file outside.
	 * The file is created owner-only (0600 where the platform has modes: FS8). A file created and then not written (a
	 * check failed, or the write did) is removed again if it is still the file created (removeCreated); a file it can't
	 * remove is left and named in the error. Returns the name written, or null when every name was taken. Throws
	 * FolderChanged when the folder changed. `hook` (tests only) runs after the create ('created', candidate).
	 *
	 * @param name The name to save under (safeFileName's: one plain file name).
	 * @param chunks The bytes to write.
	 * @param hook config.receivedHook (tests only); undefined otherwise.
	 * @return The name written, or null when all MAX_NAME_TRIES names were taken. Bounded: at most MAX_NAME_TRIES tries.
	 *   Throws FolderChanged as check does, or when the created file resolved to another folder or is not the file
	 *   at its real path; EmailMcpError "could not create|check|write received/<name> (<code or message>)" when that step
	 *   failed (with the file left named, when it is), and "unsafe file name" if the name held a separator (unreachable).
	 */
	public writeReceived(name: string, chunks: readonly Buffer[], hook: AccountConfig["receivedHook"]): string | null {
		const [stem, ext] = splitExtension(name);
		for (let n = 1; n <= MAX_NAME_TRIES; n++) {
			const candidate = n === 1 ? name : `${stem} (${n})${ext}`;
			this.check("received");
			const target = join(this.paths.received, candidate);
			if (dirname(target) !== this.paths.received) throw new EmailMcpError("unsafe file name"); // unreachable: no separator
			let fd: number;
			try {
				fd = openSync(target, CREATE_NEW, 0o600);
			} catch (err) {
				let taken = getErrorField(err, "code") === "EEXIST";
				try {
					taken ||= Boolean(lstatSync(target));
				} catch {
					// not there: a real failure
				}
				if (taken) continue;
				throw new EmailMcpError(
					`could not create received/${candidate} (${getErrorField(err, "code") || getErrorField(err, "message")})`,
					{ cause: err },
				);
			}
			hook?.("created", candidate);
			let real: string;
			try {
				real = realpathSync.native(target);
			} catch (err) {
				const left = removeCreated(fd, target, `received/${candidate}`);
				closeSync(fd);
				throw new EmailMcpError(
					`could not check received/${candidate} (${getErrorField(err, "code") || getErrorField(err, "message")})${left ? `.${left}` : ""}`,
					{ cause: err },
				);
			}
			if (dirname(real) !== this.paths.received) {
				// Nothing is written. The empty file, wherever the path led, is removed only if it is still the one created.
				const left = removeCreated(fd, target, `received/${candidate}`);
				closeSync(fd);
				throw new FolderChanged(
					`${folderChanged("received", "a file created in it resolved to another folder")}${left}`,
				);
			}
			let same = true;
			try {
				const mine = fstatSync(fd, { bigint: true });
				const there = lstatSync(real, { bigint: true });
				// A file system without file ids (inode 0: FAT/exFAT) can't be compared: the real-path check is all there is.
				if (mine.ino !== 0n) same = there.isFile() && there.ino === mine.ino && there.dev === mine.dev;
			} catch {
				same = false; // nothing (or nothing readable) at the real path: not the file created
			}
			if (!same) {
				const left = removeCreated(fd, target, `received/${candidate}`);
				closeSync(fd);
				throw new FolderChanged(
					`${folderChanged("received", "the file at its name in it is not the file the server created")}${left}`,
				);
			}
			try {
				writeAll(fd, chunks);
			} catch (err) {
				// No partial file is left behind, unless the server can't prove it is the one it created (D16): then it is named.
				const left = removeCreated(fd, target, `received/${candidate}`);
				closeSync(fd);
				throw new EmailMcpError(
					`could not write received/${candidate} (${getErrorField(err, "code") || getErrorField(err, "message")})${left ? `.${left}` : ""}`,
					{ cause: err },
				);
			}
			closeSync(fd);
			this.written.files++;
			this.written.bytes += chunks.reduce((n, chunk) => n + chunk.length, 0);
			return candidate;
		}
		return null;
	}

	/**
	 * Mark a file writeReceived has just saved as come from the internet (markFromInternet). It doesn't check the folder
	 * again: a mark that fails is told, and the file stays saved.
	 *
	 * @param name The name writeReceived returned.
	 * @param options config.markOptions (tests only); undefined otherwise.
	 * @return markFromInternet's promise. Throws EmailMcpError "unsafe file name" if the name held a separator (unreachable).
	 */
	public markReceived(name: string, options: MarkOptions | undefined): Promise<boolean | string> {
		const target = join(this.paths.received, name);
		if (dirname(target) !== this.paths.received) throw new EmailMcpError("unsafe file name"); // unreachable: no separator
		return markFromInternet(target, options);
	}

	/**
	 * Read one file from outbox/, from the handle that was checked: { name, filename, content, size }. outbox/ must still
	 * be the folder found at startup (check). The name must be a regular file there (lstat: not a link, junction or
	 * folder); the handle opened from it must be a regular file with the same device and file id as the lstat (so nothing
	 * was swapped in between) and one link (a hard link could reach a file kept elsewhere); the name's real path must be
	 * directly in outbox/'s real path, and the real name must pass the name rule too (on Windows a short 8.3 name such as
	 * HIDDEN~1 reaches .hidden); and the file must not be one already in `ids` (file id -> the name that read it; two
	 * names for one file, checked before this one is read). At most `max` bytes are taken: a file over that is an error,
	 * and so is one whose size changes while it is read. The attachment's filename is the real name. After the real path
	 * is found, the entry there is lstat'ed again and must be the file the handle holds (2.1.1, FS4): outbox/ swapped for a
	 * junction before the lstat and back before the realpath can't attach a file from elsewhere. `config.outboxHook`, a
	 * test hook, runs after the folder check ('start'), after the lstat ('checked'), before the realpath ('resolving') and
	 * before the read ('opened'). Every error names outbox/<name>.
	 *
	 * @param config The account's config: the outbox test hook and the accounts file (never attached).
	 * @param name The name asked for (parseAttachments has checked it is a plain file name).
	 * @param max The most bytes this file may have.
	 * @param why The clause an error gives for a file over `max` (which limit it is).
	 * @param ids The files already read in this call (device:file id -> the name that read it); this file is added.
	 * @return The file. Throws FolderChanged as check does, and InputError naming outbox/<name> ("...; nothing was
	 *   saved or sent") for each refusal above, or naming both names when one file is named twice.
	 */
	public readOutboxFile(
		config: OutboxFileConfig,
		name: string,
		max: number,
		why: string,
		ids: Map<string, string>,
	): OutboxFile {
		this.check("outbox");
		config.outboxHook?.("start", name);
		const path = join(this.paths.outbox, name);
		if (dirname(path) !== this.paths.outbox) throw new InputError("unsafe file name"); // unreachable: no separator
		const label = `outbox/${name}`;
		/** The error for a file that can't be attached: which one and why, and that nothing was saved or sent. */
		const refuse = (reason: string, cause?: unknown): InputError =>
			new InputError(`${label} ${reason}; nothing was saved or sent`, { cause });
		const linked = "is a symbolic link or junction: only a real file in outbox/ can be attached";
		let st: BigIntStats;
		try {
			st = lstatSync(path, { bigint: true });
		} catch (err) {
			if (getErrorField(err, "code") === "ENOENT" || getErrorField(err, "code") === "ENOTDIR")
				throw refuse("does not exist (see list_attachments)", err);
			throw refuse(`can't be read (${getErrorField(err, "code") || getErrorField(err, "message")})`, err);
		}
		if (st.isSymbolicLink()) throw refuse(linked);
		if (st.isDirectory()) throw refuse("is a folder: only a file directly in outbox/ can be attached");
		if (!st.isFile()) throw refuse("is not a regular file");
		config.outboxHook?.("checked", name);
		let fd: number;
		try {
			fd = openSync(path, READ_OUTBOX);
		} catch (err) {
			if (getErrorField(err, "code") === "ELOOP") throw refuse(linked, err);
			if (getErrorField(err, "code") === "ENOENT") throw refuse("does not exist (see list_attachments)", err);
			throw refuse(`can't be opened (${getErrorField(err, "code") || getErrorField(err, "message")})`, err);
		}
		try {
			const fst = fstatSync(fd, { bigint: true });
			if (!fst.isFile()) throw refuse("is not a regular file");
			if (fst.ino === 0n) throw refuse("is on a file system that gives no file ids, so it can't be checked");
			if (fst.dev !== st.dev || fst.ino !== st.ino) throw refuse("changed while it was being checked");
			if (fst.nlink !== 1n) throw refuse(`has ${fst.nlink} hard links: only a file with no other link can be attached`);
			if (isAccountsFile(config, fst))
				throw refuse("is the accounts file (IMAP_ACCOUNTS_FILE), which is never attached");
			config.outboxHook?.("resolving", name);
			let real: string;
			let again: BigIntStats;
			try {
				real = realpathSync.native(path);
				again = lstatSync(real, { bigint: true });
			} catch (err) {
				throw refuse(`can't be checked (${getErrorField(err, "code") || getErrorField(err, "message")})`, err);
			}
			if (dirname(real) !== this.paths.outbox) throw refuse("resolves to a file outside outbox/");
			if (!again.isFile() || again.dev !== fst.dev || again.ino !== fst.ino)
				throw refuse("changed while it was being checked");
			const filename = basename(real);
			const realProblem = filename === name ? null : outboxNameProblem(filename);
			if (realProblem)
				throw refuse(`is another name for ${showName(filename)}, which can't be attached: ${realProblem}`);
			const id = `${fst.dev}:${fst.ino}`;
			if (ids.has(id)) {
				throw new InputError(
					`attachments names one file twice (${showName(ids.get(id)!)} and ${showName(name)}); nothing was saved or sent`,
				);
			}
			if (fst.size > BigInt(max)) throw refuse(`is ${fst.size} bytes; ${why}`);
			config.outboxHook?.("opened", name);
			const content = readHandle(fd, Number(fst.size));
			if (!content) throw refuse("changed while it was being read (its size is not the one checked)");
			ids.set(id, name);
			return { name, filename, content, size: content.length };
		} finally {
			closeSync(fd);
		}
	}

	/**
	 * Read the names in outbox/ or received/ (its real path, after check). A read error is reported by its code only, never
	 * with the path its message carries (2.1.1, FS6).
	 *
	 * @param sub The subfolder to list.
	 * @return Every name in it (readdir's order). Throws FolderChanged as check does, or when it can't be read.
	 */
	private readNames(sub: AttachmentSubfolder): string[] {
		this.check(sub);
		try {
			return readdirSync(this.paths[sub]);
		} catch (err) {
			throw new FolderChanged(folderChanged(sub, `it can't be read (${getErrorField(err, "code") || "error"})`), {
				cause: err,
			});
		}
	}
}

/** Each config's AttachmentFolder, so the real paths are found once (at startup, by prepareAttachments). */
const preparedFolders = new WeakMap<FolderConfig, AttachmentFolder>();

/**
 * ATTACHMENT_DIR checked and its outbox/ and received/ created if missing: each must be a real folder (lstat: not a
 * link or junction), and the subfolders' real paths must be directly inside ATTACHMENT_DIR's. ATTACHMENT_DIR itself is
 * never created, so a typo doesn't make a new tree.
 *
 * @param dir ATTACHMENT_DIR as configured.
 * @return Its AttachmentFolder. Throws ConfigError as checkAttachmentDir and checkSubfolder do, and
 *   `<label>: <sub> can't be created (<code or message>)` when a subfolder can't be made (any failure but EEXIST).
 */
function prepareAttachmentDir(dir: string): AttachmentFolder {
	const label = checkAttachmentDir(dir);
	// Each subfolder's two fields are set by the loop below before the object is made (or the loop throws).
	const folders = { rootPath: dir, root: realpathSync.native(dir) } as FolderPaths;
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
	return new AttachmentFolder(folders);
}

/**
 * The attachment folder of this config's account, prepared on first use (prepareAttachments, at startup); an error when
 * unset.
 *
 * @param config The account's config: its ATTACHMENT_DIR. The folder is kept per config object, so the real paths are
 *   found once.
 * @return The account's AttachmentFolder, the same at each call. Throws InputError (ATTACHMENTS_DISABLED) when
 *   ATTACHMENT_DIR is unset, and prepareAttachmentDir's errors at the first call.
 */
export function attachmentFolders(config: FolderConfig): AttachmentFolder {
	if (!config.attachmentDir) throw new InputError(ATTACHMENTS_DISABLED);
	let folder = preparedFolders.get(config);
	if (!folder) {
		folder = prepareAttachmentDir(config.attachmentDir);
		preparedFolders.set(config, folder);
	}
	return folder;
}
