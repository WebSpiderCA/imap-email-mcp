/**
 * IMAP Email MCP Server (Enterprise Fork): the types two or more modules share (D37), so each is written once. Types
 * only: every import here is `import type`, so nothing of this file is left at runtime but an empty module.
 *
 * A type only one module uses stays at the top of that module (`AGENTS.md`).
 *
 * @license MIT
 */

import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";

import type { ACCOUNT_SETTINGS } from "../lib/accounts.ts";
import type { TOOL_GROUPS } from "../lib/config.ts";
import type { SpecialFolder } from "../lib/imapClient.ts";
import type { Logger, LogLevel } from "../lib/logger.ts";

// The fixed value sets that several modules share, as string-literal unions.

/**
 * Every tool the server can list, grouped as IMAP_TOOLS's groups are (config.ts's TOOL_GROUPS): read, organise,
 * drafts, send, attachments. Derived from TOOL_GROUPS' values, so a tool added there is one here. Produced by the tool
 * definitions in tools/*.ts; read by config.ts (TOOL_GROUPS, TOOL_NEEDS), server.ts (every tool's handler, the
 * per-account switches) and index.ts (the startup line's switches).
 */
export type ToolName = (typeof TOOL_GROUPS)[keyof typeof TOOL_GROUPS][number];

/**
 * The special folders found by role: the IMAP_DRAFTS_FOLDER, IMAP_SENT_FOLDER and IMAP_TRASH_FOLDER overrides, then
 * the SPECIAL-USE flag, then the common names (imapClient.ts's resolveSpecialFolder). Derived in imapClient.ts from its
 * role table's keys (SPECIAL), so a role added there is one here. The keys of the config's `folders` (config.ts);
 * asked for by send.ts and thread.ts (sent), tools/drafts.ts and tools/send.ts (drafts) and tools/organise.ts (trash).
 */
export type { SpecialFolder };

/**
 * SMTP_SAVE_SENT's values: `auto` saves a copy of a sent message to Sent unless the provider files one itself, `true`
 * always saves one, `false` never does. Derived in config.ts from its SAVE_SENT_VALUES (validateConfig's list), so a
 * value added there is one here; send.ts reads it.
 */
export type { SaveSent } from "../lib/config.ts";

/** A log line's level: IMAP_LOG_LEVEL's values, derived in logger.ts from its LOG_LEVELS. */
export type { LogLevel };

/**
 * list_emails' and search_emails' `format` (B24): `json` (the default), an object per message, or `compact`, one
 * tab-separated line per message. Parsed by tools/read.ts, passed through search.ts, and made by compact.ts.
 */
export type ListingFormat = "json" | "compact";

/**
 * Where a delete or a move left the original message (move.ts's removeOne and moveOne): `removed` (UID EXPUNGE under
 * UIDPLUS, or MOVE), `flagged-deleted` (only flagged \Deleted, for the user's mail client to purge: no other message is
 * ever expunged), `not-checked` (flagged, or gone already), `not-flagged` (still there, unchanged: do not retry), or `unknown` (the connection was lost meanwhile: do not retry). Derived in move.ts from its SOURCE_MESSAGES'
 * keys (each state's sentence), so a state added there is one here; tools/organise.ts, tools/drafts.ts and
 * tools/send.ts read it.
 */
export type { OriginalState } from "../lib/move.ts";

// Accounts (B21): how the environment configures them, read by accounts.ts before anything else.

/**
 * A per-account setting by its single-account name: accounts.ts's ACCOUNT_SETTINGS' keys, derived from it, so a
 * setting added there is one here. An account found in an accounts file or numbered variables carries its settings
 * under these names, so config.ts reads every account with the same code as the single account.
 */
export type AccountSettingName = keyof typeof ACCOUNT_SETTINGS;

/**
 * One account's settings as text, as the variables would hold them: a numbered variable's value, or an accounts file's
 * value turned into a string once its type was checked. Made by accounts.ts (findAccounts), read by config.ts (loadOne)
 * with the single-account defaults and checks. Only the settings given are present.
 */
export type AccountSettings = Partial<Record<AccountSettingName, string>>;

/** An account found by accounts.ts (findAccounts) for config.ts (loadConfig) to read. */
export type FoundAccount = {
	/** The account's name: lower case, a letter or digit first, at most 32 characters (accounts.ts's ACCOUNT_NAME). */
	name: string;
	/** How a message names the account: `account "work" (IMAP_2_*)`, or `(IMAP_ACCOUNTS_FILE)`. */
	label: string;
	/** The numbered variables' prefix (`IMAP_2_`); null for an account from the accounts file. */
	prefix: string | null;
	/** Its settings under their single-account names. */
	env: AccountSettings;
};

/**
 * The accounts file's device and file id as it was read (fstat with bigint), so the file is never attached, even
 * moved into an outbox/ later (attachmentFolder.ts). Empty when the file was refused before it was opened.
 */
export type FileId = {
	dev?: bigint;
	ino?: bigint;
};

/**
 * findAccounts' result (accounts.ts), read by loadConfig (config.ts). `single`: only the single-account variables (or
 * nothing) are set, and config.ts reads them as it always has. `conflict`: more than one way is set, which is always an
 * error, never an order of precedence (D41). `numbered` and `file`: the accounts found, or none and the problems; the
 * file is all or nothing.
 */
export type FindAccountsResult =
	| { way: "single" }
	| { way: "conflict"; accounts: FoundAccount[]; problems: string[] }
	| { way: "numbered"; accounts: FoundAccount[]; problems: string[] }
	| { way: "file"; file: string; fileId: FileId; accounts: FoundAccount[]; problems: string[] };

// The resolved config (config.ts's loadConfig): the single account's, or the server's with several accounts.

/** The IMAP connection's settings (config.ts's loadOne), as imapClient.ts's withImap opens it. */
type ImapSettings = {
	/** IMAP_HOST, trimmed; undefined when unset or blank (validateConfig reports it missing). */
	host: string | undefined;
	/** IMAP_PORT: 993 by default. */
	port: number;
	/** IMAP_TLS: TLS from the start unless it is `false`. */
	secure: boolean;
	/** IMAP_USER, as written. */
	user: string | undefined;
	/** IMAP_PASSWORD as written (never trimmed), or the stored credential's once resolvePasswords has read it. */
	pass: string | undefined;
	/** IMAP_PASSWORD_CREDENTIAL: a stored credential's name, trimmed; null when unset. */
	passCredential: string | null;
	/** IMAP_TLS_REJECT_UNAUTHORIZED: the certificate is checked unless it is `false`. */
	rejectUnauthorized: boolean;
	/** IMAP_REQUIRE_TLS: with IMAP_TLS=false, log in only after STARTTLS has upgraded the connection (default true). */
	requireTls: boolean;
	/** IMAP_CONNECTION_TIMEOUT (or the 1.x IMAP_AUTH_TIMEOUT), in milliseconds: 15000 by default. */
	connectionTimeout: number;
	/** IMAP_SOCKET_TIMEOUT, in milliseconds: 300000 by default. */
	socketTimeout: number;
	/**
	 * The most time a connection has for all of its work, in ms: only for an account's part of a read across accounts
	 * (server.ts's acrossAccounts), or a test. Undefined: no such limit.
	 */
	readLimit?: number;
};

/** The SMTP connection's settings (config.ts's loadOne), as smtpClient.ts opens it. */
type SmtpSettings = {
	/** SMTP_HOST, trimmed, else IMAP_HOST. */
	host: string | undefined;
	/** SMTP_PORT: 465 by default. */
	port: number;
	/** SMTP_SECURE: TLS from the start unless it is `false`. */
	secure: boolean;
	/** SMTP_USER, else IMAP_USER. */
	user: string | undefined;
	/**
	 * SMTP_PASSWORD, else the IMAP password only when SMTP is the IMAP host and names no credential of its own (2.1.1,
	 * CR10); the stored credential's once resolvePasswords has read it.
	 */
	pass: string | undefined;
	/** SMTP_PASSWORD_CREDENTIAL: a stored credential's name, trimmed; null when unset. */
	passCredential: string | null;
	/** Whether SMTP_PASSWORD or SMTP_PASSWORD_CREDENTIAL is set. */
	hasOwnPassword: boolean;
	/** Whether SMTP_HOST is unset or names IMAP_HOST, the only case where the IMAP password may be sent to it. */
	sharesImapPassword: boolean;
	/** SMTP_TLS_REJECT_UNAUTHORIZED: the certificate is checked unless it is `false`. */
	rejectUnauthorized: boolean;
	/** SMTP_REQUIRE_TLS: with SMTP_SECURE=false, authenticate and send only after STARTTLS (default true). */
	requireTls: boolean;
};

/**
 * Settings only the tests set on a config, to lower a limit or watch a step; never read from the environment, so the
 * server never has them. Each is read where it applies: attachmentFolder.ts, attachments.ts and tools/attachments.ts,
 * matchScan.ts, search.ts, senderStats.ts, server.ts.
 */
type TestSettings = {
	/** Lowers server.ts's ACCOUNT_RESULT_LIMIT, the most messages one call across accounts lists. */
	accountResultLimit?: number;
	/** Lowers matchScan.ts's ATTACHMENT_SCAN_LIMIT, the most messages one call checks for has_attachment or unanswered. */
	attachmentScanLimit?: number;
	/** Lowers search.ts's DATE_FETCH_LIMIT, the most dates all_folders fetches for one folder. */
	dateFetchLimit?: number;
	/** Lowers senderStats.ts's SENDER_SCAN_LIMIT, the most emails one sender_stats call counts. */
	senderScanLimit?: number;
	/** Lowers search.ts's SORT_MESSAGE_LIMIT, the largest folder all_folders asks for UID SORT. */
	sortMessageLimit?: number;
	/** Lowers attachments.ts's MAX_RECEIVED_FILES, the most files received/ may hold. */
	maxReceivedFiles?: number;
	/** Lowers tools/attachments.ts's MAX_DOWNLOAD_CALL_BYTES, the most bytes one download_attachment call saves. */
	downloadCallBytes?: number;
	/** Runs at each step of reading a file from outbox/ (attachmentFolder.ts's readOutboxFile), with the file's name. */
	outboxHook?: (stage: "start" | "checked" | "resolving" | "opened", name: string) => void;
	/** Runs once a file in received/ is created (attachmentFolder.ts's writeReceived), with the name created. */
	receivedHook?: (stage: "created", name: string) => void;
	/** markFromInternet's platform and execFile (attachmentFolder.ts), to test another platform's mark. */
	markOptions?: { platform?: NodeJS.Platform; execFile?: MarkExecFile };
};

/** The log settings (B61), server-wide. */
export type LogSettings = {
	/** IMAP_LOG_LEVEL; null when unset: structured lines then go to the file only, at `info`. */
	level: LogLevel | null;
	/** IMAP_LOG_FILE as written, trimmed; null when unset. validateConfig requires an absolute path. */
	file: string | null;
	/** IMAP_LOG_CONTENT: whether email content is logged. */
	content: boolean;
};

/**
 * The execFile markFromInternet (attachmentFolder.ts) calls to set macOS's quarantine attribute, as it calls it: Node's
 * child_process.execFile, or a test's stand-in that takes the same call. Its result is not read.
 */
type MarkExecFile = (
	file: string,
	args: string[],
	options: { timeout: number; windowsHide: boolean; env: NodeJS.ProcessEnv },
	callback: (err: (Error & { code?: string | number | null }) | null) => void,
) => unknown;

/**
 * One account's config: what a tool handler is given, and no other account's settings or password (B21); with
 * several accounts it knows only the other accounts' ATTACHMENT_DIRs (`otherAttachmentDirs`) and addresses
 * (`otherOwnAddresses`). The single account's config is the whole config and has none of the fields marked "several
 * accounts". Made by config.ts (loadOne, then loadConfig); read by nearly every module (the clients, the tool handlers, credentials.ts, signatureFile.ts,
 * checkState.ts, server.ts, index.ts).
 */
export type AccountConfig = TestSettings & {
	/** The settings that were not valid, each a line for validateConfig to report. */
	invalid: string[];
	/** The kinds with both a password and a credential name set, which validateConfig reports as ambiguous. */
	passwordConflicts: ("IMAP" | "SMTP")[];
	imap: ImapSettings;
	smtp: SmtpSettings;
	/** EMAIL_FROM, else SMTP_USER, else IMAP_USER. */
	from: string | undefined;
	/** SEND_AS (B90): the other addresses that the account may send as; null when unset. */
	sendAs: { name: string; address: string }[] | null;
	/** SEND_LIMIT (B87): the most emails sent in an hour; 0 for no limit. */
	sendLimit: number;
	/** REPLY_FROM_ALIAS (B90): a reply to an email that came to one of them is from it. */
	replyFromAlias: boolean;
	/** ALLOW_SEND: sending tools exist only when true. */
	allowSend: boolean;
	/** ALLOW_PERMANENT_DELETE: delete_email's permanent=true is allowed only when true. */
	allowPermanentDelete: boolean;
	/**
	 * SMTP_SAVE_SENT, trimmed and lower case (`auto` when unset). Any text until validateConfig has passed, which it does
	 * only for a SaveSent value.
	 */
	saveSent: string;
	/** IMAP_DRAFTS_FOLDER, IMAP_SENT_FOLDER, IMAP_TRASH_FOLDER; null when unset (the folder is then found by role). */
	folders: Record<SpecialFolder, string | null>;
	/** MOVE_TARGETS: the only folders that mail may be moved to; null when unset (every folder) or invalid. */
	moveTargets: string[] | null;
	/** MAX_BODY_CHARS: server-wide; 20000 by default. */
	maxBodyChars: number;
	/** SIGNATURE_FILE as written, trimmed; null when unset. validateConfig and readSignature require an absolute path. */
	signatureFile: string | null;
	/** ATTACHMENT_DIR as written, trimmed; null when unset, and then no tool reads or writes a file. */
	attachmentDir: string | null;
	/** PDF_TEXT: download_attachment's as_text reads PDFs too. */
	pdfText: boolean;
	/** MAX_ATTACHMENT_BYTES: server-wide; 25 MiB by default. */
	maxAttachmentBytes: number;
	/** MAX_RECEIVED_BYTES: the most received/ may hold, in bytes; 1 GiB by default. */
	maxReceivedBytes: number;
	/** IGNORE_SENDERS: the From substrings the listings leave out; null when unset, blank or invalid. */
	ignoreSenders: string[] | null;
	/** HIDE_AUTOMATED: hide_automated's default for the listings. */
	hideAutomated: boolean;
	/** AUTHSERV_ID, in lower case: the name in the receiving server's own Authentication-Results; undefined when unset. */
	authservId: string | undefined;
	/** SPAM_HEADERS: whether X-Spam headers are the receiving server's wherever they stand. */
	spamHeaders: boolean;
	/** IMAP_TOOLS: server-wide; the tool names and groups to expose, trimmed; null when unset (every tool allowed). */
	tools: string[] | null;
	/** IMAP_STATE_DIR: server-wide; where list_emails' new_only keeps its state, as written; null when unset. */
	stateDir: string | null;
	/** AUDIT_LOG_DIR (B88): server-wide; the folder of the audit log, as written; null when unset. */
	auditDir: string | null;
	/** Several accounts: the account's name. accountName (config.ts) gives `default` without it. */
	name?: string;
	/** Several accounts: how a message names the account (FoundAccount's `label`). */
	label?: string;
	/** Several accounts: the numbered variables' prefix, or null for an account from the accounts file. */
	prefix?: string | null;
	/** Several accounts: every other account's ATTACHMENT_DIR, which this account's SIGNATURE_FILE must stay out of. */
	otherAttachmentDirs?: string[];
	/**
	 * Several accounts: the other accounts' addresses (each one's ownAddresses with an @, once each), so mail from them
	 * counts as the owner's (compose.ts's ownerAddresses, matchScan.ts's matchScan). A reply's recipients never depend on
	 * them, and they are never sent to a mail server (D55).
	 */
	otherOwnAddresses?: string[];
	/** Several accounts from a file: IMAP_ACCOUNTS_FILE's path, which is never attached (2.3 audit, AC3). */
	accountsFile?: string;
	/** Several accounts from a file: the accounts file's device and file id as read. */
	accountsFileId?: FileId;
	/** The three log settings: server-wide. */
	log: LogSettings;
	/** Where this account's events are logged: one logger for the whole server, made by loadConfig (logger.ts). */
	logger?: Logger;
	/** Never set: so `config.accounts` tells the single account's config from a ServerConfig, as the code does today. */
	accounts?: never;
};

/**
 * The config with several accounts (an accounts file or numbered variables): each account's config, and the
 * server-wide settings once. Made by config.ts's loadConfig; read by config.ts, server.ts and index.ts.
 */
export type ServerConfig = Pick<TestSettings, "accountResultLimit"> & {
	/** How the accounts were configured; `conflict` has no accounts and only its problem. */
	way: Exclude<FindAccountsResult["way"], "single">;
	/** The accounts' problems found by accounts.ts, then the server-wide settings' that were not valid. */
	invalid: string[];
	accounts: AccountConfig[];
	/** IMAP_ACCOUNTS_FILE's path, when the accounts come from it. */
	accountsFile?: string;
	/** MAX_BODY_CHARS. */
	maxBodyChars: number;
	/** MAX_ATTACHMENT_BYTES. */
	maxAttachmentBytes: number;
	/** IMAP_TOOLS, as AccountConfig's `tools`. */
	tools: string[] | null;
	/** IMAP_STATE_DIR, as AccountConfig's `stateDir`. */
	stateDir: string | null;
	/** AUDIT_LOG_DIR, as AccountConfig's `auditDir`. */
	auditDir: string | null;
	/** The three log settings. */
	log: LogSettings;
	/** The server's logger, as every account's `logger`. */
	logger?: Logger;
};

/** loadConfig's result (config.ts): the single account's config, or the server's with several accounts. */
export type Config = AccountConfig | ServerConfig;

/**
 * What the tool list is built from with several accounts (config.ts's toolView): the switches are "any account's",
 * and `attachmentDir` and `stateDir` are true, never a path, so it is never a config a handler could use. Read by the
 * tool definitions in tools/*.ts and by server.ts.
 */
export type ToolView = {
	tools: string[] | null;
	maxBodyChars: number;
	maxAttachmentBytes: number;
	/** Whether IMAP_STATE_DIR is set. */
	stateDir: boolean;
	/** Whether AUDIT_LOG_DIR is set. */
	auditDir: boolean;
	/** Whether any account allows sending. */
	allowSend: boolean;
	/** Whether any account allows permanent delete. */
	allowPermanentDelete: boolean;
	/** MOVE_TARGETS, when every account has the same; else null. */
	moveTargets: string[] | null;
	/** The accounts that have MOVE_TARGETS, each with its folders; none when `moveTargets` has them. */
	accountMoveTargets: { account: string; folders: string[] }[];
	/** Whether any account has IGNORE_SENDERS. */
	anyIgnoreSenders: boolean;
	/** Whether there is more than one account (a file or numbered variables may hold only one). */
	severalAccounts: boolean;
	/** Whether any account has SEND_AS. */
	sendAs: boolean;
	/** Whether any account has ATTACHMENT_DIR. */
	attachmentDir: boolean;
	/** Whether any account has PDF_TEXT. */
	pdfText: boolean;
	/** The accounts' MAX_RECEIVED_BYTES, or the smallest when they differ. */
	maxReceivedBytes: number;
	/** download_attachment's description of each account's MAX_RECEIVED_BYTES when they differ; else undefined. */
	receivedLimit: string | undefined;
};

/**
 * What a tool definition is built from: the single account's config (toolView returns it as it is), or a ToolView.
 * The definitions read a few fields that only one of the two has (moveTargets.ts's moveTargetsHint: `moveTargets` or `accountMoveTargets`; tools/read.ts's hidingHint: `ignoreSenders` or
 * `anyIgnoreSenders`, and `severalAccounts`; tools/attachments.ts's attachmentTools: `receivedLimit` and `downloadCallBytes`), so each side
 * names the other's as never set, and reading one gives undefined.
 */
export type ToolConfig =
	| (AccountConfig & {
			accountMoveTargets?: never;
			anyIgnoreSenders?: never;
			severalAccounts?: never;
			receivedLimit?: never;
	  })
	| (ToolView & { ignoreSenders?: never; downloadCallBytes?: never });

// Tool plumbing: the definitions the tool groups list and the handlers server.ts calls.

/**
 * A tool as tools/list gives it: the MCP SDK's Tool, with one of this server's names and always a description. Made
 * by server.ts's toolDefinitions from the groups' ToolSpecs.
 */
export type ToolDefinition = Tool & { name: ToolName; description: string };

/**
 * A tool as its group defines it (tools/*.ts): a ToolDefinition with its arguments as a zod object, `input`, and for a
 * tool that also returns its result as `structuredContent` the result as one, `output`. server.ts turns them into the
 * `inputSchema` and the `outputSchema` (tools/common.ts's toToolSchema).
 */
export type ToolSpec = Omit<ToolDefinition, "inputSchema" | "outputSchema"> & {
	input: z.ZodObject;
	output?: z.ZodObject;
};

/**
 * A tool's result, checked by the type checker against the tool's `output`: a field `output` gives another type, or
 * requires and the result may lack, is a type error. A field `output` leaves out is not (the schema allows it): the
 * tests find those.
 */
export type Fits<Result extends z.input<Output>, Output extends z.ZodObject> = Result;

/**
 * A call's arguments, as server.ts passes them to a handler: the client's object without `account`. Untrusted:
 * every handler checks each value it reads (validation.ts).
 */
export type ToolArgs = Record<string, unknown>;

/**
 * One tool's arguments, from its zod object: the names it defines, so a misspelt one is a type error. Every value is
 * `unknown` and may be missing, whatever the schema says of it: a call isn't parsed with zod, so only a validator
 * (validation.ts) says what a value is.
 */
export type ArgsOf<Input extends z.ZodObject> = { [Name in keyof Input["shape"]]?: unknown };

/**
 * A tool's handler (the tool groups' `*Handlers`, called by server.ts): given the chosen account's config only, it
 * resolves to the result server.ts prints as JSON (or as it is, when a string; an ImageResult's data, and then its image),
 * or rejects with the error the call
 * reports.
 */
export type ToolHandler = (config: AccountConfig, args: ToolArgs) => Promise<unknown>;

/**
 * One of the reads that may cover several accounts in one call (tools/read.ts's accountReads, B22), as server.ts runs
 * it: given the call's arguments and the server's config (for IMAP_STATE_DIR), it checks the arguments once, before
 * any connection, and returns `limit`, the most messages one account's read lists (0 for list_folders), and `read`,
 * which reads one account as the tool alone would.
 */
export type AccountRead = (
	args: ToolArgs,
	server: Config,
) => { limit: number; read: (config: AccountConfig) => Promise<unknown> };

/**
 * moveMany's result (move.ts): move_email's result with `uids`, as it is. delete_email's with `uids` is the same with
 * `to` renamed `deleted_to` (tools/organise.ts), `Omit<BulkMoveResult, "to"> & { deleted_to: string }`. Each UID's outcome is its own, so there is no per-UID status: each UID is in one
 * list. `moved`: moved. `partial_uids`: copied, but still in the source folder (do not retry). `not_found`: not in the
 * source folder, skipped. `failed`: the reason per UID, "nothing changed" or "its state is unknown". `not_attempted`:
 * left untouched once the connection was lost or the run stopped. The lists hold UIDs in the order given.
 */
export type BulkMoveResult = {
	moved: number[];
	/** Present, and true, only when partial_uids is. */
	partial?: true;
	partial_uids?: number[];
	not_found: number[];
	failed?: Record<number, string>;
	not_attempted?: number[];
	/** The source folder. */
	from: string;
	/** The target folder. */
	to: string;
	/** Each moved or partial UID's UID in the target folder (COPYUID); null when the server gave none for any. */
	new_uids: Record<number, number> | null;
	/** Each moved or partial UID's original, as SOURCE_MESSAGES (move.ts) says it. */
	source_message: Record<number, string>;
};

/** What pdfChild.ts answers of a PDF (B83): its text, or why it has none to give (`slow` is pdfReader.ts's own). */
export type PdfAnswer =
	| {
			/** How many pages the PDF has, and how many were read. */
			pages: number;
			pages_read: number;
			text: string;
			/** Whether some of the text of the pages read is missing. */
			incomplete: boolean;
	  }
	| { problem: "password" | "unreadable" | "slow" };
