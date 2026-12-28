/**
 * IMAP Email MCP Server (Enterprise Fork): the mail server's own words when it refuses an IMAP command (B101). imapflow words every
 * refusal only as "Command failed", and for some commands gives just false, so the words are taken where each command
 * ends.
 *
 * @license MIT
 */

import type { ImapFlow } from "imapflow";

import type { Secret } from "./errors.ts";
import { getErrorField, serverText } from "./errors.ts";

/** The commands whose refusal a caller words itself, without the "UID" that most are sent with. */
type RefusableCommand = "APPEND" | "COPY" | "EXPUNGE" | "MOVE" | "SEARCH" | "SELECT" | "STORE";

/**
 * imapflow's exec, which runs one command; imapflow marks it internal, so its published types leave it out. Every command
 * of a connection goes through it, imapflow's own too.
 */
type ExecClient = { exec: (command: string, ...rest: unknown[]) => Promise<unknown> };

/** What each connection's last refusal of a command said (said's text), by command; none once the command is sent again. */
const refusals = new WeakMap<object, Map<string, string>>();

/** A command's name without "UID", in upper case; EXAMINE counts as SELECT, since both open a folder. */
const commandName = (command: string): string =>
	command
		.toUpperCase()
		.replace(/^UID /, "")
		.replace(/^EXAMINE$/, "SELECT");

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
 * What an error says of a refusal that no caller words itself.
 *
 * @param command The command, by commandName.
 * @param err imapflow's error.
 * @param words What the mail server said, as serverSaid gives it.
 * @return The message. After a NO to a FETCH it says that reading again usually works: Gmail refuses the whole read
 *   when another program removes one of the emails at that moment. It names reading, since a result of a sent email can
 *   hold this too (`answered`), and that email mustn't be sent again.
 */
function refusalMessage(command: string, err: unknown, words: string): string {
	if (command !== "FETCH") return `The mail server refused the command ${command}${words}`;
	const retry =
		getErrorField(err, "responseStatus") === "NO"
			? ". An email may have been moved or deleted at that moment; reading again usually works"
			: "";
	return `The mail server refused to give the emails asked for${words}${retry}`;
}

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
			const quoted = words ? ` (it said "${words}")` : "";
			said.set(name, quoted);
			if (err instanceof Error) err.message = refusalMessage(name, err, quoted);
		});
		return result;
	};
}

/**
 * What the mail server said when it last refused a command on this connection, to follow the words that say who refused
 * what: `The server refused to search "INBOX"` and then this.
 *
 * @param client The connection's client.
 * @param commands The command, or several of which the first with a refusal counts.
 * @return ` (it said "<text>")`, with a space before it; "" when the server gave no reason, or didn't refuse.
 */
export function serverSaid(client: object, ...commands: RefusableCommand[]): string {
	const said = refusals.get(client);
	return commands.map((command) => said?.get(command)).find(Boolean) ?? "";
}
