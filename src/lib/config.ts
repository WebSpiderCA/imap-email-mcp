/**
 * IMAP Email MCP Server (Enterprise Fork): the environment read into a config (loadConfig), IMAP_TOOLS's groups
 * (toolSelection), the startup checks (validateConfig) and the attachment folders made at startup (prepareAttachments).
 *
 * Several accounts (B21): with only the single-account variables, the config is today's, one account named `default`.
 * With an accounts file or numbered variables (accounts.ts finds them), it is `{ accounts: [...], ...server-wide }`:
 * each account a config of today's shape (its own settings and the server-wide ones), which is all a handler is
 * given, so no handler can read another account's settings or password. Of the other accounts it has only their
 * attachment folders' paths and their addresses.
 *
 * @license MIT
 */

import { join } from "node:path";

import type { AccountConfig, Config, LogLevel, ToolConfig, ToolName } from "../types/index.ts";
import {
	accountProblem,
	crossAccountProblems,
	findAccounts,
	insideAttachmentDirProblems,
	isSamePath,
	stateInAttachmentsProblems,
} from "./accounts.ts";
import { attachmentFolders, checkAttachmentDir } from "./attachmentFolder.ts";
import { auditDirProblem, AUDIT_VAR } from "./auditLog.ts";
import { STATE_FILE, stateDirProblem } from "./checkState.ts";
import { ownAddresses } from "./compose.ts";
import { logFileNames, logFileProblem } from "./logFile.ts";
import { LOG_LEVELS, Logger } from "./logger.ts";
import { ownForm, parseSender, quotedSender, senderAddress } from "./recipients.ts";
import { readSignature } from "./signatureFile.ts";
import { LOCK_FOLDER } from "./stateLock.ts";
import { MAX_CHARS_CEILING, MIN_CHARS } from "./validation.ts";

/** A kind of password that can be set twice (as a password and as a credential name): IMAP's or SMTP's. */
type PasswordKind = AccountConfig["passwordConflicts"][number];

/** An IMAP_TOOLS group's name: TOOL_GROUPS' keys, derived from it, so a group added there is one here. */
type ToolGroup = keyof typeof TOOL_GROUPS;

/**
 * A setting that turns tools on: the config key (read on a ToolConfig, so any account's switch with several accounts)
 * and the setting as the startup error names it.
 */
type ToolSetting = { key: "allowSend" | "attachmentDir"; label: string };

/**
 * IMAP_TOOLS resolved (toolSelection): `names` the tools exposed; `requested` every tool it names (groups expanded),
 * typed as text since a call's name (any string) is looked up in it; `problems` the startup errors; `notes` the groups
 * that add no tool.
 */
type ToolSelection = {
	names: ReadonlySet<ToolName>;
	requested: ReadonlySet<string>;
	problems: string[];
	notes: string[];
};

/** configProblems' options: `account` the per-account checks, `server` the server-wide ones; both true by default. */
type ProblemsOptions = { account?: boolean; server?: boolean };

/** MAX_ATTACHMENT_BYTES' default: 25 MiB (26,214,400 bytes), as MAX_SEND_BYTES. */
const DEFAULT_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** The largest MAX_ATTACHMENT_BYTES: 100 MiB. An attachment is held in memory (once, as its chunks) until it is complete. */
const MAX_ATTACHMENT_CEILING = 100 * 1024 * 1024;

/** MAX_RECEIVED_BYTES' default: 1 GiB in received/ altogether. */
const DEFAULT_RECEIVED_BYTES = 1024 * 1024 * 1024;

/**
 * A switch from the environment, off by default (ALLOW_SEND, ALLOW_PERMANENT_DELETE, PDF_TEXT): true, yes, on or 1 turns it on;
 * false, no, off or 0 leaves it off (any case, trimmed); anything else is reported by validateConfig.
 *
 * @param env The environment (or one account's settings).
 * @param name The variable.
 * @param invalid The settings that were not valid: a line naming the variable, the values it takes and its value as
 *   written is added when it is none of them.
 * @return True for true, yes, on or 1; else false. Throws TypeError when the value can't be made text (outside its
 *   type).
 */
function envSwitch(env: NodeJS.ProcessEnv, name: string, invalid: string[]): boolean {
	const raw = env[name];
	if (raw === undefined || raw === null || String(raw).trim() === "") return false;
	const v = String(raw).trim();
	if (/^(1|true|yes|on)$/i.test(v)) return true;
	if (!/^(0|false|no|off)$/i.test(v))
		invalid.push(`${name} must be true, yes, on or 1, or false, no, off or 0 (got "${raw}")`);
	return false;
}

/**
 * Report a TLS setting that only the exact text `false` turns off (IMAP_TLS, SMTP_SECURE, *_TLS_REJECT_UNAUTHORIZED)
 * when it is neither that, `true` (any case, trimmed) nor blank. `False` is reported, not taken as `false`: until 3.0
 * it left the protection on, and an upgrade must not turn it off without a word.
 *
 * @param env The environment (or one account's settings).
 * @param name The variable.
 * @param invalid The settings that were not valid: a line naming the variable, the values it takes and its value as
 *   written is added. Throws TypeError when the value can't be made text (outside its type).
 */
function checkTlsSetting(env: NodeJS.ProcessEnv, name: string, invalid: string[]): void {
	const raw = env[name];
	if (raw === undefined || raw === null || raw === "false") return;
	if (["", "true"].includes(String(raw).trim().toLowerCase())) return;
	invalid.push(`${name} must be true, or exactly false (lower case, no spaces) (got "${raw}")`);
}

/** The settings checkTlsSetting checks. test/tls.test.ts lets this list be read by loadOne's one loop, nowhere else. */
const TLS_SETTINGS = [
	"IMAP_TLS",
	"SMTP_SECURE",
	"IMAP_TLS_REJECT_UNAUTHORIZED",
	"SMTP_TLS_REJECT_UNAUTHORIZED",
] as const;

/**
 * true or false (any case) from the environment, blank for the default; anything else is reported by validateConfig.
 *
 * @param env The environment (or one account's settings).
 * @param name The variable.
 * @param fallback The result when the variable is unset, null or blank, or neither true nor false.
 * @param invalid The settings that were not valid: a line naming the variable and its value as written is added when
 *   it is neither true nor false.
 * @return True or false as written; else the fallback. Throws TypeError when the value can't be made text (outside its
 *   type).
 */
function envTrueFalse(env: NodeJS.ProcessEnv, name: string, fallback: boolean, invalid: string[]): boolean {
	const raw = env[name];
	if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
	const v = String(raw).trim().toLowerCase();
	if (v === "true" || v === "false") return v === "true";
	invalid.push(`${name} must be true or false (got "${raw}")`);
	return fallback;
}

/** The highest port there is. */
const MAX_PORT = 65535;

/** The longest a Node timer takes, in ms (about 24.8 days): with a longer one it fires at once. */
const MAX_TIMEOUT = 2147483647;

/**
 * A positive whole number from the environment, or 0 where `min` allows it; anything else is reported by validateConfig.
 *
 * @param env The environment (or one account's settings).
 * @param name The variable.
 * @param fallback The result when the variable is unset, null or blank, or not such a number.
 * @param invalid The settings that were not valid: a line naming the variable and its value as written is added when
 *   it is not one written in digits (trimmed): 1e3, 0x10, 1.5 and -1 are not, nor is 0 unless `min` is 0; or is over `max`.
 * @param max The largest number it takes (Number.MAX_SAFE_INTEGER by default).
 * @param min The smallest: 1 by default, or 0 for a setting that 0 turns off.
 * @return The number; else the fallback. Throws TypeError when the value can't be made text (outside its type).
 */
function envInt(
	env: NodeJS.ProcessEnv,
	name: string,
	fallback: number,
	invalid: string[],
	max: number = Number.MAX_SAFE_INTEGER,
	min: 0 | 1 = 1,
): number {
	const raw = env[name];
	if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
	const text = String(raw).trim();
	const n = Number(text);
	if (!/^\d+$/.test(text) || !Number.isSafeInteger(n) || n < min) {
		invalid.push(
			min
				? `${name} must be a positive whole number (got "${raw}")`
				: `${name} must be 0 or a positive whole number (got "${raw}")`,
		);
		return fallback;
	}
	if (n > max) {
		invalid.push(`${name} must be at most ${max} (got "${raw}")`);
		return fallback;
	}
	return n;
}

/**
 * A text from the environment, such as a password, as written (never trimmed); blank (empty or only white space) is unset.
 *
 * @param env The environment (or one account's settings).
 * @param name The variable.
 * @return The text as written; undefined when unset, null or blank. Throws TypeError when the value can't be made
 *   text (outside its type).
 */
function envText(env: NodeJS.ProcessEnv, name: string): string | undefined {
	const raw = env[name];
	if (raw === undefined || raw === null || String(raw).trim() === "") return undefined;
	return raw;
}

/**
 * A credential name (or a host) from the environment (trimmed); blank is unset.
 *
 * @param env The environment (or one account's settings).
 * @param name The variable.
 * @return The value, trimmed; null when unset, null or blank. Throws TypeError when the value can't be made text
 *   (outside its type).
 */
function envName(env: NodeJS.ProcessEnv, name: string): string | null {
	const raw = env[name];
	if (raw === undefined || raw === null || String(raw).trim() === "") return null;
	return String(raw).trim();
}

/**
 * IMAP_LOG_LEVEL (B61): one of LOG_LEVELS, in any case, trimmed; anything else is reported by validateConfig.
 *
 * @param env The environment (or one account's settings).
 * @param invalid The settings that were not valid: a line naming the variable, the values it takes and its value as
 *   written is added when it is none of them.
 * @return The level; null when unset, null, blank or none of them.
 */
function envLogLevel(env: NodeJS.ProcessEnv, invalid: string[]): LogLevel | null {
	const value = envName(env, "IMAP_LOG_LEVEL");
	if (value === null) return null;
	const level = LOG_LEVELS.find((name) => name === value.toLowerCase());
	if (!level) invalid.push(`IMAP_LOG_LEVEL must be error, warn, info or debug (got "${env.IMAP_LOG_LEVEL}")`);
	return level ?? null;
}

/** The most entries IGNORE_SENDERS takes (B24). */
export const MAX_IGNORE_SENDERS = 50;

/** The longest IGNORE_SENDERS entry, in characters (an address is at most 254). */
const MAX_IGNORE_ENTRY = 254;

/**
 * What is wrong with one IGNORE_SENDERS entry (trimmed), or null. Never its text: the message names its position.
 *
 * @param entry The entry, trimmed.
 * @return The problem, to follow "IGNORE_SENDERS entry <n>": empty, over MAX_IGNORE_ENTRY characters (code points), a
 *   control character or line break, a space, a quote, or a leading backslash, the first that applies; null when the
 *   entry is fine.
 */
function ignoreEntryProblem(entry: string): string | null {
	if (!entry) return "is empty (two commas together, or one at the start or end)";
	if ([...entry].length > MAX_IGNORE_ENTRY) return `is over ${MAX_IGNORE_ENTRY} characters`;
	if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(entry)) return "holds a control character or a line break";
	if (/\s/u.test(entry)) return "holds a space";
	if (/["']/.test(entry)) return "holds a quote";
	// imapflow sends a value made of a backslash and atom characters bare, as it sends a flag (\Seen), and the server
	// answers BAD to FROM \Seen: every listing of the account would fail (2.3 audit, ST7). Anything else is quoted.
	if (entry.startsWith("\\")) return "starts with a backslash";
	return null;
}

/**
 * AUTHSERV_ID (B76): the name that the account's mail server writes at the start of its Authentication-Results headers.
 *
 * @param env The account's settings.
 * @param invalid The problems found so far, which gets a line for a value that can't be such a name.
 * @return The name, in lower case; undefined when unset, blank or invalid.
 */
function envAuthservId(env: NodeJS.ProcessEnv, invalid: string[]): string | undefined {
	const name = envName(env, "AUTHSERV_ID")?.toLowerCase();
	if (name === undefined || /^[a-z0-9](?:[a-z0-9._-]{0,251}[a-z0-9])?$/.test(name)) return name;
	invalid.push(
		"AUTHSERV_ID must be the name before the first semicolon of your mail server's own Authentication-Results header, such as mx.example.com",
	);
	return undefined;
}

/**
 * IGNORE_SENDERS (B24, D33): the From substrings the account's listings leave out, comma-separated, each trimmed; null
 * when unset or blank. A bad entry or more than MAX_IGNORE_SENDERS is reported by validateConfig, naming the entry by
 * its position, never its text; the list is then null.
 *
 * @param env The environment (or one account's settings).
 * @param invalid The settings that were not valid: a line is added for too many entries, or one for each bad entry
 *   (numbered from 1).
 * @return The entries, trimmed, in order; null when unset, null or blank, when there are too many, or when any entry is
 *   bad. Throws TypeError when the value can't be made text (outside its type).
 */
function envIgnoreSenders(env: NodeJS.ProcessEnv, invalid: string[]): string[] | null {
	const raw = env.IGNORE_SENDERS;
	if (raw === undefined || raw === null || String(raw).trim() === "") return null;
	const entries = String(raw)
		.split(",")
		.map((s) => s.trim());
	if (entries.length > MAX_IGNORE_SENDERS) {
		invalid.push(`IGNORE_SENDERS has ${entries.length} entries; the most is ${MAX_IGNORE_SENDERS}`);
		return null;
	}
	const problems = entries
		.map((entry, i): [number, string | null] => [i + 1, ignoreEntryProblem(entry)])
		.filter(([, problem]) => problem);
	for (const [n, problem] of problems) invalid.push(`IGNORE_SENDERS entry ${n} ${problem}`);
	return problems.length ? null : entries;
}

/** SEND_LIMIT's default (B87): the owner's choice (D46), more than one person writes in an hour. */
const DEFAULT_SEND_LIMIT = 30;

/** The highest SEND_LIMIT: the times of as many emails are kept. More than that is no limit, which is 0. */
const MAX_SEND_LIMIT = 10_000;

/** The most addresses SEND_AS takes (B90): the error for another address lists each. */
export const MAX_SEND_AS = 20;

/** What separates SEND_AS's entries: a comma outside a quoted name. */
const SEND_AS_ENTRY = /(?:"(?:[^"\\]|\\.)*"|[^",])+/g;

/**
 * SEND_AS (B90): the addresses the account may send as beside EMAIL_FROM's, comma-separated, each with a name if wanted. A
 * bad entry is reported by validateConfig by its position, never its text; the list is then null.
 *
 * @param env The account's settings.
 * @param invalid The problems found so far, which gets a line for each bad entry, or for too many.
 * @return The addresses with their names ("" for none), in order; null when unset, blank or bad.
 */
function envSendAs(env: NodeJS.ProcessEnv, invalid: string[]): AccountConfig["sendAs"] {
	const raw = envText(env, "SEND_AS");
	if (raw === undefined) return null;
	const entries = raw.match(SEND_AS_ENTRY) ?? [];
	if (entries.length > MAX_SEND_AS) {
		invalid.push(`SEND_AS has ${entries.length} addresses; the most is ${MAX_SEND_AS}`);
		return null;
	}
	// A comma more than there are entries is an empty one, and what the pattern leaves out is a quote without its pair.
	if (entries.join(",") !== raw || entries.some((entry) => !entry.trim())) {
		invalid.push(
			"SEND_AS has an empty entry (two commas together, or one at the start or end) or a double quote without its pair",
		);
		return null;
	}
	const found: NonNullable<AccountConfig["sendAs"]> = [];
	const known = new Set<string>();
	for (const [i, entry] of entries.entries()) {
		try {
			const { name, address } = parseSender(quotedSender(entry.trim()));
			if (known.has(ownForm(address))) invalid.push(`SEND_AS entry ${i + 1} is there twice`);
			else found.push({ name, address });
			known.add(ownForm(address));
		} catch {
			// The parser's error quotes the entry, which a startup message doesn't.
			invalid.push(`SEND_AS entry ${i + 1} isn't one address, such as sales@example.com or Sales <sales@example.com>`);
		}
	}
	return found.length === entries.length ? found : null;
}

/** The most folders MOVE_TARGETS takes (B105): the tools' descriptions name each. */
export const MAX_MOVE_TARGETS = 50;

/** One of MOVE_TARGETS's entries with the comma before it: the first gets one too. A comma in an entry in double quotes is part of it. */
const MOVE_TARGETS_ENTRY = /,(\s*"[^"]*"\s*(?=,|$)|[^,]*)/g;

/**
 * MOVE_TARGETS (B105): the only folders that mail may be moved to, comma-separated, each trimmed. One in double quotes is taken as it
 * is between them, for a name with a comma in it or a space at its start or end. Set but empty, it is reported:
 * a mistake must never mean every folder.
 *
 * @param env The environment (or one account's settings).
 * @param invalid The settings that were not valid: a line is added for an empty list, for too many entries, or for each bad
 *   entry, by its position.
 * @return The folders, in order; null when unset, and when it isn't valid (validateConfig then stops the server).
 */
function envMoveTargets(env: NodeJS.ProcessEnv, invalid: string[]): string[] | null {
	const raw = env.MOVE_TARGETS;
	if (raw === undefined || raw === null) return null;
	const written = [...`,${raw}`.matchAll(MOVE_TARGETS_ENTRY)].map(([, entry = ""]) => entry);
	if (!written.some((entry) => entry.replaceAll('"', "").trim())) {
		invalid.push(
			"MOVE_TARGETS is empty: name the folders that mail may be moved to, or remove the setting to allow all",
		);
		return null;
	}
	if (written.length > MAX_MOVE_TARGETS) {
		invalid.push(`MOVE_TARGETS has ${written.length} entries; the most is ${MAX_MOVE_TARGETS}`);
		return null;
	}
	const before = invalid.length;
	const entries = written.map((entry, i): string => {
		const trimmed = entry.trim();
		const name = /^"([^"]*)"$/.exec(trimmed)?.[1] ?? trimmed;
		// Before the trimming, which would take a line break at the end away and leave another name.
		if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(entry)) {
			invalid.push(`MOVE_TARGETS entry ${i + 1} holds a control character or a line break`);
		} else if (!name) {
			invalid.push(`MOVE_TARGETS entry ${i + 1} is empty (two commas together, or one at the start or end)`);
		}
		return name;
	});
	return invalid.length > before ? null : entries;
}

/** The account the single-account variables make (B21, D34 2). */
const DEFAULT_ACCOUNT = "default";

/**
 * The config: the single account's, as it always was, or with an accounts file or numbered variables `{ way,
 * accounts, invalid, ...server-wide }`. Each account is read by loadOne from its own settings (under their
 * single-account names, so every default and check is the same), then given the server-wide settings; nothing is
 * inherited from another account or from the single-account variables (set together, they are an error). Only each
 * value's form is checked here (validateConfig reports `invalid` and the rest), and no password is read from a stored
 * credential (index.ts's resolvePasswords does that after validateConfig).
 *
 * @param env The environment: process.env by default, or a test's.
 * @return The single account's AccountConfig; or, with an accounts file, numbered variables or more than one way set,
 *   a ServerConfig: `way`, `invalid` (findAccounts' problems, then the server-wide settings'), `accounts` (each one's
 *   config with the server-wide settings, its name, label and prefix, the other accounts' ATTACHMENT_DIRs and addresses
 *   and, from a file, the file's path and id), the file's path (from a file) and the server-wide settings. Throws
 *   TypeError when `env` is null, or (outside its type) a value in it can't be made text or SMTP_SAVE_SENT is a truthy
 *   value other than text (a falsy one, such as false or 0, gives auto).
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
	// IMAP_ACCOUNTS_FILE: the accounts file's absolute path (accounts.ts reads it).
	const found = findAccounts(env, env.IMAP_ACCOUNTS_FILE);
	if (found.way === "single") {
		const config = loadOne(env);
		config.logger = new Logger([config.imap, config.smtp], config.log);
		return config;
	}
	// The server-wide settings, read from the environment once (loadOne reads only those, as it is given only those).
	const server = loadOne(Object.fromEntries(SERVER_WIDE.filter((k) => env[k] !== undefined).map((k) => [k, env[k]])));
	const shared = {
		maxBodyChars: server.maxBodyChars,
		maxAttachmentBytes: server.maxAttachmentBytes,
		tools: server.tools,
		stateDir: server.stateDir,
		auditDir: server.auditDir,
		log: server.log,
	};
	const accounts = found.accounts.map(({ name, label, prefix, env: settings }): AccountConfig => ({
		...loadOne(settings),
		...shared,
		name,
		label,
		prefix,
	}));
	// A login that isn't an address ("jsmith") says nothing about mail in another account, so it is left out.
	const addresses = new Map(accounts.map((a) => [a, [...ownAddresses(a)].filter((address) => address.includes("@"))]));
	const logger = new Logger(
		accounts.flatMap(({ imap, smtp }) => [imap, smtp]),
		server.log,
	);
	// Each account's SIGNATURE_FILE is checked against every other account's ATTACHMENT_DIR at every compose, as against
	// its own (readSignature): a list of paths, nothing else of the other accounts.
	for (const account of accounts) {
		account.logger = logger;
		account.otherAttachmentDirs = accounts
			.filter((a): a is AccountConfig & { attachmentDir: string } => a !== account && !!a.attachmentDir)
			.map((a) => a.attachmentDir);
		// Mail from the owner's other accounts isn't a stranger's (B67): a list of addresses, nothing else of those
		// accounts, and never sent to this account's server (D55).
		account.otherOwnAddresses = [
			...new Set([...addresses].flatMap(([other, list]) => (other === account ? [] : list))),
		];
		// The accounts file is never attached (2.3 audit, AC3): readOutboxFile refuses the file it names, and the file read
		// at startup (its device and file id), wherever it is now. Only the file way has `file` (`in` narrows to it).
		if ("file" in found && found.file)
			Object.assign(account, { accountsFile: found.file, accountsFileId: found.fileId });
	}
	return {
		way: found.way,
		invalid: [...found.problems, ...server.invalid],
		accounts,
		...("file" in found && found.file ? { accountsFile: found.file } : {}),
		...shared,
		logger,
	};
}

/** The server-wide settings' variables (accounts.ts's SERVER_WIDE_SETTINGS but the file's own path). */
const SERVER_WIDE = [
	"MAX_BODY_CHARS",
	"MAX_ATTACHMENT_BYTES",
	"IMAP_TOOLS",
	"IMAP_STATE_DIR",
	"IMAP_LOG_LEVEL",
	"IMAP_LOG_FILE",
	"IMAP_LOG_CONTENT",
	"AUDIT_LOG_DIR",
];

/**
 * The config's accounts: each one's config (the single account's config is itself).
 *
 * @param config The config (loadConfig's).
 * @return A ServerConfig's `accounts`, as they are (the same array); else a new array holding the single account's
 *   config. Throws TypeError when `config` is null or undefined.
 */
export const accountsOf = (config: Config): AccountConfig[] => config.accounts ?? [config];

/**
 * An account's name: the single account is `default`.
 *
 * @param account The account's config.
 * @return Its `name`; `default` when that is null or undefined (the single account). Throws TypeError when `account`
 *   is null or undefined.
 */
export const accountName = (account: Pick<AccountConfig, "name">): string => account.name ?? DEFAULT_ACCOUNT;

/**
 * What the tool list is built from (B21, D41): with several accounts, a tool is listed when at least one account
 * allows it, so the switches are "any account's". Only the switches and the server-wide settings; `attachmentDir` is
 * true, not a path, so this is never a config a handler could use. The single account's config is itself.
 *
 * @param config The config (loadConfig's).
 * @return The single account's config, as it is (the same object); with several accounts a new ToolView: the
 *   server-wide settings, IMAP_STATE_DIR as whether it is set, ALLOW_SEND, ALLOW_PERMANENT_DELETE, PDF_TEXT, IGNORE_SENDERS
 *   (non-empty) and ATTACHMENT_DIR as whether any account has them, whether there is more than one account, the MAX_RECEIVED_BYTES of the accounts with
 *   ATTACHMENT_DIR (the smallest when they differ; Infinity when none has it) and, only when they differ,
 *   `receivedLimit` naming each one's. Throws TypeError when `config` is null or undefined.
 */
export function toolView(config: Config): ToolConfig {
	if (!config.accounts) return config;
	const { accounts } = config;
	const withDir = accounts.filter((a) => a.attachmentDir);
	const limits = [...new Set(withDir.map((a) => a.maxReceivedBytes))];
	const listed = accounts.flatMap((a) => (a.moveTargets ? [{ account: accountName(a), folders: a.moveTargets }] : []));
	const hasOneList =
		listed.length === accounts.length && new Set(listed.map(({ folders }) => JSON.stringify(folders))).size === 1;
	return {
		tools: config.tools,
		maxBodyChars: config.maxBodyChars,
		maxAttachmentBytes: config.maxAttachmentBytes,
		// list_emails' new_only and mark_checked (B23): true, not the path.
		stateDir: Boolean(config.stateDir),
		// The reason that move_email, mark_email and delete_email take (B88).
		auditDir: Boolean(config.auditDir),
		allowSend: accounts.some((a) => a.allowSend),
		allowPermanentDelete: accounts.some((a) => a.allowPermanentDelete),
		// The moving tools' sentence on MOVE_TARGETS (B105): one list when it is every account's.
		moveTargets: hasOneList ? (listed[0]?.folders ?? null) : null,
		accountMoveTargets: hasOneList ? [] : listed,
		// list_emails' and search_emails' ignore-list sentence (2.3 review): true when any account has IGNORE_SENDERS, not the list.
		anyIgnoreSenders: accounts.some((a) => (a.ignoreSenders?.length ?? 0) > 0),
		// The composing tools' from (B90).
		sendAs: accounts.some((a) => a.sendAs),
		// unanswered's word on the other accounts' mail (B67).
		severalAccounts: accounts.length > 1,
		attachmentDir: withDir.length > 0,
		// download_attachment's as_text (B83).
		pdfText: accounts.some((a) => a.pdfText),
		// With one limit, limits[0] is that limit: an account's maxReceivedBytes, a number.
		maxReceivedBytes: limits.length === 1 ? (limits[0] as number) : Math.min(...limits),
		// download_attachment's description, when the accounts' MAX_RECEIVED_BYTES differ.
		receivedLimit:
			limits.length > 1
				? `each account's MAX_RECEIVED_BYTES (${withDir.map((a) => `${a.name}: ${a.maxReceivedBytes}`).join(", ")} bytes)`
				: undefined,
	};
}

/**
 * One account's config from its settings under their single-account names, with every default and check of the
 * single account. A value that isn't valid is listed in `invalid` (and its default used) for validateConfig to
 * report; nothing is read from disk or a credential store.
 *
 * @param env The environment, one account's settings, or only the server-wide settings (loadConfig's three uses).
 * @return The account's config: `invalid`, `passwordConflicts`, `imap`, `smtp`, `from`, the switches, `saveSent` (any
 *   text until validateConfig has passed), `folders`, the limits, the paths as written (null when unset or blank),
 *   `ignoreSenders`, `hideAutomated`, `tools`, `stateDir` and `log`. Throws TypeError when `env` is null or undefined, or
 *   (outside its type) a value in it can't be made text or SMTP_SAVE_SENT is a truthy value other than text (a falsy
 *   one, such as false or 0, gives auto).
 */
function loadOne(env: NodeJS.ProcessEnv): AccountConfig {
	const invalid: string[] = [];
	const imapUser = envText(env, "IMAP_USER");
	const smtpUser = envText(env, "SMTP_USER");
	const from = envText(env, "EMAIL_FROM");
	// A password is used as written, but one that is blank (only white space) is unset, as a blank credential name is.
	const imapPass = envText(env, "IMAP_PASSWORD");
	const smtpPass = envText(env, "SMTP_PASSWORD");
	// A stored credential's name, read by index.ts at startup (credentials.ts) when the password itself isn't set.
	const imapCredential = envName(env, "IMAP_PASSWORD_CREDENTIAL");
	const smtpCredential = envName(env, "SMTP_PASSWORD_CREDENTIAL");
	// Both hosts are trimmed, and a blank one is unset, as the other settings' blanks are (a blank IMAP_HOST is then
	// reported missing).
	const imapHost = envName(env, "IMAP_HOST") ?? undefined;
	const smtpHostSet = envName(env, "SMTP_HOST");
	const smtpHost = smtpHostSet || imapHost;
	// SMTP may use the IMAP password only when it is the IMAP host (2.1.1, CR10): SMTP_HOST unset, or the same name.
	const sameHost = !smtpHostSet || smtpHostSet.toLowerCase() === String(imapHost ?? "").toLowerCase();
	// IMAP_AUTH_TIMEOUT is the 1.x name, kept as a fallback (a blank IMAP_CONNECTION_TIMEOUT is unset).
	const connectionTimeoutVar =
		envName(env, "IMAP_CONNECTION_TIMEOUT") !== null ? "IMAP_CONNECTION_TIMEOUT" : "IMAP_AUTH_TIMEOUT";
	for (const name of TLS_SETTINGS) checkTlsSetting(env, name, invalid);
	return {
		invalid,
		// Both a password and a credential name set: reported by validateConfig as ambiguous.
		passwordConflicts: [
			Boolean(imapPass) && imapCredential && "IMAP",
			Boolean(smtpPass) && smtpCredential && "SMTP",
		].filter((kind): kind is PasswordKind => Boolean(kind)),
		imap: {
			host: imapHost,
			port: envInt(env, "IMAP_PORT", 993, invalid, MAX_PORT),
			secure: env.IMAP_TLS !== "false",
			user: imapUser,
			pass: imapPass,
			passCredential: imapCredential,
			rejectUnauthorized: env.IMAP_TLS_REJECT_UNAUTHORIZED !== "false",
			// With IMAP_TLS=false: log in only after STARTTLS has upgraded the connection.
			requireTls: envTrueFalse(env, "IMAP_REQUIRE_TLS", true, invalid),
			connectionTimeout: envInt(env, connectionTimeoutVar, 15000, invalid, MAX_TIMEOUT),
			socketTimeout: envInt(env, "IMAP_SOCKET_TIMEOUT", 300000, invalid, MAX_TIMEOUT),
		},
		smtp: {
			host: smtpHost,
			port: envInt(env, "SMTP_PORT", 465, invalid, MAX_PORT),
			secure: env.SMTP_SECURE !== "false",
			user: smtpUser ?? imapUser,
			// SMTP falls back to the IMAP password, unless it names its own credential or is another host (validateConfig
			// then stops the server when sending is on); resolvePasswords fills in the rest.
			pass: smtpPass || (smtpCredential || !sameHost ? undefined : imapPass),
			passCredential: smtpCredential,
			hasOwnPassword: Boolean(smtpPass) || Boolean(smtpCredential),
			sharesImapPassword: sameHost,
			rejectUnauthorized: env.SMTP_TLS_REJECT_UNAUTHORIZED !== "false",
			// With SMTP_SECURE=false: authenticate and send only after STARTTLS has upgraded the connection.
			requireTls: envTrueFalse(env, "SMTP_REQUIRE_TLS", true, invalid),
		},
		from: from === undefined ? (smtpUser ?? imapUser) : quotedSender(from),
		sendAs: envSendAs(env, invalid),
		sendLimit: envInt(env, "SEND_LIMIT", DEFAULT_SEND_LIMIT, invalid, MAX_SEND_LIMIT, 0),
		replyFromAlias: envTrueFalse(env, "REPLY_FROM_ALIAS", false, invalid),
		allowSend: envSwitch(env, "ALLOW_SEND", invalid),
		allowPermanentDelete: envSwitch(env, "ALLOW_PERMANENT_DELETE", invalid),
		saveSent: (envName(env, "SMTP_SAVE_SENT") ?? "auto").toLowerCase(),
		folders: {
			drafts: envText(env, "IMAP_DRAFTS_FOLDER") ?? null,
			sent: envText(env, "IMAP_SENT_FOLDER") ?? null,
			trash: envText(env, "IMAP_TRASH_FOLDER") ?? null,
		},
		// The only folders that mail may be moved to (B105, moveTargets.ts).
		moveTargets: envMoveTargets(env, invalid),
		maxBodyChars: envInt(env, "MAX_BODY_CHARS", 20000, invalid),
		// The operator's setting, as written: it must be an absolute path (2.1.1, CR7), so the client's working directory
		// (a cloned repository, say) can never choose the file. validateConfig and readSignature refuse a relative one.
		signatureFile:
			env.SIGNATURE_FILE !== undefined && String(env.SIGNATURE_FILE).trim() !== ""
				? String(env.SIGNATURE_FILE).trim()
				: null,
		// The attachment folder (D3), as the operator wrote it: validateConfig requires an absolute path.
		pdfText: envSwitch(env, "PDF_TEXT", invalid),
		attachmentDir:
			env.ATTACHMENT_DIR !== undefined && String(env.ATTACHMENT_DIR).trim() !== ""
				? String(env.ATTACHMENT_DIR).trim()
				: null,
		maxAttachmentBytes: envInt(env, "MAX_ATTACHMENT_BYTES", DEFAULT_ATTACHMENT_BYTES, invalid),
		// The most received/ may hold, in bytes (2.1.1, FS2): download_attachment refuses a file that would pass it.
		maxReceivedBytes: envInt(env, "MAX_RECEIVED_BYTES", DEFAULT_RECEIVED_BYTES, invalid),
		// IGNORE_SENDERS and HIDE_AUTOMATED (B24): what list_emails and search_emails leave out for this account.
		ignoreSenders: envIgnoreSenders(env, invalid),
		hideAutomated: envTrueFalse(env, "HIDE_AUTOMATED", false, invalid),
		// Which headers about an email's sender are the mail server's own (B76, senderChecks.ts).
		authservId: envAuthservId(env, invalid),
		spamHeaders: envTrueFalse(env, "SPAM_HEADERS", false, invalid),
		// IMAP_TOOLS (B16, D26): the tool names and groups to expose, as written (trimmed, blank entries dropped); null
		// when unset or blank, which is every tool the other settings allow. toolSelection reads it.
		tools:
			env.IMAP_TOOLS !== undefined && String(env.IMAP_TOOLS).trim() !== ""
				? String(env.IMAP_TOOLS)
						.split(",")
						.map((s) => s.trim())
						.filter(Boolean)
				: null,
		// IMAP_STATE_DIR (B23, D41): where list_emails' new_only keeps what was marked checked, as the operator wrote it
		// (validateConfig requires an absolute path); null when unset or blank, which leaves new_only and mark_checked out.
		stateDir:
			env.IMAP_STATE_DIR !== undefined && String(env.IMAP_STATE_DIR).trim() !== ""
				? String(env.IMAP_STATE_DIR).trim()
				: null,
		// AUDIT_LOG_DIR (B88): an absolute path, as validateConfig requires; null when unset or blank.
		auditDir: envName(env, "AUDIT_LOG_DIR"),
		log: {
			level: envLogLevel(env, invalid),
			file: envName(env, "IMAP_LOG_FILE"),
			content: envTrueFalse(env, "IMAP_LOG_CONTENT", false, invalid),
		},
	};
}

/**
 * IMAP_TOOLS's groups (B16, D26). A group adds the tools it names that the other settings allow; every tool is in
 * exactly one group. ToolName (src/types/index.ts) and ToolGroup are derived from it, so a tool or group added here is
 * one there.
 */
export const TOOL_GROUPS = {
	read: ["list_folders", "list_emails", "get_email", "search_emails", "get_thread", "sender_stats", "check_account"],
	organise: ["move_email", "mark_email", "delete_email", "create_folder", "copy_email"],
	drafts: ["list_drafts", "get_draft", "create_draft", "update_draft"],
	send: ["send_email", "send_draft"],
	attachments: ["list_attachments", "download_attachment", "save_email"],
} as const;

/** The settings a tool may need: the config key that turns it on, and the setting as the startup error names it. */
const SETTING_SEND: ToolSetting = { key: "allowSend", label: "ALLOW_SEND=true" };

/** list_attachments' and save_email's setting: ATTACHMENT_DIR (the account's path, or true in a ToolView). download_attachment gives images and texts without it (B82, B83). */
const SETTING_ATTACHMENTS: ToolSetting = { key: "attachmentDir", label: "ATTACHMENT_DIR" };

/**
 * The tools that exist only with a setting on, and which setting. A new gated tool must be added here too (the test
 * "IMAP_TOOLS agrees with the other settings on which tools exist" fails otherwise).
 */
const TOOL_NEEDS: Partial<Record<ToolName, ToolSetting>> = {
	send_email: SETTING_SEND,
	send_draft: SETTING_SEND,
	list_attachments: SETTING_ATTACHMENTS,
	save_email: SETTING_ATTACHMENTS,
};

/**
 * Whether an IMAP_TOOLS entry (lower case) is one of TOOL_GROUPS' groups: its own keys only, so `constructor` or
 * `__proto__` is not a group.
 *
 * @param key The entry, in lower case.
 * @return True when TOOL_GROUPS has the key as its own; false otherwise.
 */
const isToolGroup = (key: string): key is ToolGroup => Object.hasOwn(TOOL_GROUPS, key);

/**
 * Whether an IMAP_TOOLS entry (lower case) is one of the tools.
 *
 * @param all Every tool, from TOOL_GROUPS (toolSelection makes the list once per call).
 * @param key The entry, in lower case.
 * @return True when the list holds it; false otherwise.
 */
const isListedTool = (all: readonly string[], key: string): key is ToolName => all.includes(key);

/**
 * Whether the settings other than IMAP_TOOLS allow the tool (ALLOW_SEND, ATTACHMENT_DIR).
 *
 * @param config The single account's config, or the ToolView of several (any account's switch).
 * @param name The tool to look up in TOOL_NEEDS.
 * @return True for a tool TOOL_NEEDS doesn't list, or whose setting is set (truthy); false otherwise.
 */
function toolAllowed(config: ToolConfig, name: ToolName): boolean {
	return !Object.hasOwn(TOOL_NEEDS, name) || Boolean(config[TOOL_NEEDS[name]!.key]);
}

/**
 * IMAP_TOOLS resolved (B16, D26), or null when it is unset (every tool the other settings allow). It only narrows:
 * `names` are the tools exposed, those it names that the other settings allow; `requested` every tool it names (groups
 * expanded), so a call to one it doesn't name is refused as unknown; `problems` the startup errors (an unknown name,
 * a tool named one by one whose setting is off, a list that leaves no tool); `notes` the groups that add no tool.
 * Entries match in any case; an unknown one is quoted as written (JSON), never matched in part.
 *
 * @param server The config (loadConfig's): with several accounts, a tool is allowed when any account allows it.
 * @return Null when `tools` is null (IMAP_TOOLS unset or blank; a list left empty, such as " , ", is not null and
 *   gives the no-tool problem); else `names`, `requested`, `problems` (the unknown entries first, in one line with
 *   every group and tool; then each tool named alone whose setting is off; or, only when there is no other problem and
 *   no tool is left, one line saying so with the notes) and `notes` (each group whose every tool's setting is off,
 *   once, in the order named). Throws TypeError when `server` is null or undefined, or (outside its type) an entry
 *   isn't text.
 */
export function toolSelection(server: Config): ToolSelection | null {
	if (!server.tools) return null;
	// With several accounts, a tool is allowed when any account allows it (B21, D41).
	const config = toolView(server);
	const all: ToolName[] = Object.values(TOOL_GROUPS).flat();
	const requested = new Set<ToolName>();
	const unknown: string[] = [];
	const problems: string[] = [];
	const notes = new Set<string>();
	// toolView keeps `tools` as it is, so this is the list just checked; `?? []` only tells the compiler so.
	for (const entry of config.tools ?? []) {
		const key = entry.toLowerCase();
		if (isToolGroup(key)) {
			for (const name of TOOL_GROUPS[key]) requested.add(name);
			if (TOOL_GROUPS[key].every((name) => !toolAllowed(config, name))) {
				// toolAllowed is false only for a tool TOOL_NEEDS lists, so its setting is always found here.
				notes.add(`${key} adds no tool without ${TOOL_NEEDS[TOOL_GROUPS[key][0]]?.label}`);
			}
		} else if (isListedTool(all, key)) {
			requested.add(key);
			if (!toolAllowed(config, key)) problems.push(`IMAP_TOOLS: ${key} needs ${TOOL_NEEDS[key]?.label}`);
		} else {
			unknown.push(JSON.stringify(entry));
		}
	}
	if (unknown.length) {
		problems.unshift(
			`IMAP_TOOLS: unknown tool or group ${unknown.join(", ")}. Groups: ${Object.keys(TOOL_GROUPS).join(", ")}; ` +
				`tools: ${all.join(", ")}`,
		);
	}
	const names = new Set([...requested].filter((name) => toolAllowed(config, name)));
	if (!problems.length && !names.size) {
		problems.push(
			`IMAP_TOOLS leaves no tool to expose${notes.size ? ` (${[...notes].join("; ")})` : ""}: name at least one`,
		);
	}
	return { names, requested, problems, notes: [...notes] };
}

/**
 * The startup problems, each a line for the operator; none means the server may start. With several accounts: every
 * account's (each named), the checks between them, then the server-wide ones; nothing has been read or made yet.
 * Nothing is created here: SIGNATURE_FILE is read, and ATTACHMENT_DIR (with its outbox/ and received/ where they
 * exist) and IMAP_STATE_DIR are checked; prepareAttachments and the first mark_checked make the folders.
 *
 * @param config The config (loadConfig's).
 * @return The problems, in order; empty when the server may start. With several accounts: `invalid` (findAccounts'
 *   problems and the server-wide settings'), each account's (accountProblem names it), the checks between the
 *   accounts' ATTACHMENT_DIRs, IMAP_ACCOUNTS_FILE inside one, then the server-wide checks. A failing SIGNATURE_FILE or
 *   ATTACHMENT_DIR check is its error's message. Throws TypeError when `config`, an account or its `imap` or `smtp` is
 *   null or undefined, or (outside its type) a field isn't of its type (Node's, for an IMAP_STATE_DIR that isn't text).
 */
export function validateConfig(config: Config): string[] {
	if (!config.accounts) return configProblems(config);
	const problems = [...config.invalid];
	for (const account of config.accounts) {
		problems.push(...configProblems(account, { server: false }).map((p) => accountProblem(account, p)));
	}
	problems.push(...crossAccountProblems(config.accounts));
	problems.push(...insideAttachmentDirProblems("IMAP_ACCOUNTS_FILE", config.accountsFile, config.accounts));
	problems.push(...configProblems(config, { account: false }));
	return problems;
}

/**
 * One config's problems, in the order they have always been listed: `account` the per-account checks, `server` the
 * server-wide ones (IMAP_TOOLS, MAX_BODY_CHARS, MAX_ATTACHMENT_BYTES, IMAP_STATE_DIR, IMAP_LOG_FILE, AUDIT_LOG_DIR). The single
 * account's config has both. validateConfig gives a ServerConfig only with `account` false, so the per-account checks
 * that read an account's settings also check `!config.accounts`, which is true for every account's config.
 *
 * @param config An account's config, or a ServerConfig for its server-wide checks.
 * @param options `account` and `server`: which checks run; both by default.
 * @return The problems: the missing IMAP_HOST, IMAP_USER and password; a password set twice; a credential name starting
 *   with "-" or holding NUL; `invalid`; IMAP_TOOLS' problems; MAX_BODY_CHARS outside MIN_CHARS to MAX_CHARS_CEILING;
 *   SMTP_SAVE_SENT not auto, true or false; sending to another SMTP host without its own password, or without an address to send from; SIGNATURE_FILE's
 *   error; MAX_ATTACHMENT_BYTES over 100 MiB; IMAP_STATE_DIR's problem; IMAP_LOG_FILE's (logProblems); AUDIT_LOG_DIR's;
 *   ATTACHMENT_DIR's error. Throws as validateConfig does, and TypeError when `options` is null.
 */
function configProblems(config: Config, { account = true, server = true }: ProblemsOptions = {}): string[] {
	const problems: string[] = [];
	if (account && !config.accounts) {
		const missing: string[] = [];
		if (!config.imap.host) missing.push("IMAP_HOST");
		if (!config.imap.user) missing.push("IMAP_USER");
		if (!config.imap.pass && !config.imap.passCredential) missing.push("IMAP_PASSWORD (or IMAP_PASSWORD_CREDENTIAL)");
		// An accounts file's settings are keys, not variables.
		const what = config.label && !config.prefix ? "settings" : "environment variables";
		if (missing.length) problems.push(`Missing required ${what}: ${missing.join(", ")}`);
		for (const kind of ["IMAP", "SMTP"] as const) {
			if (!config.passwordConflicts?.includes(kind)) continue;
			problems.push(`${kind}_PASSWORD and ${kind}_PASSWORD_CREDENTIAL are both set: set only one`);
		}
		for (const [variable, name] of [
			["IMAP_PASSWORD_CREDENTIAL", config.imap.passCredential],
			["SMTP_PASSWORD_CREDENTIAL", config.smtp.passCredential],
		]) {
			if (name && (name.startsWith("-") || name.includes("\0"))) {
				problems.push(`${variable} must not start with "-" or contain a NUL character`);
			}
		}
	}
	// The server-wide part of a config with several accounts has its own invalid list (validateConfig adds it).
	if (account) problems.push(...(config.invalid || []));
	if (server) {
		problems.push(...(toolSelection(config)?.problems || []));
		if (config.maxBodyChars < MIN_CHARS || config.maxBodyChars > MAX_CHARS_CEILING) {
			problems.push(`MAX_BODY_CHARS must be from ${MIN_CHARS} to ${MAX_CHARS_CEILING} (got ${config.maxBodyChars})`);
		}
	}
	if (account && !config.accounts) {
		if (!isSaveSent(config.saveSent)) {
			problems.push(`SMTP_SAVE_SENT must be auto, true or false (got "${config.saveSent}")`);
		}
		if (config.allowSend && !config.smtp.sharesImapPassword && !config.smtp.hasOwnPassword) {
			// The IMAP password is never sent to another host (2.1.1, CR10).
			problems.push(
				`SMTP_HOST "${config.smtp.host}" is not IMAP_HOST, so the IMAP password is not sent to it: set SMTP_PASSWORD or ` +
					"SMTP_PASSWORD_CREDENTIAL (it may name the same credential as IMAP_PASSWORD_CREDENTIAL), or leave SMTP_HOST unset " +
					"to send through IMAP_HOST",
			);
		}
		// Without a login there is no sender either, which is reported as missing already.
		if (config.allowSend && config.imap.user && !senderAddress(config.from)) {
			problems.push(
				"EMAIL_FROM must hold an address while ALLOW_SEND is on, such as Your Name <you@example.com> (when it isn't set, the " +
					"sender is SMTP_USER or IMAP_USER, which must then be an address)",
			);
		}
		if (config.replyFromAlias && !config.sendAs && !config.invalid.some((line) => line.startsWith("SEND_AS"))) {
			problems.push("REPLY_FROM_ALIAS=true needs SEND_AS, the addresses that a reply may be from");
		}
		if (config.signatureFile) {
			try {
				readSignature(config, { showPath: true });
			} catch (err) {
				// readSignature throws only Errors (its own and Node's).
				problems.push(err instanceof Error ? err.message : String(err));
			}
		}
	}
	if (server && config.maxAttachmentBytes > MAX_ATTACHMENT_CEILING) {
		problems.push(
			`MAX_ATTACHMENT_BYTES must be at most ${MAX_ATTACHMENT_CEILING} (100 MiB) (got ${config.maxAttachmentBytes})`,
		);
	}
	if (server && config.stateDir) {
		// Only checked: the folder is created on the first mark_checked (B23), so a startup that fails makes nothing.
		const problem = stateDirProblem(config.stateDir);
		problems.push(...(problem ? [problem] : stateInAttachmentsProblems(config.stateDir, accountsOf(config))));
	}
	if (server) problems.push(...logProblems(config));
	if (server && config.auditDir) {
		const problem = auditDirProblem(config.auditDir);
		const inside = insideAttachmentDirProblems(AUDIT_VAR, config.auditDir, accountsOf(config));
		problems.push(...(problem ? [problem] : inside));
	}
	if (account && !config.accounts && config.attachmentDir) {
		// Only checked (ATTACHMENT_DIR, and outbox/ and received/ where they exist): nothing is created in it here, since
		// the passwords are read after this and may still stop the server (B12, CO12). prepareAttachments creates them.
		try {
			checkAttachmentDir(config.attachmentDir, { subfolders: true });
		} catch (err) {
			// checkAttachmentDir throws only Errors (its own and Node's).
			problems.push(err instanceof Error ? err.message : String(err));
		}
	}
	return problems;
}

/**
 * IMAP_LOG_FILE's problems (B61). Only checked: index.ts makes the file once nothing else can stop the server.
 *
 * @param config The config (loadConfig's).
 * @return logFileProblem's; else one for each ATTACHMENT_DIR it is in, and one when a name the log takes
 *   (logFileNames) is a file another setting names, which the log would then be written into, replace or remove. None
 *   when it isn't set.
 */
function logProblems(config: Config): string[] {
	const { file } = config.log;
	if (file === null) return [];
	const problem = logFileProblem(file);
	if (problem) return [problem];
	const accounts = accountsOf(config);
	const taken: [setting: string, path: string | null | undefined][] = [
		["IMAP_ACCOUNTS_FILE", config.accountsFile],
		...accounts.map((a): [string, string | null] => ["SIGNATURE_FILE", a.signatureFile]),
		...[STATE_FILE, LOCK_FOLDER].map((name): [string, string | null] => [
			"IMAP_STATE_DIR",
			config.stateDir && join(config.stateDir, name),
		]),
	];
	const clash = taken.find(([, path]) => path && logFileNames(file).some((name) => isSamePath(name, path)));
	return [
		...insideAttachmentDirProblems("IMAP_LOG_FILE", file, accounts),
		...(clash ? [`IMAP_LOG_FILE "${file}" is a file ${clash[0]} uses: give the log a file of its own`] : []),
	];
}

/**
 * SMTP_SAVE_SENT's values: `auto` saves a copy of a sent message to Sent unless the provider files one itself, `true`
 * always saves one, `false` never does. SaveSent is derived from it, so a value added here is one there.
 */
const SAVE_SENT_VALUES = ["auto", "true", "false"] as const;

/**
 * SMTP_SAVE_SENT's values (SAVE_SENT_VALUES). validateConfig refuses any other value, so the server starts only with
 * one of these; send.ts reads it. Shared through src/types/index.ts, which re-exports it.
 */
export type SaveSent = (typeof SAVE_SENT_VALUES)[number];

/**
 * Whether SMTP_SAVE_SENT (trimmed, lower case) is one of its values.
 *
 * @param value The config's `saveSent`.
 * @return True for auto, true or false (as written: the case is lowered by loadOne); false otherwise.
 */
function isSaveSent(value: string): value is SaveSent {
	// Read as a list of strings, so any text can be looked up: the same includes on the same values.
	const values: readonly string[] = SAVE_SENT_VALUES;
	return values.includes(value);
}

/**
 * The last step of startup, once validateConfig found nothing and the passwords are read (B12, CO12): ATTACHMENT_DIR's
 * outbox/ and received/ created if missing, and the real paths the tools use found, once. Returns the problems (a
 * folder that can't be created or isn't a real folder inside ATTACHMENT_DIR), like validateConfig. Without
 * ATTACHMENT_DIR, nothing. A server made without it (the tests) finds them on the first tool call that needs them.
 *
 * @param config The config (loadConfig's), after validateConfig and resolvePasswords.
 * @return The problems: attachmentFolders' error message for each account whose folders failed (named by
 *   accountProblem with several accounts); empty when every account's folders are ready or none has ATTACHMENT_DIR.
 *   Throws TypeError when `config` or an account is null or undefined.
 */
export function prepareAttachments(config: Config): string[] {
	if (config.accounts)
		return config.accounts.flatMap((account) => prepareAttachments(account).map((p) => accountProblem(account, p)));
	if (!config.attachmentDir) return [];
	try {
		attachmentFolders(config);
		return [];
	} catch (err) {
		// attachmentFolders throws only Errors (its own and Node's).
		return [err instanceof Error ? err.message : String(err)];
	}
}
