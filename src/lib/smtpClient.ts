/**
 * IMAP Email MCP Server: the SMTP transport and sendMessage: STARTTLS required unless turned off, and D13's "unknown
 * whether it was sent" when the connection fails after the server had the message. No tool rules.
 *
 * @license MIT
 */

import type { SendMailOptions, SMTPSentMessageInfo, SMTPTransportOptions, Transporter } from "nodemailer";
import nodemailer from "nodemailer";

import type { AccountConfig } from "../types/index.ts";
import { accountName } from "./config.ts";
import { NO_CONTENT_ACCESS } from "./constants.ts";
import { certificateAdvice, serverText, TLS_CERT_ERROR } from "./errors.ts";

/**
 * A failed send as smtpSend and sendMessage read it. nodemailer rejects with an Error carrying the fields it sets
 * (`code`, `command`, `response`, `responseCode`, `originalCode`), but a caught value is unknown, so each field is read
 * as unknown and checked where its type matters; null and undefined have no fields.
 */
type ErrorFields = Record<string, unknown> | null | undefined;

/** The transporter smtpTransport makes: nodemailer's SMTP transport, whose sendMail resolves to SMTPSentMessageInfo. */
type SmtpTransporter = Transporter<SMTPSentMessageInfo, SMTPTransportOptions>;

/** nodemailer's log message once STARTTLS has succeeded (its smtp-connection; a test fails if the text changes). */
const UPGRADED_LOG = "Connection upgraded with STARTTLS";

/** The codes of a TLS failure other than a refused certificate: OpenSSL's, as Node names them. */
const TLS_PROTOCOL_ERROR = /^(ERR_SSL_|EPROTO$)/;

/**
 * STARTTLS is required on a plain-text start (SMTP_SECURE=false) unless SMTP_REQUIRE_TLS=false.
 *
 * @param config The account's config, for its SMTP settings.
 * @return True when SMTP_SECURE is false and SMTP_REQUIRE_TLS is true; false otherwise.
 */
function smtpRequiresStartTls(config: AccountConfig): boolean {
	return !config.smtp.secure && config.smtp.requireTls;
}

/**
 * Make the account's SMTP transport: TLS from the start with SMTP_SECURE; else STARTTLS required when
 * smtpRequiresStartTls says so, and nodemailer's opportunistic STARTTLS otherwise. The certificate is checked unless
 * SMTP_TLS_REJECT_UNAUTHORIZED is false; file and URL access are off (NO_CONTENT_ACCESS).
 *
 * @param config The account's config: its SMTP host, port, TLS settings, user and password.
 * @param onUpgraded Called once STARTTLS has succeeded, before anything is sent over TLS.
 * @return The transporter.
 */
function smtpTransport(config: AccountConfig, onUpgraded: () => void): SmtpTransporter {
	return nodemailer.createTransport({
		host: config.smtp.host,
		port: config.smtp.port,
		secure: config.smtp.secure,
		// nodemailer then sends STARTTLS even when EHLO doesn't list it, and fails (ETLS) before AUTH if it doesn't work.
		...(smtpRequiresStartTls(config) ? { requireTLS: true } : {}),
		auth: { user: config.smtp.user, pass: config.smtp.pass },
		tls: { rejectUnauthorized: config.smtp.rejectUnauthorized },
		// nodemailer tells of a finished upgrade only in its log. Every level comes here; nothing is kept or written.
		logger: {
			info: (_entry: unknown, message: unknown): void => {
				if (message === UPGRADED_LOG) onUpgraded();
			},
		},
		// Every message's parts are bytes or text: nothing is read from a path or fetched from a URL.
		...NO_CONTENT_ACCESS,
	});
}

/** SMTP_REQUIRE_TLS's advice, after a refused STARTTLS. */
const SMTP_TLS_ADVICE =
	"Use SMTP_SECURE=true (port 465), or set SMTP_REQUIRE_TLS=false only for a trusted local server.";

/**
 * sendMail, with a failed required STARTTLS reported naming the setting: ETLS (which nodemailer raises only while
 * upgrading, before AUTH and DATA), or the handshake's own error, a refused certificate or another TLS failure, which
 * nodemailer passes on as ESOCKET with the code in originalCode. The server's reply and the library's reason carry no
 * credential. Any other error is passed on as it is: a connection reset or timed out during the handshake too.
 *
 * @param config The account's config, for whether STARTTLS is required.
 * @param transporter The account's transport (smtpTransport).
 * @param mail The message, as sendMail takes it.
 * @param isUpgraded Whether STARTTLS has succeeded: a TLS failure after that may come once the password was sent.
 * @return A promise that resolves to sendMail's result. When STARTTLS is required and sendMail rejects with ETLS, or
 *   with ESOCKET on CONN whose `originalCode` is one of Node's certificate codes (TLS_CERT_ERROR) or, before the
 *   upgrade is done, another TLS failure's (TLS_PROTOCOL_ERROR), it rejects with a new Error saying neither the
 *   password nor the message was sent: that the server did not offer STARTTLS, with SMTP_TLS_ADVICE (ETLS on STARTTLS
 *   with the server's reply, a non-empty text); else that STARTTLS failed, with the error's `message` and
 *   certificateAdvice for a certificate code, else SMTP_TLS_ADVICE. Otherwise it rejects with sendMail's error as it is. Rejects with TypeError when sendMail's error has `code` ESOCKET, `command` CONN and an
 *   `originalCode` that can't be made text (an object with no prototype), STARTTLS required or not; or, for the
 *   "STARTTLS failed" error, when its `message` can't be made text (a symbol, an object with no prototype).
 *   nodemailer's errors never are.
 */
async function smtpSend(
	config: AccountConfig,
	transporter: SmtpTransporter,
	mail: SendMailOptions,
	isUpgraded: () => boolean,
): Promise<SMTPSentMessageInfo> {
	try {
		return await transporter.sendMail(mail);
	} catch (err) {
		const failure = err as ErrorFields;
		// nodemailer reports a socket error during the upgrade as ESOCKET on the connection (command CONN).
		const socketCode =
			failure?.code === "ESOCKET" && failure.command === "CONN" ? String(failure.originalCode ?? "") : "";
		const certificate = TLS_CERT_ERROR.test(socketCode);
		const handshake = certificate || (!isUpgraded() && TLS_PROTOCOL_ERROR.test(socketCode));
		if (!failure || !smtpRequiresStartTls(config) || (failure.code !== "ETLS" && !handshake)) throw err;
		const refused =
			failure.code === "ETLS" &&
			failure.command === "STARTTLS" &&
			typeof failure.response === "string" &&
			failure.response !== "";
		throw new Error(
			refused
				? `The SMTP server did not offer STARTTLS, so neither the password nor the message was sent. ${SMTP_TLS_ADVICE}`
				: `STARTTLS with the SMTP server failed (${`${failure.message}`.trim()}), so neither the password nor the message was sent. ${certificate ? certificateAdvice("SMTP") : SMTP_TLS_ADVICE}`,
		);
	}
}

/**
 * The error for an SMTP failure after the message data was handed over (D13): the server may have the message, so
 * a retry may send it twice. `reason` is the library's message (it carries no credential).
 *
 * @param reason The failure's message, as a template literal writes it.
 * @return The message: the connection failed after the message was handed over (with `reason`), so it is unknown
 *   whether it was sent; check the Sent folder or with a recipient before retrying. Throws TypeError when `reason`
 *   can't be made text (a symbol, an object with no prototype).
 */
const sendUnknown = (reason: unknown): string =>
	`The SMTP connection failed after the message was handed over (${reason}), so it is unknown whether it was sent. ` +
	"Check the Sent folder (if your provider files sent mail itself) or with a recipient before retrying: a retry may send it twice.";

/**
 * Whether an SMTP error leaves it unknown whether the message was sent: the message data was handed over (nodemailer
 * pipes it only after the server's 354 to DATA) and the server never answered it (a timeout or a dropped connection:
 * no reply code). A reply refusing the message, a failure before DATA, or our own message stream failing (ESTREAM:
 * the data never ended) means it was not sent.
 *
 * @param err What the send rejected with.
 * @param handedOver Whether nodemailer started writing the message data.
 * @return True when `handedOver` is true, the error's `responseCode` is not a number and its `code` is not ESTREAM
 *   (an error of null or undefined too); false otherwise.
 */
const outcomeUnknown = (err: ErrorFields, handedOver: boolean): boolean =>
	handedOver && typeof err?.responseCode !== "number" && err?.code !== "ESTREAM";

/**
 * A refused SMTP login (nodemailer's EAUTH, before any message data is sent) as `Login failed for account "<name>"
 * (SMTP): <the server's text>`, the text as the IMAP login error gives it (serverText: an echoed password replaced, on
 * one line, at most 300 code points; 2.3 audit, AC2): the server's reply when nodemailer has it, else nodemailer's
 * message (its own "Missing credentials for ..."). nodemailer's message alone ("Invalid login: <the whole reply>") was
 * passed on unbounded, with any password the server echoed. Keeps the rule that no password reaches a result.
 *
 * @param config The account's config: its SMTP user and password, and its name.
 * @param err nodemailer's EAUTH error.
 * @return A new Error naming the account, with the text: `err.response` when it is text other than "", else
 *   `err.message` when truthy, else "the server refused the login". Throws TypeError when the text used is
 *   `err.message` and that can't be made text (an object with no prototype; a symbol is made text).
 */
function smtpLoginError(config: AccountConfig, err: Record<string, unknown>): Error {
	const reply = typeof err.response === "string" && err.response ? err.response : "";
	const text = serverText(reply || err.message || "the server refused the login", {
		user: config.smtp?.user,
		pass: config.smtp?.pass,
	});
	return new Error(`Login failed for account "${accountName(config)}" (SMTP): ${text}`);
}

/**
 * Send `mail` over SMTP (smtpTransport, smtpSend) with file and URL access off, on the transport and on the message.
 * A failure after the message data was handed over is reported as "unknown whether it was sent" (D13), never as a
 * plain error that invites a retry. The transport is closed whatever happens; a close that throws changes nothing, so
 * it never makes an accepted send look failed (FIX-B56).
 *
 * @param config The account's config: its SMTP settings and name.
 * @param mail The message, as sendMail takes it (MailComposer's fields, or `raw` with an `envelope`); NO_CONTENT_ACCESS
 *   is spread over it, so a part given as a path or URL is refused, never read or fetched.
 * @return A promise that resolves to the server's acceptance (sendMail's result: its `messageId` among them). It
 *   rejects, when nodemailer had started writing the message data and the error has no numeric `responseCode` and
 *   isn't ESTREAM, with a new Error (sendUnknown's message, with the error's `message`, or the error as text when
 *   that is null or undefined) whose `outcomeUnknown` is true; else, for EAUTH, with smtpLoginError's error; else
 *   with smtpSend's error (the STARTTLS errors, or nodemailer's as it is: a refused part's ESTREAM, its
 *   `originalCode` EFILEACCESS or EURLACCESS, among them). It rejects with TypeError when smtpSend, sendUnknown or
 *   smtpLoginError throws one.
 */
export async function sendMessage(config: AccountConfig, mail: SendMailOptions): Promise<SMTPSentMessageInfo> {
	let upgraded = false;
	const transporter = smtpTransport(config, () => {
		upgraded = true;
	});
	// Set when nodemailer starts writing the message: it pipes the message stream only once the server took DATA.
	let handedOver = false;
	transporter.use("stream", (m, done) => {
		const create = m.message.createReadStream.bind(m.message);
		m.message.createReadStream = (...rest) => {
			const stream = create(...rest);
			const pipe = stream.pipe.bind(stream);
			stream.pipe = (dest, options) => {
				handedOver = true;
				return pipe(dest, options);
			};
			return stream;
		};
		done();
	});
	try {
		return await smtpSend(config, transporter, { ...mail, ...NO_CONTENT_ACCESS }, () => upgraded);
	} catch (err) {
		const failure = err as ErrorFields;
		if (outcomeUnknown(failure, handedOver))
			throw Object.assign(new Error(sendUnknown(failure?.message ?? String(failure))), { outcomeUnknown: true });
		if (failure?.code === "EAUTH") throw smtpLoginError(config, failure);
		throw err;
	} finally {
		try {
			transporter.close();
		} catch {
			/* The outcome is already known: an accepted send must not reject, nor a failed one lose its error. */
		}
	}
}
