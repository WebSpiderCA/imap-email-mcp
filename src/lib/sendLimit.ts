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

/**
 * SendLimit: when each sending login of this process sent its emails of the last hour. Another process, or this one after a
 * restart, starts its own count.
 */
export class SendLimit {
	private readonly sent: Map<string, number[]>;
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
	 * Count an email that is about to be sent, before anything is awaited, so that calls at the same time share the limit.
	 *
	 * @param config The account's config: SEND_LIMIT and its sending login. Accounts with the same login share a count.
	 * @return A function that takes the email off the count again, for one that wasn't sent. Throws InputError at the limit:
	 *   the error says when the next email can go.
	 */
	public claim(config: Pick<AccountConfig, "sendLimit" | "smtp">): () => void {
		const { sendLimit, smtp } = config;
		if (!sendLimit) return () => {};
		const login = `${smtp.host}:${smtp.port}:${smtp.user}`.toLowerCase();
		const now = this.now();
		const times = (this.sent.get(login) ?? []).filter((time) => now - time < WINDOW_MS);
		this.sent.set(login, times);
		// The one that has to be over an hour old before there is room again.
		const oldest = times.at(-sendLimit);
		if (oldest !== undefined) {
			const wait = oldest + WINDOW_MS - now;
			const minutes = Math.ceil(wait / MINUTE_MS);
			throw new InputError(
				`This account's sending login has sent ${times.length === 1 ? "1 email" : `${times.length} emails`} within an hour, and SEND_LIMIT is ${sendLimit}: nothing was sent. The next one ` +
					`can be sent in ${minutes} ${minutes === 1 ? "minute" : "minutes"} (${new Date(Date.now() + wait).toISOString()}). Tell the user; ` +
					"only they can change the limit.",
			);
		}
		times.push(now);
		return () => {
			const list = this.sent.get(login);
			const at = list?.indexOf(now) ?? -1;
			if (at !== -1) list?.splice(at, 1);
		};
	}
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
	const release = sendLimit.claim(config);
	try {
		return await sendMessage(config, mail);
	} catch (err) {
		if (!(err instanceof SendOutcomeUnknownError)) release();
		throw err;
	}
}
