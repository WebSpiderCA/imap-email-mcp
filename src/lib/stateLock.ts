/**
 * IMAP Email MCP Server (Enterprise Fork): the lock around a change to IMAP_STATE_DIR's file (B66), so several server
 * processes can share one state folder without one losing what another wrote.
 *
 * The lock is a folder, state.lock, with one folder in it, the holder's, whose name says which process on which host
 * took it, when, and a random token. The new file is written inside the holder's folder and renamed over the old one
 * from there. A stale lock is taken over by renaming the old holder's folder to the new holder's name. So a holder that
 * was only paused has no path left to its new file when it wakes up: its rename fails and it starts again from a fresh
 * read. Whether a lock is stale is therefore only a guess about time and processes; a wrong guess costs a retry, never
 * what another process wrote.
 *
 * @license MIT
 */

import { createHash, randomBytes } from "node:crypto";
import {
	closeSync,
	fsyncSync,
	lstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	renameSync,
	rmdirSync,
	unlinkSync,
	writeSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

import { EmailMcpError, getErrorField } from "./errors.ts";

/** What findHolder saw: no lock, one that is held, or a stale one and the name of its holder's folder. */
type LockState = { kind: "free" } | { kind: "held" } | { kind: "stale"; holder: string };

/** The lock's folder in the state folder. */
export const LOCK_FOLDER = "state.lock";

/** The longest a change waits for the lock, in milliseconds; it then fails. */
const MAX_WAIT_MS = 5000;

/** A lock older than this, in milliseconds, is stale even if its process seems to run (its ID may be another's now). */
const STALE_MS = 30_000;

/** The pause between two tries, in milliseconds: random between these, so that waiters don't keep meeting. */
const MIN_PAUSE_MS = 5;
const MAX_PAUSE_MS = 50;

/** How often a holder tries to remove its lock: on Windows a process looking at it can be in the way for a moment. */
const RELEASE_TRIES = 20;

/** A holder's folder name: process ID, time (ms since 1970), a hash of the host's name, and the random token. */
const HOLDER_NAME = /^(\d{1,10})\.(\d{1,15})\.([0-9a-f]{16})\.[0-9a-f]{24}$/;

/** A new file in a holder's folder, not yet renamed. */
const NEW_FILE = /^[0-9a-f]{24}\.tmp$/;

/** The codes of a step that lost a race: what it was to change is gone, or something is there already. */
const RACE_CODES = new Set<unknown>(["ENOENT", "EEXIST", "ENOTEMPTY"]);

/** Windows' codes for a file or folder another process has open, and for renaming over a folder. */
const WINDOWS_BUSY_CODES = new Set<unknown>(["EPERM", "EBUSY", "EACCES"]);

/** A step of the lock itself that failed, with the error as `cause`; the work's own errors are never wrapped in it. */
class LockStepError extends EmailMcpError {}

/** A random name part: 24 hex characters. */
const createToken = (): string => randomBytes(12).toString("hex");

/** This host in a holder's name: 16 hex characters of its name's SHA-256, so any host name fits in a file name. */
const getHostId = (): string => createHash("sha256").update(hostname()).digest("hex").slice(0, 16);

/** Whether a failed step is worth another try: it lost a race, or on Windows something has the file open. */
const isBusy = (err: unknown): boolean => {
	const code = getErrorField(err, "code");
	return RACE_CODES.has(code) || (process.platform === "win32" && WINDOWS_BUSY_CODES.has(code));
};

/**
 * Whether no process has this ID now.
 *
 * @param pid The process ID.
 * @return True only when the system says there is none; false when there is one, or it can't be told.
 */
function isProcessGone(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return false;
	} catch (err) {
		return getErrorField(err, "code") === "ESRCH";
	}
}

/**
 * Look at the lock and judge it. A lock is stale when its process is gone from this host, or when both the time in its
 * name and its folder's own are more than STALE_MS from now (either way: a time in the future is a clock that was wrong).
 *
 * @param lock The path of state.lock.
 * @return What it is; "held" also when it changed while it was looked at. Throws EmailMcpError when state.lock is
 *   something this module never makes (a file, a link, a folder with anything else in it): it is left alone, whatever
 *   its age.
 */
function findHolder(lock: string): LockState {
	/** The error for a state.lock that this module didn't make. */
	const foreign = (): Error =>
		new EmailMcpError(`${LOCK_FOLDER} is not a lock this server made; look at it and remove it`);
	try {
		if (!lstatSync(lock).isDirectory()) throw foreign();
	} catch (err) {
		if (getErrorField(err, "code") === "ENOENT") return { kind: "free" };
		throw err;
	}
	const entries = readdirSync(lock, { withFileTypes: true });
	const [first] = entries;
	if (first === undefined) {
		// Left by a holder that ended between its last two steps. Windows won't rename a folder over it, so it goes first;
		// rmdir removes only an empty folder, so never a lock that someone has taken meanwhile.
		rmdirSync(lock);
		return { kind: "free" };
	}
	const match = HOLDER_NAME.exec(first.name);
	// Every entry is checked, not only the first: which comes first is up to the file system.
	if (match === null || !entries.every((e) => e.isDirectory() && HOLDER_NAME.test(e.name))) throw foreign();
	const folder = join(lock, first.name);
	if (!readdirSync(folder, { withFileTypes: true }).every((f) => f.isFile() && NEW_FILE.test(f.name))) throw foreign();
	// More than one holder is never made here, but a listing during a takeover's rename may show the old name and the new
	// one, so it isn't refused at once: it counts as held (for good, if someone copied a second one in).
	if (entries.length > 1) return { kind: "held" };
	/** Whether a time is over STALE_MS from now; one in the future is a clock that was wrong. */
	const isOld = (time: number): boolean => Math.abs(Date.now() - time) > STALE_MS;
	const isAbandoned = match[3] === getHostId() && isProcessGone(Number(match[1]));
	const isStale = isAbandoned || (isOld(Number(match[2])) && isOld(lstatSync(folder).mtimeMs));
	return isStale ? { kind: "stale", holder: first.name } : { kind: "held" };
}

/**
 * Try once to take the lock, taking over a stale one.
 *
 * @param dir The state folder.
 * @return The path of this holder's folder, or null when someone else has the lock or got it first. Throws findHolder's
 *   EmailMcpError, and what the file system throws when the lock can't be made.
 */
function takeLock(dir: string): string | null {
	const lock = join(dir, LOCK_FOLDER);
	const name = `${process.pid}.${Date.now()}.${getHostId()}.${createToken()}`;
	let state: LockState;
	try {
		state = findHolder(lock);
		if (state.kind === "held") return null;
		if (state.kind === "stale") {
			// The old name is in the path, so this can only move the lock that was judged: if that one was released or taken
			// over meanwhile, the rename fails.
			renameSync(join(lock, state.holder), join(lock, name));
			return join(lock, name);
		}
	} catch (err) {
		if (isBusy(err)) return null;
		throw err;
	}
	// Free: the lock is made beside its place with the holder already in it, then renamed there, which fails if a lock
	// is there. (On Windows it would replace a file; findHolder has just refused one, and this server makes none.)
	const made = `${lock}.${createToken()}.tmp`;
	mkdirSync(join(made, name), { recursive: true, mode: 0o700 });
	try {
		renameSync(made, lock);
		return join(lock, name);
	} catch (err) {
		try {
			rmdirSync(join(made, name));
			rmdirSync(made);
		} catch {
			// Left behind: something has it open (Windows). It is no lock, and the rename's error is the one to judge.
		}
		if (isBusy(err)) return null;
		throw err;
	}
}

/** A lock that was being made: `state.lock.<token>.tmp`, with the holder's folder in it. */
const UNFINISHED_LOCK = /^state\.lock\.[0-9a-f]{24}\.tmp$/;

/**
 * Remove the locks that a process ended in the middle of making (takeLock's temporary folder). Only an empty holder's
 * folder is ever removed, and only when its process is gone from this host or it is over STALE_MS old; if that process
 * was only paused, its rename fails and it starts again.
 *
 * @param dir The state folder. Nothing in it is an error here: what can't be removed stays for the next change.
 */
function removeUnfinished(dir: string): void {
	let names: string[];
	try {
		names = readdirSync(dir).filter((name) => UNFINISHED_LOCK.test(name));
	} catch {
		// Nothing can be seen, so nothing is removed.
		return;
	}
	for (const name of names) {
		try {
			const made = join(dir, name);
			const holders = readdirSync(made);
			if (!holders.every((holder) => HOLDER_NAME.test(holder))) continue;
			const [, pid, time, host] = HOLDER_NAME.exec(holders[0] ?? "") ?? [];
			const isGone = host === getHostId() && isProcessGone(Number(pid));
			const since = holders.length ? Number(time) : lstatSync(made).mtimeMs;
			if (!isGone && !(Math.abs(Date.now() - since) > STALE_MS)) continue;
			for (const holder of holders) rmdirSync(join(made, holder));
			rmdirSync(made);
		} catch {
			// Another process is at it, or something that this server didn't make is in the way.
		}
	}
}

/** Delete the new files in a holder's folder: this process's own, or those of a stale lock it took over. */
function removeNewFiles(folder: string): void {
	for (const name of readdirSync(folder)) if (NEW_FILE.test(name)) unlinkSync(join(folder, name));
}

/**
 * Give the lock back. Nothing to do when it was taken over: the path is this holder's own, so another's lock is never
 * touched. A lock that can't be removed is left, and goes stale.
 *
 * @param folder The holder's folder, as takeLock gave it.
 * @return A promise that resolves when it is done; it never rejects.
 */
async function releaseLock(folder: string): Promise<void> {
	for (let i = 0; i < RELEASE_TRIES; i++) {
		try {
			removeNewFiles(folder);
			rmdirSync(folder);
			break;
		} catch (err) {
			if (getErrorField(err, "code") === "ENOENT") break;
			await pause(MAX_PAUSE_MS);
		}
	}
	try {
		rmdirSync(join(folder, ".."));
	} catch {
		// Already another's, or gone; an empty one left behind counts as free.
	}
}

/**
 * Write `text` to a new file in the holder's folder (owner-only, created exclusively), fsync it, and rename it over
 * `target`, so a reader sees the old file or the new one, never half.
 * Throws what a step throws; the new file is then left for releaseLock. Bounded: each pass of the write loop writes at
 * least one byte or writeSync throws.
 *
 * @param folder The holder's folder. When the lock has been taken over it is gone, and so is the new file: ENOENT.
 * @param target The file to replace.
 * @param text Its new text.
 */
function replaceFile(folder: string, target: string, text: string): void {
	const path = join(folder, `${createToken()}.tmp`);
	const data = Buffer.from(text, "utf8");
	const fd = openSync(path, "wx", 0o600);
	try {
		let written = 0;
		while (written < data.length) written += writeSync(fd, data, written, data.length - written);
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
	renameSync(path, target);
}

/** Run a step of the lock itself; what it throws is wrapped, to tell it from the work's own errors. */
function runLockStep<T>(step: () => T): T {
	try {
		return step();
	} catch (err) {
		throw new LockStepError("lock step", { cause: err });
	}
}

/**
 * Change a file in the state folder while holding the lock, waiting for it at most MAX_WAIT_MS.
 *
 * @param dir The state folder (it exists).
 * @param file The file's name in it.
 * @param work Reads the file and calls its argument, at most once and last, with the new text. It is synchronous, and is
 *   run again from the start when the lock was lost or, on Windows, another process had the file open.
 * @param createError Makes the error for a lock that can't be had or a file that can't be written, from the cause.
 * @return A promise of what `work` returned. It rejects with createError's error, nothing written, and with what `work`
 *   itself throws, as it is.
 */
export async function withStateLock<T>(
	dir: string,
	file: string,
	work: (replace: (text: string) => void) => T,
	createError: (cause: unknown) => Error,
): Promise<T> {
	const deadline = performance.now() + MAX_WAIT_MS;
	for (;;) {
		let folder: string | null = null;
		let cause: unknown = new EmailMcpError(`${LOCK_FOLDER} was held for all of ${MAX_WAIT_MS / 1000} seconds`);
		try {
			folder = runLockStep(() => takeLock(dir));
			if (folder !== null) {
				const held = folder;
				// Before the file is read: with an old holder's new file gone, a rename it had already begun fails too.
				runLockStep(() => removeNewFiles(held));
				removeUnfinished(dir);
				return work((text) => runLockStep(() => replaceFile(held, join(dir, file), text)));
			}
		} catch (err) {
			if (!(err instanceof LockStepError)) throw err;
			if (!isBusy(err.cause)) throw createError(err.cause);
			cause =
				getErrorField(err.cause, "code") === "ENOENT"
					? new EmailMcpError(`${LOCK_FOLDER} was taken over by another process`)
					: err.cause;
		} finally {
			if (folder !== null) await releaseLock(folder);
		}
		const left = deadline - performance.now();
		if (left <= 0) throw createError(cause);
		await pause(Math.min(left, MIN_PAUSE_MS + Math.random() * (MAX_PAUSE_MS - MIN_PAUSE_MS)));
	}
}
