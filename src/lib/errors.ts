/**
 * IMAP Email MCP Server (Enterprise Fork): the classes of the errors the server raises on purpose, reading a caught
 * value, printing an error with its causes, the certificate advice both clients give, and taking the password out of a
 * server's text.
 *
 * @license MIT
 */

import { codePointCut } from "./format.ts";

/**
 * A login's user name and password, as imapClient.ts and smtpClient.ts pass them (from `config.imap` or
 * `config.smtp`): either may be unset. The password is a secret: it is only ever matched and replaced, never written.
 */
export type Secret = { user?: string | undefined; pass?: string | undefined };

/** The client whose certificate setting the advice names (`IMAP_TLS_REJECT_UNAUTHORIZED`, `SMTP_…`). */
type ClientPrefix = "IMAP" | "SMTP";

/**
 * EmailMcpError: an error this server raises on purpose. Its message can be shown to the client. Its `cause`, when it
 * has one, is the error behind it, which may hold a path or a server's reply with the password in it: it is never put
 * in a tool's result, and printed only by describeError.
 *
 * The classes below say what kind of failure it is. It is thrown as itself for one that is none of them: a file or
 * folder that can't be used while a tool runs (received/, state.json and its lock).
 */
export class EmailMcpError extends Error {
	/**
	 * Create the error, its `name` the name of the class made.
	 *
	 * @param message What went wrong.
	 * @param options `cause`: the error behind it; undefined is none (Error itself would keep an own `cause` of undefined).
	 */
	public constructor(message: string, options?: ErrorOptions) {
		super(message, options?.cause === undefined ? undefined : options);
		this.name = new.target.name;
	}
}

/**
 * ConfigError: a setting, or the file, folder or stored credential it names, can't be used. The user has to change it;
 * calling again doesn't help.
 */
export class ConfigError extends EmailMcpError {}

/**
 * InputError: a request that can't be done as asked (a bad argument, a feature the config turns off), thrown by the
 * modules and tool groups with a message the caller can act on.
 */
export class InputError extends EmailMcpError {}

/**
 * ImapError: the IMAP server refused what was asked (a login, a search, a copy, a save) or left out what is needed, its
 * certificate was refused, or STARTTLS failed. What was asked wasn't done, so a caller may ask again, but the answer is
 * likely the same until the message's advice is followed. An error of imapflow's that needs no other text isn't wrapped
 * in it.
 */
export class ImapError extends EmailMcpError {}

/**
 * RebuiltError: a folder was made anew on the mail server during the call, so the UIDs found before name other emails. Nothing of
 * them may be shown: where another error costs only a part of the result, this one fails the call. A new call reads it right.
 */
export class RebuiltError extends ImapError {}

/**
 * SmtpError: the SMTP server refused the login, its certificate was refused, STARTTLS failed, or its refusal of
 * anything else echoed the password. Nothing was sent, so a caller may send again once the cause is dealt with. An
 * error of nodemailer's that needs no other text isn't wrapped in it.
 */
export class SmtpError extends EmailMcpError {}

/**
 * SendOutcomeUnknownError: the message was handed to the SMTP server and no answer came (D13), so it may have been
 * sent. Never send it again without asking the user. It isn't an SmtpError, which says nothing was sent.
 */
export class SendOutcomeUnknownError extends EmailMcpError {}

/**
 * FolderChanged: a folder that is no longer the one found at startup (moved, removed, unreadable, or replaced by a
 * link or junction). attachmentFolder.ts throws it; attachments.ts and tools/attachments.ts stop the call on it.
 */
export class FolderChanged extends EmailMcpError {}

/**
 * EncodingMismatch: the server's part header gave another transfer encoding than its structure: what was decoded
 * can't be trusted. attachments.ts throws it; attachments.ts and compose.ts then don't use the part.
 */
export class EncodingMismatch extends EmailMcpError {}

/** The fields getErrorField reads: an Error's own, and those Node, imapflow and nodemailer set on theirs. */
type ErrorField =
	| "message"
	| "cause"
	| "code"
	| "killed"
	| "signal"
	| "authenticationFailed"
	| "responseText"
	| "responseStatus"
	| "tlsFailed"
	| "command"
	| "originalCode"
	| "response"
	| "responseCode"
	| "serverResponseCode"
	| "rejectedFrom"
	// moveOne's own: an email that is gone, which the server didn't say it moved.
	| "isGone";

/**
 * Read a field of a caught value, which may be anything, as `err?.code` reads it.
 *
 * @param err The caught value.
 * @param field The field to read.
 * @return The field (own or inherited, a getter's result), or undefined when the value is null, undefined or a
 *   primitive.
 */
export const getErrorField = (err: unknown, field: ErrorField): unknown =>
	(typeof err === "object" && err !== null) || typeof err === "function" ? Reflect.get(err, field) : undefined;

/**
 * What a result says of a caught value, which may be anything.
 *
 * @param err The caught value.
 * @return Its `message`, whatever its type, or the value as text when that is missing or empty. Throws TypeError when
 *   the value then can't be made text (an object with no prototype).
 */
export const getErrorMessage = (err: unknown): unknown => getErrorField(err, "message") || String(err);

/** An error's `code` as a log line may have it: a short word, such as ETIMEDOUT. */
const ERROR_CODE = /^\w{1,40}$/;

/**
 * What kind of failure a caught value is, for a log line: none of its text, which may quote an argument or an email.
 *
 * @param err The caught value.
 * @return `error`: an Error's class name, or else the value's type; `code`: its code, or its cause's, when that is a
 *   short word.
 */
export function getErrorKind(err: unknown): { error: string; code?: string } {
	const error = err instanceof Error ? err.name : typeof err;
	const code = getErrorField(err, "code") ?? getErrorField(getErrorField(err, "cause"), "code");
	return typeof code === "string" && ERROR_CODE.test(code) ? { error, code } : { error };
}

/** The most of the server's text a refused login's error quotes, in code points. */
const MAX_SERVER_TEXT = 300;

/** A run of white space, control, format or line/paragraph separator characters (put on one line as one space). */
const BREAKS = /[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;

/** `text` on one line: each run of BREAKS as one space, trimmed. */
const oneLine = (text: string): string => text.replace(BREAKS, " ").trim();

/** `s` with every regular-expression metacharacter escaped, so it matches literally. */
const escapeRegExp = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

/**
 * The forms of `pass` a server can echo, longest first: as sent; IMAP-quoted, as imapflow's LOGIN sends it (`"` and
 * `\` escaped; 2.3 audit, AC6); and base64 of it alone (AUTHENTICATE LOGIN's and SMTP AUTH LOGIN's password step) and
 * of `\0<user>\0<pass>` (AUTH PLAIN): the fixed forms the clients themselves put on the wire. None without a password.
 *
 * @param secret The login's user and password (none when not given); a user that isn't a string counts as "".
 * @return The distinct forms, longest first; empty when `pass` isn't a string or is "".
 */
function secretForms({ user, pass }: Secret = {}): string[] {
	if (typeof pass !== "string" || !pass) return [];
	const forms = [
		pass,
		pass.replace(/["\\]/g, "\\$&"),
		Buffer.from(pass, "utf8").toString("base64"),
		Buffer.from(`\0${typeof user === "string" ? user : ""}\0${pass}`, "utf8").toString("base64"),
	];
	return [...new Set(forms)].sort((a, b) => b.length - a.length);
}

/** `text` with each of `forms` replaced by `[password]`, in any letter case. */
const replaceForms = (text: string, forms: readonly string[]): string =>
	forms.reduce((out, form) => out.replace(new RegExp(escapeRegExp(form), "giu"), "[password]"), text);

/** The forms' one-line spellings that differ from them (a password with a run of spaces, a tab or a line break). */
const oneLineForms = (forms: readonly string[]): string[] => [
	...new Set(forms.map(oneLine).filter((f, i) => f && f !== forms[i] && !forms.includes(f))),
];

/**
 * `text` (a log line) with every form of the password (secretForms) replaced by `[password]`, in any letter case, as
 * sent and in its one-line spelling. Keeps the rule that no password reaches a log.
 *
 * @param text What to log: any value (imapClient.ts passes an error's message, or the error itself), as `String()`
 *   writes it.
 * @param secrets The login's user and password, or several logins'; one without a password replaces nothing.
 * @return The text with every form of every password replaced, the longest first, so a password that holds another is
 *   replaced whole.
 */
export function redactSecret(text: unknown, secrets: Secret | readonly Secret[] = []): string {
	const forms = [secrets].flat().flatMap((secret) => secretForms(secret));
	const all = new Set([...forms, ...oneLineForms(forms)]);
	return replaceForms(
		String(text),
		[...all].sort((a, b) => b.length - a.length),
	);
}

/** The most causes describeError prints after the error itself. */
const MAX_CAUSES = 10;

/** Where a `stack`'s frames start, after its copy of the name and message (which can hold the same text). */
const FIRST_FRAME = "\n    at ";

/**
 * One error of a chain, as describeError prints it.
 *
 * @param err The error, or whatever else was thrown.
 * @return `text`: an Error's name, message and stack frames, anything else as getErrorMessage reads it; and its `cause` (undefined for
 *   none). A value that can't be read has a fixed text and no cause: printing an error never throws.
 */
function describeOne(err: unknown): { text: string; cause: unknown } {
	try {
		const cause = getErrorField(err, "cause");
		if (!(err instanceof Error)) return { text: String(getErrorMessage(err)), cause };
		const stack = String(err.stack ?? "");
		const message = `${err.message}`;
		// The frames follow the message. The stack has another one when it was read before the message changed.
		const at = stack.indexOf(message + FIRST_FRAME);
		const frames = at < 0 ? stack.indexOf(FIRST_FRAME) : at + message.length;
		return { text: `${err.name}: ${message}${frames < 0 ? "" : stack.slice(frames)}`, cause };
	} catch {
		return { text: "an error that can't be read", cause: undefined };
	}
}

/**
 * An error and its chain of causes as text for stderr, every password taken out (redactSecret). A cause can hold what a
 * server answered, and a server can echo the password, so an error that may have a cause is printed only this way.
 *
 * @param err What was thrown: anything.
 * @param secrets Every account's IMAP and SMTP logins.
 * @return The error's name, message and stack frames, then each cause's after "Caused by: ", at most MAX_CAUSES of
 *   them. A cause already printed ends the text, and so does the bound; either is said.
 */
export function describeError(err: unknown, secrets: readonly Secret[]): string {
	const parts: string[] = [];
	const seen = new Set<unknown>();
	let next = err;
	do {
		if (seen.has(next)) {
			parts.push("an error printed above");
			break;
		}
		if (parts.length > MAX_CAUSES) {
			parts.push("more errors, not printed");
			break;
		}
		seen.add(next);
		const { text, cause } = describeOne(next);
		parts.push(text);
		next = cause;
	} while (next !== undefined);
	return redactSecret(parts.join("\nCaused by: "), secrets);
}

/**
 * A server's text as a refused login's error quotes it (IMAP and SMTP; 2.3 audit, AC2): every form of the password
 * (secretForms) replaced by `[password]` in any letter case; the text put on one line (white space, control and format
 * characters, line and paragraph separators as one space), and then the forms' one-line spellings replaced, only those
 * that differ from the forms (an echo whose spacing the join changed); cut at MAX_SERVER_TEXT code points, "..."
 * marking a cut. A partial echo, or one in an encoding other than those, is not recognised. Keeps the rule that no
 * password reaches a result, and bounds how much of the server's (untrusted) text a result carries.
 *
 * @param text The server's text, or the client's message, as `String()` writes it.
 * @param secret The login's user and password; without a password nothing is replaced.
 * @return The text on one line with the password replaced, cut at MAX_SERVER_TEXT code points ("..." added).
 */
export function serverText(text: unknown, secret?: Secret): string {
	const forms = secretForms(secret);
	let out = oneLine(replaceForms(String(text), forms));
	const flat = oneLineForms(forms);
	if (flat.length) out = replaceForms(out, flat);
	const cut = codePointCut(out, MAX_SERVER_TEXT);
	return cut >= 0 ? `${out.slice(0, cut)}...` : out;
}

/**
 * Node's codes for a certificate that failed verification. Verification happens only in a TLS handshake: at the start
 * of the connection or, with IMAP_TLS=false or SMTP_SECURE=false, the STARTTLS upgrade; both before the password is
 * sent.
 */
export const TLS_CERT_ERROR =
	/^(CERT_|UNABLE_TO_|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$|INVALID_CA$|HOSTNAME_MISMATCH$|ERR_TLS_CERT_ALTNAME_INVALID$)/;

/**
 * The advice after a certificate failed verification: the setting for a certificate you trust.
 *
 * @param prefix The client whose setting the advice names.
 * @return One sentence: set `<prefix>_TLS_REJECT_UNAUTHORIZED=false` for a certificate you trust, else check it.
 */
export const certificateAdvice = (prefix: ClientPrefix): string =>
	`If the server uses a self-signed certificate you trust (a local bridge, say), set ${prefix}_TLS_REJECT_UNAUTHORIZED=false; otherwise check its name and certificate.`;

/** Gmail's advice after a refused login (a Gmail host, or a server listing X-GM-EXT-1). */
const GMAIL_LOGIN_ADVICE = "Gmail needs an app password (2-step verification on); see the README";

/**
 * The text of a refused login at Gmail, with GMAIL_LOGIN_ADVICE as a sentence of its own.
 *
 * @param text What the server said.
 * @return The text, a full stop unless it ends in `.`, `!` or `?`, and the advice.
 */
export const withGmailAdvice = (text: string): string =>
	`${text}${/[.!?]$/.test(text) ? "" : "."} ${GMAIL_LOGIN_ADVICE}`;
