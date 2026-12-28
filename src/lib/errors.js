/**
 * IMAP Email MCP Server: the error classes several modules throw or check, the certificate advice both clients give,
 * and the server's text in a refused login's error with the password taken out (both clients).
 *
 * @license MIT
 */

import { codePointCut } from './format.js';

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
  constructor(message, options) {
    super(message, options?.cause === undefined ? undefined : options);
    this.name = new.target.name;
  }
}

/** An argument or a setting this server can't use. */
export class InputError extends EmailMcpError {}

/** A setting this server can't use. */
export class ConfigError extends EmailMcpError {}

/** The SMTP server refused, or its connection failed. */
export class SmtpError extends EmailMcpError {}

/** The mail server refused, or the IMAP connection failed. */
export class ImapError extends EmailMcpError {}

/** The SMTP connection failed after the server had the message: it may have been sent (D13). */
export class SendOutcomeUnknownError extends EmailMcpError {}

/**
 * Read a field of a caught value, which may be anything, as `err?.code` reads it.
 *
 * @param err The caught value.
 * @param field The field to read.
 * @return The field (own or inherited, a getter's result), or undefined when the value is null, undefined or a
 *   primitive.
 */
export const getErrorField = (err, field) =>
  (typeof err === 'object' && err !== null) || typeof err === 'function' ? Reflect.get(err, field) : undefined;

/**
 * What a result says of a caught value, which may be anything.
 *
 * @param err The caught value.
 * @return Its `message`, whatever its type, or the value as text when that is missing or empty. Throws TypeError when
 *   the value then can't be made text (an object with no prototype).
 */
export const getErrorMessage = (err) => getErrorField(err, 'message') || String(err);

/** The most of the server's text a refused login's error quotes, in code points. */
const MAX_SERVER_TEXT = 300;

/** A run of white space, control, format or line/paragraph separator characters (put on one line as one space). */
const BREAKS = /[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;

const oneLine = (text) => text.replace(BREAKS, ' ').trim();

const escapeRegExp = (s) => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

/**
 * The forms of `pass` a server can echo, longest first: as sent; IMAP-quoted, as imapflow's LOGIN sends it (`"` and
 * `\` escaped; 2.3 audit, AC6); and base64 of it alone (AUTHENTICATE LOGIN's and SMTP AUTH LOGIN's password step) and
 * of `\0<user>\0<pass>` (AUTH PLAIN): the fixed forms the clients themselves put on the wire. None without a password.
 */
function secretForms({ user, pass } = {}) {
  if (typeof pass !== 'string' || !pass) return [];
  const forms = [
    pass,
    pass.replace(/["\\]/g, '\\$&'),
    Buffer.from(pass, 'utf8').toString('base64'),
    Buffer.from(`\0${typeof user === 'string' ? user : ''}\0${pass}`, 'utf8').toString('base64'),
  ];
  return [...new Set(forms)].sort((a, b) => b.length - a.length);
}

/** `text` with each of `forms` replaced by `[password]`, in any letter case. */
const replaceForms = (text, forms) =>
  forms.reduce((out, form) => out.replace(new RegExp(escapeRegExp(form), 'giu'), '[password]'), text);

/** The forms' one-line spellings that differ from them (a password with a run of spaces, a tab or a line break). */
const oneLineForms = (forms) => [...new Set(forms.map(oneLine).filter((f, i) => f && f !== forms[i] && !forms.includes(f)))];

/**
 * `text` (a log line) with every form of the password (secretForms) replaced by `[password]`, in any letter case, as
 * sent and in its one-line spelling. `secret` is `{ user, pass }`.
 */
export function redactSecret(text, secret) {
  const forms = secretForms(secret);
  return replaceForms(String(text), [...forms, ...oneLineForms(forms)]);
}

/**
 * A server's text as a refused login's error quotes it (IMAP and SMTP; 2.3 audit, AC2): every form of the password
 * (secretForms) replaced by `[password]` in any letter case; the text put on one line (white space, control and format
 * characters, line and paragraph separators as one space), and then the forms' one-line spellings replaced, only those
 * that differ from the forms (an echo whose spacing the join changed); cut at MAX_SERVER_TEXT code points, "..."
 * marking a cut. A partial echo, or one in an encoding other than those, is not recognised.
 */
export function serverText(text, secret) {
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

/** The advice after a STARTTLS whose certificate failed verification: the setting for a certificate you trust. */
export const certificateAdvice = (prefix) =>
  `If the server uses a self-signed certificate you trust (a local bridge, say), set ${prefix}_TLS_REJECT_UNAUTHORIZED=false; otherwise check its name and certificate.`;

/** A folder that is no longer the one found at startup (moved, removed, unreadable, or replaced by a link or junction). */
export class FolderChanged extends EmailMcpError {}

/** The server's part header gave another transfer encoding than its structure: what was decoded can't be trusted. */
export class EncodingMismatch extends EmailMcpError {}

/** Gmail's advice after a refused login (a Gmail host, or a server listing X-GM-EXT-1). */
const GMAIL_LOGIN_ADVICE = 'Gmail needs an app password (2-step verification on); see the README';

/**
 * The text of a refused login at Gmail, with GMAIL_LOGIN_ADVICE as a sentence of its own.
 *
 * @param text What the server said.
 * @return The text, a full stop unless it ends in `.`, `!` or `?`, and the advice.
 */
export const withGmailAdvice = (text) => `${text}${/[.!?]$/.test(text) ? '' : '.'} ${GMAIL_LOGIN_ADVICE}`;
