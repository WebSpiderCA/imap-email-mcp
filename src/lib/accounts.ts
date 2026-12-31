/**
 * IMAP Email MCP Server (Enterprise Fork): which accounts the environment configures (B21, D34, D41), read before
 * anything else. One way at a time: an accounts file (IMAP_ACCOUNTS_FILE), numbered variables (IMAP_<n>_NAME,
 * IMAP_<n>_HOST, ...) or the single-account variables, which make one account named `default` and are left to config.ts
 * as they always were. Each account found here comes back as its settings under their single-account names (an
 * environment of its own), so config.ts reads every account with the same code, defaults and checks as the single
 * account. Nothing here reads a password: the file may not hold one, and stored credentials are read only after every
 * account has been checked.
 *
 * @license MIT
 */

import type { Stats } from "node:fs";
import { closeSync, constants as fsConstants, fstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, posix, resolve as resolvePath, sep as pathSep } from "node:path";

import type {
	AccountConfig,
	AccountSettingName,
	AccountSettings,
	FileId,
	FindAccountsResult,
	FoundAccount,
} from "../types/index.ts";
import { ConfigError, getErrorField } from "./errors.ts";
import { pathProblem } from "./fileNames.ts";
import { codePointCut } from "./format.ts";

/** A setting's type in an accounts file, from ACCOUNT_SETTINGS' values: `password` is never allowed in the file. */
type SettingType = (typeof ACCOUNT_SETTINGS)[AccountSettingName];

/** What `typeof` gives for a value. */
type TypeofResult = "string" | "number" | "bigint" | "boolean" | "symbol" | "undefined" | "object" | "function";

/** A value's kind as a message names it (kindOf): `null`, `array`, or its typeof. */
type ValueKind = "null" | "array" | TypeofResult;

/**
 * An object of the accounts file as JSON.parse gives it: the file itself, its `accounts`, or one account's settings.
 * The accounts file's JSON is read only here (B29), and every value in it is unchecked (unknown) until
 * readAccountsFile has checked it; what it resolves into, AccountSettings, is shared (src/types/index.ts).
 */
type JsonObject = Record<string, unknown>;

/** findAccounts' result for the numbered variables. */
type NumberedResult = Extract<FindAccountsResult, { way: "numbered" }>;

/** findAccounts' result for an accounts file. */
type FileResult = Extract<FindAccountsResult, { way: "file" }>;

/** One number's numbered variables, as numberedAccounts gathers them: its NAME, its settings and the variables seen. */
type NumberedEntry = { name?: string; env: AccountSettings; keys: string[] };

/** What othersMayWrite reads of a path's stat: its owner, its mode and whether it is a folder. */
type StatLike = Pick<Stats, "uid" | "mode" | "isDirectory">;

/** othersMayWrite's options, for the tests: the platform, this user's uid, and the realpath and stat it calls. */
type OthersMayWriteOptions = {
	platform?: NodeJS.Platform;
	uid?: number | undefined;
	realpath?: (path: string) => string;
	stat?: (path: string) => StatLike;
};

/** Why someone other than this user could change a path (othersMayWrite): the problem, and the folder at fault. */
type WriteProblem = {
	/** What is wrong: "is owned by another user", "is writable by group or others" or "can't be checked (CODE)". */
	problem: string;
	/** The folder above the path at fault; null for the path itself. */
	at: string | null;
};

/** What accountProblem reads of an account's config (AccountConfig, or FoundAccount): how a message names it. */
type LabelledAccount = Pick<AccountConfig, "label" | "prefix">;

/** What the checks between accounts read of each account's config: its label and its ATTACHMENT_DIR. */
type AttachmentAccount = Pick<AccountConfig, "label" | "attachmentDir">;

/** An AttachmentAccount whose ATTACHMENT_DIR is set and absolute: the only ones the checks between accounts compare. */
type AccountWithDir = AttachmentAccount & { attachmentDir: string };

/**
 * The per-account settings by their single-account names, and each one's type in an accounts file. A "password" is
 * allowed as a variable (IMAP_1_PASSWORD) but never in the file. Every setting config.ts reads is here or in
 * SERVER_WIDE_SETTINGS (a test checks it). AccountSettingName (src/types/index.ts) is its keys and SettingType its
 * values, both derived from it, so a setting added here is in both.
 */
export const ACCOUNT_SETTINGS = {
	IMAP_HOST: "string",
	IMAP_PORT: "number",
	IMAP_TLS: "boolean",
	IMAP_USER: "string",
	IMAP_PASSWORD: "password",
	IMAP_PASSWORD_CREDENTIAL: "string",
	IMAP_TLS_REJECT_UNAUTHORIZED: "boolean",
	IMAP_REQUIRE_TLS: "boolean",
	IMAP_CONNECTION_TIMEOUT: "number",
	IMAP_AUTH_TIMEOUT: "number",
	IMAP_SOCKET_TIMEOUT: "number",
	SMTP_HOST: "string",
	SMTP_PORT: "number",
	SMTP_SECURE: "boolean",
	SMTP_USER: "string",
	SMTP_PASSWORD: "password",
	SMTP_PASSWORD_CREDENTIAL: "string",
	SMTP_TLS_REJECT_UNAUTHORIZED: "boolean",
	SMTP_REQUIRE_TLS: "boolean",
	EMAIL_FROM: "string",
	SEND_AS: "string",
	REPLY_FROM_ALIAS: "boolean",
	SEND_LIMIT: "number",
	ALLOW_SEND: "boolean",
	ALLOW_PERMANENT_DELETE: "boolean",
	SMTP_SAVE_SENT: "string",
	IMAP_DRAFTS_FOLDER: "string",
	IMAP_SENT_FOLDER: "string",
	IMAP_TRASH_FOLDER: "string",
	// The only folders that mail may be moved to (B105): a comma-separated string in the file too.
	MOVE_TARGETS: "string",
	SIGNATURE_FILE: "string",
	ATTACHMENT_DIR: "string",
	// as_text for PDFs (B83).
	PDF_TEXT: "boolean",
	MAX_RECEIVED_BYTES: "number",
	// The listings' ignore list and hide_automated's default (B24): a comma-separated string in the file too.
	IGNORE_SENDERS: "string",
	HIDE_AUTOMATED: "boolean",
	// Which headers about an email's sender are the mail server's own (B76).
	AUTHSERV_ID: "string",
	SPAM_HEADERS: "boolean",
} as const;

/** The settings that are the server's, not an account's: set once, as plain variables, whichever way accounts are configured. */
export const SERVER_WIDE_SETTINGS = [
	"MAX_BODY_CHARS",
	"MAX_ATTACHMENT_BYTES",
	"IMAP_TOOLS",
	"IMAP_STATE_DIR",
	"IMAP_LOG_LEVEL",
	"IMAP_LOG_FILE",
	"IMAP_LOG_CONTENT",
	"AUDIT_LOG_DIR",
	"IMAP_ACCOUNTS_FILE",
];

/** At most 20 accounts, numbered 1 to 20 in the numbered way. */
export const MAX_ACCOUNTS = 20;

/** An accounts file is at most 1 MiB. */
const MAX_ACCOUNTS_FILE_BYTES = 1024 * 1024;

/** An account name: lower case, a letter or digit first, at most 32 characters. */
export const ACCOUNT_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** Names no account may take: `all` is what B22's read tools take for every account. */
const RESERVED_NAMES = new Set(["all"]);

/** The number settings that 0 turns off: config.ts takes 0 for them, and for no other. */
const ZERO_SETTINGS: ReadonlySet<string> = new Set(["SEND_LIMIT"]);

/** The accounts file is opened read-only and never waits on a FIFO (where the platform has O_NONBLOCK). */
const READ_FILE = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK || 0);

/**
 * Whether a name is one of ACCOUNT_SETTINGS' own keys (a per-account setting).
 *
 * @param key A setting's name: ACCOUNT_SETTINGS' own, or an accounts file's key.
 * @return True when ACCOUNT_SETTINGS has it as its own key; false otherwise (`toString` and `__proto__` included).
 */
const isSettingName = (key: string): key is AccountSettingName => Object.hasOwn(ACCOUNT_SETTINGS, key);

/** The numbered variable's part after IMAP_<n>_ for each setting: IMAP_HOST -> HOST, SMTP_HOST -> SMTP_HOST. */
const SUFFIXES = new Map(
	Object.keys(ACCOUNT_SETTINGS)
		.filter(isSettingName)
		.map((k) => [k.startsWith("IMAP_") ? k.slice(5) : k, k]),
);

/**
 * A numbered variable: IMAP_, digits, _, the rest (any case here; upper case is required and checked). The rest may be
 * empty, so IMAP_2_ is reported as not an account setting rather than ignored.
 */
const NUMBERED = /^IMAP_(\d+)_(.*)$/i;

/**
 * Whether a variable's value is unset or blank.
 *
 * @param v The value: a variable's, or IMAP_ACCOUNTS_FILE's.
 * @return True for undefined, null, and a value whose text is only white space; false otherwise. Throws TypeError
 *   when `String()` can't convert the value (an object with no prototype, say).
 */
const blank = (v: unknown): boolean => v === undefined || v === null || String(v).trim() === "";

/**
 * Whether a variable is set. An empty one counts as not set, but for MOVE_TARGETS: left out here, an empty list would allow every
 * folder, where config.ts stops the server for it (B105).
 *
 * @param setting The setting's single-account name, or a numbered variable's rest, in any case.
 * @param value The variable's value.
 * @return True when it is set.
 */
const isSet = (setting: string | undefined, value: unknown): boolean =>
	!blank(value) || (setting?.toUpperCase() === "MOVE_TARGETS" && value !== undefined && value !== null);

/** The most characters (code points) of a name or value that `quoted` shows. */
const MAX_QUOTED_CHARS = 40;

/**
 * A name or key from a setting or a call, quoted for a message, at most 40 characters (an emoji is one, never split).
 *
 * @param s The name, key or value, as given.
 * @return Its text, cut to 40 characters then "..." when longer, as a JSON string. Throws TypeError when `String()`
 *   can't convert it.
 */
export function quoted(s: unknown): string {
	const text = String(s);
	const cut = codePointCut(text, MAX_QUOTED_CHARS);
	return JSON.stringify(cut >= 0 ? `${text.slice(0, cut)}...` : text);
}

/**
 * Up to five variable names, then how many more.
 *
 * @param names The variable names, in any order.
 * @return The names sorted, comma-separated: the first five then "and n more" when there are more than five.
 */
function someNames(names: readonly string[]): string {
	const sorted = [...names].sort();
	return sorted.length > 5 ? `${sorted.slice(0, 5).join(", ")} and ${sorted.length - 5} more` : sorted.join(", ");
}

/**
 * What is wrong with an account name, or null.
 *
 * @param name The name as given: a numbered account's IMAP_<n>_NAME (trimmed) or an accounts file's key.
 * @return The problem (not a string, not ACCOUNT_NAME's form, or reserved, as `all` is); null when the name may be
 *   used.
 */
function accountNameProblem(name: unknown): string | null {
	if (typeof name !== "string" || !ACCOUNT_NAME.test(name)) {
		return `account name ${quoted(name)} must be 1 to 32 lower-case letters, digits, "_" or "-", starting with a letter or digit`;
	}
	if (RESERVED_NAMES.has(name)) return `account name "${name}" is reserved (it means every account)`;
	return null;
}

/**
 * The setting's numbered variable for account n: IMAP_HOST -> IMAP_<n>_HOST, SMTP_HOST -> IMAP_<n>_SMTP_HOST.
 *
 * @param n The account's number, as its variables write it.
 * @param setting The setting's single-account name.
 * @return The numbered variable's name.
 */
const numberedName = (n: string, setting: string): string =>
	`IMAP_${n}_${setting.startsWith("IMAP_") ? setting.slice(5) : setting}`;

/**
 * The hint for a server-wide setting given per account.
 *
 * @param setting The name given per account (a numbered variable's rest, with or without IMAP_, or a file's key).
 * @return " (X is server-wide: set it once, as X)" when the name is in SERVER_WIDE_SETTINGS; "" otherwise.
 */
function serverWideHint(setting: string): string {
	return SERVER_WIDE_SETTINGS.includes(setting) ? ` (${setting} is server-wide: set it once, as ${setting})` : "";
}

/**
 * The accounts the environment configures. More than one way set is `conflict`, never an order of precedence (D41).
 * Nothing here reads a password from a stored credential.
 *
 * @param env The environment (config.ts's loadConfig gives process.env, or a test's).
 * @param file IMAP_ACCOUNTS_FILE (config.ts reads it from `env`); unset or blank when there is none.
 * @return `{ way: 'single' }` when only the single-account variables (or nothing) are set, which config.ts reads as
 *   today; otherwise `{ way, accounts, problems }`, each account `{ name, label, prefix, env }`: `env` its settings
 *   under their single-account names, `label` how a message names it, `prefix` its variables' prefix (numbered only).
 *   `conflict` has no accounts and one problem; `numbered` the accounts without a problem, and the problems; `file`
 *   also the path and the file's id as read, and every account only when there is no problem (all or nothing).
 *   Throws TypeError when `env` is null or undefined, or a value in it (or `file`) can't be made text.
 */
export function findAccounts(env: NodeJS.ProcessEnv, file: string | undefined): FindAccountsResult {
	const fileSet = !blank(file);
	const numbered = Object.keys(env).filter((k) => NUMBERED.test(k) && isSet(NUMBERED.exec(k)?.[2], env[k]));
	const single = Object.keys(ACCOUNT_SETTINGS).filter((k) => isSet(k, env[k]));
	// More than one way set is an error, never an order of precedence (D41): a forgotten variable must not change which
	// mailbox a tool acts on.
	const ways = [
		fileSet && "IMAP_ACCOUNTS_FILE",
		numbered.length && `numbered account variables (${someNames(numbered)})`,
		single.length && `single-account variables (${someNames(single)})`,
	].filter(Boolean);
	if (ways.length > 1) {
		return {
			way: "conflict",
			accounts: [],
			problems: [
				`Accounts are configured more than one way: ${ways.join(" and ")}. Use one: IMAP_ACCOUNTS_FILE, the numbered ` +
					"IMAP_<n>_ variables, or the single-account variables (the server-wide MAX_BODY_CHARS, MAX_ATTACHMENT_BYTES, " +
					"IMAP_TOOLS, IMAP_STATE_DIR, AUDIT_LOG_DIR and IMAP_LOG_ settings go with any of them)",
			],
		};
	}
	if (fileSet) return readAccountsFile(String(file).trim());
	if (numbered.length) return numberedAccounts(env, numbered);
	return { way: "single" };
}

/**
 * IMAP_<n>_NAME and IMAP_<n>_<setting>, n from 1 to 20, each number with a NAME. A variable not in upper case,
 * numbered outside 1 to 20 or with a leading zero, or not an account setting is a problem; so is a number without a
 * NAME, a NAME that is not an account name, and a name two numbers share.
 *
 * @param env The environment, for each variable's value.
 * @param keys The numbered variables that are set (isSet; findAccounts lists them).
 * @return `numbered`: the accounts without a problem, in their numbers' order, each with its settings by their
 *   single-account names; and the problems.
 */
function numberedAccounts(env: NodeJS.ProcessEnv, keys: readonly string[]): NumberedResult {
	const problems: string[] = [];
	const byNumber = new Map<string, NumberedEntry>();
	for (const key of keys) {
		const match = NUMBERED.exec(key);
		const num = match?.[1];
		const rest = match?.[2];
		// Defensive: findAccounts lists only the keys NUMBERED matches, and both its groups always take part.
		if (num === undefined || rest === undefined) continue;
		if (key !== key.toUpperCase()) {
			problems.push(`${key}: write the numbered account variables in upper case`);
			continue;
		}
		if (!/^(?:[1-9]|1\d|20)$/.test(num)) {
			problems.push(`${key}: accounts are numbered 1 to ${MAX_ACCOUNTS}, without a leading zero`);
			continue;
		}
		const setting = rest === "NAME" ? "NAME" : SUFFIXES.get(rest);
		if (!setting) {
			problems.push(`${key} is not an account setting${serverWideHint(rest) || serverWideHint(`IMAP_${rest}`)}`);
			continue;
		}
		const value = env[key];
		// Defensive: findAccounts lists only the keys that are set.
		if (value === undefined) continue;
		if (!byNumber.has(num)) byNumber.set(num, { env: {}, keys: [] });
		const entry = byNumber.get(num)!;
		if (setting === "NAME") entry.name = String(value).trim();
		else entry.env[setting] = value;
		entry.keys.push(key);
	}
	const accounts: FoundAccount[] = [];
	const numbers = [...byNumber.keys()].sort((a, b) => Number(a) - Number(b));
	const seen = new Map<string, string>();
	for (const num of numbers) {
		const entry = byNumber.get(num);
		// Defensive: num is one of byNumber's keys.
		if (entry === undefined) continue;
		if (entry.name === undefined) {
			problems.push(
				`IMAP_${num}_NAME is not set, but ${someNames(entry.keys)} ${entry.keys.length > 1 ? "are" : "is"}: every numbered account needs a name`,
			);
			continue;
		}
		const nameProblem = accountNameProblem(entry.name);
		if (nameProblem) {
			problems.push(`IMAP_${num}_NAME: ${nameProblem}`);
			continue;
		}
		if (seen.has(entry.name)) {
			problems.push(
				`IMAP_${seen.get(entry.name)}_NAME and IMAP_${num}_NAME are both "${entry.name}": account names must be unique`,
			);
			continue;
		}
		seen.set(entry.name, num);
		accounts.push({
			name: entry.name,
			label: `account "${entry.name}" (IMAP_${num}_*)`,
			prefix: `IMAP_${num}_`,
			env: entry.env,
		});
	}
	return { way: "numbered", accounts, problems };
}

/**
 * The JSON value's kind for a message: null, array, or its typeof.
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
 * The first key that appears twice in one object of a valid JSON text, or null. JSON.parse keeps the last silently,
 * so a second entry for an account (or a second IMAP_HOST in one) would otherwise win without a word. Keys are
 * compared as decoded (`"\u0061"` is `"a"`), in objects at any depth; strings and arrays hold none.
 *
 * @param text A JSON text JSON.parse has accepted (readAccountsFile's, and checkState.ts's state file). Other text is
 *   not supported: the scan ends with the text, but a key that isn't a valid JSON string throws JSON.parse's
 *   SyntaxError.
 * @return The first key seen a second time in the same object; null when no object repeats a key before the text (or a
 *   string without its closing quote) ends.
 */
export function duplicateKey(text: string): string | null {
	const stack: (Set<string> | null)[] = [];
	let expectKey = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === '"') {
			let j = i + 1;
			while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
			if (j >= text.length) return null;
			const top = stack[stack.length - 1];
			if (expectKey && top) {
				// One JSON string, from its opening quote to its closing one, so JSON.parse gives a string.
				const key: string = JSON.parse(text.slice(i, j + 1));
				if (top.has(key)) return key;
				top.add(key);
				expectKey = false;
			}
			i = j;
		} else if (c === "{") {
			stack.push(new Set());
			expectKey = true;
		} else if (c === "[") {
			stack.push(null);
			expectKey = false;
		} else if (c === "}" || c === "]") {
			stack.pop();
			expectKey = false;
		} else if (c === ",") {
			expectKey = Boolean(stack[stack.length - 1]);
		} else if (c === ":") {
			expectKey = false;
		}
	}
	return null;
}

/**
 * The file's bytes, read from one handle: a regular file of at most 1 MiB. It is opened read-only and never waits on
 * a FIFO, and is checked and read from that handle, so a file swapped in after the check is never read, and at most
 * 1 MiB + 1 byte is read even if it grows.
 *
 * @param path The file's absolute path.
 * @param where How a message names the file (`IMAP_ACCOUNTS_FILE "<path>"`).
 * @param id Gets the file's device and file id (bigints), for the attachment check (accountsFileId), once it is known
 *   to be a file.
 * @return The file's bytes. Throws ConfigError starting with `where` when the file does not exist, can't be read (the
 *   system error's code in brackets: EACCES, ENOTDIR), is not a file (a directory or FIFO that opened) or is over 1
 *   MiB.
 */
function readSmallFile(path: string, where: string, id: FileId = {}): Buffer {
	let fd: number | undefined;
	try {
		fd = openSync(path, READ_FILE);
		const st = fstatSync(fd);
		if (!st.isFile()) throw new ConfigError(`${where} is not a file`);
		const big = fstatSync(fd, { bigint: true });
		Object.assign(id, { dev: big.dev, ino: big.ino });
		if (st.size > MAX_ACCOUNTS_FILE_BYTES)
			throw new ConfigError(`${where} is ${st.size} bytes; the most is ${MAX_ACCOUNTS_FILE_BYTES} (1 MiB)`);
		const buf = Buffer.alloc(MAX_ACCOUNTS_FILE_BYTES + 1);
		let length = 0;
		// Bounded: each pass reads at least one byte into the 1 MiB + 1 byte buffer, or ends the loop.
		while (length < buf.length) {
			const n = readSync(fd, buf, length, buf.length - length, length);
			if (n === 0) break;
			length += n;
		}
		if (length > MAX_ACCOUNTS_FILE_BYTES)
			throw new ConfigError(`${where} is over ${MAX_ACCOUNTS_FILE_BYTES} bytes (1 MiB), the most`);
		return buf.subarray(0, length);
	} catch (err) {
		const code = getErrorField(err, "code");
		if (code === "ENOENT") throw new ConfigError(`${where} does not exist`, { cause: err });
		if (code) throw new ConfigError(`${where} can't be read (${code})`, { cause: err });
		throw err;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

/**
 * On Linux and macOS, why someone other than this user could change `path`, as OpenSSH checks its own files (2.3
 * audit, AC4 and ST8), or null: its real path, and every folder above it, must be owned by this user or root and not be
 * writable by group or others. A folder above it with the sticky bit (/tmp) may be writable by others when root or this
 * user owns it: no one else can then rename or replace what is in it. When the path as given goes through a symlink,
 * the folders that hold each of its steps count too (2.3 review): whoever may write one could replace the link, or a
 * folder on the way, with their own. Each real path is checked once, and each walk ends at the root.
 *
 * @param path The path as given (IMAP_ACCOUNTS_FILE, or IMAP_STATE_DIR for checkState.ts).
 * @param options For the tests: `platform` (process.platform), `uid` (this user's: process.getuid()), `realpath`
 *   (realpathSync.native) and `stat` (statSync).
 * @return `{ problem, at }`, `at` being the folder above it at fault (null for the path itself): "is owned by another
 *   user", "is writable by group or others", or "can't be checked (CODE)" when a stat, or the real path of a folder
 *   holding a step, fails. Null when nothing is wrong; on Windows, which has no such modes (docs/reference/
 *   configuration.md says to check the file's ACL), and where there is no uid; and for a path that can't be resolved (missing: the caller's own
 *   check says so). Throws TypeError when `options` is null.
 */
export function othersMayWrite(
	path: string,
	{
		platform = process.platform,
		uid = process.getuid?.(),
		realpath = realpathSync.native,
		stat = statSync,
	}: OthersMayWriteOptions = {},
): WriteProblem | null {
	if (platform === "win32" || typeof uid !== "number") return null;
	let real: string;
	try {
		real = realpath(path);
	} catch {
		return null;
	}
	const checked = new Set<string>();
	/** The first problem of `start` and every folder above it (each real path checked once: its folders were too). */
	const chain = (start: string): WriteProblem | null => {
		for (let p = start; !checked.has(p); p = posix.dirname(p)) {
			checked.add(p);
			const at = p === real ? null : p;
			let st: StatLike;
			try {
				st = stat(p);
			} catch (err) {
				return { problem: `can't be checked (${getErrorField(err, "code") || "error"})`, at };
			}
			if (st.uid !== 0 && st.uid !== uid) return { problem: "is owned by another user", at };
			const sticky = at !== null && st.isDirectory() && (st.mode & 0o1000) !== 0;
			if ((st.mode & 0o022) !== 0 && !sticky) return { problem: "is writable by group or others", at };
			if (posix.dirname(p) === p) return null;
		}
		return null;
	};
	const found = chain(real);
	if (found || real === path) return found;
	for (let step = path; posix.dirname(step) !== step; step = posix.dirname(step)) {
		const holder = posix.dirname(step);
		let p: string;
		try {
			p = realpath(holder);
		} catch (err) {
			return { problem: `can't be checked (${getErrorField(err, "code") || "error"})`, at: holder };
		}
		const problem = chain(p);
		if (problem) return problem;
	}
	return null;
}

/** The advice after othersMayWrite: what to change. */
export const OWNER_ONLY_ADVICE =
	"only your user (or root) may own it and every folder above it, and only the owner may write them (chmod go-w)";

/**
 * IMAP_ACCOUNTS_FILE: an absolute path to UTF-8 JSON, `{ "accounts": { "<name>": { "<setting>": value } } }`, the
 * settings by their single-account names, each of its type (string, number, boolean), no passwords. Every account's
 * settings are checked and turned into the strings the variables would hold, so config.ts applies the same defaults
 * and checks. On Linux and macOS the file, and every folder above it, must be writable only by its owner, this user or
 * root (othersMayWrite): it decides which host each stored password is sent to. A problem stops here: the file is all
 * or nothing.
 *
 * @param path IMAP_ACCOUNTS_FILE, trimmed.
 * @return `file`: `file` is the path, for the check against every ATTACHMENT_DIR (insideAttachmentDirProblems), and `fileId`
 *   the file's device and file id as read (empty when it was refused before that), so it is never attached, even moved
 *   into an outbox/ later (attachmentFolder.ts); every account when there is no problem, else none and the problems.
 *   Throws nothing: every failure is a problem.
 */
function readAccountsFile(path: string): FileResult {
	const where = `IMAP_ACCOUNTS_FILE "${path}"`;
	const fileId: FileId = {};
	/** The result for a file that can't be used: no accounts, and why. */
	const fail = (problem: string): FileResult => ({
		way: "file",
		file: path,
		fileId,
		accounts: [],
		problems: [problem],
	});
	const badPath = pathProblem(path);
	if (badPath) return fail(`${where} ${badPath}`);
	const writable = othersMayWrite(path);
	if (writable) {
		const what = writable.at ? `: the folder "${writable.at}" above it ${writable.problem}` : ` ${writable.problem}`;
		return fail(`${where}${what}; someone else could point its accounts at their own server: ${OWNER_ONLY_ADVICE}`);
	}
	let text: string;
	try {
		const data = readSmallFile(path, where, fileId);
		try {
			text = new TextDecoder("utf-8", { fatal: true }).decode(data).replace(/^\uFEFF/, "");
		} catch {
			return fail(`${where} is not UTF-8 text`);
		}
	} catch (err) {
		// readSmallFile throws ConfigErrors, each with its message.
		return fail(String(getErrorField(err, "message")));
	}
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch (err) {
		// Only where: the parser's message may quote the file's text.
		const at = /at position (\d+)(?: \(line (\d+) column (\d+)\))?/.exec(String(getErrorField(err, "message")));
		const place = at ? (at[2] ? ` at line ${at[2]} column ${at[3]}` : ` at character ${at[1]}`) : "";
		return fail(`${where} is not valid JSON${place}`);
	}
	const twice = duplicateKey(text);
	if (twice !== null) return fail(`${where}: the key ${quoted(twice)} appears twice in one object`);
	const shape = `${where} must hold { "accounts": { "<name>": { "IMAP_HOST": "...", ... } } }`;
	if (!isPlainObject(json)) return fail(shape);
	const extra = Object.keys(json).filter((k) => k !== "accounts");
	if (extra.length) return fail(`${where}: unknown key ${quoted(extra[0])} (the file holds only "accounts")`);
	if (!isPlainObject(json.accounts)) return fail(shape);
	const entries = Object.entries(json.accounts);
	if (!entries.length) return fail(`${where} lists no accounts`);
	if (entries.length > MAX_ACCOUNTS)
		return fail(`${where} lists ${entries.length} accounts; the most is ${MAX_ACCOUNTS}`);
	const problems: string[] = [];
	const accounts: FoundAccount[] = [];
	for (const [name, settings] of entries) {
		const nameProblem = accountNameProblem(name);
		if (nameProblem) {
			problems.push(`IMAP_ACCOUNTS_FILE: ${nameProblem}`);
			continue;
		}
		const label = `account "${name}" (IMAP_ACCOUNTS_FILE)`;
		if (!isPlainObject(settings)) {
			problems.push(`${label} must be an object of settings (got ${kindOf(settings)})`);
			continue;
		}
		// Only a key that passes every check below, so an account setting, gets a value here.
		const accountEnv: Record<string, string> = {};
		let ok = true;
		for (const [key, value] of Object.entries(settings)) {
			const type: SettingType | null = isSettingName(key) ? ACCOUNT_SETTINGS[key] : null;
			let problem: string | null = null;
			if (type === "password") {
				problem = `${key} is not allowed in the file (no passwords in it): set ${key}_CREDENTIAL to a stored credential's name`;
			} else if (!type) {
				problem = `unknown setting ${quoted(key)}${serverWideHint(key)}`;
			} else if (kindOf(value) !== type) {
				problem = `${key} must be a ${type} (got ${kindOf(value)})`;
			} else if (type === "number" && !Number.isSafeInteger(value)) {
				// Checked here as well as by config.ts, which would name a large value as text writes it ("1e+21"). Only a value
				// too large is told the limit; a negative or fractional one (-1e21, -1.5) is told what config.ts says.
				// The typeof is for the compiler: the value's kind is the setting's, a number.
				const limit =
					typeof value === "number" && value > Number.MAX_SAFE_INTEGER ? ` of at most ${Number.MAX_SAFE_INTEGER}` : "";
				const zero = ZERO_SETTINGS.has(key) ? "0 or " : "";
				problem = `${key} must be ${zero}a positive whole number${limit} (got ${quoted(value)})`;
			}
			if (problem) {
				problems.push(`${label}: ${problem}`);
				ok = false;
				continue;
			}
			accountEnv[key] = String(value);
		}
		if (ok) accounts.push({ name, label, prefix: null, env: accountEnv });
	}
	return { way: "file", file: path, fileId, accounts: problems.length ? [] : accounts, problems };
}

/**
 * A pattern for settings' names in a message, longest first so IMAP_PASSWORD never matches inside IMAP_PASSWORD_CREDENTIAL; a
 * quoted value ("...", JSON-escaped) is matched whole first, so a setting name inside someone's value isn't found.
 *
 * @param names The settings.
 * @return The pattern, for all matches; its first group has the name, and nothing for a quoted value.
 */
export const settingPattern = (names: readonly string[]): RegExp =>
	new RegExp(`"(?:[^"\\\\]|\\\\.)*"|\\b(${[...names].sort((a, b) => b.length - a.length).join("|")})\\b`, "g");

/** Every setting's single-account name in a message. */
const SETTING_NAMES = settingPattern(Object.keys(ACCOUNT_SETTINGS));

/**
 * A problem with one account, as startup prints it: its label first, and in the numbered way each setting named by
 * that account's variable (IMAP_HOST -> IMAP_2_HOST). The single account's problems are unchanged.
 *
 * @param account The account's config (config.ts's validateConfig and prepareAttachments, index.ts's password step):
 *   its `label` and, in the numbered way, its `prefix`.
 * @param message The problem, naming settings by their single-account names.
 * @return The message as it is when the account has no label (the single account); else the label, ": ", and the
 *   message, in which each setting name outside a quoted value is the account's numbered variable when it has a
 *   prefix. Throws TypeError when `account` is null or undefined.
 */
export function accountProblem(account: LabelledAccount, message: string): string {
	if (!account.label) return message;
	const n = account.prefix ? account.prefix.slice(5, -1) : null;
	return `${account.label}: ${n ? message.replace(SETTING_NAMES, (match: string, setting: string | undefined) => (setting ? numberedName(n, setting) : match)) : message}`;
}

/**
 * The path as compared: resolved, without a trailing separator, and without case where the file system ignores it.
 *
 * @param path The folder or file, relative or absolute.
 * @return The path resolved, in lower case on Windows and macOS.
 */
function comparable(path: string): string {
	const p = resolvePath(path);
	return process.platform === "win32" || process.platform === "darwin" ? p.toLowerCase() : p;
}

/**
 * The forms a folder or a file is compared in: as written (resolved) and its real path; for one that doesn't exist (a
 * new IMAP_LOG_FILE), its folder's real path with its name.
 *
 * @param path The folder or file.
 * @return Its comparable path, then its real path's when it, or its folder, can be resolved.
 */
function forms(path: string): string[] {
	const out = [comparable(path)];
	const { native } = realpathSync;
	for (const real of [() => native(path), () => join(native(dirname(path)), basename(path))]) {
		try {
			out.push(comparable(real()));
			break;
		} catch {
			// Missing: the setting's own check reports it.
		}
	}
	return out;
}

/**
 * Whether a comparable path is a folder's, or inside it.
 *
 * @param p The path.
 * @param root The folder.
 * @return True when `p` is `root` or below it; false otherwise (a folder whose name has root's as a prefix is not).
 */
const within = (p: string, root: string): boolean =>
	p === root || p.startsWith(root.endsWith(pathSep) ? root : root + pathSep);

/**
 * Whether two paths name one file, as written or by real path. Two hard links are two files here.
 *
 * @param a One path.
 * @param b The other.
 * @return True when they do; false otherwise.
 */
export function isSamePath(a: string, b: string): boolean {
	const own = forms(a);
	return forms(b).some((form) => own.includes(form));
}

/**
 * IMAP_ACCOUNTS_FILE (2.3 audit, AC3), IMAP_LOG_FILE (B61) or AUDIT_LOG_DIR (B88) inside an account's ATTACHMENT_DIR: a file there could be
 * attached from outbox/ and mailed out, with every account's hosts, users, credential names and switches or with the
 * log, so startup refuses it, as it refuses a SIGNATURE_FILE there. Compared as written and by real path, as
 * crossAccountProblems compares the folders.
 *
 * @param setting The setting's name.
 * @param file Its path; undefined or null when it isn't set.
 * @param accounts Every account's config: its label and its ATTACHMENT_DIR (only an absolute one is compared).
 * @return A problem for each account whose ATTACHMENT_DIR holds the file; none when the file is unset or relative.
 */
export function insideAttachmentDirProblems(
	setting: "IMAP_ACCOUNTS_FILE" | "IMAP_LOG_FILE" | "AUDIT_LOG_DIR",
	file: string | undefined | null,
	accounts: readonly AttachmentAccount[],
): string[] {
	if (!file || !isAbsolute(file)) return [];
	const own = forms(file);
	return accounts
		.filter((a): a is AccountWithDir => !!a.attachmentDir && isAbsolute(a.attachmentDir))
		.filter((a) => forms(a.attachmentDir).some((dir) => own.some((f) => within(f, dir))))
		.map(
			(a) =>
				`${setting} "${file}" is inside ${a.label ? `${a.label}'s ` : ""}ATTACHMENT_DIR "${a.attachmentDir}": keep it outside every ` +
				"attachment folder, since a file there can be attached and mailed out",
		);
}

/**
 * IMAP_STATE_DIR in an account's received/ or outbox/ (3.0's audit): an attachment saved as state.json would be taken for
 * the marks, and the marks could be mailed out. The rest of ATTACHMENT_DIR no tool reads or writes.
 *
 * @param stateDir IMAP_STATE_DIR; null when it isn't set.
 * @param accounts Every account's config: its label and its ATTACHMENT_DIR (only an absolute one is compared).
 * @return A problem for each account in whose folders it is, as written or by real path; it names no path.
 */
export function stateInAttachmentsProblems(stateDir: string | null, accounts: readonly AttachmentAccount[]): string[] {
	if (!stateDir || !isAbsolute(stateDir)) return [];
	const own = forms(stateDir);
	return accounts
		.filter((a): a is AccountWithDir => !!a.attachmentDir && isAbsolute(a.attachmentDir))
		.filter((a) =>
			["received", "outbox"].some((name) =>
				forms(join(a.attachmentDir, name)).some((dir) => own.some((f) => within(f, dir))),
			),
		)
		.map(
			(a) =>
				`IMAP_STATE_DIR is in the received/ or outbox/ of ${a.label ? `${a.label}'s ` : ""}ATTACHMENT_DIR, where a saved ` +
				"attachment could take the place of the marks: choose another folder",
		);
}

/**
 * The check between accounts (B21): no two accounts share or nest an ATTACHMENT_DIR (each outbox/ and received/
 * belongs to one account). A SIGNATURE_FILE inside another account's ATTACHMENT_DIR is the account's own problem
 * (readSignature, given every other account's folder).
 *
 * @param accounts Every account's config: its label and its ATTACHMENT_DIR (only an absolute one is compared).
 * @return A problem for each pair whose folders are the same or one inside the other, as written or by real path, in
 *   the accounts' order; none when each folder is its own.
 */
export function crossAccountProblems(accounts: readonly AttachmentAccount[]): string[] {
	const problems: string[] = [];
	const withDir = accounts.filter((a): a is AccountWithDir => !!a.attachmentDir && isAbsolute(a.attachmentDir));
	for (let i = 0; i < withDir.length; i++) {
		for (let j = i + 1; j < withDir.length; j++) {
			const [a, b] = [withDir[i], withDir[j]];
			// Defensive: i and j are below withDir's length, and filter leaves no holes.
			if (a === undefined || b === undefined) continue;
			const fa = forms(a.attachmentDir);
			const fb = forms(b.attachmentDir);
			if (fa.some((x) => fb.some((y) => within(x, y) || within(y, x)))) {
				problems.push(
					`${a.label} and ${b.label}: ATTACHMENT_DIR "${a.attachmentDir}" and "${b.attachmentDir}" are the same folder ` +
						"or one is inside the other: give each account a folder of its own",
				);
			}
		}
	}
	return problems;
}
