/**
 * IMAP Email MCP Server (Enterprise Fork): SEND_LIMIT (B87): the most emails that an account sends in an hour, so that an
 * assistant that goes wrong, or follows an email's text, can't send without end. tools/send.ts sends through it.
 *
 * @license MIT
 */

import type { SendMailOptions, SMTPSentMessageInfo } from "nodemailer";

import type { AccountConfig } from "../types/index.ts";
import { InputError, SendOutcomeUnknownError } from "./errors.ts";
import { sendMessage } from "./smtpClient.ts";

/** The time that SEND_LIMIT counts over, in ms: a rolling hour. */
const WINDOW_MS = 60 * 60 * 1000;

/** One minute, in ms. */
const MINUTE_MS = 60 * 1000;

/** One email on the count: when the sending server took it, or undefined while it is being sent. */
type Sent = { time?: number };

/** What becomes of an email that was counted: it was `sent`, or may have been, or it was not (`release`). */
type Claim = { sent: () => void; release: () => void };

/**
 * SendLimit: when each sending login of this process sent its emails of the last hour. Another process, or this one after a
 * restart, starts its own count.
 */
export class SendLimit {
	private readonly sent: Map<string, Sent[]>;
	private readonly now: () => number;

	/**
	 * Start without a sent email.
	 *
	 * @param now The clock, in ms. By default one that a change of the computer's time doesn't move.
	 */
	public constructor(now: () => number = () => performance.now()) {
		this.sent = new Map();
		this.now = now;
	}

	/**
	 * Count an email that is about to be sent, before anything is awaited, so that calls at the same time share the limit. Its hour
	 * starts once it is sent. An account without a limit is counted too, for another one with the same login that has one.
	 *
	 * @param config The account's config: SEND_LIMIT and its sending login. Accounts with the same login share a count.
	 * @return What to call once the email is sent, or isn't. Throws InputError at the limit: the error says when the next email can
	 *   go.
	 */
	public claim(config: Pick<AccountConfig, "sendLimit" | "smtp">): Claim {
		const { sendLimit, smtp } = config;
		// The user name as it is: a server can take two that differ only in capitals for two logins.
		const login = `${smtp.host?.toLowerCase()}:${smtp.port}:${smtp.user}`;
		const now = this.now();
		const emails = (this.sent.get(login) ?? []).filter(({ time }) => time === undefined || now - time < WINDOW_MS);
		this.sent.set(login, emails);
		if (sendLimit && emails.length >= sendLimit) throw atLimit(sendLimit, emails, now);
		const email: Sent = {};
		emails.push(email);
		return {
			/** Starts the email's hour. */
			sent: () => {
				email.time ??= this.now();
			},
			/** Takes it off the count. */
			release: () => {
				const list = this.sent.get(login);
				const at = list?.indexOf(email) ?? -1;
				if (at !== -1) list?.splice(at, 1);
			},
		};
	}
}

/**
 * The error for an email over the limit.
 *
 * @param limit SEND_LIMIT, which is no more than the emails are.
 * @param emails The sending login's emails that count.
 * @param now The time on SendLimit's clock.
 * @return The InputError, for the caller to throw.
 */
function atLimit(limit: number, emails: readonly Sent[], now: number): InputError {
	// The one that has to be over an hour old before there is room again. Those being sent now are the last to be.
	const last = emails
		.map(({ time }) => time ?? Number.POSITIVE_INFINITY)
		.sort((a, b) => a - b)
		.at(-limit);
	const pending = emails.filter(({ time }) => time === undefined).length;
	const wait = (last ?? now) + WINDOW_MS - now;
	const minutes = Math.ceil(wait / MINUTE_MS);
	const when = Number.isFinite(wait)
		? `in ${minutes} ${minutes === 1 ? "minute" : "minutes"} (${new Date(Date.now() + wait).toISOString()})`
		: "an hour after one that is being sent now, or at once if that one can't be sent";
	return new InputError(
		`This account's sending login has sent ${emails.length === 1 ? "1 email" : `${emails.length} emails`} within an hour${pending ? ` (${pending} of them still being sent)` : ""}, and SEND_LIMIT is ${limit}: nothing was sent. The next one ` +
			`can be sent ${when}. Tell the user; only they can change the limit.`,
	);
}

/** The emails that this process has sent. */
const sendLimit = new SendLimit();

/**
 * Send an email, if SEND_LIMIT leaves room for it. It counts once, however many get it, and also when it is unknown whether it
 * was sent; one that wasn't sent doesn't count.
 *
 * @param config The account's config: SEND_LIMIT, and what sendMessage reads.
 * @param mail The email, as sendMessage takes it.
 * @return sendMessage's promise. Rejects with InputError at the limit, nothing sent, and as sendMessage does.
 */
export async function sendWithinLimit(config: AccountConfig, mail: SendMailOptions): Promise<SMTPSentMessageInfo> {
	const claim = sendLimit.claim(config);
	try {
		const info = await sendMessage(config, mail);
		claim.sent();
		return info;
	} catch (err) {
		if (err instanceof SendOutcomeUnknownError) claim.sent();
		else claim.release();
		throw err;
	}
}
