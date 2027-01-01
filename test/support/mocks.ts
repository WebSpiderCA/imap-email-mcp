// Test support: the mock IMAP server (hoodiecrow-imap) in two layouts, the capturing SMTP servers, the mailbox
// fixtures, and helpers that inspect or change the mock mailbox directly.
import { ImapFlow } from "imapflow";
import { type ParsedMail, simpleParser } from "mailparser";
import { SMTPServer, type SMTPServerSession } from "smtp-server";
import { mkdirSync, mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type CommandHandler,
	hoodiecrow,
	type MockFolder,
	type MockImapServer,
	type MockMessage,
	type MockPlugin,
	type MockStorage,
} from "./hoodiecrow.ts";

export { hoodiecrow };

/** A mailbox layout of the mock IMAP server (LAYOUTS). */
export type LayoutName = "gmail" | "plain";

/** A layout: hoodiecrow-imap's plugins, a new copy of its storage for each server, and its folders' paths. */
export type Layout = {
	plugins: string[];
	storage: () => MockStorage;
	drafts: string;
	sent: string;
	trash: string;
	archive: string;
	odd: string;
};

/** The folders of the layouts, and those a test adds to one, by the last part of their names. */
type FolderName = "[Gmail]" | "Sent Mail" | "All Mail" | "Drafts" | "Sent" | "Trash" | "Archive" | "Odd" | "Old";

/** A folder of a layout's storage as a test changes it: each folder below it as if it were always there. */
export type LayoutFolder = Omit<MockFolder, "folders"> & { folders: Record<FolderName, LayoutFolder> };

/** A layout's storage as a test changes it: `LAYOUTS.gmail.storage() as LayoutStorage`. */
export type LayoutStorage = Record<"INBOX" | "" | "INBOX.", LayoutFolder>;

/** A mock IMAP server for one account of several (accountImap). */
export type AccountImap = {
	server: MockImapServer;
	/** Each LOGIN command it got, as sent. */
	logins: string[];
	/** How many connections it has had. */
	connections: number;
	port: number;
};

/** What startSmtp's server does. */
export type SmtpOptions = {
	rejectData?: boolean | (() => boolean);
	rejectRcpt?: string[];
	onMessage?: (() => unknown) | undefined;
	starttls?: boolean;
	secure?: boolean;
};

/** A capturing SMTP server (startSmtp). */
export type CapturingSmtp = {
	server: SMTPServer;
	/** Each message it accepted. */
	received: { envelope: SMTPServerSession["envelope"]; raw: string }[];
	/** Each AUTH, and whether the connection was in TLS then. */
	auths: { user: string | undefined; secure: boolean }[];
	/** With `secure`, the server's own errors. */
	errors: Error[];
	port: number;
};

/** A stored message as another mail client sees it (inspect). */
export type InspectedMessage = { uid: number; flags: string[]; parsed: ParsedMail; raw: string };

/** What unsolicitedFetch sends, and before which UID FETCH. */
export type UnsolicitedState = { row?: { seq: number; uid?: number | undefined } | null; when?: RegExp };

/**
 * Makes the INBOX both layouts have: 30 messages, UID i dated 2026-01-i, the even ones read, and one flagged \Deleted.
 *
 * @return The folder, new each time.
 */
export function inbox(): { messages: MockMessage[] } {
	const messages: MockMessage[] = [];
	for (let i = 1; i <= 30; i++) {
		const day = String(i).padStart(2, "0");
		messages.push({
			raw:
				`From: Sender ${i} <sender${i}@example.com>\r\nTo: me@example.com\r\nSubject: Message ${i}\r\n` +
				`Message-ID: <msg${i}@example.com>\r\nDate: ${new Date(`2026-01-${day}T12:00:00Z`).toUTCString()}\r\n` +
				(i === 3
					? "Reply-To: Replies <replies@example.com>\r\nReferences: <root@example.com> <parent@example.com>\r\n"
					: "") +
				(i === 5
					? "Content-Type: text/html; charset=utf-8\r\n\r\n<p>Hello <b>world</b> " + "x".repeat(500) + "</p>"
					: `\r\nBody of message ${i}. ` + "y".repeat(i === 4 ? 5000 : 10)),
			flags: i % 2 === 0 ? ["\\Seen"] : [],
			internaldate: new Date(`2026-01-${day}T12:00:00Z`),
		});
	}
	// A message another client flagged \Deleted but never expunged: must survive every operation.
	messages.push({
		raw: "Subject: pending purge\r\nMessage-ID: <pending@example.com>\r\n\r\nkeep me",
		flags: ["\\Deleted"],
	});
	return { messages };
}

/** Longer than the max_chars ceiling. */
const BIG_BODY = "z".repeat(120000);

// One more code point than a reply quotes, each outside the BMP (two UTF-16 code units): base64, so the raw is ASCII.
const ASTRAL_BODY = Buffer.from("\u{1F600}".repeat(50001)).toString("base64").replace(/.{76}/g, "$&\r\n");

/** The messages real mailboxes contain and the INBOX fixture doesn't, as a folder. */
function oddFolder(): MockFolder {
	return {
		messages: [
			// UID 1: an unparsable Date header (common in spam and old clients)
			{ raw: "From: a@example.com\r\nSubject: bad date\r\nDate: soon\r\nMessage-ID: <bad@example.com>\r\n\r\nx" },
			// UID 2: a Reply-To whose display name looks like another address
			{
				raw:
					'From: Original <a@original.example>\r\nReply-To: "X, Y <evil@attacker.example>" <a@original.example>\r\n' +
					"Subject: tricky name\r\nMessage-ID: <tricky@example.com>\r\n\r\nhello",
			},
			// UID 3: a body larger than the max_chars ceiling
			{ raw: `Subject: huge\r\nMessage-ID: <huge@example.com>\r\n\r\n${BIG_BODY}` },
			// UIDs 4-9: originals for reply_all and quoting. The owner is me@example.com (EMAIL_FROM) and, in the replies
			// tests, alias@example.com (SMTP_USER), in any case.
			{
				raw:
					"From: Sam <sam@example.com>\r\nReply-To: Sam Lists <sam.reply@example.com>\r\n" +
					"To: Me <ME@Example.com>, Alice <alice@example.com>, sam.reply@example.com\r\n" +
					"Cc: alias@example.com, Bob <bob@example.com>, ALICE@example.com, Carol <carol@example.com>\r\n" +
					"Subject: plans\r\nDate: Tue, 02 Jun 2026 09:30:00 +0000\r\nMessage-ID: <plans@example.com>\r\n\r\n" +
					"Line one\r\n\r\nLine three\r\n",
			},
			{
				raw:
					"From: Sam <sam@example.com>\r\nTo: me@example.com\r\nSubject: html original\r\n" +
					"Date: Tue, 02 Jun 2026 09:30:00 +0000\r\nMessage-ID: <htmlorig@example.com>\r\nMIME-Version: 1.0\r\n" +
					'Content-Type: multipart/alternative; boundary="b1"\r\n\r\n' +
					'--b1\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nWatch <script>alert(1)</script> & "this"\r\n' +
					"--b1\r\nContent-Type: text/html; charset=utf-8\r\n\r\n" +
					'<p>ORIGINAL-HTML-MARKER <img src="http://tracker.example/x.png"></p>\r\n--b1--\r\n',
			},
			{
				raw:
					"From: Me <me@example.com>\r\nTo: ME@example.com\r\nCc: Dave <dave@example.com>, Erin <erin@example.com>\r\n" +
					"Subject: from me\r\nMessage-ID: <fromme@example.com>\r\n\r\nnote\r\n",
			},
			{
				raw:
					"From: me@example.com\r\nTo: alias@example.com\r\nCc: Me <ME@EXAMPLE.COM>\r\n" +
					"Subject: all me\r\nMessage-ID: <allme@example.com>\r\n\r\nnote\r\n",
			},
			{
				raw:
					"From: long@example.com\r\nSubject: long original\r\nMessage-ID: <long@example.com>\r\n\r\n" +
					`${"q".repeat(99)}\r\n`.repeat(600),
			},
			{
				raw:
					"From: Original <a@original.example>\r\n" +
					'To: "X, Y <evil@attacker.example>" <to@original.example>, Me <me@example.com>\r\n' +
					'Cc: "Z <evil2@attacker.example>, W" <cc@original.example>\r\n' +
					"Subject: tricky all\r\nMessage-ID: <trickyall@example.com>\r\n\r\nhello\r\n",
			},
			// UID 10: a long original outside the BMP, for the quote's cap in code points
			{
				raw:
					"From: astral@example.com\r\nSubject: astral original\r\nMessage-ID: <astral@example.com>\r\nMIME-Version: 1.0\r\n" +
					`Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${ASTRAL_BODY}\r\n`,
			},
			// UID 11: no From or Reply-To, but a recipient other than you (B12, B3 N4)
			{
				raw: "To: Dave <dave@example.com>\r\nCc: me@example.com\r\nSubject: no sender\r\nMessage-ID: <nosender@example.com>\r\n\r\nnote\r\n",
			},
		],
	};
}

/** The two mailbox layouts most tests run with. */
export const LAYOUTS: Record<LayoutName, Layout> = {
	gmail: {
		plugins: ["SPECIAL-USE", "UIDPLUS", "MOVE"],
		storage: () => ({
			INBOX: inbox(),
			"": {
				separator: "/",
				folders: {
					"[Gmail]": {
						flags: ["\\Noselect"],
						folders: {
							Drafts: { "special-use": "\\Drafts" },
							"Sent Mail": { "special-use": "\\Sent" },
							Trash: { "special-use": "\\Trash" },
						},
					},
					Archive: {},
					Odd: oddFolder(),
				},
			},
		}),
		drafts: "[Gmail]/Drafts",
		sent: "[Gmail]/Sent Mail",
		trash: "[Gmail]/Trash",
		archive: "Archive",
		odd: "Odd",
	},
	plain: {
		plugins: [],
		storage: () => ({
			INBOX: inbox(),
			"INBOX.": {
				separator: ".",
				folders: {
					Drafts: { messages: [{ raw: "Subject: other draft\r\n\r\nx", flags: ["\\Draft", "\\Deleted"] }] },
					Sent: {},
					Trash: {},
					Archive: {},
					Odd: oddFolder(),
				},
			},
		}),
		drafts: "INBOX.Drafts",
		sent: "INBOX.Sent",
		trash: "INBOX.Trash",
		archive: "INBOX.Archive",
		odd: "INBOX.Odd",
	},
};

/**
 * Starts a mock IMAP server on a free port. Its user is testuser, with testpass.
 *
 * @param layout The mailbox layout.
 * @param extraPlugins Plugins added to the layout's: hoodiecrow-imap's own by name, or a test's.
 * @return A promise of the server, listening; close it at the test's end.
 */
export async function startImap(
	layout: LayoutName,
	extraPlugins: (string | MockPlugin)[] = [],
): Promise<MockImapServer> {
	const server = hoodiecrow({
		storage: LAYOUTS[layout].storage(),
		plugins: [...LAYOUTS[layout].plugins, ...extraPlugins],
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return server;
}

/**
 * A mock IMAP server for one account of several (B21): it accepts only `user` (and testuser, for inspect), recording
 * each LOGIN and counting connections.
 *
 * @param layout The mailbox layout.
 * @param user The account's user.
 * @param password Its password.
 * @param plugins Plugins added to the layout's.
 * @return A promise of the server, listening, and its counts; close it at the test's end.
 */
export async function accountImap(
	layout: LayoutName,
	user: string,
	password: string,
	plugins: MockPlugin[] = [],
): Promise<AccountImap> {
	const logins: string[] = [];
	const server = hoodiecrow({
		storage: LAYOUTS[layout].storage(),
		plugins: [...LAYOUTS[layout].plugins, recordCommands(["LOGIN"], logins), ...plugins],
		users: { [user]: { password }, testuser: { password: "testpass" } },
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const state = { server, logins, connections: 0, port: server.address().port };
	server.server.on("connection", () => state.connections++);
	return state;
}

/**
 * A capturing SMTP server. rejectData refuses every message at DATA (a function: those for which it returns true);
 * rejectRcpt lists addresses refused at RCPT TO (550); onMessage runs, and is awaited, before a message is accepted.
 * starttls offers STARTTLS and secure starts in TLS (both with smtp-server's built-in certificate); auths records each
 * AUTH and whether the connection was encrypted then; errors holds the server's own errors when secure.
 *
 * @param options What it does; by default it accepts every message, without TLS.
 * @return A promise of the server, listening, and what it captures; close it at the test's end.
 */
export async function startSmtp({
	rejectData = false,
	rejectRcpt = [],
	onMessage,
	starttls = false,
	secure = false,
}: SmtpOptions = {}): Promise<CapturingSmtp> {
	const received: CapturingSmtp["received"] = [];
	const auths: CapturingSmtp["auths"] = [];
	const server = new SMTPServer({
		secure,
		authOptional: true,
		allowInsecureAuth: true,
		disabledCommands: starttls ? [] : ["STARTTLS"],
		logger: false,
		onAuth(auth, session, cb) {
			auths.push({ user: auth.username, secure: session.secure });
			cb(null, { user: auth.username });
		},
		onRcptTo(address, session, cb) {
			if (rejectRcpt.includes(address.address))
				return cb(Object.assign(new Error("No such user"), { responseCode: 550 }));
			cb();
		},
		onData(stream, session, cb) {
			const chunks: Buffer[] = [];
			stream.on("data", (c: Buffer) => chunks.push(c));
			stream.on("end", async () => {
				if (typeof rejectData === "function" ? rejectData() : rejectData)
					return cb(Object.assign(new Error("Message refused"), { responseCode: 554 }));
				await onMessage?.();
				received.push({ envelope: session.envelope, raw: Buffer.concat(chunks).toString() });
				cb();
			});
		},
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	// With secure, a client that refuses the certificate is an 'error' event here, which would end the test process: it
	// is kept for the test to read instead.
	const errors: Error[] = [];
	if (secure) server.on("error", (err) => errors.push(err));
	// Listening on TCP, so the address is an AddressInfo.
	return { server, received, auths, errors, port: (server.server.address() as AddressInfo).port };
}

/**
 * Reads a folder as another mail client would, read-only.
 *
 * @param port The mock IMAP server's port.
 * @param folder The folder's path.
 * @return A promise of its messages, by sequence number.
 */
export async function inspect(port: number, folder: string): Promise<InspectedMessage[]> {
	const c = new ImapFlow({
		host: "127.0.0.1",
		port,
		secure: false,
		auth: { user: "testuser", pass: "testpass" },
		logger: false,
	});
	await c.connect();
	try {
		await c.mailboxOpen(folder, { readOnly: true });
		const out: InspectedMessage[] = [];
		const status = await c.status(folder, { messages: true });
		if (status && status.messages) {
			for await (const m of c.fetch("1:*", { uid: true, flags: true, source: true })) {
				// Both were asked for, so both are there.
				const { flags, source } = m as typeof m & { flags: Set<string>; source: Buffer };
				out.push({ uid: m.uid, flags: [...flags], parsed: await simpleParser(source), raw: source.toString() });
			}
		}
		return out;
	} finally {
		await c.logout();
	}
}

/**
 * Stores a message as another mail client would (APPEND), for drafts create_draft can't make.
 *
 * @param port The mock IMAP server's port.
 * @param folder The folder's path.
 * @param raw The message's source.
 * @param flags Its flags.
 */
export async function appendRaw(
	port: number,
	folder: string,
	raw: string | Buffer,
	flags: string[] = ["\\Draft", "\\Seen"],
): Promise<void> {
	const c = new ImapFlow({
		host: "127.0.0.1",
		port,
		secure: false,
		auth: { user: "testuser", pass: "testpass" },
		logger: false,
	});
	await c.connect();
	try {
		await c.append(folder, raw, flags);
	} finally {
		await c.logout();
	}
}

/**
 * Makes a hoodiecrow plugin that answers a command with NO.
 *
 * @param command The command (`UID STORE`), one the server or an earlier plugin has.
 * @param when Whether to refuse the command, given as it was sent; every one by default.
 * @param text What the server says with the NO.
 * @return The plugin.
 */
export const refuse =
	(command: string, when: (data: string) => boolean = () => true, text: string = "No"): MockPlugin =>
	(server) => {
		const original = server.getCommandHandler(command) as CommandHandler;
		server.setCommandHandler(command, (connection, parsed, data, callback) => {
			if (when(data)) {
				connection.send(
					{ tag: parsed.tag, command: "NO", attributes: [{ type: "TEXT", value: text }] },
					command,
					parsed,
					data,
				);
				return callback();
			}
			return original(connection, parsed, data, callback);
		});
	};

/**
 * Makes a hoodiecrow plugin that answers a command with lines of the test's own.
 *
 * @param command The command (`UID SEARCH`), one the server or an earlier plugin has.
 * @param lines The untagged lines, such as `* SEARCH 1`.
 * @param end The tagged line without its tag.
 * @param when Whether to answer so, given the command as it was sent; every one by default.
 * @return The plugin.
 */
export const answer =
	(
		command: string,
		lines: string[],
		end: string = "OK done",
		when: (data: string) => boolean = () => true,
	): MockPlugin =>
	(server) => {
		const original = server.getCommandHandler(command) as CommandHandler;
		server.setCommandHandler(command, (connection, parsed, data, callback) => {
			if (!when(String(data))) return original(connection, parsed, data, callback);
			connection.socket.write([...lines, `${parsed.tag} ${end}`, ""].join("\r\n"));
			return callback();
		});
	};

/**
 * Makes a hoodiecrow plugin that records commands.
 *
 * @param commands The commands; one the server doesn't have is passed over.
 * @param into The list each of them is added to, as it was sent.
 * @return The plugin.
 */
export const recordCommands =
	(commands: readonly string[], into: string[]): MockPlugin =>
	(server) => {
		for (const command of commands) {
			const original = server.getCommandHandler(command);
			if (!original) continue;
			server.setCommandHandler(command, (connection, parsed, data, callback) => {
				into.push(String(data));
				return original(connection, parsed, data, callback);
			});
		}
	};

/** The commands that change a message, by UID or by sequence number. */
export const MUTATING_COMMANDS = [
	"UID STORE",
	"UID MOVE",
	"UID COPY",
	"UID EXPUNGE",
	"STORE",
	"MOVE",
	"COPY",
	"EXPUNGE",
];

/**
 * A hoodiecrow plugin for a server that sends an unsolicited FETCH during a command, as one does when another client
 * flags a message meanwhile (RFC 3501 §7.4.2; 2.3 audit, ST1 and ST2): while `state.row` is `{ seq, uid }`, each UID
 * FETCH whose text matches `state.when` (default: ENVELOPE, a listing's fetch) is preceded by `* <seq> FETCH (UID <uid>
 * FLAGS (\Flagged))`, without the UID when `uid` is undefined.
 *
 * @param state What is sent, and when; a test changes it as it goes.
 * @return The plugin.
 */
export const unsolicitedFetch =
	(state: UnsolicitedState): MockPlugin =>
	(server) => {
		const original = server.getCommandHandler("UID FETCH") as CommandHandler;
		server.setCommandHandler("UID FETCH", (connection, parsed, data, callback) => {
			if (state.row && (state.when ?? /ENVELOPE/i).test(String(data))) {
				const { seq, uid } = state.row;
				const items = [
					...(uid === undefined ? [] : [{ type: "ATOM", value: "UID" }, uid]),
					{ type: "ATOM", value: "FLAGS" },
					[{ type: "ATOM", value: "\\Flagged" }],
				];
				connection.send(
					{ tag: "*", attributes: [seq, { type: "ATOM", value: "FETCH" }, items] },
					"UID FETCH",
					parsed,
					data,
				);
			}
			return original(connection, parsed, data, callback);
		});
	};

/**
 * A hoodiecrow plugin for a server that greets and then stops answering (2.3 audit, AC1): while `state.stalled`, each
 * of `commands` the server receives is never answered, so the client waits on it until a timeout.
 *
 * @param commands The commands.
 * @param state Whether it has stopped; a test changes it as it goes.
 * @return The plugin.
 */
export const stall =
	(commands: readonly string[], state: { stalled: boolean }): MockPlugin =>
	(server) => {
		for (const command of commands) {
			const original = server.getCommandHandler(command);
			if (!original) continue;
			server.setCommandHandler(command, (connection, parsed, data, callback) => {
				if (!state.stalled) return original(connection, parsed, data, callback);
				// Never answered; the connection stays open until the client gives up.
				return undefined;
			});
		}
	};

/**
 * Writes a multipart message's MIME headers and body.
 *
 * @param type The multipart's subtype (`mixed`).
 * @param parts Its parts, each with its own headers.
 * @return The text, to follow the message's other headers.
 */
export const mime = (type: string, parts: readonly string[]): string =>
	`MIME-Version: 1.0\r\nContent-Type: multipart/${type}; boundary="BB"\r\n\r\n` +
	parts.map((p) => `--BB\r\n${p}\r\n`).join("") +
	"--BB--\r\n";

/**
 * Makes a temporary folder with an ATTACHMENT_DIR in it.
 *
 * @return `base`, the folder, which the test removes, and `dir`, the ATTACHMENT_DIR: <base>/a/b/att.
 */
export function attachmentRoot(): { base: string; dir: string } {
	const base = mkdtempSync(join(tmpdir(), "imap-mcp-b9-"));
	const dir = join(base, "a", "b", "att");
	mkdirSync(dir, { recursive: true });
	return { base, dir };
}

/**
 * Writes a filename parameter as an RFC 2047 encoded word, so any character (a backslash, a newline) reaches the parser.
 *
 * @param s The name.
 * @return The encoded word.
 */
export const encodedWord = (s: string): string => `=?utf-8?B?${Buffer.from(s).toString("base64")}?=`;

/**
 * Reads a raw message's attachments with mailparser.
 *
 * @param raw The message's source.
 * @return A promise of each one's name, content and the type its part declares (mailparser guesses one from the name for
 *   application/octet-stream).
 */
export async function attachmentsOf(
	raw: string | Buffer,
): Promise<{ filename: string | undefined; contentType: string | undefined; content: Buffer }[]> {
	return (await simpleParser(raw)).attachments.map((a) => ({
		filename: a.filename,
		contentType: (a.headers.get("content-type") as { value: string } | undefined)?.value,
		content: a.content,
	}));
}
