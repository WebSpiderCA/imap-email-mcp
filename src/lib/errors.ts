/**
 * IMAP Email MCP Server: the error classes several modules throw or check, the certificate advice both clients give,
 * and the server's text in a refused login's error with the password taken out (both clients).
 *
 * @license MIT
 */

import { codePointCut } from "./format.ts";

/**
 * A login's user name and password, as imapClient.ts and smtpClient.ts pass them (from `config.imap` or
 * `config.smtp`): either may be unset. The password is a secret: it is only ever matched and replaced, never written.
 */
type Secret = { user?: string | undefined; pass?: string | undefined };

/** The client whose certificate setting the advice names (`IMAP_TLS_REJECT_UNAUTHORIZED`, `SMTP_…`). */
type ClientPrefix = "IMAP" | "SMTP";

/**
 * InputError: a request that can't be done as asked (a bad argument, a feature the config turns off), thrown by the
 * modules and tool groups with a message the caller can act on; the tests check it with `instanceof`. Its `name` is
 * Error's, "Error".
 */
export class InputError extends Error {}

/**
 * Read a field of a thrown value as `err?.code` and `err?.message` read it: Node's file system errors carry a `code`
 * (ENOENT, EEXIST, EACCES), this server's own errors only a message.
 *
 * @param err The thrown value.
 * @param field The field to read.
 * @return The field (own or inherited, a getter's result), or undefined when the value is null, undefined or a
 *   primitive.
 */
export const getErrorField = (err: unknown, field: "code" | "message"): unknown =>
	(typeof err === "object" && err !== null) || typeof err === "function" ? Reflect.get(err, field) : undefined;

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
 * sent and in its one-line spelling. `secret` is `{ user, pass }`. Keeps the rule that no password reaches a log.
 *
 * @param text What to log: any value (imapClient.ts passes an error's message, or the error itself), as `String()`
 *   writes it.
 * @param secret The login's user and password; without a password nothing is replaced.
 * @return The text with every form of the password replaced.
 */
export function redactSecret(text: unknown, secret?: Secret): string {
	const forms = secretForms(secret);
	return replaceForms(String(text), [...forms, ...oneLineForms(forms)]);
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
 * Node's codes for a certificate that failed verification. Verification happens only in a TLS handshake, and with
 * IMAP_TLS=false or SMTP_SECURE=false the only handshake is the STARTTLS upgrade, before the password is sent.
 */
export const TLS_CERT_ERROR =
	/^(CERT_|UNABLE_TO_|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$|INVALID_CA$|HOSTNAME_MISMATCH$|ERR_TLS_CERT_ALTNAME_INVALID$)/;

/**
 * The advice after a STARTTLS whose certificate failed verification: the setting for a certificate you trust.
 *
 * @param prefix The client whose setting the advice names.
 * @return One sentence: set `<prefix>_TLS_REJECT_UNAUTHORIZED=false` for a certificate you trust, else check it.
 */
export const certificateAdvice = (prefix: ClientPrefix): string =>
	`If the server uses a self-signed certificate you trust (a local bridge, say), set ${prefix}_TLS_REJECT_UNAUTHORIZED=false; otherwise check its name and certificate.`;

/**
 * FolderChanged: a folder that is no longer the one found at startup (moved, removed, unreadable, or replaced by a
 * link or junction). attachments.ts throws it; attachments.ts and tools/attachments.ts check it with `instanceof`.
 * Its `name` is Error's, "Error".
 */
export class FolderChanged extends Error {}

/**
 * EncodingMismatch: the server's part header gave another transfer encoding than its structure: what was decoded
 * can't be trusted. attachments.ts throws it; attachments.ts and compose.ts check it with `instanceof`. Its `name` is
 * Error's, "Error".
 */
export class EncodingMismatch extends Error {}
