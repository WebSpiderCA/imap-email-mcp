/**
 * IMAP Email MCP Server (Enterprise Fork): the mail server's own words when it refuses an IMAP command (B101). imapflow words every
 * refusal only as "Command failed", and for some commands gives just false, so the words are taken where each command
 * ends.
 *
 * @license MIT
 */

import type { ImapFlow } from "imapflow";

import type { Secret } from "./errors.ts";
import { getErrorField, getErrorMessage, serverText } from "./errors.ts";

/** The commands of which imapflow gives a refusal as just false, without the "UID" that they are sent with. */
type RefusableCommand = "COPY" | "EXPUNGE" | "SEARCH" | "STORE";

/**
 * imapflow's exec, which runs one command; imapflow marks it internal, so its published types leave it out. Every command
 * of a connection goes through it, imapflow's own too.
 */
type ExecClient = { exec: (command: string, ...rest: unknown[]) => Promise<unknown> };

/** What is known of a refused command's error: the server's words (serverSaid's text), and the message without advice. */
type Refusal = { words: string; message: string };

/** What each connection's last refusal of a command said (serverSaid's text), by command; none once an operation starts. */
const refusals = new WeakMap<object, Map<string, string>>();

/** What each refused command's own error said, so that an error is never given another one's words. */
const refusedErrors = new WeakMap<object, Refusal>();

/**
 * imapflow's operations that give a refusal as just false. Some give false without sending anything, such as a flag that the
 * folder doesn't take, so each starts without the words of an earlier one. messageDelete is messageFlagsAdd and then EXPUNGE.
 */
const OPERATIONS = ["messageCopy", "messageDelete", "messageFlagsAdd", "messageFlagsRemove", "search"] as const;

/** A command's name without "UID", in upper case. */
const commandName = (command: string): string => command.toUpperCase().replace(/^UID /, "");

/**
 * Whether an error is the mail server's NO or BAD to a command, and not a lost connection or a timeout.
 *
 * @param err The error, as caught.
 * @return True for a refusal.
 */
export function isRefusal(err: unknown): boolean {
	const status = getErrorField(err, "responseStatus");
	return status === "NO" || status === "BAD";
}

/**
 * What an error says after a NO to a FETCH: Gmail refuses the whole read when another program moves or deletes one of the
 * emails at that moment. It speaks only of reading.
 */
const READ_AGAIN = ". If an email was moved or deleted at that moment, reading again works";

/**
 * Keep the mail server's words of each command that it refuses on this connection, for serverSaid, and put them in the
 * error in place of imapflow's "Command failed". The words are the server's text on one line, with the password replaced
 * and at most 300 characters (serverText), a double quote made single so that they end where the quote does.
 *
 * @param client The client, once logged in: a refused login is worded by loginError.
 * @param secret The account's user and password.
 */
export function nameRefusals(client: ImapFlow, secret: Secret): void {
	const connection = client as ImapFlow & ExecClient;
	const said = new Map<string, string>();
	refusals.set(client, said);
	for (const name of OPERATIONS) {
		const operation = client[name].bind(client) as (...args: unknown[]) => unknown;
		Object.assign(client, {
			/**
			 * Runs the operation as imapflow does, without the words of an earlier one.
			 *
			 * @param args imapflow's arguments, passed on as they are.
			 * @return imapflow's own promise.
			 */
			[name]: (...args: unknown[]): unknown => {
				said.clear();
				return operation(...args);
			},
		});
	}
	const exec = connection.exec.bind(connection);
	/**
	 * Runs a command as imapflow does; only the error's message is changed, before anyone reads it.
	 *
	 * @param command The command, such as `UID FETCH`.
	 * @param rest imapflow's other arguments, passed on as they are.
	 * @return imapflow's own promise.
	 */
	connection.exec = (command: string, ...rest: unknown[]): Promise<unknown> => {
		const name = commandName(command);
		said.delete(name);
		const result = exec(command, ...rest);
		result.catch((err: unknown) => {
			if (!isRefusal(err)) return;
			const text = getErrorField(err, "responseText");
			const words = typeof text === "string" ? serverText(text, secret).replaceAll('"', "'") : "";
			const quoted = words ? ` (the server said "${words}")` : "";
			said.set(name, quoted);
			if (!(err instanceof Error)) return;
			const isRead = name === "FETCH";
			const message = `The mail server refused ${isRead ? "to give the emails asked for" : `the command ${name}`}${quoted}`;
			refusedErrors.set(err, { words: quoted, message });
			err.message = isRead && getErrorField(err, "responseStatus") === "NO" ? message + READ_AGAIN : message;
		});
		return result;
	};
}

/**
 * What the mail server said when it last refused a command on this connection, for a refusal that imapflow gives as just
 * false. It follows the words that say who refused what: `The server refused to search "INBOX"` and then this.
 *
 * @param client The connection's client.
 * @param command The command that was refused just now.
 * @return ` (the server said "<text>")`, with a space before it; "" when the server gave no reason, or didn't refuse.
 */
export const serverSaid = (client: object, command: RefusableCommand): string =>
	refusals.get(client)?.get(command) ?? "";

/**
 * Whether the mail server refused a command of the operation that ran just now, with or without words.
 *
 * @param client The connection's client.
 * @param command The one to look for, such as EXPUNGE after a messageDelete that gave false.
 * @return True when it was refused; false when it went well, wasn't sent, or got no answer (a lost connection).
 */
export const wasRefused = (client: object, command: RefusableCommand): boolean =>
	refusals.get(client)?.has(command) ?? false;

/** What is known of a refusal by its error, or by the error that is its cause (openFolder's and saveMessage's). */
const refusalOf = (err: unknown): Refusal | undefined =>
	[err, getErrorField(err, "cause")]
		.map((one) => (one instanceof Error ? refusedErrors.get(one) : undefined))
		.find((refusal) => refusal !== undefined);

/**
 * What the mail server said with this very error, when a command was refused.
 *
 * @param err The error, as caught, or one that has it as its cause.
 * @return serverSaid's text; "" when the server gave no reason, or the error isn't a refusal.
 */
export const refusalWords = (err: unknown): string => refusalOf(err)?.words ?? "";

/**
 * An error's message for a result of something that is done, such as a sent email: without the advice to read again, which
 * could be taken for advice to send it again.
 *
 * @param err The error, as caught.
 * @return The message, as getErrorMessage gives it but for that advice.
 */
export const messageWithoutAdvice = (err: unknown): unknown =>
	(err instanceof Error ? refusedErrors.get(err)?.message : undefined) ?? getErrorMessage(err);

/**
 * Put the mail server's words in a text, before what follows in brackets, such as its advice.
 *
 * @param text The text, such as `still in Drafts: … (do not retry)`.
 * @param words serverSaid's or refusalWords' text.
 * @return The text with the words before its first bracket, or at its end when it has none.
 */
export function withWords(text: string, words: string): string {
	const advice = text.indexOf(" (");
	return advice < 0 ? `${text}${words}` : `${text.slice(0, advice)}${words}${text.slice(advice)}`;
}
