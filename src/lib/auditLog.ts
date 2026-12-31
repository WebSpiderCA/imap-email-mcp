/**
 * IMAP Email MCP Server (Enterprise Fork): AUDIT_LOG_DIR (B88): one line of JSON for each call of a tool that changes or
 * sends mail, in a file for each month, for the owner to look up later. server.ts writes it once a call has ended.
 *
 * Never a subject, a text, an address, an attachment's name or a secret: an error is named by its kind and the setting it
 * is about, since its words can quote an email.
 *
 * @license MIT
 */

import { accessSync, constants as fsConstants, statSync } from "node:fs";
import { join, resolve } from "node:path";

import type { ToolArgs, ToolName } from "../types/index.ts";
import { ACCOUNT_SETTINGS, othersMayWrite, OWNER_ONLY_ADVICE, SERVER_WIDE_SETTINGS } from "./accounts.ts";
import { getErrorField, getErrorKind, getErrorMessage, InputError, SendOutcomeUnknownError } from "./errors.ts";
import { pathProblem } from "./fileNames.ts";
import { LogFile } from "./logFile.ts";
import { addressesIn } from "./recipients.ts";

/** The setting, as messages name it. */
export const AUDIT_VAR = "AUDIT_LOG_DIR";

/** The tools whose calls are written: every one that changes the mailbox or sends (a test compares them with the groups). */
export const AUDITED_TOOLS: ReadonlySet<string> = new Set<ToolName>([
	"send_email",
	"send_draft",
	"create_draft",
	"update_draft",
	"move_email",
	"mark_email",
	"delete_email",
	"create_folder",
	"copy_email",
]);

/** The most characters of the call's `reason` that are written (D72). */
export const MAX_REASON_CHARS = 200;

/** The most characters of a folder's path or a keyword that are written. */
const MAX_NAME_CHARS = 1000;

/** The most UIDs or keywords of one call that are written; the tools take fewer. */
const MAX_LISTED = 100;

/** Every setting's name: an error's text names one of these when the setting is why the call was refused. */
const SETTING_NAMES: readonly string[] = [...Object.keys(ACCOUNT_SETTINGS), ...SERVER_WIDE_SETTINGS];

/** A run of white space or control characters, which is written as one space. */
const BREAKS = /[\s\p{Cc}\p{Zl}\p{Zp}]+/gu;

/** A list of recipients that a result has cut: how many more there are. */
const MORE_RECIPIENTS = / \+(\d+)$/;

/** The tools that act on emails of a folder, which is INBOX when the call names none. */
const FOLDER_TOOLS: ReadonlySet<string> = new Set<ToolName>(["move_email", "mark_email", "delete_email", "copy_email"]);

/** How a call ended. */
type Outcome = "ok" | "partial" | "failed" | "refused" | "unknown";

/** What a call did, as server.ts knows it once the call has ended. */
export type AuditedCall = {
	/** The account's name; undefined for a call refused before one was chosen. */
	account: string | undefined;
	tool: string;
	/** The call's arguments (untrusted, and not checked for a refused call). */
	args: ToolArgs;
	/** The tool's result; undefined when there is none. */
	result?: unknown;
	/** What the tool threw, or the words the call was refused with. */
	error?: unknown;
};

/** A tool's result, whose fields are read one by one. */
type ResultFields = Record<string, unknown>;

/** `value` as an object's fields; none for anything else. */
const fieldsOf = (value: unknown): ResultFields =>
	value !== null && typeof value === "object" ? (value as ResultFields) : {};

/** A list of numbers, or undefined when it isn't one or is empty. */
const numbersIn = (value: unknown): number[] | undefined => {
	const list = Array.isArray(value) ? value.filter((v): v is number => Number.isSafeInteger(v)) : [];
	return list.length ? list.slice(0, MAX_LISTED) : undefined;
};

/** Text on one line and cut to `max` characters; undefined when it isn't text or is blank. */
const lineOf = (value: unknown, max: number = MAX_NAME_CHARS): string | undefined => {
	if (typeof value !== "string") return undefined;
	const line = value.replace(BREAKS, " ").trim();
	return line ? [...line].slice(0, max).join("") : undefined;
};

/** A list of texts, each as lineOf gives it, or undefined when there is none. */
const linesOf = (value: unknown): string[] | undefined => {
	const list = Array.isArray(value) ? value.flatMap((v) => lineOf(v) ?? []) : [];
	return list.length ? list.slice(0, MAX_LISTED) : undefined;
};

/**
 * Count the addresses in a draft's to, cc or bcc, as a result has it.
 *
 * @param value Addresses in one line, " +<n>" at its end when n more aren't shown.
 * @return How many there are; 0 for a field that isn't there.
 */
function countRecipients(value: unknown): number {
	if (typeof value !== "string") return 0;
	const more = MORE_RECIPIENTS.exec(value);
	return addressesIn(more ? value.slice(0, more.index) : value).length + Number(more?.[1] ?? 0);
}

/**
 * Count who an email goes to.
 *
 * @param result What the tool gave.
 * @return The addresses that the sending server took, or those a saved draft has; undefined when the result has neither.
 */
function recipientsOf(result: ResultFields): number | undefined {
	if (Array.isArray(result.accepted)) return result.accepted.length + Number(result.accepted_not_listed ?? 0);
	if (result.created !== true && result.updated !== true) return undefined;
	// create_folder has no addresses.
	if (result.to === undefined && result.cc === undefined && result.bcc === undefined) return undefined;
	return countRecipients(result.to) + countRecipients(result.cc) + countRecipients(result.bcc);
}

/**
 * The UIDs of a call for many emails that it didn't change.
 *
 * @param result What the tool gave.
 * @return They, and those of an email only partly moved; undefined when there are none.
 */
const notDoneOf = (result: ResultFields): number[] | undefined =>
	numbersIn([
		...(numbersIn(result.partial_uids) ?? []),
		...(numbersIn(result.not_found) ?? []),
		...(numbersIn(result.not_updated) ?? []),
		...Object.keys(fieldsOf(result.failed)).map(Number),
		...(numbersIn(result.not_attempted) ?? []),
	]);

/**
 * Tell how a call ended.
 *
 * @param call The call, for what it threw.
 * @param result The fields that the tool gave.
 * @return "refused" when nothing was tried, "failed" when nothing was done, "partial" when only a part was, "unknown" for an
 *   email of which no one knows whether it was sent, and else "ok".
 */
function outcomeOf({ error }: AuditedCall, result: ResultFields): Outcome {
	if (error !== undefined) {
		if (error instanceof SendOutcomeUnknownError) return "unknown";
		return typeof error === "string" || error instanceof InputError ? "refused" : "failed";
	}
	if (result.partial) return "partial";
	if (result.moved === false || result.deleted === false) return "failed";
	if (!notDoneOf(result)) return "ok";
	const done = result.moved ?? result.updated ?? result.copied;
	return Array.isArray(done) && !done.length ? "failed" : "partial";
}

/**
 * What is written of an error: never its words.
 *
 * @param error A caught value, or a refusal's words.
 * @return Its kind and code (getErrorKind), and the first setting that its words name.
 */
function errorFields(error: unknown): { error?: string; code?: string; setting?: string } {
	if (error === undefined) return {};
	const text = String(getErrorMessage(error));
	const setting = SETTING_NAMES.find((name) => new RegExp(`\\b${name}\\b`).test(text));
	return { ...(typeof error === "string" ? {} : getErrorKind(error)), ...(setting ? { setting } : {}) };
}

/**
 * A call as its line's fields, in their order; one that is undefined isn't written.
 *
 * @param call What was called, and how that went.
 * @param time When it ended.
 * @return Time, account, tool and outcome first, then what applies.
 */
export function auditFields(call: AuditedCall, time: Date): Record<string, unknown> {
	const { account, tool, args } = call;
	const result = fieldsOf(call.result);
	const newUid = result.new_uid ?? (result.created ? result.uid : undefined);
	return {
		time: time.toISOString(),
		account,
		tool,
		outcome: outcomeOf(call, result),
		...errorFields(call.error),
		folder: lineOf(
			result.folder ?? args.source_folder ?? args.folder ?? args.path ?? (FOLDER_TOOLS.has(tool) ? "INBOX" : undefined),
		),
		uid: Number.isSafeInteger(args.uid) ? args.uid : undefined,
		uids: numbersIn(args.uids),
		not_done: Array.isArray(args.uids) ? notDoneOf(result) : undefined,
		to_folder: lineOf(args.target_folder ?? result.moved_to ?? result.deleted_to),
		new_uid: Number.isSafeInteger(newUid) ? newUid : undefined,
		new_uids: Object.keys(fieldsOf(result.new_uids)).length ? result.new_uids : undefined,
		permanent: args.permanent === true ? true : undefined,
		seen: typeof args.seen === "boolean" ? args.seen : undefined,
		flagged: typeof args.flagged === "boolean" ? args.flagged : undefined,
		add_keywords: linesOf(args.add_keywords),
		remove_keywords: linesOf(args.remove_keywords),
		message_id: lineOf(result.message_id),
		recipients: recipientsOf(result),
		reason: lineOf(args.reason, MAX_REASON_CHARS),
	};
}

/** The file that a line of that time goes to: one for each month, in UTC. */
export const auditFileName = (time: Date): string => `audit-${time.toISOString().slice(0, 7)}.jsonl`;

/**
 * Why AUDIT_LOG_DIR can't be used, for startup. Nothing is made.
 *
 * @param dir AUDIT_LOG_DIR as configured.
 * @return A message naming the setting and the path: it isn't absolute, doesn't exist, isn't a folder or can't be written; or
 *   on Linux and macOS someone else could write it, or a folder above it. Null when it is fine.
 */
export function auditDirProblem(dir: string): string | null {
	const where = `${AUDIT_VAR} "${dir}"`;
	const badPath = pathProblem(dir);
	if (badPath) return `${where} ${badPath}`;
	try {
		if (!statSync(dir).isDirectory()) return `${where} is not a folder`;
		const writable = othersMayWrite(resolve(dir));
		if (writable) return `${where}: the folder "${writable.at ?? dir}" ${writable.problem}; ${OWNER_ONLY_ADVICE}`;
		accessSync(dir, fsConstants.W_OK);
		return null;
	} catch (err) {
		const code = getErrorField(err, "code");
		if (code === "ENOENT") return `${where} does not exist; make it first`;
		return `${where} can't be used (${code || "error"})`;
	}
}

/**
 * Write a call's line.
 *
 * @param dir AUDIT_LOG_DIR.
 * @param call The call, once it has ended.
 * @return Why the line wasn't written, for the call's result; null when it was. It never throws: what the call did stands.
 */
export function writeAudit(dir: string, call: AuditedCall): string | null {
	try {
		const time = new Date();
		const file = new LogFile(join(dir, auditFileName(time)), Number.POSITIVE_INFINITY, AUDIT_VAR);
		file.append(JSON.stringify(auditFields(call, time)));
		return null;
	} catch (err) {
		return String(getErrorMessage(err));
	}
}
