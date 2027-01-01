/**
 * IMAP Email MCP Server (Enterprise Fork): the mail server's own words when it refuses an IMAP command (B101). imapflow words every
 * refusal only as "Command failed", and for some commands gives just false, so the words are taken where each command
 * ends.
 *
 * @license MIT
 */

import type { ImapFlow } from "imapflow";

import type { Secret } from "./errors.ts";
import { getErrorField, getErrorMessage, ImapError, serverText } from "./errors.ts";

/**
 * The commands of which imapflow gives a refusal as just false, without the "UID" that they are sent with, and LIST, which
 * folderList.ts sends itself; and CREATE, whose error doesn't say that the server asked to wait when the connection was lost then.
 */
type RefusableCommand =
	"COPY" | "CREATE" | "EXPUNGE" | "GETQUOTA" | "GETQUOTAROOT" | "LIST" | "MOVE" | "SEARCH" | "STATUS" | "STORE";

/**
 * imapflow's exec, which runs one command; imapflow marks it internal, so its published types leave it out. Every command
 * of a connection goes through it, imapflow's own too.
 */
type ExecClient = { exec: (command: string, ...rest: unknown[]) => Promise<unknown> };

/** What imapflow's exec resolves to, as far as it is read here: the server's last line, and what lets imapflow read on. */
type Ended = { response?: { command?: string; attributes?: { type?: string; value?: unknown }[] }; next?: () => void };

/**
 * What is known of a refused command's error: the server's words (serverSaid's text), the message without advice, and whether the
 * server only asked to wait.
 */
type Refusal = { words: string; message: string; isWait?: true };

/** A connection's last refusal of a command: what it said (serverSaid's text), and whether it only asks to wait. */
type CommandRefusal = { words: string; isWait: boolean };

/** Each connection's last refusals, by command; none once an operation starts. */
const refusals = new WeakMap<object, Map<string, CommandRefusal>>();

/** What each refused command's own error said, so that an error is never given another one's words. */
const refusedErrors = new WeakMap<object, Refusal>();

/**
 * imapflow's operations that give a refusal as just false. Some give false without sending anything, such as a flag that the
 * folder doesn't take, so each starts without the words of an earlier one. messageDelete is messageFlagsAdd and then EXPUNGE.
 */
const OPERATIONS = ["messageCopy", "messageDelete", "messageFlagsAdd", "messageFlagsRemove", "search"] as const;

/** A command's name without "UID", in upper case. */
const commandName = (command: string): string => command.toUpperCase().replace(/^UID /, "");

/** Whether an error is the mail server's NO or BAD to a command. */
function hasNoAnswer(err: unknown): boolean {
	const status = getErrorField(err, "responseStatus");
	return status === "NO" || status === "BAD";
}

/**
 * Whether the server only asks to wait: Microsoft 365 answers BAD when an account sends commands too fast.
 *
 * @param err The error, as caught.
 * @return True for such an answer.
 */
export const isThrottled = (err: unknown): boolean => getErrorField(err, "code") === "ETHROTTLE";

/**
 * Whether an error is the mail server's NO or BAD to a command, and not a lost connection, a timeout or a request to wait.
 *
 * @param err The error, as caught.
 * @return True for a refusal.
 */
export function isRefusal(err: unknown): boolean {
	return hasNoAnswer(err) && !isThrottled(err);
}

/**
 * What the server said with an error, for the text of another.
 *
 * @param err The error, as caught.
 * @param secret The account's user and password, which are replaced.
 * @return ` (the server said "<text>")`, on one line, a double quote in it made single; "" when it gave no reason.
 */
function quotedWords(err: unknown, secret: Secret): string {
	const text = getErrorField(err, "responseText");
	const words = typeof text === "string" ? serverText(text, secret).replaceAll('"', "'") : "";
	return words ? ` (the server said "${words}")` : "";
}

/**
 * The error of a server that asks to wait. A result of something that is done gives it without the advice
 * (messageWithoutAdvice).
 *
 * @param words What the server said: ` (the server said "<text>")`, or "".
 * @param undone What wasn't done for it, such as `UID 5 was not moved`; "" (the default) says nothing of it.
 * @param err The error to word; a new one unless it is given.
 * @param step What it asks to wait before.
 * @return `err`, worded.
 */
function waitError(
	words: string,
	undone: string = "",
	err: Error = new ImapError(""),
	step: "command" | "login" = "command",
): Error {
	const message = `The mail server asks to wait before the next ${step}${words}`;
	refusedErrors.set(err, { words, message, isWait: true });
	err.message = `${message}${undone && `, so ${undone}`}: try again in a few minutes`;
	return err;
}

/**
 * What an error says after a NO to a FETCH: Gmail refuses the whole read when another program moves or deletes one of the
 * emails at that moment. It speaks only of reading.
 */
const READ_AGAIN = ". If an email was moved or deleted at that moment, reading again works";

/** The commands that change something, which nothing tells to be done but their answer. */
const CHANGING = new Set(["APPEND", "COPY", "CREATE", "EXPUNGE", "MOVE", "STORE"]);

/** imapflow's code for an answer that is neither OK, NO nor BAD. */
const UNREADABLE = "InvalidResponse";

/**
 * Give a NO as the refusal that it is. imapflow takes one that says "Some of the requested messages no longer exist" for an OK,
 * which is meant for a FETCH that gives the other emails; of a COPY or a STORE it would say that it is done.
 *
 * @param ended What a command other than FETCH ended with.
 * @return The same, when it isn't a NO. Throws an error like imapflow's own for a refused command when it is.
 */
function refuseNo(ended: unknown): unknown {
	const { response, next } = (ended ?? {}) as Ended;
	if (response?.command?.toUpperCase() !== "NO") return ended;
	next?.();
	const text = (response.attributes ?? []).find(({ type }) => type === "TEXT")?.value;
	throw Object.assign(new Error("Command failed"), {
		response,
		responseStatus: "NO",
		responseText: typeof text === "string" ? text : "",
	});
}

/**
 * Keep a plain EXPUNGE from ever being sent, and keep the mail server's words of each command that it refuses on this connection, for
 * serverSaid, and put them in the error in place of imapflow's "Command failed". The words are the server's text on one line, with the password replaced
 * and at most 300 characters (serverText), a double quote made single so that they end where the quote does.
 *
 * @param client The client, once logged in: a refused login is worded by loginError.
 * @param secret The account's user and password.
 */
export function nameRefusals(client: ImapFlow, secret: Secret): void {
	const connection = client as ImapFlow & ExecClient;
	const said = new Map<string, CommandRefusal>();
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
		// It removes every email that is flagged \\Deleted, also those of other programs. imapflow sends it in place of UID EXPUNGE when
		// the server takes UIDPLUS back in the middle of a deletion. Here it counts as refused: the email is flagged, and stays.
		if (command.toUpperCase() === "EXPUNGE") {
			said.set(name, { words: "", isWait: false });
			return Promise.reject(new ImapError("EXPUNGE for the whole folder is never sent"));
		}
		const result = name === "FETCH" ? exec(command, ...rest) : exec(command, ...rest).then(refuseNo);
		result.catch((err: unknown) => {
			// The command may have been carried out, as when the connection is lost during it. So the connection is given up, and every
			// tool says what it says then. imapflow alone gives it as a refusal.
			if (CHANGING.has(name) && getErrorField(err, "code") === UNREADABLE) client.close();
			// The connection was lost while imapflow waited as the server asked: the answer was a refusal all the same. Its words are gone.
			if (getErrorField(err, "rejectedFrom") === "throttleAbort") {
				said.set(name, { words: "", isWait: true });
				if (err instanceof Error) waitError("", "", err);
			}
			if (!hasNoAnswer(err)) return;
			const quoted = quotedWords(err, secret);
			said.set(name, { words: quoted, isWait: isThrottled(err) });
			if (!(err instanceof Error)) return;
			if (isThrottled(err)) {
				waitError(quoted, "", err);
				return;
			}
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
	refusals.get(client)?.get(command)?.words ?? "";

/**
 * Whether the mail server refused a command of the operation that ran just now, with or without words.
 *
 * @param client The connection's client.
 * @param command The one to look for, such as EXPUNGE after a messageDelete that gave false.
 * @return True when it was refused; false when it went well, wasn't sent, or got no answer (a lost connection).
 */
export const wasRefused = (client: object, command: RefusableCommand): boolean =>
	refusals.get(client)?.has(command) ?? false;

/**
 * The error for a login that the server only asked to wait before.
 *
 * @param err The login's error (isThrottled).
 * @param secret The account's user and password.
 * @return The error, `err` its cause.
 */
export function loginWaitError(err: unknown, secret: Secret): Error {
	return waitError(quotedWords(err, secret), "", new ImapError("", { cause: err }), "login");
}

/**
 * The error for an operation that imapflow gives as refused (just false) where the server only asked to wait.
 *
 * @param client The connection's client.
 * @param command The command that failed just now.
 * @param undone What wasn't done for it, for the message.
 * @return The error; null when the server refused the command, or didn't answer it.
 */
export function askedToWait(client: object, command: RefusableCommand, undone?: string): Error | null {
	const refusal = refusals.get(client)?.get(command);
	return refusal?.isWait ? waitError(refusal.words, undone) : null;
}

/** Connections that were lost while imapflow waited as the server asked. */
const lostWaiting = new WeakSet<object>();

/** imapflow's wait after a command that the server asks to wait for, which its types leave out. It gives true when the connection was lost. */
type WithWait = { throttleWait?: (ms: number) => Promise<boolean> };

/**
 * Keep whether a connection is lost while imapflow waits as the server asked, for lostError.
 *
 * @param client The client, not connected yet: a login can be asked to wait too.
 */
export function noteWaits(client: ImapFlow): void {
	const connection = client as unknown as WithWait;
	const wait = connection.throttleWait?.bind(client);
	if (!wait) return;
	/**
	 * Waits as imapflow does.
	 *
	 * @param ms How long, in ms.
	 * @return A promise of whether the connection was lost meanwhile.
	 */
	connection.throttleWait = async (ms: number): Promise<boolean> => {
		const isLost = await wait(ms);
		if (isLost) lostWaiting.add(client);
		return isLost;
	};
}

/** imapflow's codes for a lost connection. */
const LOST_CODES = new Set<unknown>(["NoConnection", "EConnectionClosed"]);

/**
 * The error to give for one on a connection that was lost after the server had asked to wait. Each command after that fails only with
 * "Connection not available", which doesn't say that trying again at once won't help.
 *
 * @param client The connection's client.
 * @param err The error, as caught.
 * @return An error that says that the server asks to wait, `err` its cause; `err` itself when it is another error, or the server
 *   didn't ask.
 */
export const lostError = (client: object, err: unknown): unknown =>
	lostWaiting.has(client) && LOST_CODES.has(getErrorField(err, "code")) && !isAskingToWait(err)
		? waitError("", "", new ImapError("", { cause: err }))
		: err;

/** Whether the server asked to wait while a client logged in, and the connection was then lost. */
export const wasLostWaiting = (client: object): boolean => lostWaiting.has(client);

/** Whether an error, or the one behind it, says that the server asks to wait. */
export const isAskingToWait = (err: unknown): boolean => refusalOf(err)?.isWait === true;

/**
 * Whether the server answered the command that saves an email, when that failed: then nothing was saved, also when the connection is
 * lost by now.
 *
 * @param client The connection's client.
 * @param err What saveMessage threw.
 * @return True when it refused, or asked to wait.
 */
export const wasAnswered = (client: object, err: unknown): boolean =>
	isRefusal(getErrorField(err, "cause")) || isAskingToWait(lostError(client, err));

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

/** serverSaid's text, or refusalWords', of a server that only asked to wait. */
const waitingWords = (words: string): string =>
	words ? words.replace("the server said", "the server asked to wait, and said") : " (the server asked to wait)";

/**
 * Why a step after something that is done failed, for its result.
 *
 * @param client The connection's client.
 * @param err The error of the step, as caught.
 * @return refusalWords' text, or that the server asked to wait, with its words; "" when it did neither.
 */
export function whyRefused(client: object, err: unknown): string {
	const error = lostError(client, err);
	return isAskingToWait(error) ? waitingWords(refusalWords(error)) : refusalWords(error);
}

/**
 * serverSaid, which also says when the server only asked to wait.
 *
 * @param client The connection's client.
 * @param command The command that was refused just now.
 * @return serverSaid's text, or that the server asked to wait, with its words; "" when it did neither.
 */
export const saidOrWaits = (client: object, command: RefusableCommand): string =>
	askedToWait(client, command) ? waitingWords(serverSaid(client, command)) : serverSaid(client, command);

/**
 * An error's message for a result of something that is done, such as a sent email: without the advice to read again, which
 * could be taken for advice to send it again.
 *
 * @param err The error, as caught.
 * @return The message, as getErrorMessage gives it but for that advice; "null" or "undefined" for those; a fixed text when
 *   it can't be made text. It never throws: what it speaks of is done.
 */
export function messageWithoutAdvice(err: unknown): string {
	try {
		if (err === null || err === undefined) return String(err);
		return `${(err instanceof Error ? refusedErrors.get(err)?.message : undefined) ?? getErrorMessage(err)}`;
	} catch {
		// Its `message`, or the value itself, can't be made text (an object without a prototype).
		return "an error without a readable message";
	}
}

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
