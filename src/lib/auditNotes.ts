/**
 * IMAP Email MCP Server (Enterprise Fork): what a tool knows of its call that its result doesn't say, for the audit log (B88): the
 * notes are kept beside the result, so that it stays as it is for the assistant.
 *
 * @license MIT
 */

/** What a tool notes of a call: each only where the result doesn't say it. */
export type AuditNotes = {
	/** The folder that it was about. */
	folder?: string;
	/** Whether only a part of what was asked for was done. */
	isPartial?: boolean;
	/** How many addresses a saved draft goes to. */
	recipients?: number;
};

/** The notes, by the result that they are about. */
const notes = new WeakMap<object, AuditNotes>();

/**
 * Note something of a call for the audit log.
 *
 * @param result The tool's result, the very object that it gives.
 * @param more What to note.
 * @return The result.
 */
export function withAuditNotes<Result extends object>(result: Result, more: AuditNotes): Result {
	notes.set(result, { ...notes.get(result), ...more });
	return result;
}

/** A result's notes; none for a result without any. */
export const auditNotesOf = (result: unknown): AuditNotes =>
	(typeof result === "object" && result !== null ? notes.get(result) : undefined) ?? {};
