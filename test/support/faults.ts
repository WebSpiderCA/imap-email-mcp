// Test support for the "things go wrong" tests (B129): a mock IMAP server that does one thing wrong at one command of a
// call, and the mailbox as it is before and after that call.
import type {
	CommandHandler,
	Mailbox,
	MockCommand,
	MockConnection,
	MockFolder,
	MockImapServer,
	MockPlugin,
	MockStorage,
} from "./hoodiecrow.ts";
import { hoodiecrow } from "./hoodiecrow.ts";

/**
 * What goes wrong at a command:
 *
 * - `lost before`: the connection is lost, and the command isn't carried out;
 * - `lost after`: it is carried out, and the connection is lost before any answer;
 * - `lost in the answer`: the same, once the lines about the emails are sent, but not that the command is done;
 * - `broken answer`: it is carried out, and the server ends its answer with a word that isn't OK, NO or BAD;
 * - `refused`: the server says NO;
 * - `asks to wait`: it says BAD, as Microsoft 365 does to an account that is too fast;
 * - `asks to wait, closes`: the same, and the connection is lost while the client waits;
 * - `email gone`: another program has just deleted the email for good, from where it is then;
 * - `mailbox rebuilt`: the folder that the command opens has just been made anew, and its emails have other UIDs.
 */
export type Fault =
	| "lost before"
	| "lost after"
	| "lost in the answer"
	| "broken answer"
	| "refused"
	| "asks to wait"
	| "asks to wait, closes"
	| "email gone"
	| "mailbox rebuilt";

/** The layouts: Gmail's own extension, a server with MOVE and UIDPLUS, and one with neither. */
export type FaultLayout = "gmail" | "full" | "plain";

/** What a server does wrong, and what it was asked. */
export type FaultState = {
	/** Where the fault is: a command by its step (`UID COPY#1`); null for none. */
	at: string | null;
	fault: Fault;
	/** The email that `email gone` takes away: its folder and UID. */
	email: [folder: string, uid: number] | undefined;
	/** The steps of the call so far, in order, without the login's. */
	steps: string[];
	/** Those of them that open a folder which the call had open before. */
	reopened: string[];
	/** The command that the server answered with a request to wait, without its tag; null before that. */
	delayed: string | null;
	/** The commands after that one, without the same one sent again and what follows its answer. */
	afterWait: string[];
	/** The email that was taken, as a snapshot's lines have it: on Gmail it is in two folders. */
	taken: string[];
	/** Whether the fault has happened: for `email gone`, whether there was an email to take. */
	happened: boolean;
};

/** What the server says when it asks to wait: how long is for the two faults that do so. */
const askToWait = (ms: number): string => `Request is throttled. Suggested Backoff Time: ${ms} milliseconds`;

/** Commands of the login and the logout: every tool has the same, and their own tests are elsewhere. */
const UNCOUNTED = new Set(["CAPABILITY", "ID", "LOGIN", "LOGOUT", "STARTTLS", "NOOP", "IDLE"]);

/**
 * Makes a server do what a state says. It goes last among the plugins, since it goes around the others' commands.
 *
 * @param state The state, which the test changes as it goes.
 * @return The plugin.
 */
export const faulty =
	(state: FaultState): MockPlugin =>
	(server) => {
		const handlerOf = server.getCommandHandler.bind(server);
		const opened = new Set<string>();
		let isWaiting = false;
		/** The source of the state's email: that finds it after the call has moved it. */
		let source: string | undefined;
		server.getCommandHandler = (command) => {
			const original = handlerOf(command);
			const name = command.toUpperCase();
			if (!original || UNCOUNTED.has(name)) return original;
			// Counted as it runs: the server asks for a command's handler more than once.
			return (connection, parsed, data, answered) => {
				const callback = (): void => {
					leaveAllMail(server);
					answered();
				};
				const step = `${name}#${state.steps.filter((s) => s.startsWith(`${name}#`)).length + 1}`;
				state.steps.push(step);
				const sent = data.trim().split(" ").slice(1).join(" ");
				// imapflow waits and sends a reading again, and then the call goes on as if nothing was.
				if (state.delayed === sent) isWaiting = false;
				if (isWaiting) state.afterWait.push(sent);
				const folder = sent.slice(name.length + 1).replace(/^"(.*)"$/, "$1");
				const isOpening = name === "SELECT" || name === "EXAMINE";
				if (isOpening && opened.has(folder)) state.reopened.push(step);
				if (isOpening) opened.add(folder);
				if (state.email) source ??= emailAt(server, state.email)?.raw;
				if (state.at !== step) return original(connection, parsed, data, callback);
				if (state.fault.startsWith("asks to wait")) {
					state.delayed = sent;
					isWaiting = true;
				}
				if (state.fault === "email gone") state.taken = takeEmail(server, state.email, source);
				if (state.fault === "mailbox rebuilt") rebuild(server, folder);
				state.happened = state.fault !== "email gone" || state.taken.length > 0;
				return wrong(state.fault, original)(connection, parsed, data, callback);
			};
		};
	};

/** The email with a UID in a folder, if there is one. */
const emailAt = (server: MockImapServer, [folder, uid]: [string, number]): Mailbox["messages"][number] | undefined =>
	server.getMailbox(folder).messages.find((m) => m.uid === uid);

/** Gmail's folder of all emails: what is deleted for good is gone from there too. */
const ALL_MAIL = "[Gmail]/All Mail";

/** Takes what is in Trash out of Gmail's All Mail, as Gmail does and the mock doesn't. */
function leaveAllMail(server: MockImapServer): void {
	const all = foldersOf(server)[ALL_MAIL];
	const trash = new Set(foldersOf(server)[FOLDERS.gmail.trash]?.messages?.map(({ raw }) => raw));
	if (all?.messages) all.messages = all.messages.filter(({ raw }) => !trash.has(raw));
}

/**
 * Deletes the state's email for good, as another program does: from its folder, or from where the call has moved it, and from
 * Gmail's All Mail.
 *
 * @param server The server.
 * @param at The email's folder and UID when the call began.
 * @param raw The email's source.
 * @return What was deleted, as a snapshot's lines have it: nothing when the call itself has already deleted it.
 */
function takeEmail(server: MockImapServer, at: [string, number] | undefined, raw: string | undefined): string[] {
	if (!at || raw === undefined) return [];
	const has = (path: string): boolean => server.getMailbox(path).messages.some((m) => m.raw === raw);
	const elsewhere = Object.keys(foldersOf(server)).filter((path) => path !== at[0] && path !== ALL_MAIL);
	const where = [at[0], ...elsewhere].find((path) => foldersOf(server)[path]?.messages && has(path));
	return [where, ALL_MAIL].flatMap((path) => {
		const mailbox = path === undefined ? undefined : foldersOf(server)[path];
		const email = mailbox?.messages?.find((m) => m.raw === raw);
		if (!mailbox?.messages || !email) return [];
		mailbox.messages = mailbox.messages.filter((m) => m !== email);
		return [`${path}: ${lineOf(email)}`];
	});
}

/** Makes a folder anew, as a server does after a repair: the emails are the same, and each has another one's UID. */
function rebuild(server: MockImapServer, folder: string): void {
	const mailbox = server.getMailbox(folder);
	mailbox.uidvalidity += 1000;
	mailbox.messages.reverse();
	for (const [i, message] of mailbox.messages.entries()) message.uid = i + 1;
}

/** A command's handler that does one thing wrong. */
function wrong(fault: Fault, original: CommandHandler): CommandHandler {
	const say = (connection: MockConnection, parsed: MockCommand, text: string): boolean =>
		connection.socket.write(`${parsed.tag} ${text}\r\n`);
	return (connection, parsed, data, callback) => {
		switch (fault) {
			case "lost before":
				connection.socket.destroy();
				return callback();
			case "refused":
				say(connection, parsed, "NO Not now");
				return callback();
			case "asks to wait":
				say(connection, parsed, `BAD ${askToWait(1)}`);
				return callback();
			case "asks to wait, closes":
				say(connection, parsed, `BAD ${askToWait(60_000)}`);
				setTimeout(() => connection.socket.destroy(), 5);
				return callback();
			case "email gone":
			case "mailbox rebuilt":
				return original(connection, parsed, data, callback);
			case "broken answer": {
				const { send } = connection;
				connection.send = function (response, ...rest) {
					if (response.tag === "*") return send.call(this, response, ...rest);
				};
				return original(connection, parsed, data, () => {
					connection.send = send;
					say(connection, parsed, "DONE");
					callback();
				});
			}
			default: {
				const { send } = connection;
				connection.send = function (response, ...rest) {
					if (fault === "lost in the answer" && response.tag === "*") return send.call(this, response, ...rest);
				};
				// Ended, not destroyed: what was sent of the answer still arrives.
				return original(connection, parsed, data, () => {
					connection.socket.end();
					callback();
				});
			}
		}
	};
}

/** An email's source. */
const email = (headers: Record<string, string>, body: string): string =>
	`${Object.entries({ From: "Ann <ann@example.com>", To: "Me <me@example.com>", ...headers })
		.map(([name, value]) => `${name}: ${value}\r\n`)
		.join("")}\r\n${body}`;

const day = (n: number): Date => new Date(Date.UTC(2026, 0, n, 12));

/** An email of the fixture, sent and received on that day of January 2026. */
const received = (
	n: number,
	subject: string,
	headers: Record<string, string>,
	body: string,
	flags: string[] = [],
): NonNullable<MockFolder["messages"]>[number] => ({
	raw: email(
		{
			Subject: subject,
			"Message-ID": `<${subject.replace(/\W+/g, "-")}@example.com>`,
			Date: day(n).toUTCString(),
			...headers,
		},
		body,
	),
	flags,
	internaldate: day(n),
	"X-GM-THRID": /plan/.test(subject) ? "1001" : String(2000 + n),
});

/** One part of a multipart email. */
const part = (type: string, body: string, headers = ""): string =>
	`--b\r\nContent-Type: ${type}\r\n${headers}\r\n${body}\r\n`;

/** A PNG of one pixel. */
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** The INBOX: a conversation (UIDs 1, 2, 4), one with files (3), and a newsletter (5). */
const inboxOf = (): MockFolder => ({
	messages: [
		received(1, "plan", {}, "The plan.\r\n", ["\\Seen"]),
		received(2, "Re: plan", { References: "<plan@example.com>", "In-Reply-To": "<plan@example.com>" }, "Yes.\r\n"),
		received(
			3,
			"files",
			{ "MIME-Version": "1.0", "Content-Type": 'multipart/mixed; boundary="b"' },
			part("text/plain", "See the files.") +
				part(
					'text/plain; name="notes.txt"',
					"Some notes.",
					'Content-Disposition: attachment; filename="notes.txt"\r\n',
				) +
				part(
					'image/png; name="dot.png"',
					PIXEL,
					'Content-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="dot.png"\r\n',
				) +
				"--b--\r\n",
		),
		received(4, "Re: Re: plan", { References: "<plan@example.com> <Re-plan@example.com>" }, "Good.\r\n", [
			"\\Flagged",
			"todo",
		]),
		received(5, "news", { "List-Unsubscribe": "<https://example.com/u>", Precedence: "bulk" }, "News.\r\n"),
	],
});

/** How many drafts were made: the server remembers the ones it sent, so each needs a Message-ID of its own. */
let drafts = 0;

/** Drafts with two drafts as create_draft stores them: a new email, and a reply to the INBOX's UID 4. */
function draftFolder(): MockFolder {
	const draft = (day: number, subject: string, more: Record<string, string>): ReturnType<typeof received> => {
		const headers = {
			From: "Me <me@example.com>",
			To: "Bob <bob@example.com>",
			"Message-ID": `<my-draft-${++drafts}@example.com>`,
			...more,
		};
		return received(day, subject, headers, "Draft text.\r\n", ["\\Draft", "\\Seen"]);
	};
	const original = "<Re-Re-plan@example.com>";
	return {
		messages: [draft(6, "my draft", {}), draft(7, "my reply", { "In-Reply-To": original, References: original })],
	};
}

/** Two emails in a folder of its own: with one, a folder that is made anew would be the same. */
const holding = (subject: string, n: number): MockFolder => ({
	messages: [subject, `${subject}, 2`].map((name, i) => received(n + i, name, {}, "Text.\r\n", ["\\Seen"])),
});

/** The folders' paths in each layout. */
export const FOLDERS: Record<FaultLayout, Record<"drafts" | "sent" | "trash" | "archive", string>> = {
	gmail: { drafts: "[Gmail]/Drafts", sent: "[Gmail]/Sent Mail", trash: "[Gmail]/Trash", archive: "Archive" },
	full: { drafts: "Drafts", sent: "Sent", trash: "Trash", archive: "Archive" },
	plain: { drafts: "INBOX.Drafts", sent: "INBOX.Sent", trash: "INBOX.Trash", archive: "INBOX.Archive" },
};

/** A new mailbox of each layout. */
function storageOf(layout: FaultLayout): MockStorage {
	const own = (use: string, folder: MockFolder): MockFolder => ({
		...folder,
		...(layout === "plain" ? {} : { "special-use": use }),
	});
	const drafts = own("\\Drafts", draftFolder());
	const sent = own("\\Sent", holding("sent before", 8));
	const trash = own("\\Trash", holding("deleted before", 10));
	const Archive = holding("kept", 12);
	if (layout === "gmail") {
		const all: MockFolder = { "special-use": "\\All", messages: inboxOf().messages ?? [] };
		const folders = { Drafts: drafts, "Sent Mail": sent, Trash: trash, "All Mail": all };
		return {
			INBOX: inboxOf(),
			"": { separator: "/", type: "personal", folders: { Archive, "[Gmail]": { flags: ["\\Noselect"], folders } } },
		};
	}
	const folders = { Drafts: drafts, Sent: sent, Trash: trash, Archive };
	return layout === "full"
		? { INBOX: inboxOf(), "": { separator: "/", type: "personal", folders } }
		: { INBOX: inboxOf(), "INBOX.": { separator: ".", type: "personal", folders } };
}

/** The plugins of each layout. */
const PLUGINS: Record<FaultLayout, string[]> = {
	gmail: ["NAMESPACE", "SPECIAL-USE", "UIDPLUS", "MOVE", "QUOTA", "X-GM-EXT-1"],
	full: ["NAMESPACE", "SPECIAL-USE", "UIDPLUS", "MOVE", "QUOTA"],
	plain: ["NAMESPACE"],
};

/**
 * Starts a server with a fault's state.
 *
 * @param layout The mailbox layout.
 * @param state What it does wrong.
 * @param user Who can log in, with testpass.
 * @return A promise of the server, listening; close it at the test's end.
 */
export async function startFaulty(layout: FaultLayout, state: FaultState, user: string): Promise<MockImapServer> {
	const plugins = [...PLUGINS[layout], faulty(state)];
	const server = hoodiecrow({
		storage: storageOf(layout),
		plugins,
		quota: { STORAGE: 1000 },
		users: { [user]: { password: "testpass" } },
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return server;
}

/** A server's folders by path; one that can't be opened has no emails. */
const foldersOf = (server: MockImapServer): Record<string, Partial<Mailbox>> =>
	(server as MockImapServer & { folderCache: Record<string, Partial<Mailbox>> }).folderCache;

/** A mailbox as it is at one moment: for each folder its emails, by subject, each with its flags. */
export type Snapshot = Record<string, string[]>;

/** An email as a snapshot has it, with the Gmail label that a call sets; without \Recent, which every opening changes. */
function lineOf(email: { raw: string; flags: string[]; "X-GM-LABELS"?: string[] }): string {
	const { raw, flags, "X-GM-LABELS": labels = [] } = email;
	const kept = [...flags.filter((flag) => flag !== "\\Recent"), ...labels.filter((label) => label === "later")].sort();
	return `${/^Subject: (.*)$/im.exec(raw)?.[1]} [${kept.join(" ")}]`;
}

/**
 * Takes a server's mailbox as it is now.
 *
 * @param server The server.
 * @return Each folder's emails as `<subject> [<flags>]`, sorted.
 */
export function snapshot(server: MockImapServer): Snapshot {
	return Object.fromEntries(
		Object.entries(foldersOf(server)).map(([path, { messages = [] }]) => [path, messages.map(lineOf).sort()]),
	);
}
