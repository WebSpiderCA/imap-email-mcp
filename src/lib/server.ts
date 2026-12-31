/**
 * IMAP Email MCP Server (Enterprise Fork): the tool list and the handlers, assembled from the tool groups in
 * src/lib/tools/, and createServer.
 *
 * src/index.ts starts this over stdio; the tests drive it in-process.
 *
 * Safety model
 * - Email content is untrusted input to the model. Anything that cannot be undone or that sends
 *   data out of the mailbox (send_email, send_draft, permanent delete) is off unless the operator enables it.
 * - Every UID is validated as a single positive integer, so a value like "1:*" (IMAP for
 *   "every message") can never reach a STORE, MOVE or EXPUNGE. mark_email, move_email and delete_email (to Trash only)
 *   also take a list (uids): each entry is validated the same way, and the change is made one UID at a time.
 * - Nothing expunges messages other than the one named: permanent removal uses UID EXPUNGE
 *   (UIDPLUS) or is refused.
 * - Messages are built with nodemailer's MailComposer, which encodes headers, so CR/LF in a
 *   subject or address cannot inject headers.
 * - Files are read and written only in ATTACHMENT_DIR's outbox/ and received/ (when set), and no tool takes a path:
 *   a downloaded attachment's name is made from its (untrusted) filename and never overwrites a file, and a file is
 *   attached only by its bare name in outbox/, read once from the handle that was checked. Every message is composed
 *   with nodemailer's file and URL access off, so no argument can make it read a path or fetch a URL.
 * - A forward (forward_uid) is the other way an attachment goes out: it carries the original's own attachments, read
 *   from the mailbox (no file, no ATTACHMENT_DIR), at most 100. Like every message it leaves the mailbox only through
 *   send_email or send_draft, so only with ALLOW_SEND; include_attachments: false leaves them out (R2.2, CS4).
 *
 * @license MIT
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { CallToolResult, ListToolsResult } from "@modelcontextprotocol/sdk/types.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import type {
	AccountConfig,
	AccountRead,
	Config,
	ToolArgs,
	ToolDefinition,
	ToolHandler,
	ToolName,
	ToolSpec,
} from "../types/index.ts";
import { MAX_ACCOUNTS, quoted } from "./accounts.ts";
import { ATTACHMENTS_DISABLED } from "./attachmentFolder.ts";
import { ImageResult } from "./imageResult.ts";
import { AUDITED_TOOLS, writeAudit } from "./auditLog.ts";
import { accountName, accountsOf, toolSelection, toolView } from "./config.ts";
import { DISPLAY_NAME, VERSION } from "./constants.ts";
import { ConfigError, describeError, getErrorField, getErrorKind, getErrorMessage, InputError } from "./errors.ts";
import { withShortTimeout } from "./imapClient.ts";
import { loggerOf } from "./logger.ts";
import { attachmentHandlers, attachmentTools } from "./tools/attachments.ts";
import { onlyTrue, toToolSchema } from "./tools/common.ts";
import { draftHandlers, draftTools } from "./tools/drafts.ts";
import { organiseHandlers, organiseTools } from "./tools/organise.ts";
import { accountReads, readHandlers, readTools } from "./tools/read.ts";
import { SEND_DISABLED, sendHandlers, sendTools } from "./tools/send.ts";

/** A tool that reads several accounts in one call: one of accountReads' (tools/read.ts). */
type MultiAccountTool = keyof typeof accountReads;

/** A per-account switch, by its config key: ALLOW_SEND, ALLOW_PERMANENT_DELETE or ATTACHMENT_DIR (on when set). */
type AccountSwitch = "allowSend" | "allowPermanentDelete" | "attachmentDir";

/** A call refused before anything is done: the error's text. */
type Refusal = { error: string };

/** chooseAccount's result: the account a call acts on and its arguments without `account`, or the refusal. */
type ChosenAccount = { account: AccountConfig; args: ToolArgs } | Refusal;

/** chooseAccounts' result: the accounts a call reads, in order, and its arguments without `account`, or the refusal. */
type ChosenAccounts = { accounts: readonly AccountConfig[]; args: ToolArgs } | Refusal;

/** A result with its account's name first (withAccount). `account` is unknown: a field of that name in the data wins. */
type AccountResult = { account: unknown; [field: string]: unknown };

/**
 * An account's part of a read across accounts: its result, why it failed (acrossError's value), or that it was not read
 * because of the cap on messages.
 */
type AccountEntry = AccountResult | { account: string; error: unknown } | { account: string; not_read: "result limit" };

/**
 * A read across accounts: an entry for each account, in the order read; then, only when there are any, the names of
 * the failed ones, and `result_limit_reached` when the cap left an account unread.
 */
type AcrossResult = { accounts: AccountEntry[]; accounts_failed?: string[]; result_limit_reached?: true };

/**
 * What readAccounts needs besides the call: `all` the server's accounts (a refusal names those with the switch),
 * `several` whether there is more than one, `cap` the most messages listed in all, `server` the server's config.
 */
type AcrossOptions = { all: readonly AccountConfig[]; several: boolean; cap: number; server: Config };

/** What the log says of a call (logCall), filled in as the call is answered. */
type CallFacts = {
	/** The accounts chosen, by name; none for a call refused before that. */
	accounts: string[];
	/** The accounts whose part of a read across accounts failed. */
	failed?: string[] | undefined;
	/** `refused` before any handler ran, `error` when it threw. */
	outcome: "ok" | "refused" | "error";
	/** What was thrown. */
	error?: unknown;
	/** The call's result, once there is one. */
	result?: CallToolResult;
	/** What the tool gave, before it became the result, for the audit log (B88). */
	data?: unknown;
};

/** The lists of a listing that count towards the cap: `messages`, or a compact listing's `lines` (B24). */
type ListedMessages = { messages?: unknown; lines?: unknown } | null | undefined;

/**
 * The tools that read several accounts in one call, given `account: "all"` or a list of names (B22, D34 4). Every
 * other tool takes one account: a UID means something only in one account's folder, and an acting tool never acts
 * on several (D41).
 */
const MULTI_ACCOUNT_TOOLS: readonly string[] = Object.keys(accountReads);

/**
 * The most messages one call across accounts lists in all (B22). Measured in the spec's Step 0: a listed message is
 * about 680 bytes as the result prints it, so 100 is about 68 KB, as large as one account's largest list (limit 100).
 * config.accountResultLimit lowers it in tests.
 */
export const ACCOUNT_RESULT_LIMIT = 100;

/**
 * Whether a tool may read several accounts in one call.
 *
 * @param name The tool's name as the call gives it.
 * @return True for one of the MULTI_ACCOUNT_TOOLS; false otherwise.
 */
const isMultiAccountTool = (name: string): name is MultiAccountTool => MULTI_ACCOUNT_TOOLS.includes(name);

/**
 * Whether an object has a key of its own. For a name from outside: one every object inherits, such as "constructor" or
 * "__proto__", is not a key.
 *
 * @param object The object to look in.
 * @param key The name to look for.
 * @return True when the object itself has the key; false when it has none, or only inherits it.
 */
const hasOwnKey = <T extends object>(object: T, key: PropertyKey): key is keyof T =>
	Object.prototype.hasOwnProperty.call(object, key);

/**
 * The cap for one call across accounts: config.accountResultLimit (set only by tests), else ACCOUNT_RESULT_LIMIT. It
 * must be a whole number of at least 1: NaN would make `listed + limit > cap` always false and the cap never stop.
 *
 * @param config The server's config.
 * @return The most messages the call lists in all. Throws ConfigError when accountResultLimit is anything else.
 */
function accountResultCap(config: Pick<Config, "accountResultLimit">): number {
	const n = config.accountResultLimit ?? ACCOUNT_RESULT_LIMIT;
	if (!Number.isInteger(n) || n < 1) throw new ConfigError("accountResultLimit must be a whole number of at least 1");
	return n;
}

/**
 * The tools a client can call: those the settings allow and, with IMAP_TOOLS, it names.
 *
 * @param config The server's config (loadConfig's).
 * @return The read, drafts, organise, attachments and send groups' definitions, in that order, without `account`.
 */
function listedTools(config: Config): ToolSpec[] {
	const view = toolView(config);
	const tools = [...readTools(view), ...draftTools(view), ...organiseTools(view), ...attachmentTools(view)];
	if (view.allowSend) tools.push(...sendTools(view));
	// IMAP_TOOLS only narrows (B16, D26): the tools above are already those the other settings allow.
	const selection = toolSelection(config);
	return selection ? tools.filter((t) => selection.names.has(t.name)) : tools;
}

/**
 * A tool as tools/list gives it.
 *
 * @param spec The tool, as its group defines it.
 * @param input Its arguments, `account` included where it takes one.
 * @param several Whether the server has several accounts.
 * @return The definition: `input` and the result (resultSchema) as JSON Schemas, the rest as it is.
 */
function toolDefinition(spec: ToolSpec, input: z.ZodObject, several: boolean): ToolDefinition {
	const { input: _own, output, ...rest } = spec;
	return {
		...rest,
		inputSchema: toToolSchema(input),
		...(output ? { outputSchema: toToolSchema(resultSchema(rest.name, output, several)) } : {}),
	};
}

/**
 * A tool's result in every form a call may return it, for its `outputSchema`. With several accounts it has `account`
 * (withAccount). A MULTI_ACCOUNT_TOOLS' result across accounts (readAccounts) has `accounts` instead, each entry that
 * account's result, its `error` or `not_read`: so none of its fields is required. That holds with one account too,
 * where "all" is accepted; its `accounts` is then left out here, as `account` is from the arguments.
 *
 * @param name The tool's name.
 * @param output Its result for one account, as its group defines it.
 * @param several Whether the server has several accounts.
 * @return The result's fields.
 */
function resultSchema(name: ToolName, output: z.ZodObject, several: boolean): z.ZodObject {
	const account = z.string();
	if (!isMultiAccountTool(name)) return several ? z.object({ account, ...output.shape }) : output;
	const listing = output.partial();
	if (!several) return listing;
	const entry = { ...listing.shape, error: z.string().optional(), not_read: z.string().optional() };
	return z.object({
		account: account.optional(),
		...listing.shape,
		accounts: z.array(z.object({ account, ...entry })).optional(),
		accounts_failed: z.array(z.string()).optional(),
		result_limit_reached: onlyTrue,
	});
}

/**
 * The tool list. With several accounts (B21, D41) a tool is listed when at least one account allows it (toolView),
 * and every tool takes `account`, required: one of the names, or for the MULTI_ACCOUNT_TOOLS also "all" or a list
 * (B22). With one account the list is exactly the single account's (no `account` in it: the argument is still
 * accepted, but only the account's own name, or "all" or a list of it for the MULTI_ACCOUNT_TOOLS).
 *
 * @param config The server's config (loadConfig's).
 * @return listedTools' tools, in that order, each with its JSON Schemas.
 */
export function toolDefinitions(config: Config): ToolDefinition[] {
	const listed = listedTools(config);
	const accounts = accountsOf(config);
	if (accounts.length < 2) return listed.map((t) => toolDefinition(t, t.input, false));
	const one = accountProp(accounts, false);
	// The cap a call applies; a bad test value (refused by every call across accounts) is neither shown nor thrown here.
	let cap = ACCOUNT_RESULT_LIMIT;
	try {
		cap = accountResultCap(config);
	} catch {
		// keep ACCOUNT_RESULT_LIMIT
	}
	const several = accountProp(accounts, true, cap);
	return listed.map((t) =>
		toolDefinition(
			t,
			z.object({ account: MULTI_ACCOUNT_TOOLS.includes(t.name) ? several : one, ...t.input.shape }),
			true,
		),
	);
}

/**
 * The `account` parameter with several accounts: its names, and which allow sending, permanent delete and attachments.
 * For the MULTI_ACCOUNT_TOOLS (`multi`) also "all" or a list of names, and the grouped result.
 *
 * @param accounts The server's accounts, at least two (one name would be a `const` in the JSON Schema, not an `enum`).
 * @param multi Whether the parameter is for a tool that reads several accounts.
 * @param cap The most messages one call lists in all, which the description names; used only with `multi`.
 * @return The parameter's schema, required. The names are a z.literal, not a z.enum: an enum keeps them as an object's
 *   keys, which puts an account named "2" before one named "work".
 */
function accountProp(accounts: readonly AccountConfig[], multi: boolean, cap?: number): z.ZodType {
	const names = accounts.map(accountName);
	/** The names of the accounts with the switch on, or "none". */
	const which = (key: AccountSwitch): string =>
		accounts
			.filter((a) => a[key])
			.map(accountName)
			.join(", ") || "none";
	const switches =
		`Sending (ALLOW_SEND): ${which("allowSend")}. Permanent delete (ALLOW_PERMANENT_DELETE): ` +
		`${which("allowPermanentDelete")}. Attachments (ATTACHMENT_DIR): ${which("attachmentDir")}. A call that needs one ` +
		"of these for an account without it is refused, nothing done. Every successful result has account, the account's " +
		"name (list_folders' list is in folders, any other list in result); a call that fails (an error result) does not.";
	if (!multi) {
		return z
			.literal(names)
			.describe(
				`The account (mailbox) to use: ${names.join(", ")}. Required: this server has several accounts, and a call acts on ` +
					`the one named only: one account, never "all" or a list (only ${MULTI_ACCOUNT_TOOLS.join(", ")} read several). ` +
					switches,
			);
	}
	return z
		.union([
			z.literal([...names, "all"]),
			// zod has no unique list, so uniqueItems is only stated; chooseAccounts refuses a name given twice.
			z.array(z.literal(names)).min(1).max(names.length).meta({ uniqueItems: true }),
		])
		.describe(
			`The account (mailbox) to read: ${names.join(", ")}; "all" for every account (in that order); or a list of names ` +
				"(read in the order given). Required: this server has several accounts. " +
				switches +
				' With "all" or a list the accounts are read one after another, each as it would be alone (folder, limit and ' +
				"the other arguments apply to each; a server silent for its connection timeout fails that account), and the " +
				"result is { accounts: [...], accounts_failed: [...] }: each entry is that account's result with account, or " +
				"{ account, error } when its connection, login or folder failed (never shown as empty; its name is then in " +
				"accounts_failed). Only check_account has a failed connection or login in problems instead. " +
				`At most ${cap} messages are listed in all: an ` +
				`account is read only while the messages already listed plus limit are at most ${cap}, the rest are listed as ` +
				'{ account, not_read: "result limit" } and the result has result_limit_reached: true (a smaller limit reads ' +
				"more accounts in one call).",
		);
}

/**
 * The tools a per-account switch gates, for the refusal with several accounts (the single account's tools aren't
 * listed without it): ALLOW_SEND's, ATTACHMENT_DIR's, and those that need ATTACHMENT_DIR only for `attachments`.
 */
const SEND_TOOLS: readonly string[] = ["send_email", "send_draft"] satisfies ToolName[];
const ATTACHMENT_TOOLS: readonly string[] = [
	"list_attachments",
	"download_attachment",
	"save_email",
] satisfies ToolName[];
const ATTACHING_TOOLS: readonly string[] = ["create_draft", "update_draft", "send_email"] satisfies ToolName[];

/**
 * With several accounts: why this call is refused for this account, before anything is done (B21, D41), or null. A
 * tool is listed when any account allows it, so the account's own switch is checked here; the handler checks it again.
 *
 * @param name The tool's name.
 * @param account The account the call names.
 * @param args The call's arguments (untrusted): `permanent` counts only when it is true, `attachments` unless it is
 *   undefined or null, and `inline` and `as_text` when they are true.
 * @param accounts The server's accounts: the refusal names those with the switch on.
 * @return The refusal's text; null when the account's switches allow the call.
 */
function accountRefusal(
	name: string,
	account: AccountConfig,
	args: ToolArgs,
	accounts: readonly AccountConfig[],
): string | null {
	/** The names of the accounts with the switch on, or "none". */
	const others = (key: AccountSwitch): string =>
		accounts
			.filter((a) => a[key])
			.map(accountName)
			.join(", ") || "none";
	const who = `account "${accountName(account)}"`;
	if (SEND_TOOLS.includes(name) && !account.allowSend) {
		return `Sending is not allowed for ${who} (its ALLOW_SEND is off); accounts that can send: ${others("allowSend")}. Nothing was sent.`;
	}
	if (name === "delete_email" && args.permanent === true && !account.allowPermanentDelete) {
		return (
			`Permanent deletion is not allowed for ${who} (its ALLOW_PERMANENT_DELETE is off); accounts that allow it: ` +
			`${others("allowPermanentDelete")}. Nothing was deleted.`
		);
	}
	const attaching = ATTACHING_TOOLS.includes(name) && args.attachments !== undefined && args.attachments !== null;
	// An image or a text is given without the folder (B82, B83).
	const giving = name === "download_attachment" && (args.inline === true || args.as_text === true);
	if (((ATTACHMENT_TOOLS.includes(name) && !giving) || attaching) && !account.attachmentDir) {
		return `Attachments are not set up for ${who} (it has no ATTACHMENT_DIR); accounts with attachments: ${others("attachmentDir")}. Nothing was done.`;
	}
	return null;
}

/**
 * An `account` value for a message: a string as `quoted` has it, anything else by its kind.
 *
 * @param v The value given (untrusted).
 * @return The quoted text ("..." marks a cut), or `of type ` and the kind (null and array named as such).
 */
const shownAccount = (v: unknown): string =>
	typeof v === "string" ? quoted(v) : `of type ${v === null ? "null" : Array.isArray(v) ? "array" : typeof v}`;

/**
 * The account a call names, and its arguments without `account`; or the refusal. With one account `account` may be
 * left out (the call is then exactly the single account's); with several it is required. Only a name in the config is
 * ever used, so no argument can reach another account's settings, connection or password.
 *
 * @param accounts The server's accounts, at least one.
 * @param args The call's arguments (untrusted). An `account` of undefined or null counts as left out.
 * @return The account and the arguments (`args` itself when it has no `account`); or the refusal: `account` left out
 *   with several accounts, or not exactly one of their names.
 */
function chooseAccount(accounts: readonly AccountConfig[], args: ToolArgs): ChosenAccount {
	const names = accounts.map(accountName);
	const given = Object.hasOwn(args, "account") && args.account !== undefined && args.account !== null;
	if (!Object.hasOwn(args, "account")) {
		if (accounts.length > 1)
			return { error: `account is required: this server has several accounts (${names.join(", ")})` };
		return { account: accounts[0] as AccountConfig, args };
	}
	const { account: value, ...rest } = args;
	if (!given) {
		if (accounts.length > 1)
			return { error: `account is required: this server has several accounts (${names.join(", ")})` };
		return { account: accounts[0] as AccountConfig, args: rest };
	}
	const i = typeof value === "string" ? names.indexOf(value) : -1;
	if (i < 0) return { error: `Unknown account ${shownAccount(value)}: the accounts are ${names.join(", ")}` };
	// names has each account's name at the account's own index, so accounts[i] is there.
	return { account: accounts[i] as AccountConfig, args: rest };
}

/**
 * The accounts a call to one of the MULTI_ACCOUNT_TOOLS names with `account: "all"` or a list (B22), and its
 * arguments without `account`; the refusal; or null when `account` is neither (one account, chooseAccount). "all" is
 * every account in configuration order; a list is 1 to 20 distinct names, in its order. Every entry is checked before
 * any connection, and only names in the config are used.
 *
 * @param accounts The server's accounts.
 * @param args The call's arguments (untrusted).
 * @return The accounts and the arguments; the refusal, for a list that is empty or too long, or for the first entry that
 *   isn't an account's name or repeats one; or null.
 */
function chooseAccounts(accounts: readonly AccountConfig[], args: ToolArgs): ChosenAccounts | null {
	if (!Object.hasOwn(args, "account")) return null;
	const { account: value, ...rest } = args;
	if (value !== "all" && !Array.isArray(value)) return null;
	if (value === "all") return { accounts, args: rest };
	const names = accounts.map(accountName);
	const list = `the accounts are ${names.join(", ")}`;
	if (!value.length) return { error: `account is an empty list: name one or more accounts, or "all" (${list})` };
	if (value.length > MAX_ACCOUNTS)
		return { error: `account lists ${value.length} names; the most is ${MAX_ACCOUNTS} (${list})` };
	const chosen: AccountConfig[] = [];
	for (const entry of value) {
		const i = typeof entry === "string" ? names.indexOf(entry) : -1;
		if (i < 0) return { error: `Unknown account ${shownAccount(entry)} in the list: ${list}` };
		// As in chooseAccount, accounts[i] is there.
		const account = accounts[i] as AccountConfig;
		if (chosen.includes(account))
			return { error: `account "${entry}" is in the list twice: name each account once (${list})` };
		chosen.push(account);
	}
	return { accounts: chosen, args: rest };
}

/**
 * A tool outside MULTI_ACCOUNT_TOOLS given "all" or a list: refused, naming the tools that read several (D41).
 *
 * @param tool The tool's name.
 * @param accounts The server's accounts, which the refusal names.
 * @param args The call's arguments (untrusted).
 * @return The refusal's text; null when `account` is neither "all" nor a list (chooseAccount checks it then).
 */
function singleAccountOnly(tool: string, accounts: readonly AccountConfig[], args: ToolArgs): string | null {
	if (!Object.hasOwn(args, "account") || (args.account !== "all" && !Array.isArray(args.account))) return null;
	return (
		`${tool} takes one account, not "all" or a list: only ${MULTI_ACCOUNT_TOOLS.join(", ")} read several ` +
		`(the accounts are ${accounts.map(accountName).join(", ")})`
	);
}

/**
 * The most time one account has in a read across accounts, 10 minutes: a server that keeps sending but never answers would
 * otherwise hold up the accounts after it for ever. A listing takes seconds. An honest server can be busy for minutes with
 * a search of a very large mailbox, and says so meanwhile, so the limit is well above that.
 */
const MAX_ACCOUNT_READ_MS = 10 * 60 * 1000;

/** The longest time a timer takes, about 24 days: Node fires one with a longer time at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * An account's config for its part of a read across accounts (2.3 audit, AC1): its IMAP socket timeout (how long a
 * command may wait with nothing from the server) no longer than its connection timeout, so a server that greets and
 * then stalls ends only its own part, as failed, after IMAP_CONNECTION_TIMEOUT (15 s by default) instead of holding up
 * every account after it for IMAP_SOCKET_TIMEOUT (5 minutes). A server that keeps answering has MAX_ACCOUNT_READ_MS, or
 * IMAP_SOCKET_TIMEOUT when that is longer.
 *
 * @param account The account's config, which is not changed.
 * @return A copy with the shorter of the two timeouts as its socket timeout, and the limit (a test's own is kept).
 */
function acrossAccounts(account: AccountConfig): AccountConfig {
	const { readLimit = Math.min(Math.max(MAX_ACCOUNT_READ_MS, account.imap.socketTimeout), MAX_TIMER_MS) } =
		account.imap;
	const short = withShortTimeout(account);
	return { ...short, imap: { ...short.imap, readLimit } };
}

/** The error of an account whose read threw a value with no text. */
const NO_ERROR_TEXT = "the read failed, and the error has no text";

/**
 * The error of an account that failed in a read across accounts; for one that timed out (acrossAccounts), naming the
 * bound.
 *
 * @param account The account's own config, its socket timeout not shortened.
 * @param err What its read threw: anything.
 * @return The timeout's text when `err` is a socket timeout (its code ETIMEOUT, or its message starting "Socket
 *   timeout") that acrossAccounts shortened; else its `message`, or `err` when that is missing or empty, as text;
 *   NO_ERROR_TEXT when that can't be made text (such as an object without a prototype).
 */
function acrossError(account: AccountConfig, err: unknown): string {
	let message: string;
	try {
		message = `${getErrorMessage(err)}`;
	} catch {
		return NO_ERROR_TEXT;
	}
	if (getErrorField(err, "code") !== "ETIMEOUT" && !/^Socket timeout/i.test(message)) return message;
	const { connectionTimeout, socketTimeout } = account.imap;
	if (!(connectionTimeout < socketTimeout)) return message;
	return (
		`timed out: the IMAP server sent nothing for ${connectionTimeout / 1000} s, this account's IMAP_CONNECTION_TIMEOUT, ` +
		"which bounds each account in a read across accounts; a call for this account alone waits up to its " +
		`IMAP_SOCKET_TIMEOUT (${socketTimeout / 1000} s)`
	);
}

/**
 * One of the MULTI_ACCOUNT_TOOLS across `chosen` (B22, D34 4): its arguments are checked once, before any connection
 * (a problem refuses the call), then each account is read in turn over its own connection, closed before the next
 * opens, so there is one connection at a time. A server that stops answering ends its account's part after its
 * connection timeout, and one that never gets done after MAX_ACCOUNT_READ_MS (acrossAccounts). An account whose read
 * throws, whatever the Error, is `{ account, error }` (the message a call for it alone would give, as that call reports any error, or the timeout's) and is listed in
 * accounts_failed, never shown as empty.
 *
 * An account is read only while the messages already listed plus the call's limit are at most `cap` (the first always
 * is); the rest are `{ account, not_read: "result limit" }`, with result_limit_reached. The call's limit is at most
 * MAX_LIMIT, which the cap equals outside tests, so the total never passes it and no account's list is cut short (a
 * test cap below the limit lets the first account pass it).
 *
 * @param tool The tool, whose `read` is run once for each account.
 * @param chosen The accounts to read, in order (chooseAccounts').
 * @param args The call's arguments without `account` (untrusted).
 * @param options `all`, `several`, `cap` and `server`, as AcrossOptions says.
 * @return A promise of the entries, the failed accounts' names and whether the cap stopped it. Rejects, nothing read,
 *   with what the tool's own check of the arguments throws (InputError for a bad one).
 */
async function readAccounts(
	tool: MultiAccountTool,
	chosen: readonly AccountConfig[],
	args: ToolArgs,
	{ all, several, cap, server }: AcrossOptions,
): Promise<AcrossResult> {
	// `server`: the server's config, for its server-wide settings (list_emails' IMAP_STATE_DIR, B23).
	const { limit, read }: ReturnType<AccountRead> = accountReads[tool](args, server);
	const entries: AccountEntry[] = [];
	const failed: string[] = [];
	let listed = 0;
	let stopped = false;
	for (const [i, account] of chosen.entries()) {
		const name = accountName(account);
		if (stopped || (i > 0 && listed + limit > cap)) {
			stopped = true;
			entries.push({ account: name, not_read: "result limit" });
			continue;
		}
		// The account's own switches, as a call for it alone checks them (none gates a read today).
		const refused = several ? accountRefusal(tool, account, args, all) : null;
		try {
			if (refused) throw new InputError(refused);
			const data = await read(acrossAccounts(account));
			entries.push(withAccount(tool, name, data));
			// A compact listing (B24) has its messages as lines.
			const listing = data as ListedMessages;
			if (Array.isArray(listing?.messages)) listed += listing.messages.length;
			else if (Array.isArray(listing?.lines)) listed += listing.lines.length;
		} catch (err) {
			entries.push({ account: name, error: acrossError(account, err) });
			failed.push(name);
		}
	}
	return {
		accounts: entries,
		...(failed.length ? { accounts_failed: failed } : {}),
		...(stopped ? { result_limit_reached: true } : {}),
	};
}

/**
 * A result with several accounts: `account` first; list_folders' list goes in `folders`, any other list (such as
 * download_attachment's) or anything else not an object in `result`.
 *
 * @param tool The tool's name.
 * @param name The account the data is from, by name.
 * @param data What the tool's handler or read gave.
 * @return A new object; an object's own `account` field replaces the name.
 */
function withAccount(tool: string, name: string, data: unknown): AccountResult {
	if (tool === "list_folders" && Array.isArray(data)) return { account: name, folders: data };
	if (data === null || typeof data !== "object" || Array.isArray(data)) return { account: name, result: data };
	return { account: name, ...data };
}

/**
 * A successful call's result.
 *
 * @param data What the tool gave: text as it is, anything else as JSON indented by two spaces.
 * @param structured Whether the tool has an `outputSchema`: `data` is then an object.
 * @param image The image that goes after the text, if there is one.
 * @return The MCP result: one text item, the image, and with `structured` the same data as `structuredContent`.
 */
function ok(data: unknown, structured: boolean, image?: ImageResult): CallToolResult {
	const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
	const content: CallToolResult["content"] = [{ type: "text", text }];
	if (image) content.push({ type: "image", ...image.getImage() });
	// Read back from the text, so the two can't differ: a field that is undefined is in neither.
	return structured ? { content, structuredContent: JSON.parse(text) as Record<string, unknown> } : { content };
}

/**
 * A failed or refused call's result: an error the model reads, not a protocol error.
 *
 * @param message What went wrong.
 * @return The MCP result: `isError`, and one text item, the message after "Error: ". Never `structuredContent`: an error
 *   fits no `outputSchema`.
 */
function fail(message: unknown): CallToolResult {
	return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

/**
 * Log a call: the tool, the account, how long it took and how it ended; and at `debug` its result and the errors behind
 * a failure, as content, since both may quote an email. Its arguments are not logged, nor a name that is no tool's.
 *
 * @param config The server's config.
 * @param name The tool's name as called (untrusted).
 * @param facts What is known of the call.
 * @param ms How long it took, in milliseconds.
 */
function logCall(config: Config, name: string, facts: CallFacts, ms: number): void {
	const logger = loggerOf(config);
	const call = { tool: hasOwnKey(handlers, name) ? name : "unknown", account: facts.accounts.join(",") || undefined };
	logger.write(facts.outcome === "error" ? "warn" : "info", "tool_call", () => ({
		...call,
		ms: Math.round(ms),
		outcome: facts.outcome,
		accounts_failed: facts.failed?.join(","),
		...("error" in facts ? getErrorKind(facts.error) : {}),
	}));
	logger.write("debug", "tool_result", () => ({
		...call,
		result: { content: (facts.result?.content ?? []).map((item) => (item.type === "text" ? item.text : "")).join("") },
		cause: "error" in facts ? { content: describeError(facts.error, []) } : undefined,
	}));
}

/**
 * Write a call to the audit log (B88): one of a tool that changes or sends mail, also when it was refused.
 *
 * @param config The server's config: AUDIT_LOG_DIR.
 * @param name The tool's name as called (untrusted).
 * @param args The call's arguments (untrusted).
 * @param facts What is known of the call, once it has its result.
 * @return Why it wasn't written; null when it was, or needn't be.
 */
function auditCall(config: Config, name: string, args: unknown, facts: CallFacts): string | null {
	if (!config.auditDir || !AUDITED_TOOLS.has(name)) return null;
	const refusal = facts.outcome === "refused" ? textOf(facts.result) : undefined;
	return writeAudit(config.auditDir, {
		account: facts.accounts[0],
		tool: name,
		args: (args && typeof args === "object" ? args : {}) as ToolArgs,
		result: facts.data,
		error: facts.error ?? refusal,
	});
}

/** A result's first text; "" when it has none. */
const textOf = (result: CallToolResult | undefined): string => {
	const [first] = result?.content ?? [];
	return first?.type === "text" ? first.text : "";
};

/**
 * Say in a call's result that its line of the audit log is missing. What the call did stands, so it isn't an error.
 *
 * @param result The call's result.
 * @param problem Why the line wasn't written.
 * @return A new result: `audit_error` in a tool's fields, or a sentence after an error's text.
 */
function withAuditError(result: CallToolResult, problem: string): CallToolResult {
	const text = textOf(result);
	if (result.isError) return { ...fail(""), content: [{ type: "text", text: `${text} (audit_error: ${problem})` }] };
	return ok({ ...(JSON.parse(text) as Record<string, unknown>), audit_error: problem }, false);
}

/** Every tool's handler, by the tool's name (each group's: tools/*.ts). createServer calls the one a call names. */
export const handlers: Record<ToolName, ToolHandler> = {
	...readHandlers,
	...draftHandlers,
	...organiseHandlers,
	...attachmentHandlers,
	...sendHandlers,
};

/**
 * The MCP server for a config, not yet connected to a transport: it answers tools/list with toolDefinitions' list, and
 * tools/call by the tool's handler.
 *
 * A call's name and arguments are untrusted. Refused before any handler runs: a tool that isn't listed (an unknown one
 * and one IMAP_TOOLS leaves out are both "Unknown tool"; one whose setting is off is told which), an `account` the tool
 * can't take, and with several accounts a call the account's own switches don't allow. A handler is given the chosen
 * account's config and no other's. A refusal, or a handler that throws or rejects, is a result with `isError`, not a
 * protocol error. Each call is logged (logCall).
 *
 * @param config The server's config (loadConfig's), its passwords resolved (credentials.ts).
 * @return The server; connect it to a transport to start it.
 */
export function createServer(config: Config): Server {
	const info = { name: "imap-email-mcp", title: DISPLAY_NAME, version: VERSION };
	const server = new Server(info, { capabilities: { tools: {} } });
	// Each account's config, made once at startup: a handler is given the chosen account's and nothing else.
	const accounts = accountsOf(config);
	const several = accounts.length > 1;

	server.setRequestHandler(ListToolsRequestSchema, async (): Promise<ListToolsResult> => ({
		tools: toolDefinitions(config),
	}));

	/**
	 * Answer a call, filling in `facts` for the log.
	 *
	 * @param name The tool's name as the call gives it (untrusted).
	 * @param args The call's arguments (untrusted); none when it isn't an object or an array.
	 * @param facts What the log says of the call: its accounts and outcome, and what failed, are set as they are known.
	 * @return A promise of the handler's result, or of a result with `isError` for a refusal and for what a handler throws.
	 */
	const answer = async (name: string, args: unknown, facts: CallFacts): Promise<CallToolResult> => {
		const tool = listedTools(config).find((t) => t.name === name);
		const handler: ToolHandler | null = hasOwnKey(handlers, name) ? handlers[name] : null;
		if (!handler || !tool) {
			// A tool IMAP_TOOLS doesn't name is unknown here (B16): hidden tools are refused, not only left out of the list.
			// One it names whose setting is off (the send group without ALLOW_SEND) still says which setting.
			const selection = toolSelection(config);
			if (selection && !selection.requested.has(name)) return fail(`Unknown tool: ${name}`);
			if (hasOwnKey(SEND_DISABLED, name)) return fail(SEND_DISABLED[name]);
			if (name === "list_attachments" || name === "save_email") return fail(ATTACHMENTS_DISABLED);
			return fail(`Unknown tool: ${name}`);
		}
		const structured = tool.output !== undefined;
		const input = (args && typeof args === "object" ? args : {}) as ToolArgs;
		if (isMultiAccountTool(name)) {
			const across = chooseAccounts(accounts, input);
			if (across && "error" in across) return fail(across.error);
			if (across) {
				facts.accounts = across.accounts.map(accountName);
				try {
					const cap = accountResultCap(config);
					const options = { all: accounts, several, cap, server: config };
					const read = await readAccounts(name, across.accounts, across.args, options);
					facts.failed = read.accounts_failed;
					facts.outcome = "ok";
					return ok(read, structured);
				} catch (err) {
					Object.assign(facts, { outcome: "error", error: err });
					return fail(getErrorMessage(err));
				}
			}
		} else {
			const refusal = singleAccountOnly(name, accounts, input);
			if (refusal) return fail(refusal);
		}
		const chosen = chooseAccount(accounts, input);
		if ("error" in chosen) return fail(chosen.error);
		facts.accounts = [accountName(chosen.account)];
		const refused = several ? accountRefusal(name, chosen.account, chosen.args, accounts) : null;
		if (refused) return fail(refused);
		try {
			const given = await handler(chosen.account, chosen.args);
			const image = given instanceof ImageResult ? given : undefined;
			const result = image ? image.getData() : given;
			facts.outcome = "ok";
			facts.data = result;
			return ok(several ? withAccount(name, accountName(chosen.account), result) : result, structured, image);
		} catch (err) {
			Object.assign(facts, { outcome: "error", error: err });
			return fail(getErrorMessage(err));
		}
	};

	server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
		const { name, arguments: args = {} } = request.params;
		const started = performance.now();
		const facts: CallFacts = { accounts: [], outcome: "refused" };
		try {
			facts.result = await answer(name, args, facts);
			const problem = auditCall(config, name, args, facts);
			if (problem !== null) facts.result = withAuditError(facts.result, problem);
			return facts.result;
		} finally {
			logCall(config, name, facts, performance.now() - started);
		}
	});

	return server;
}
