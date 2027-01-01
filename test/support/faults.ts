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
import { MUTATING_COMMANDS } from "./mocks.ts";

/**
 * What goes wrong at a command:
 *
 * - `lost before`: the connection is lost, and the command isn't carried out;
 * - `lost after`: it is carried out, and the connection is lost before any answer;
 * - `lost in the answer`: the same, once the data is sent but not that the command is done;
 * - `refused`: the server says NO;
 * - `asks to wait`: it says BAD, as Microsoft 365 does to an account that is too fast;
 * - `asks to wait, closes`: the same, and the connection is lost while the client waits;
 * - `unreadable`: a line that isn't IMAP comes before the answer;
 * - `email gone`: another program has just deleted the email for good;
 * - `mailbox rebuilt`: the folder has just been made anew, and its emails have other UIDs.
 */
export type Fault =
	| "lost before"
	| "lost after"
	| "lost in the answer"
	| "refused"
	| "asks to wait"
	| "asks to wait, closes"
	| "unreadable"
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
	/** The commands that change something and came after the server had asked to wait. */
	changesAfterWait: string[];
	/** The email that was taken, as a snapshot's line has it. */
	taken: string | null;
	/** Whether the fault has happened. */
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
		server.getCommandHandler = (command) => {
			const original = handlerOf(command);
			const name = command.toUpperCase();
			if (!original || UNCOUNTED.has(name)) return original;
			// Counted as it runs: the server asks for a command's handler more than once.
			return (connection, parsed, data, callback) => {
				const step = `${name}#${state.steps.filter((s) => s.startsWith(`${name}#`)).length + 1}`;
				state.steps.push(step);
				const isChange = [...MUTATING_COMMANDS, "APPEND", "CREATE"].includes(name);
				if (isWaiting && isChange) state.changesAfterWait.push(step);
				if (name === "SELECT" || name === "EXAMINE") {
					const folder = data.trim().split(" ").slice(2).join(" ");
					if (opened.has(folder)) state.reopened.push(step);
					opened.add(folder);
				}
				if (state.at !== step) return original(connection, parsed, data, callback);
				state.happened = true;
				// A reading that is tried again after the wait, as imapflow does, is no reason to stop.
				isWaiting = isChange && state.fault.startsWith("asks to wait");
				if (state.fault === "email gone") takeEmail(server, state);
				if (state.fault === "mailbox rebuilt") rebuild(server);
				return wrong(state.fault, original)(connection, parsed, data, callback);
			};
		};
	};

/** Deletes the state's email for good, as another program does. */
function takeEmail(server: MockImapServer, state: FaultState): void {
	const [folder, uid] = state.email as [string, number];
	const mailbox = server.getMailbox(folder);
	const email = mailbox.messages.find((m) => m.uid === uid);
	if (!email) return;
	state.taken = `${folder}: ${lineOf(email)}`;
	mailbox.messages = mailbox.messages.filter((m) => m !== email);
}

/** Makes the INBOX anew, as a server does after a repair: the emails are the same, and each has another one's UID. */
function rebuild(server: MockImapServer): void {
	const mailbox = server.getMailbox("INBOX");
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
			case "unreadable":
				connection.socket.write("* (((\r\n");
				return original(connection, parsed, data, callback);
			case "email gone":
			case "mailbox rebuilt":
				return original(connection, parsed, data, callback);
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

/** Drafts with one draft in it, as create_draft stores it. */
function draftFolder(): MockFolder {
	const headers = {
		From: "Me <me@example.com>",
		To: "Bob <bob@example.com>",
		"Message-ID": `<my-draft-${++drafts}@example.com>`,
	};
	return { messages: [received(6, "my draft", headers, "Draft text.\r\n", ["\\Draft", "\\Seen"])] };
}

/** One email in a folder of its own. */
const holding = (subject: string, n: number): MockFolder => ({
	messages: [received(n, subject, {}, "Text.\r\n", ["\\Seen"])],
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
	const sent = own("\\Sent", holding("sent before", 7));
	const trash = own("\\Trash", holding("deleted before", 8));
	const Archive = holding("kept", 9);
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
 * @return A promise of the server, listening; close it at the test's end.
 */
export async function startFaulty(layout: FaultLayout, state: FaultState): Promise<MockImapServer> {
	const plugins = [...PLUGINS[layout], faulty(state)];
	const server = hoodiecrow({ storage: storageOf(layout), plugins, quota: { STORAGE: 1000 } });
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return server;
}

/** A mailbox as it is at one moment: for each folder its emails, by subject, each with its flags. */
export type Snapshot = Record<string, string[]>;

/** An email as a snapshot has it; without \Recent, which every opening changes. */
function lineOf({ raw, flags }: { raw: string; flags: string[] }): string {
	const kept = flags.filter((flag) => flag !== "\\Recent").sort();
	return `${/^Subject: (.*)$/im.exec(raw)?.[1]} [${kept.join(" ")}]`;
}

/**
 * Takes a server's mailbox as it is now.
 *
 * @param server The server.
 * @return Each folder's emails as `<subject> [<flags>]`, sorted.
 */
export function snapshot(server: MockImapServer): Snapshot {
	const { folderCache } = server as MockImapServer & { folderCache: Record<string, Partial<Mailbox>> };
	return Object.fromEntries(
		Object.entries(folderCache).map(([path, { messages = [] }]) => [path, messages.map(lineOf).sort()]),
	);
}
