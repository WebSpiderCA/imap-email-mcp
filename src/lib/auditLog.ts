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
import {
	ACCOUNT_SETTINGS,
	othersMayWrite,
	OWNER_ONLY_ADVICE,
	SERVER_WIDE_SETTINGS,
	settingPattern,
} from "./accounts.ts";
import { getErrorField, getErrorKind, getErrorMessage, InputError, SendOutcomeUnknownError } from "./errors.ts";
import { type AuditNotes, auditNotesOf } from "./auditNotes.ts";
import { pathProblem } from "./fileNames.ts";
import { LogFile } from "./logFile.ts";
import { MAX_BULK, parseUid } from "./validation.ts";

/** The setting, as messages name it. */
export const AUDIT_VAR = "AUDIT_LOG_DIR";

/**
 * The tools whose calls are written, every one that changes the mailbox or sends (a test compares them with the groups), and the
 * arguments of each that its line can have. Any other argument is ignored, as the tool ignores it.
 */
const AUDITED_ARGS = {
	send_email: [],
	send_draft: ["uid"],
	create_draft: [],
	update_draft: ["uid"],
	move_email: ["uid", "uids", "source_folder", "target_folder", "reason"],
	mark_email: ["uid", "uids", "folder", "seen", "flagged", "add_keywords", "remove_keywords", "reason"],
	delete_email: ["uid", "uids", "folder", "permanent", "reason"],
	create_folder: ["path"],
	copy_email: ["uid", "uids", "folder", "target_folder"],
} as const satisfies Partial<Record<ToolName, readonly string[]>>;

/** The names of those tools. */
export const AUDITED_TOOLS: ReadonlySet<string> = new Set(Object.keys(AUDITED_ARGS));

/** The most characters of the call's `reason` that are written (D72). */
export const MAX_REASON_CHARS = 200;

/** The most characters of a folder's path or a keyword that are written. */
const MAX_NAME_CHARS = 1000;

/** The most UIDs or keywords of one call that are written: no tool takes more, but a refused call can have any number. */
const MAX_LISTED = MAX_BULK;

/** Every setting's name, outside quoted text: an error names one when the setting is why the call was refused. */
const SETTING_NAMES = settingPattern([...Object.keys(ACCOUNT_SETTINGS), ...SERVER_WIDE_SETTINGS]);

/** A run of white space or control characters, which is written as one space. */
const BREAKS = /[\s\p{Cc}\p{Zl}\p{Zp}]+/gu;

/** Line breaks and control characters, which a folder's name is written without. */
const CONTROLS = /[\p{Cc}\p{Zl}\p{Zp}]+/gu;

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

/** A UID as the tools read it, digits as text too; undefined for anything that they refuse, such as `1:*`. */
const uidIn = (value: unknown): number | undefined => {
	try {
		return parseUid(value);
	} catch {
		// A refused call's argument, which the line leaves out.
		return undefined;
	}
};

/** The UIDs in a list, each once, or undefined when it isn't one or has none. */
const uidsIn = (value: unknown): number[] | undefined => {
	const list = new Set(Array.isArray(value) ? value.flatMap((v) => uidIn(v) ?? []) : []);
	return list.size ? [...list].slice(0, MAX_LISTED) : undefined;
};

/** Text on one line and cut to `max` characters; undefined when it isn't text or is blank. */
const lineOf = (value: unknown, max: number = MAX_NAME_CHARS): string | undefined => {
	if (typeof value !== "string") return undefined;
	const line = value.replace(BREAKS, " ").trim();
	return line ? [...line].slice(0, max).join("") : undefined;
};

/** A folder's name on one line, with its blanks as they are: `A  B` and `A B` are two folders. Undefined as lineOf gives it. */
const folderName = (value: unknown): string | undefined =>
	lineOf(value) === undefined ? undefined : [...String(value).replace(CONTROLS, " ")].slice(0, MAX_NAME_CHARS).join("");

/** A list of texts, each as lineOf gives it, or undefined when there is none. */
const linesOf = (value: unknown): string[] | undefined => {
	const list = Array.isArray(value) ? value.flatMap((v) => lineOf(v) ?? []) : [];
	return list.length ? list.slice(0, MAX_LISTED) : undefined;
};

/**
 * Count who an email goes to.
 *
 * @param result What the tool gave.
 * @param notes What it noted.
 * @return The addresses that the sending server took, or those that a saved draft has; undefined for any other call, and for a draft
 *   without any.
 */
function recipientsOf(result: ResultFields, notes: AuditNotes): number | undefined {
	if (Array.isArray(result.accepted)) return result.accepted.length + Number(result.accepted_not_listed ?? 0);
	return notes.recipients || undefined;
}

/**
 * The UIDs of a call for many emails that it didn't change.
 *
 * @param result What the tool gave.
 * @return They, and those of an email only partly moved; undefined when there are none.
 */
const notDoneOf = (result: ResultFields): number[] | undefined =>
	uidsIn([
		...(uidsIn(result.partial_uids) ?? []),
		...(uidsIn(result.not_found) ?? []),
		...(uidsIn(result.not_updated) ?? []),
		...Object.keys(fieldsOf(result.failed)),
		...(uidsIn(result.not_attempted) ?? []),
	]);

/**
 * Whether mark_email made a part of what was asked for one email, when the mail server refused a change.
 *
 * @param args The call's arguments.
 * @param result What the tool gave: `flags` as they are now, and the keywords that were changed.
 * @return True when a change was made, or the email is so already, which can't be told apart; false when there was only the one
 *   that was refused, or none of them shows.
 */
function isPartlyMarked(args: ToolArgs, result: ResultFields): boolean {
	const flags: unknown[] = Array.isArray(result.flags) ? result.flags : [];
	const asked = [
		{ wanted: args.seen, flag: "\\Seen" },
		{ wanted: args.flagged, flag: "\\Flagged" },
	].filter(({ wanted }) => typeof wanted === "boolean");
	// What is set goes to the server in one command, and what is taken away in another.
	const shown = [true, false]
		.map((isSet) => asked.filter(({ wanted }) => wanted === isSet))
		.filter((group) => group.length)
		.map((group) => Array.isArray(result.flags) && group.every(({ wanted, flag }) => flags.includes(flag) === wanted));
	const keywords = [args.add_keywords, args.remove_keywords].filter((list) => linesOf(list)).length;
	if (shown.length + keywords < 2) return false;
	return shown.includes(true) || [result.keywords_added, result.keywords_removed].some((list) => linesOf(list));
}

/**
 * Tell how a call ended.
 *
 * @param call The call, for its arguments and what it threw.
 * @param result The fields that the tool gave.
 * @param notes What it noted.
 * @return "refused" when nothing was tried, "failed" when nothing was done, "partial" when only a part was, "unknown" for an
 *   email of which no one knows whether it was sent, and else "ok".
 */
function outcomeOf({ args, error }: AuditedCall, result: ResultFields, notes: AuditNotes): Outcome {
	if (error !== undefined) {
		if (error instanceof SendOutcomeUnknownError) return "unknown";
		return typeof error === "string" || error instanceof InputError ? "refused" : "failed";
	}
	// An email that one recipient's server refused went to the others.
	const isRejected = Array.isArray(result.rejected) && result.rejected.length > 0;
	if (result.partial || notes.isPartial || isRejected) return "partial";
	if (result.moved === false || result.deleted === false) return "failed";
	if (!notDoneOf(result)) return "ok";
	if ("flags" in result) return isPartlyMarked(args, result) ? "partial" : "failed";
	const done = result.moved ?? result.updated ?? result.copied;
	return Array.isArray(done) && !done.length ? "failed" : "partial";
}

/**
 * What is written of an error: never its words.
 *
 * @param error A caught value, or a refusal's words.
 * @return Its kind and code (getErrorKind), and the first setting that its words name outside quoted text, such as a folder's name.
 */
function errorFields(error: unknown): { error?: string; code?: string; setting?: string } {
	if (error === undefined) return {};
	const text = String(getErrorMessage(error));
	const setting = [...text.matchAll(SETTING_NAMES)].find((match) => match[1])?.[1];
	return { ...(typeof error === "string" ? {} : getErrorKind(error)), ...(setting ? { setting } : {}) };
}

/**
 * Leave out the arguments that the tool doesn't take.
 *
 * @param tool The name as called, one of AUDITED_TOOLS.
 * @param args The call's arguments (untrusted).
 * @return Those in AUDITED_ARGS.
 */
function argsFor(tool: string, args: ToolArgs): ToolArgs {
	const names: readonly string[] = AUDITED_TOOLS.has(tool) ? AUDITED_ARGS[tool as keyof typeof AUDITED_ARGS] : [];
	return Object.fromEntries(names.map((name) => [name, args[name]]));
}

/**
 * Give the folder that a call was about, as the tools read it: absent, null and "" are INBOX (parseFolder).
 *
 * @param tool The name as called.
 * @param args What argsFor gave.
 * @param result The fields that the tool gave: its `folder`, or the `path` of a folder that was made, comes first.
 * @param notes What the tool noted: its `folder`, before all.
 * @return The folder; undefined for a tool without one, and for an argument that is no text.
 */
function folderOf(tool: string, args: ToolArgs, result: ResultFields, notes: AuditNotes): string | undefined {
	const given = [notes.folder, result.folder, result.path, args.source_folder, args.folder, args.path].find(
		(folder) => folder !== undefined && folder !== null && folder !== "",
	);
	return given === undefined && FOLDER_TOOLS.has(tool) ? "INBOX" : folderName(given);
}

/**
 * A call as its line's fields, in their order; one that is undefined isn't written.
 *
 * @param call What was called, and how that went.
 * @param time When it ended.
 * @return Time, account, tool and outcome first, then what applies.
 */
export function auditFields(call: AuditedCall, time: Date): Record<string, unknown> {
	const { account, tool } = call;
	const args = argsFor(tool, call.args);
	const result = fieldsOf(call.result);
	const notes = { ...auditNotesOf(call.error), ...auditNotesOf(call.result) };
	const newUid = result.new_uid ?? (result.created ? result.uid : undefined);
	return {
		time: time.toISOString(),
		account,
		tool,
		outcome: outcomeOf({ ...call, args }, result, notes),
		...errorFields(call.error),
		folder: folderOf(tool, args, result, notes),
		uid: uidIn(args.uid),
		uids: uidsIn(args.uids),
		not_done: Array.isArray(args.uids) ? notDoneOf(result) : undefined,
		to_folder: folderName(args.target_folder ?? result.moved_to ?? result.deleted_to),
		new_uid: uidIn(newUid),
		new_uids: Object.keys(fieldsOf(result.new_uids)).length ? result.new_uids : undefined,
		permanent: args.permanent === true ? true : undefined,
		seen: typeof args.seen === "boolean" ? args.seen : undefined,
		flagged: typeof args.flagged === "boolean" ? args.flagged : undefined,
		add_keywords: linesOf(args.add_keywords),
		remove_keywords: linesOf(args.remove_keywords),
		message_id: lineOf(result.message_id),
		recipients: recipientsOf(result, notes),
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
