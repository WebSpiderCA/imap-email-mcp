/**
 * IMAP Email MCP Server (Enterprise Fork): the SMTP transport and sendMessage: STARTTLS required unless turned off, and
 * D13's "unknown whether it was sent" when the connection fails after the server had the message. No tool rules.
 *
 * @license MIT
 */

import type { SendMailOptions, SMTPSentMessageInfo, SMTPTransportOptions, Transporter } from "nodemailer";
import nodemailer from "nodemailer";

import type { AccountConfig } from "../types/index.ts";
import { accountName } from "./config.ts";
import { NO_CONTENT_ACCESS } from "./constants.ts";
import {
	certificateAdvice,
	getErrorField,
	getErrorKind,
	redactSecret,
	SendOutcomeUnknownError,
	serverText,
	SmtpError,
	TLS_CERT_ERROR,
	withGmailAdvice,
} from "./errors.ts";
import { loggerOf } from "./logger.ts";
import { refuseUnwritable } from "./recipients.ts";

/** The transporter smtpTransport makes: nodemailer's SMTP transport, whose sendMail resolves to SMTPSentMessageInfo. */
type SmtpTransporter = Transporter<SMTPSentMessageInfo, SMTPTransportOptions>;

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
 * @param onCommand Called with each SMTP command before it is sent (nodemailer hides the credentials in AUTH's).
 * @return The transporter.
 */
function smtpTransport(config: AccountConfig, onCommand: (command: unknown) => void): SmtpTransporter {
	return nodemailer.createTransport({
		host: config.smtp.host,
		port: config.smtp.port,
		secure: config.smtp.secure,
		// nodemailer then sends STARTTLS even when EHLO doesn't list it, and fails (ETLS) before AUTH if it doesn't work.
		...(smtpRequiresStartTls(config) ? { requireTLS: true } : {}),
		auth: { user: config.smtp.user, pass: config.smtp.pass },
		tls: { rejectUnauthorized: config.smtp.rejectUnauthorized },
		// nodemailer tells which command it is at only in its log. Every level comes here; nothing is kept or written.
		transactionLog: true,
		logger: {
			/** Passes on the lines of nodemailer's log that are what the client sends. */
			debug: (entry: Record<string, unknown>, message: unknown): void => {
				if (entry.tnx === "client") onCommand(message);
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
 * The message of nodemailer's error with no password in it: nodemailer puts the server's whole reply there, and a
 * server can echo the password in any reply. Its own words are never changed, whatever the password is.
 *
 * @param config The account's config: its SMTP user and password.
 * @param err The error sendMail rejected with.
 * @return Its `message`, with `[password]` for each form of the password (redactSecret) in the reply (`response`).
 */
function messageWithoutPassword(config: AccountConfig, err: unknown): unknown {
	const message = getErrorField(err, "message");
	const reply = getErrorField(err, "response");
	if (typeof message !== "string" || typeof reply !== "string" || !reply) return message;
	return message.replaceAll(reply, () => redactSecret(reply, config.smtp));
}

/**
 * sendMail, with a certificate refused under TLS from the start (SMTP_SECURE) reported with certificateAdvice, and a
 * failed required STARTTLS reported naming the setting: ETLS (which nodemailer raises only while
 * upgrading, before AUTH and DATA), a refused certificate, which nodemailer passes on as ESOCKET with the code in
 * originalCode, or any failure while STARTTLS is the last command sent (text that isn't TLS, a reset, a timeout, a
 * reply cut off by the close, whose text the message then has: messageWithoutPassword). Any other error is passed on as
 * it is.
 *
 * @param config The account's config, for whether TLS is from the start, whether STARTTLS is required, and the password
 *   no message may show.
 * @param transporter The account's transport (smtpTransport).
 * @param mail The message, as sendMail takes it.
 * @param isUpgrading Whether STARTTLS is the last command sent, so no AUTH or DATA has been. False when that isn't
 *   known: the error is then passed on, never read as "not sent".
 * @return A promise that resolves to sendMail's result. With SMTP_SECURE, or with STARTTLS not required, when sendMail rejects with ESOCKET on CONN
 *   whose `originalCode` is one of Node's certificate codes, it rejects with an SmtpError, that error its cause: the
 *   certificate was refused, with Node's reason, and neither the password nor the message was sent. When STARTTLS is
 *   required and sendMail rejects with ETLS, with ESOCKET on CONN whose `originalCode` is one of Node's certificate
 *   codes (TLS_CERT_ERROR), or with any error while isUpgrading, it rejects with an SmtpError, that error its cause,
 *   saying neither the password nor the message was sent: that the server did not offer STARTTLS, with SMTP_TLS_ADVICE
 *   (ETLS on STARTTLS with the server's reply, a non-empty text); else that STARTTLS failed, with
 *   messageWithoutPassword's message and certificateAdvice for a certificate code, else SMTP_TLS_ADVICE. Otherwise it
 *   rejects with sendMail's error as it is. Rejects with TypeError when sendMail's error has `code` ESOCKET, `command`
 *   CONN and an `originalCode` that can't be made text (an object with no prototype), STARTTLS required or not; or, for
 *   the "STARTTLS failed" error, when its `message` can't be made text (a symbol, an object with no prototype).
 *   nodemailer's errors never are.
 */
async function smtpSend(
	config: AccountConfig,
	transporter: SmtpTransporter,
	mail: SendMailOptions,
	isUpgrading: () => boolean,
): Promise<SMTPSentMessageInfo> {
	try {
		return await transporter.sendMail(mail);
	} catch (err) {
		const code = getErrorField(err, "code");
		const command = getErrorField(err, "command");
		// nodemailer reports a socket error during the upgrade as ESOCKET on the connection (command CONN).
		const socketCode = code === "ESOCKET" && command === "CONN" ? String(getErrorField(err, "originalCode") ?? "") : "";
		const certificate = TLS_CERT_ERROR.test(socketCode);
		if (certificate && !smtpRequiresStartTls(config))
			throw new SmtpError(
				`The SMTP server's certificate was refused (${getErrorField(err, "message")}), so neither the password nor the message was sent. ${certificateAdvice("SMTP")}`,
				{ cause: err },
			);
		const upgradeFailed = code === "ETLS" || certificate || isUpgrading();
		if (!err || !smtpRequiresStartTls(config) || !upgradeFailed) throw err;
		const response = getErrorField(err, "response");
		const refused = code === "ETLS" && command === "STARTTLS" && typeof response === "string" && response !== "";
		throw new SmtpError(
			refused
				? `The SMTP server did not offer STARTTLS, so neither the password nor the message was sent. ${SMTP_TLS_ADVICE}`
				: `STARTTLS with the SMTP server failed (${`${messageWithoutPassword(config, err)}`.trim()}), so neither the password nor the message was sent. ${certificate ? certificateAdvice("SMTP") : SMTP_TLS_ADVICE}`,
			{ cause: err },
		);
	}
}

/**
 * The error for an SMTP failure after the message data was handed over (D13): the server may have the message, so
 * a retry may send it twice. `reason` is the library's message, which may have the server's answer in it.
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
 * no reply code), or answered with a code that refuses nothing: its replies are out of step then, and the one to the message
 * hasn't been read. A reply refusing the message (4xx or 5xx), a failure before DATA, or our own message stream failing (ESTREAM:
 * the data never ended) means it was not sent.
 *
 * @param err What the send rejected with.
 * @param handedOver Whether nodemailer started writing the message data.
 * @return True when `handedOver` is true, the error's `responseCode` is not a number of 400 or more and its `code` is not ESTREAM
 *   (an error of null or undefined too); false otherwise.
 */
const isOutcomeUnknown = (err: unknown, handedOver: boolean): boolean =>
	handedOver && !(Number(getErrorField(err, "responseCode")) >= 400) && getErrorField(err, "code") !== "ESTREAM";

/**
 * A refused SMTP login (nodemailer's EAUTH, before any message data is sent) as `Login failed for account "<name>"
 * (SMTP): <the server's text>`, the text as the IMAP login error gives it (serverText: an echoed password replaced, on
 * one line, at most 300 code points; 2.3 audit, AC2): the server's reply when nodemailer has it, else nodemailer's
 * message (its own "Missing credentials for ..."). nodemailer's message alone ("Invalid login: <the whole reply>") was
 * passed on unbounded, with any password the server echoed. Keeps the rule that no password reaches a result.
 * A login that Gmail refuses for good gets the same advice as over IMAP (withGmailAdvice).
 *
 * @param config The account's config: its SMTP host, user and password, and its name.
 * @param err nodemailer's EAUTH error.
 * @return An SmtpError, `err` its cause, naming the account, with the text: `err.response` when it is text other than
 *   "", else `err.message` when truthy, else "the server refused the login". Throws TypeError when the text used is
 *   `err.message` and that can't be made text (an object with no prototype; a symbol is made text).
 */
function smtpLoginError(config: AccountConfig, err: unknown): SmtpError {
	const response = getErrorField(err, "response");
	const reply = typeof response === "string" ? response : "";
	const text = serverText(reply || getErrorField(err, "message") || "the server refused the login", {
		user: config.smtp?.user,
		pass: config.smtp?.pass,
	});
	const host = String(config.smtp?.host ?? "")
		.trim()
		.toLowerCase();
	// A 4xx is a failure for now, such as too many logins: an app password would change nothing.
	const isRefused = !/^4\d\d$/.test(String(getErrorField(err, "responseCode")));
	const gmail = isRefused && (host === "smtp.gmail.com" || host === "smtp.googlemail.com");
	return new SmtpError(
		`Login failed for account "${accountName(config)}" (SMTP): ${gmail ? withGmailAdvice(text) : text}`,
		{ cause: err },
	);
}

/**
 * Send `mail` over SMTP (smtpTransport, smtpSend) with file and URL access off, on the transport and on the message.
 * A failure after the message data was handed over is reported as "unknown whether it was sent" (D13), never as a
 * plain error that invites a retry. The transport is closed whatever happens; a close that throws changes nothing, so
 * it never makes an accepted send look failed (FIX-B56). The outcome is logged, and the logger never throws.
 *
 * @param config The account's config: its SMTP settings and name.
 * @param mail The message, as sendMail takes it (MailComposer's fields, or `raw` with an `envelope`); NO_CONTENT_ACCESS
 *   is spread over it, so a part given as a path or URL is refused, never read or fetched.
 * @return A promise that resolves to the server's acceptance (sendMail's result: its `messageId` among them). It
 *   rejects, when nodemailer had started writing the message data and the error has no `responseCode` of 400 or more and
 *   isn't ESTREAM, with a SendOutcomeUnknownError (sendUnknown's message, with the error's `message`, or the error as
 *   text when that is null or undefined), that error its cause; else, for EAUTH, with smtpLoginError's error; else
 *   with smtpSend's error (the STARTTLS errors, or nodemailer's: a refused part's ESTREAM, its
 *   `originalCode` EFILEACCESS or EURLACCESS, among them), as it is unless the server's reply echoes the password: then
 *   an SmtpError with messageWithoutPassword's message. It rejects with TypeError when smtpSend, sendUnknown or
 *   smtpLoginError throws one. Before any connection it rejects with InputError for a recipient that nodemailer would leave
 *   out (refuseUnwritable).
 */
export async function sendMessage(config: AccountConfig, mail: SendMailOptions): Promise<SMTPSentMessageInfo> {
	refuseUnwritable(mail);
	// Stays false if nodemailer ever stops logging its commands: no failure is then said to come before the password.
	let upgrading = false;
	const transporter = smtpTransport(config, (command) => {
		upgrading = command === "STARTTLS";
	});
	// Set when nodemailer starts writing the message: it pipes the message stream only once the server took DATA.
	let handedOver = false;
	transporter.use("stream", (m, done) => {
		const create = m.message.createReadStream.bind(m.message);
		/** The message's stream as nodemailer makes it, its `pipe` replaced by the one below. */
		m.message.createReadStream = (...rest) => {
			const stream = create(...rest);
			const pipe = stream.pipe.bind(stream);
			/** Notes that nodemailer starts writing the message, then pipes it as usual. */
			stream.pipe = (dest, options) => {
				handedOver = true;
				return pipe(dest, options);
			};
			return stream;
		};
		done();
	});
	try {
		const info = await smtpSend(config, transporter, { ...mail, ...NO_CONTENT_ACCESS }, () => upgrading);
		loggerOf(config).write("info", "send", () => ({
			account: accountName(config),
			outcome: "accepted",
			accepted: info.accepted.length,
			rejected: info.rejected.length,
		}));
		return info;
	} catch (err) {
		const isUnknown = isOutcomeUnknown(err, handedOver);
		loggerOf(config).write("warn", "send", () => ({
			account: accountName(config),
			outcome: isUnknown ? "unknown" : "failed",
			...getErrorKind(err),
		}));
		if (isUnknown) {
			const reason = messageWithoutPassword(config, err) ?? String(err);
			throw new SendOutcomeUnknownError(sendUnknown(reason), { cause: err });
		}
		if (getErrorField(err, "code") === "EAUTH") {
			const refused = smtpLoginError(config, err);
			loggerOf(config).write("warn", "login_refused", () => ({
				account: accountName(config),
				protocol: "smtp",
				reason: refused.message,
			}));
			throw refused;
		}
		const message = messageWithoutPassword(config, err);
		throw message === getErrorField(err, "message") ? err : new SmtpError(String(message), { cause: err });
	} finally {
		try {
			transporter.close();
		} catch {
			/* The outcome is already known: an accepted send must not reject, nor a failed one lose its error. */
		}
	}
}
