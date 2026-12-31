/**
 * IMAP Email MCP Server (Enterprise Fork): IMAP_LOG_FILE (B61): the startup check, and appending to a file only this
 * user can read, which is renamed to `<name>.1` when it is full. Several server processes may share one file.
 *
 * @license MIT
 */

import type { Stats } from "node:fs";
import {
	accessSync,
	closeSync,
	constants as fsConstants,
	fstatSync,
	lstatSync,
	openSync,
	readSync,
	renameSync,
	statSync,
	unlinkSync,
	writeSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

import { othersMayWrite, OWNER_ONLY_ADVICE } from "./accounts.ts";
import { EmailMcpError, getErrorField } from "./errors.ts";
import { pathProblem } from "./fileNames.ts";

/** The setting, as messages name it. */
const LOG_VAR = "IMAP_LOG_FILE";

/** The size at which the file is renamed: 10 MiB. With `<name>.1` the log stays at about twice this. */
const MAX_LOG_BYTES = 10 * 1024 * 1024;

/** How many times its size limit a file that can't be renamed may reach; lines are then refused. */
const MAX_OVERSIZE = 2;

/** The marker file of a process that is renaming the log, after the log's name. */
const ROTATING_SUFFIX = ".rotating";

/** The names a log takes: its own, the one it is renamed to, and the marker's. */
export const logFileNames = (path: string): string[] => [path, `${path}.1`, `${path}${ROTATING_SUFFIX}`];

/** A marker older than this, in milliseconds, was left by a process that ended while renaming. */
const STALE_MARKER_MS = 10_000;

/** The modes of anyone but the owner. */
const OTHERS_MODE = 0o077;

/** The byte that ends each line. */
const LINE_BREAK = 0x0a;

/** How long a file whose last line has no end is left before it is looked at again, in ms: far longer than one write takes. */
const LOOK_AGAIN_MS = 20;

/** How often a file that grows meanwhile is looked at. */
const MAX_LOOKS = 5;

/**
 * For appending, and for reading the last byte; made when missing; never through a link in the last part of the path, and never waiting on a FIFO.
 * Windows has neither O_NOFOLLOW nor O_NONBLOCK: there a link is refused once it is open, before anything is written.
 */
const APPEND_FLAGS =
	fsConstants.O_RDWR |
	fsConstants.O_APPEND |
	fsConstants.O_CREAT |
	(fsConstants.O_NOFOLLOW ?? 0) |
	(fsConstants.O_NONBLOCK ?? 0);

/** The codes of opening a link with O_NOFOLLOW, and of opening a folder. */
const NOT_A_FILE_CODES = new Set<unknown>(["ELOOP", "EISDIR"]);

/** What fileProblem says of anything but a plain file. */
const NOT_A_FILE = "is not a plain file";

/**
 * Why a file that exists can't be the log.
 *
 * @param st Its stat (lstat, so a link is seen as one).
 * @return The problem, to follow the setting's name; null when there is none. Owner and mode are checked only on Linux
 *   and macOS.
 */
function fileProblem(st: Stats): string | null {
	if (!st.isFile()) return NOT_A_FILE;
	if (st.nlink > 1) return "has another hard link";
	const uid = process.getuid?.();
	if (uid === undefined) return null;
	if (st.uid !== uid) return "is owned by another user";
	return (st.mode & OTHERS_MODE) === 0 ? null : "can be read or written by others (chmod 600 it)";
}

/**
 * Why IMAP_LOG_FILE can't be used, for startup. Nothing is made. Where it may not be because of the other settings is
 * config.ts's to check.
 *
 * @param path IMAP_LOG_FILE as configured.
 * @return A message naming the setting and the path: the path isn't absolute; its folder doesn't exist, isn't a folder
 *   or can't be checked; the file is a link, not a plain file, has another hard link or, on Linux and macOS, isn't this
 *   user's alone; on Linux and macOS someone else could write its folder or one above it (othersMayWrite); or the file,
 *   or the folder for a missing one, isn't writable. Null when it is fine.
 */
export function logFileProblem(path: string): string | null {
	const where = `${LOG_VAR} "${path}"`;
	const badPath = pathProblem(path);
	if (badPath) return `${where} ${badPath}`;
	const file = resolve(path);
	const folder = dirname(file);
	try {
		if (!statSync(folder).isDirectory()) return `${where}: its folder is not a folder`;
		const st = lstatSync(file, { throwIfNoEntry: false });
		const problem = st && fileProblem(st);
		if (problem) return `${where} ${problem}`;
		const writable = othersMayWrite(folder);
		if (writable) return `${where}: the folder "${writable.at ?? folder}" ${writable.problem}; ${OWNER_ONLY_ADVICE}`;
		accessSync(st ? file : folder, fsConstants.W_OK);
		return null;
	} catch (err) {
		const code = getErrorField(err, "code");
		if (code === "ENOENT") return `${where}: its folder does not exist; make it first`;
		return `${where} can't be used (${code || "error"})`;
	}
}

/**
 * LogFile: appends lines to IMAP_LOG_FILE, or to the audit log (auditLog.ts). The file is opened for each line, so one that another process has renamed is
 * never written on, and each opening checks it again.
 */
export class LogFile {
	private readonly path: string;
	private readonly maxBytes: number;
	private readonly setting: string;

	/**
	 * Create it; the file isn't touched.
	 *
	 * @param path IMAP_LOG_FILE, or a file in AUDIT_LOG_DIR: an absolute path.
	 * @param maxBytes The size at which it is renamed: infinity for never; a test gives a smaller one.
	 * @param setting The setting that errors name.
	 */
	public constructor(path: string, maxBytes: number = MAX_LOG_BYTES, setting: string = LOG_VAR) {
		this.path = resolve(path);
		this.maxBytes = maxBytes;
		this.setting = setting;
	}

	/**
	 * Make the file (mode 0600) when it doesn't exist, and check that it can be written. Throws EmailMcpError naming the
	 * setting, not the path, when it can't.
	 */
	public open(): void {
		this.withFile(() => {});
	}

	/**
	 * Append one line, with one write, after renaming a file it would make too large. It starts on a line of its own even
	 * after one that was cut. Throws EmailMcpError naming the setting, not the path, when the line isn't written, or not
	 * whole.
	 *
	 * @param line The line, without its line break.
	 */
	public append(line: string): void {
		if (this.tryAppend(line, this.maxBytes)) return;
		// With its own line break, and the one that a cut line before it needs.
		this.rotate(Buffer.byteLength(line) + 2);
		if (!this.tryAppend(line, this.maxBytes * MAX_OVERSIZE))
			throw new EmailMcpError(`${this.setting} is full and can't be renamed to its name with .1`);
	}

	/**
	 * Whether the file's last line was written only in part, as on a full disk: by this process, by one before it, or by another.
	 * On Linux a line that another process is writing at this moment can be seen in part too, so the file is looked at again: a line
	 * that was cut stays as it is.
	 *
	 * @param fd The file, open for reading too.
	 * @return True when it doesn't end with a line break and doesn't grow, or has none at any of MAX_LOOKS looks; false for one that
	 *   ends with a line break at one of them, and for an empty file.
	 */
	private isLineCut(fd: number): boolean {
		const last = Buffer.alloc(1);
		for (let look = 0; look < MAX_LOOKS; look++) {
			const { size } = fstatSync(fd);
			if (size === 0 || readSync(fd, last, 0, 1, size - 1) !== 1 || last[0] === LINE_BREAK) return false;
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOOK_AGAIN_MS);
			if (fstatSync(fd).size === size) return true;
		}
		// It grew each time and never had an end: an empty line, if it was no cut after all, is better than two lines in one.
		return true;
	}

	/**
	 * Append a line unless that would take the file over `limit`. Throws as `append` does.
	 *
	 * @param line The line, without its line break.
	 * @param limit The size the file may reach; one line alone may be larger.
	 * @return False when the file is too full, nothing written.
	 */
	private tryAppend(line: string, limit: number): boolean {
		return this.withFile((fd) => {
			const isCut = this.isLineCut(fd);
			const { size } = fstatSync(fd);
			const data = Buffer.from(`${isCut ? "\n" : ""}${line}\n`, "utf8");
			if (this.isFull(size, data.length, limit)) return false;
			if (writeSync(fd, data) !== data.length) throw new EmailMcpError(`${this.setting} took only part of a line`);
			return true;
		});
	}

	/** Whether `bytes` more would take a file of `size` bytes over `limit`. An empty one is never full. */
	private isFull(size: number, bytes: number, limit: number): boolean {
		return size > 0 && size + bytes > limit;
	}

	/** Run `use` on the file, opened for appending and checked, and close it. Throws as `open` does. */
	private withFile<T>(use: (fd: number) => T): T {
		try {
			const fd = openSync(this.path, APPEND_FLAGS, 0o600);
			try {
				this.requireUsable(fstatSync(fd));
				// The path itself, for a link Windows followed. None when another process has just renamed the file.
				this.requireUsable(lstatSync(this.path, { throwIfNoEntry: false }));
				return use(fd);
			} finally {
				closeSync(fd);
			}
		} catch (err) {
			if (err instanceof EmailMcpError) throw err;
			if (NOT_A_FILE_CODES.has(getErrorField(err, "code")))
				throw new EmailMcpError(`${this.setting} ${NOT_A_FILE}`, { cause: err });
			throw new EmailMcpError(`${this.setting} can't be written (${getErrorField(err, "code") || "error"})`, {
				cause: err,
			});
		}
	}

	/** Throw EmailMcpError when the file, if there is one, can't be the log (fileProblem). */
	private requireUsable(st: Stats | undefined): void {
		const problem = st && fileProblem(st);
		if (problem) throw new EmailMcpError(`${this.setting} ${problem}`);
	}

	/**
	 * Rename the file, which a line would make too large, to `<name>.1`, over the last one. Only the process that made the
	 * marker renames, and it looks at the size again first: another may have renamed the file since, and the new one must
	 * not replace the full one. It never throws: a file that couldn't be renamed is written on, up to MAX_OVERSIZE times
	 * its limit.
	 *
	 * @param bytes The length of the line.
	 */
	private rotate(bytes: number): void {
		const marker = `${this.path}${ROTATING_SUFFIX}`;
		try {
			closeSync(openSync(marker, "wx", 0o600));
		} catch {
			this.removeMarker(marker, STALE_MARKER_MS);
			return;
		}
		try {
			if (this.withFile((fd) => this.isFull(fstatSync(fd).size, bytes, this.maxBytes)))
				renameSync(this.path, `${this.path}.1`);
		} catch {
			/* Something has it open (Windows), or `<name>.1` is a folder: tried again at the next line. */
		} finally {
			this.removeMarker(marker);
		}
	}

	/**
	 * Remove a marker. Never throws: one that can't be removed goes stale.
	 *
	 * @param marker Its path.
	 * @param minAge For another process's marker: how old it must be, in milliseconds. Only an empty file is removed.
	 */
	private removeMarker(marker: string, minAge?: number): void {
		try {
			const st = lstatSync(marker);
			const isMarker = st.isFile() && st.size === 0;
			if (isMarker && (minAge === undefined || Date.now() - st.mtimeMs > minAge)) unlinkSync(marker);
		} catch {
			/* Another process removed it, or has it open (Windows). */
		}
	}
}
