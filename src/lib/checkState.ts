/**
 * IMAP Email MCP Server (Enterprise Fork): the state of "new mail since the last check" (B23, D33, D41).
 * IMAP_STATE_DIR's state.json holds, per account and folder, the folder's UIDVALIDITY and the highest UID marked
 * checked. It is read on every call that uses it and written only by mark_checked, under the lock in stateLock.ts
 * (B66): re-read, merged (the stored UID never moves backward), written to a new file, fsynced, and renamed over
 * state.json, so a reader, which takes no lock, never sees half a file. It holds no password, no message content, no
 * subject and no address. A corrupt file is reported and treated as empty, never trusted in part; a mark keeps it as
 * state.json.corrupt-<time> and writes a fresh one. Nothing is stored on the mail server.
 *
 * @license MIT
 */

import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import {
	closeSync,
	constants as fsConstants,
	copyFileSync,
	fstatSync,
	fsyncSync,
	lstatSync,
	mkdirSync,
	openSync,
	readSync,
	statSync,
	unlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

import type { AccountConfig } from "../types/index.ts";
import { ACCOUNT_NAME, duplicateKey, MAX_ACCOUNTS, othersMayWrite, OWNER_ONLY_ADVICE } from "./accounts.ts";
import { MAX_UID } from "./constants.ts";
import { EmailMcpError, getErrorField, InputError } from "./errors.ts";
import { pathProblem } from "./fileNames.ts";
import { withStateLock } from "./stateLock.ts";

/**
 * stateDirProblem's options, passed on to othersMayWrite (accounts.ts) as they are: for the tests, its `platform`,
 * `uid`, `realpath` and `stat`.
 */
type StateDirOptions = Parameters<typeof othersMayWrite>[1];

/** What serverId reads of an account's config (AccountConfig, made by config.ts): the IMAP host, port and user. */
type ServerIdConfig = { imap: Pick<AccountConfig["imap"], "host" | "port" | "user"> };

/** One folder's entry: its UIDVALIDITY (up to 20 digits), the highest UID marked checked, and when (an ISO date). */
type FolderState = { uidvalidity: string; last_uid: number; checked_at: string };

/** One account's entry: the mailbox it is for (serverId's 16 hex characters) and its folders by name. */
type AccountState = { server: string; folders: Map<string, FolderState> };

/** The accounts' entries by stateKey's keys: Maps, so an account or folder named `__proto__` is only a key. */
type StateAccounts = Map<string, AccountState>;

/** readState's result: the entries, and `warning` (only when the file is corrupt; the entries are then empty). */
type StoredState = { accounts: StateAccounts; warning?: string };

/** parseState's result: the entries, or what makes the file corrupt. */
type ParsedState = { accounts: StateAccounts } | { problem: string };

/** One account's entry as the file holds it (serialize): its folders in an object without a prototype. */
type SerializedAccount = { server: string; folders: Record<string, FolderState> };

/** markChecked's call: whose entry, for which mailbox and folder, and what to store. */
type MarkCheckedOptions = {
	/** The account's name (an ACCOUNT_NAME; `default` for the single account). */
	account: string;
	/** serverId of the account's config. */
	server: string;
	/** The folder as the server named it (box.path). */
	folder: string;
	/** The folder's UIDVALIDITY as the server gave it, as text. */
	uidvalidity: string;
	/** The UID to store. */
	uid: number;
	/** For the tests: the time stored as checked_at and put in a kept corrupt file's name (now by default). */
	now?: Date | undefined;
};

/** The JSON value's kind for a check: null, array, or its typeof. */
type ValueKind =
	"null" | "array" | "string" | "number" | "bigint" | "boolean" | "symbol" | "undefined" | "object" | "function";

/** A JSON object as JSON.parse gives it, its values not yet checked. */
type JsonObject = Record<string, unknown>;

/** The setting, as every message about the state names it (never the path). */
const STATE_VAR = "IMAP_STATE_DIR";

/** The file in IMAP_STATE_DIR. */
export const STATE_FILE = "state.json";

/** The file's format. */
const STATE_VERSION = 1;

/** state.json is at most 1 MiB: a larger one is corrupt, and a mark that would make it larger is refused. */
export const MAX_STATE_BYTES = 1024 * 1024;

/** The most folders kept per account. */
export const MAX_STATE_FOLDERS = 500;

/** The most names tried for one kept corrupt file: the time alone, then -1 to -99. */
const MAX_CORRUPT_NAMES = 100;

/** A folder name in the file: what parseFolder takes (no line break or NUL), at most this long. */
const MAX_FOLDER_NAME = 1000;

/**
 * Whether `folder` can be a folder key in the file: the reader and the writer apply the same rule.
 *
 * @param folder The folder name, from the file or the server.
 * @return True for a string of 1 to MAX_FOLDER_NAME (1000) characters with no CR, LF or NUL; false otherwise.
 */
const isFolderKey = (folder: unknown): folder is string =>
	typeof folder === "string" && folder.length > 0 && folder.length <= MAX_FOLDER_NAME && !/[\r\n\0]/.test(folder);

/**
 * Whether `v` can be a folder's uidvalidity in the file: the reader and the writer apply this too.
 *
 * @param v The value, from the file or the server.
 * @return True for a string of 1 to 20 ASCII digits; false otherwise.
 */
const isUidValidity = (v: unknown): v is string => typeof v === "string" && /^\d{1,20}$/.test(v);

/**
 * Whether `n` can be a folder's last_uid in the file: the reader and the writer apply this too (the writer also caps
 * it at MAX_UID).
 *
 * @param n The value, from the file or the server.
 * @return True for a safe integer of 0 or more; false otherwise (NaN, a fraction, a negative, a non-number).
 */
const isLastUid = (n: unknown): n is number =>
	// The typeof adds no case (Number.isSafeInteger is false for anything but a number); it types n for the compare.
	Number.isSafeInteger(n) && typeof n === "number" && n >= 0;

/** The file is opened read-only and never waits on a FIFO (where the platform has O_NONBLOCK). */
const READ_FILE = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK || 0);

/**
 * Why IMAP_STATE_DIR can't be used, for startup, or null. It need not exist yet: the first mark creates it, owner-only.
 * On Linux and macOS one that exists must be writable only by its owner, this user or root, as must every folder above
 * it (othersMayWrite; 2.3 audit, ST8): anyone else who could write it could rename a valid state.json with high marks
 * over it and silence new_only without a warning. For one that doesn't exist, the folders above it are checked
 * (missingDirProblem, B67). The path is resolved first, as the state file's path is (join), so with a `..` after a
 * symlink too, what is checked is what will be read.
 *
 * @param dir IMAP_STATE_DIR as configured.
 * @param options For the tests, passed on to othersMayWrite: `platform`, `uid`, `realpath` and `stat`.
 * @return A message naming IMAP_STATE_DIR, never the path: pathProblem's; "can't be checked (CODE)" when
 *   its stat fails other than with ENOENT ("error" for a failure with no code); "exists and is not a directory";
 *   othersMayWrite's problem (after ": a folder above it" when a folder above it is at fault) and OWNER_ONLY_ADVICE; or
 *   missingDirProblem's. Null when it is fine. Throws Node's TypeError when `dir` isn't a string, and TypeError when
 *   `options` is null (othersMayWrite's).
 */
export function stateDirProblem(dir: string, options?: StateDirOptions): string | null {
	const badPath = pathProblem(dir);
	if (badPath) return `${STATE_VAR} ${badPath}`;
	const path = resolve(dir);
	let st: Stats;
	try {
		st = statSync(path);
	} catch (err) {
		if (getErrorField(err, "code") === "ENOENT") return missingDirProblem(path, options);
		return `${STATE_VAR} can't be checked (${getErrorField(err, "code") || "error"})`;
	}
	if (!st.isDirectory()) return `${STATE_VAR} exists and is not a directory`;
	return writeProblem(path, false, options);
}

/**
 * othersMayWrite's problem with a folder, as startup prints it.
 *
 * @param path The folder.
 * @param isAbove Whether it is a folder above IMAP_STATE_DIR, not IMAP_STATE_DIR itself.
 * @param options stateDirProblem's.
 * @return The problem, naming the setting and no path; null when there is none.
 */
function writeProblem(path: string, isAbove: boolean, options: StateDirOptions): string | null {
	const writable = othersMayWrite(path, options);
	if (!writable) return null;
	const where = isAbove || writable.at ? ": a folder above it" : "";
	return `${STATE_VAR}${where} ${writable.problem}; ${OWNER_ONLY_ADVICE}`;
}

/** The advice added while IMAP_STATE_DIR doesn't exist: `chmod go-w` is wrong for a shared folder such as /tmp. */
const MAKE_IT_ADVICE = "it doesn't exist yet: in a shared folder such as /tmp, make it yourself first (mkdir -m 700)";

/**
 * Why a missing IMAP_STATE_DIR can't be used (B67), or null: on Linux and macOS the nearest folder above it that exists,
 * and every folder above that, are checked as an existing IMAP_STATE_DIR is. Whoever may write the nearest one could
 * make the missing folder first, so there a sticky bit (/tmp) doesn't help, as it does further up. Nothing is made.
 *
 * @param target IMAP_STATE_DIR, resolved: an absolute path that doesn't exist.
 * @param options stateDirProblem's.
 * @return The problem, naming the setting and no path, and MAKE_IT_ADVICE; "can't be checked (ENOENT)" when the path
 *   goes through a link to something that isn't there. Null when there is none, and always on Windows.
 */
function missingDirProblem(target: string, options: StateDirOptions): string | null {
	if ((options?.platform ?? process.platform) === "win32") return null;
	let nearest = target;
	try {
		// Ends at the root at the latest, which always exists.
		while (!lstatSync(nearest, { throwIfNoEntry: false })) nearest = dirname(nearest);
		// A link whose target is missing: whoever can make the target would choose the state.
		statSync(nearest);
	} catch (err) {
		const where = nearest === target ? "" : ": a folder above it";
		return `${STATE_VAR}${where} can't be checked (${getErrorField(err, "code") || "error"})`;
	}
	const problem = writeProblem(nearest, nearest !== target, options);
	return problem && `${problem}; ${MAKE_IT_ADVICE}`;
}

/**
 * Which mailbox an account's entry is for: the first 16 hex characters of SHA-256 over its IMAP host (any case),
 * port and user. An account pointed at another mailbox under the same name never uses the old numbers.
 *
 * @param config The account's config: its `imap` host, port and user (an unset host or user counts as "").
 * @return 16 lower-case hex characters. Throws TypeError when `config` or its `imap` is null or undefined.
 */
export function serverId(config: ServerIdConfig): string {
	const parts = [
		String(config.imap.host ?? "").toLowerCase(),
		Number(config.imap.port),
		String(config.imap.user ?? ""),
	];
	return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
}

/** How much of an account's name a key made of the name and the mailbox has, so that it is an ACCOUNT_NAME too (32 at most). */
const KEY_NAME_CHARS = 15;

/**
 * The key of an account's entry. It is the account's name, unless that key has another mailbox's entry: servers with one
 * account each all call it `default`, and may share IMAP_STATE_DIR (3.0's audit). Then it is a key made of the name and the
 * mailbox, so neither takes the other's place. The format is unchanged: such a key is a valid account name.
 *
 * @param accounts The state's entries.
 * @param account The account's name.
 * @param server serverId of the account's config.
 * @return The key of the entry for this mailbox, or the one to add it under.
 */
function stateKey(accounts: StateAccounts, account: string, server: string): string {
	const named = accounts.get(account);
	if (named?.server === server) return account;
	const second = `${account.slice(0, KEY_NAME_CHARS)}-${server}`;
	return named || accounts.get(second)?.server === server ? second : account;
}

/**
 * Find what is stored for an account's mailbox.
 *
 * @param accounts The state's entries (readState's).
 * @param account The account's name.
 * @param server serverId of the account's config.
 * @return The mailbox's folders by name; undefined when nothing is stored for it, whatever is stored under the name.
 */
export function findFolders(
	accounts: StateAccounts,
	account: string,
	server: string,
): ReadonlyMap<string, FolderState> | undefined {
	const entry = accounts.get(stateKey(accounts, account, server));
	return entry?.server === server ? entry.folders : undefined;
}

/**
 * The JSON value's kind: null, array, or its typeof.
 *
 * @param v The value.
 * @return `null`, `array`, or what typeof gives (`object` for any other object).
 */
const kindOf = (v: unknown): ValueKind => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

/**
 * Whether a value is an object that is neither null nor an array (as JSON.parse gives for `{ ... }`).
 *
 * @param v The value.
 * @return True for such an object; false otherwise.
 */
const isPlainObject = (v: unknown): v is JsonObject => kindOf(v) === "object";

/**
 * The keys of `obj` that are not `allowed`.
 *
 * @param obj The object (its own enumerable string keys are read).
 * @param allowed The keys it may have.
 * @return The other keys, in Object.keys order; empty when there are none.
 */
const extraKeys = (obj: JsonObject, allowed: readonly string[]): string[] =>
	Object.keys(obj).filter((k) => !allowed.includes(k));

/**
 * The file's text as state, or `{ problem }`: what makes it corrupt, naming no path and quoting nothing of it. The
 * maps are Maps, so an account or folder named `__proto__` is only a key. Every value is checked before it is kept:
 * the format's keys only, no key twice in one object, at most MAX_ACCOUNTS accounts and MAX_STATE_FOLDERS folders in
 * each (so the loops are bounded), and each field as the writer writes it.
 *
 * @param text The file's text.
 * @return `{ accounts }`, or `{ problem }` at the first thing wrong: a phrase that follows "state.json", such as "is
 *   not valid JSON".
 */
function parseState(text: string): ParsedState {
	/** The result for a text that isn't a state file, and why. */
	const bad = (problem: string): ParsedState => ({ problem });
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch {
		return bad("is not valid JSON");
	}
	if (duplicateKey(text) !== null) return bad("has a key twice in one object");
	if (!isPlainObject(json)) return bad("is not a JSON object");
	if (extraKeys(json, ["version", "accounts"]).length) return bad("has a key other than version and accounts");
	if (json.version !== STATE_VERSION) return bad(`is not version ${STATE_VERSION}`);
	if (!isPlainObject(json.accounts)) return bad("has no accounts object");
	const names = Object.keys(json.accounts);
	if (names.length > MAX_ACCOUNTS) return bad(`has more than ${MAX_ACCOUNTS} accounts`);
	const accounts: StateAccounts = new Map();
	for (const name of names) {
		const entry = json.accounts[name];
		if (!ACCOUNT_NAME.test(name)) return bad("has an account key that is not an account name");
		if (!isPlainObject(entry)) return bad("has an account that isn't an object");
		if (extraKeys(entry, ["server", "folders"]).length) return bad("has an account key other than server and folders");
		if (typeof entry.server !== "string" || !/^[0-9a-f]{16}$/.test(entry.server))
			return bad("has an account's server that isn't 16 hex characters");
		if (!isPlainObject(entry.folders)) return bad("has an account's folders that isn't an object");
		const folderNames = Object.keys(entry.folders);
		if (folderNames.length > MAX_STATE_FOLDERS) return bad(`has more than ${MAX_STATE_FOLDERS} folders in an account`);
		const folders = new Map<string, FolderState>();
		for (const folder of folderNames) {
			const f = entry.folders[folder];
			if (!isFolderKey(folder)) return bad("has a folder key that is not a folder name");
			if (!isPlainObject(f)) return bad("has a folder entry that isn't an object");
			if (extraKeys(f, ["uidvalidity", "last_uid", "checked_at"]).length)
				return bad("has a folder key other than uidvalidity, last_uid and checked_at");
			if (!isUidValidity(f.uidvalidity)) return bad("has a folder's uidvalidity that isn't a string of digits");
			if (!isLastUid(f.last_uid)) return bad("has a folder's last_uid that isn't a whole number");
			if (typeof f.checked_at !== "string" || f.checked_at.length > 64 || Number.isNaN(Date.parse(f.checked_at))) {
				return bad("has a folder's checked_at that isn't a date");
			}
			folders.set(folder, { uidvalidity: f.uidvalidity, last_uid: f.last_uid, checked_at: f.checked_at });
		}
		accounts.set(name, { server: entry.server, folders });
	}
	return { accounts };
}

/** The largest corrupt state.json that is copied, in bytes: a good one is at most 1 MiB. */
const MAX_KEPT_BYTES = 16 * 1024 * 1024;

/**
 * The stored state: `{ accounts }` (a Map of account name to `{ server, folders }`, folders a Map of folder to `{
 * uidvalidity, last_uid, checked_at }`), and `warning` when the file is corrupt (then accounts is empty). A missing
 * file (or folder) is empty state. A file that can't be opened otherwise, or isn't a file, fails the call. The file is
 * opened read-only (never waiting on a FIFO), then checked and read from that one handle, at most 1 MiB + 1 byte.
 *
 * @param dir IMAP_STATE_DIR.
 * @return The entries; empty for a missing file or folder (ENOENT, ENOTDIR), and empty with `warning` for a corrupt
 *   file (over 1 MiB, not UTF-8, or parseState's problem): the warning names IMAP_STATE_DIR and state.json, never the
 *   path or anything of the file's text. Throws EmailMcpError "IMAP_STATE_DIR: state.json can't be read (CODE)" when
 *   the open fails otherwise ("error" for a failure with no code) or the stat or a read fails, and "IMAP_STATE_DIR:
 *   state.json is not a file" for a directory (or FIFO) that opened; Node's TypeError when `dir` isn't a string.
 */
export function readState(dir: string): StoredState {
	const path = join(dir, STATE_FILE);
	let fd: number;
	try {
		fd = openSync(path, READ_FILE);
	} catch (err) {
		// Missing, or a part of the path isn't a folder (POSIX says ENOTDIR where Windows says ENOENT): no state yet; a
		// mark then fails to make the folder and says nothing was marked.
		if (getErrorField(err, "code") === "ENOENT" || getErrorField(err, "code") === "ENOTDIR")
			return { accounts: new Map() };
		throw new EmailMcpError(`${STATE_VAR}: ${STATE_FILE} can't be read (${getErrorField(err, "code") || "error"})`, {
			cause: err,
		});
	}
	let data: Buffer;
	let size: number;
	try {
		const st = fstatSync(fd);
		size = st.size;
		if (!st.isFile()) throw new EmailMcpError(`${STATE_VAR}: ${STATE_FILE} is not a file`);
		const buf = Buffer.alloc(MAX_STATE_BYTES + 1);
		let length = 0;
		// Bounded: each pass reads at least one byte into the 1 MiB + 1 byte buffer, or ends the loop.
		while (length < buf.length) {
			const n = readSync(fd, buf, length, buf.length - length, length);
			if (n === 0) break;
			length += n;
		}
		data = buf.subarray(0, length);
	} catch (err) {
		if (getErrorField(err, "code"))
			throw new EmailMcpError(`${STATE_VAR}: ${STATE_FILE} can't be read (${getErrorField(err, "code")})`, {
				cause: err,
			});
		throw err;
	} finally {
		closeSync(fd);
	}
	/** The state for a file that can't be used: no accounts, and a warning that says why and what happens to it. */
	const corrupt = (problem: string): StoredState => ({
		accounts: new Map(),
		warning:
			`${STATE_VAR}: ${STATE_FILE} ${problem}, so it was treated as empty (every folder as a first check); ` +
			(size > MAX_KEPT_BYTES
				? "nothing can be marked checked until you look at it and remove it"
				: `the next mark_checked keeps it as ${STATE_FILE}.corrupt-<time> and writes a fresh one`),
	});
	if (data.length > MAX_STATE_BYTES) return corrupt(`is over ${MAX_STATE_BYTES} bytes (1 MiB)`);
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true }).decode(data);
	} catch {
		return corrupt("is not UTF-8 text");
	}
	const parsed = parseState(text);
	return "problem" in parsed ? corrupt(parsed.problem) : parsed;
}

/**
 * The state as the file holds it: objects without a prototype, so `__proto__` is written as a key like any other.
 *
 * @param accounts The entries to write.
 * @return The file's text: `{ version, accounts }` as JSON indented by two spaces, ending with a line break.
 */
function serialize(accounts: StateAccounts): string {
	const out: Record<string, SerializedAccount> = Object.create(null);
	for (const [name, entry] of accounts) {
		const folders: Record<string, FolderState> = Object.create(null);
		for (const [folder, f] of entry.folders)
			folders[folder] = { uidvalidity: f.uidvalidity, last_uid: f.last_uid, checked_at: f.checked_at };
		out[name] = { server: entry.server, folders };
	}
	return `${JSON.stringify({ version: STATE_VERSION, accounts: out }, null, 2)}\n`;
}

/** Put a file's content on the disk (fsync). Windows takes that only from a handle that may write. */
function flushFile(path: string): void {
	const fd = openSync(path, process.platform === "win32" ? "r+" : "r");
	try {
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
}

/**
 * Keep a corrupt state.json: copy it to state.json.corrupt-<ISO time, colons replaced>, or to that name with -1, -2, …
 * when it is taken; no file is ever overwritten. It is copied, not renamed, so a process that lost the lock without
 * knowing can't move another's good file away; the new file then replaces the corrupt one, so the copy's text is on the
 * disk (fsync) before that. The folder isn't fsynced, so on Linux a power cut could still lose the copy's name.
 *
 * @param dir IMAP_STATE_DIR.
 * @param now The time in the name.
 * @return The copy's path. Throws what the copy (other than EEXIST) or its fsync throws, the copy then deleted;
 *   EmailMcpError when it is over MAX_KEPT_BYTES or all MAX_CORRUPT_NAMES names are taken; and RangeError when `now` is an invalid Date.
 */
function keepCorrupt(dir: string, now: Date): string {
	const base = join(dir, `${STATE_FILE}.corrupt-${now.toISOString().replace(/:/g, "-")}`);
	const corrupt = join(dir, STATE_FILE);
	// The lock is held meanwhile, and the disk may be small.
	if (statSync(corrupt).size > MAX_KEPT_BYTES) {
		throw new EmailMcpError(
			`${STATE_FILE} is over ${MAX_KEPT_BYTES} bytes (16 MiB), too large to be this server's; look at it and remove it`,
		);
	}
	for (let n = 0; n < MAX_CORRUPT_NAMES; n++) {
		const target = n === 0 ? base : `${base}-${n}`;
		try {
			copyFileSync(corrupt, target, fsConstants.COPYFILE_EXCL);
		} catch (err) {
			if (getErrorField(err, "code") !== "EEXIST") throw err;
			continue;
		}
		try {
			flushFile(target);
		} catch (err) {
			removeCopy(target);
			throw err;
		}
		return target;
	}
	throw new EmailMcpError(`${MAX_CORRUPT_NAMES} corrupt files of this moment are kept already`);
}

/** Delete a copy keepCorrupt just made, if it can be: one left behind does no harm. */
function removeCopy(path: string): void {
	try {
		unlinkSync(path);
	} catch {
		// Left: a second copy of the same corrupt file.
	}
}

/**
 * mark_checked: this account's entry for `folder` set to `uid` under `uidvalidity`, and the UID stored returned. The
 * file is re-read first and merged: for the same server and UIDVALIDITY the larger UID is kept, so the stored UID
 * never moves backward, and every other entry (accounts no longer configured too, and another mailbox's under the same
 * name: stateKey) is kept as it is. Refused, nothing written, past MAX_ACCOUNTS mailboxes, MAX_STATE_FOLDERS folders or
 * MAX_STATE_BYTES; a file or folder that can't be written fails naming IMAP_STATE_DIR, saying nothing was marked.
 * The folder name, UID and UIDVALIDITY (the server's answers) are checked before anything is made; IMAP_STATE_DIR is
 * then made if missing (owner-only, 0700). From the re-read to the write it holds the lock (withStateLock), waiting for
 * it at most 5 seconds. The caps are checked before anything is written, and a corrupt file is kept (keepCorrupt) just
 * before the new one (owner-only, 0600) replaces it.
 *
 * @param dir IMAP_STATE_DIR.
 * @param options The entry: `account`, `server` (serverId), `folder`, `uidvalidity` and `uid`; `now` for the tests.
 * @return A promise of the UID stored: `uid`, or the stored one when it is larger under the same server and
 *   UIDVALIDITY. It rejects with InputError, nothing made, for a folder name the file can't hold or a UID or
 *   UIDVALIDITY it can't hold; InputError, nothing written, for a new mailbox past MAX_ACCOUNTS, a new folder past
 *   MAX_STATE_FOLDERS, or a file that would pass MAX_STATE_BYTES; EmailMcpError "IMAP_STATE_DIR: the state could not be
 *   written (CODE, else the message, else "error"), so nothing was marked checked" when IMAP_STATE_DIR can't be made,
 *   the lock had, the corrupt file kept or the new one written; readState's Errors as they are; RangeError when `now`
 *   is an invalid Date; TypeError when `options` is null or undefined.
 */
export async function markChecked(
	dir: string,
	{ account, server, folder, uidvalidity, uid, now = new Date() }: MarkCheckedOptions,
): Promise<number> {
	/** The error for a state that can't be written: its cause `err`, named by its code, else its message, else "error". */
	const failed = (err: unknown): Error =>
		new EmailMcpError(
			`${STATE_VAR}: the state could not be written (${getErrorField(err, "code") || getErrorField(err, "message") || "error"}), so nothing was marked checked`,
			{ cause: err },
		);
	// The server names the folder (box.path): one the reader would reject is refused here, before anything is made, so
	// a mark never writes a file the next read calls corrupt.
	if (!isFolderKey(folder)) {
		throw new InputError(
			`${STATE_VAR} can't store this folder's name (at most ${MAX_FOLDER_NAME} characters, no line break or NUL), so nothing was marked checked`,
		);
	}
	// The UID and UIDVALIDITY come from the server's answers too: one the reader would reject (a FETCH row without a
	// UID makes NaN, written as null) is refused the same way, so one account's server can never make the file
	// corrupt, and so empty, for every account (2.3 audit, ST2).
	if (!isLastUid(uid) || uid > MAX_UID || !isUidValidity(uidvalidity)) {
		throw new InputError(
			`${STATE_VAR} can't store what the server gave for this folder (a UID that isn't a whole number from 0 to ${MAX_UID}, or a ` +
				"UIDVALIDITY that isn't one of up to 20 digits), so nothing was marked checked",
		);
	}
	try {
		// Resolved, as stateDirProblem checked it and join reads it.
		mkdirSync(resolve(dir), { recursive: true, mode: 0o700 });
	} catch (err) {
		throw failed(err);
	}
	/**
	 * Add the mark to the state as the file has it now, and write it. withStateLock runs this with the lock held, and again
	 * from the start when it has to. A file that can't be used is kept as a copy first.
	 *
	 * @param replace Puts the new text in the state file's place.
	 * @return The UID stored: the higher of the stored one and `uid` under the same server and UIDVALIDITY, else `uid`.
	 *   Throws InputError when the state has no room for the account, the folder or the bytes, failed's error when the copy
	 *   can't be made, and what readState and `replace` throw.
	 */
	const mark = (replace: (text: string) => void): number => {
		const current = readState(dir);
		const accounts = current.accounts;
		const key = stateKey(accounts, account, server);
		let entry = accounts.get(key);
		if (!entry || entry.server !== server) {
			if (!entry && accounts.size >= MAX_ACCOUNTS) {
				throw new InputError(
					`${STATE_VAR} holds the marks of ${MAX_ACCOUNTS} mailboxes, the most, so account "${account}" was not marked checked`,
				);
			}
			entry = { server, folders: new Map() };
		}
		const old = entry.folders.get(folder);
		if (!old && entry.folders.size >= MAX_STATE_FOLDERS) {
			throw new InputError(
				`${STATE_VAR} holds ${MAX_STATE_FOLDERS} folders for account "${account}", the most, so this folder was not marked checked`,
			);
		}
		const lastUid = old && old.uidvalidity === uidvalidity ? Math.max(old.last_uid, uid) : uid;
		entry.folders.set(folder, { uidvalidity, last_uid: lastUid, checked_at: now.toISOString() });
		accounts.set(key, entry);
		const text = serialize(accounts);
		if (Buffer.byteLength(text) > MAX_STATE_BYTES) {
			throw new InputError(
				`${STATE_VAR}: the state would pass ${MAX_STATE_BYTES} bytes (1 MiB), so nothing was marked checked`,
			);
		}
		let kept: string | undefined;
		if (current.warning) {
			try {
				kept = keepCorrupt(dir, now);
			} catch (err) {
				throw failed(err);
			}
		}
		try {
			replace(text);
		} catch (err) {
			// Nothing was replaced, so this copy is one too many: the next try makes its own.
			if (kept !== undefined) removeCopy(kept);
			throw err;
		}
		return lastUid;
	};
	return withStateLock(dir, STATE_FILE, mark, failed);
}
