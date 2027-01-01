/**
 * IMAP Email MCP Server (Enterprise Fork): opening a folder and saving a message in one, with an error that names the folder
 * when the mail server refuses.
 *
 * @license MIT
 */

import type { ImapFlow, MailboxObject } from "imapflow";

import { getErrorField, ImapError, RebuiltError } from "./errors.ts";
import { isRefusal, refusalWords } from "./refusals.ts";

/** The commands that imapflow sends a folder's name with as an atom, without "UID", and where it is among the arguments. */
const NAME_AT: Record<string, number> = {
	APPEND: 0,
	COPY: 1,
	CREATE: 0,
	EXAMINE: 0,
	GETQUOTAROOT: 0,
	MOVE: 1,
	SELECT: 0,
	STATUS: 0,
	SUBSCRIBE: 0,
};

/** imapflow's exec, which runs one command; imapflow marks it internal, so its published types leave it out. */
type ExecClient = { exec: (command: string, attributes: unknown, ...rest: unknown[]) => Promise<unknown> };

/**
 * Send a folder's name that starts with a backslash in quotes. imapflow takes it for a flag, such as \\Seen, and sends it as it is,
 * which isn't valid for a name.
 *
 * @param client The client, before or after the login.
 */
export function quoteFolderNames(client: ImapFlow): void {
	const connection = client as unknown as ExecClient;
	const exec = connection.exec.bind(client);
	/**
	 * Runs a command as imapflow does.
	 *
	 * @param command The command, such as `UID COPY`.
	 * @param attributes Its arguments; a folder's name among them is changed, if need be.
	 * @param rest imapflow's other arguments, passed on as they are.
	 * @return imapflow's own promise.
	 */
	connection.exec = (command, attributes, ...rest) => {
		const name = Array.isArray(attributes)
			? (attributes[NAME_AT[command.replace(/^UID /, "")] ?? -1] as { value?: unknown } | undefined)
			: undefined;
		if (typeof name?.value !== "string" || !name.value.startsWith("\\")) return exec(command, attributes, ...rest);
		const quoted = (attributes as unknown[]).map((one) => (one === name ? { ...name, type: "STRING" } : one));
		return exec(command, quoted, ...rest);
	};
}

/** Each connection's folders, with the UIDVALIDITY that each one had when it was first opened. */
const validities = new WeakMap<object, Map<string, string>>();

/**
 * Whether a folder was rebuilt since this connection first opened it: its UIDs then name other emails (RFC 3501, 2.3.1.1).
 *
 * @param client The connected client.
 * @param folder The folder's path.
 * @param box What imapflow gives of it now.
 * @return True when its UIDVALIDITY is another; false at the first opening, and on a server that never gives one.
 */
function isRebuilt(client: object, folder: string, box: Partial<MailboxObject> | undefined): boolean {
	// Also when only one of the openings has none: then it can't be told that the folder is the same.
	const validity = String(box?.uidValidity ?? "");
	const known = validities.get(client) ?? new Map<string, string>();
	validities.set(client, known);
	const first = known.get(folder);
	if (first === undefined) known.set(folder, validity);
	return first !== undefined && first !== validity;
}

/** openFolder's options: imapflow's, and `isCompared` for a caller that compares the UIDVALIDITY itself. */
type OpenOptions = NonNullable<Parameters<ImapFlow["mailboxOpen"]>[1]> & { isCompared?: true };

/**
 * Open a folder, with an error that names it when the server refuses: a mistyped name is the commonest reason. The
 * server's own words follow (refusalWords): of the LIST that imapflow sends first, or of the SELECT. Each call has its own
 * connection, so a folder that is opened again there is read by the UIDs that were found before: when it was rebuilt
 * meanwhile, they name other emails, and it is an error.
 *
 * @param client The connected client.
 * @param folder The folder, as the call or a setting names it.
 * @param options imapflow's: `readOnly` for EXAMINE, which changes nothing in the folder; and `isCompared`.
 * @return A promise of the folder as imapflow describes it. Rejects with an ImapError, imapflow's its cause, when the server
 *   refuses to open it, and with a RebuiltError when it was rebuilt since (not with `isCompared`); and with imapflow's error otherwise.
 */
export async function openFolder(
	client: Pick<ImapFlow, "mailboxOpen">,
	folder: string,
	{ isCompared, ...options }: OpenOptions = {},
): ReturnType<ImapFlow["mailboxOpen"]> {
	let box: MailboxObject;
	try {
		box = await client.mailboxOpen(folder, options);
	} catch (err) {
		if (!isRefusal(err)) throw err;
		throw new ImapError(
			`Could not open the folder "${folder}": the mail server refused${refusalWords(err)}. Check its name (list_folders has them all)`,
			{ cause: err },
		);
	}
	// By the path that imapflow made of it: INBOX can be written in any case.
	if (isRebuilt(client, box?.path ?? folder, box) && !isCompared)
		throw new RebuiltError(`The folder "${folder}" was rebuilt on the mail server during this call: call again`);
	return box;
}

/**
 * Save a message in a folder (APPEND), with an error that says so when the server refuses.
 *
 * @param client The connected client.
 * @param folder The folder, by its path as listed or set.
 * @param message The message's bytes, its `flags` and its internal `date`.
 * @param refused What the error says when the server refuses, such as `Server refused to save the draft in "Drafts"`.
 * @return A promise of imapflow's answer, or false when the connection isn't logged in. Rejects with an ImapError, imapflow's
 *   its cause, when the server refuses, saying that the mailbox is full when the server gave that code, or that the message
 *   is over the size that it takes (imapflow then doesn't send it), else what the server said; and with imapflow's error otherwise.
 */
export async function saveMessage(
	client: Pick<ImapFlow, "append">,
	folder: string,
	{ raw, flags, date }: { raw: Buffer; flags: string[]; date: Date },
	refused: string,
): ReturnType<ImapFlow["append"]> {
	try {
		return await client.append(folder, raw, flags, date);
	} catch (err) {
		const code = getErrorField(err, "serverResponseCode");
		if (!isRefusal(err) && code !== "APPENDLIMIT") throw err;
		const why =
			code === "OVERQUOTA"
				? ": the mailbox is full"
				: code === "APPENDLIMIT"
					? ": it is larger than the server takes"
					: refusalWords(err);
		throw new ImapError(`${refused}${why}`, { cause: err });
	}
}
