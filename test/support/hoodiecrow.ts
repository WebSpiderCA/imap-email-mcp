// Test support: hoodiecrow-imap, the mock IMAP server, which has no types of its own: those of what the tests use of it.
import type { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import type { AddressInfo, Server, Socket } from "node:net";

/** A message of the storage a server starts with. */
export type MockMessage = {
	/** Its source; a string outside Latin-1 is kept as UTF-8. */
	raw?: string | Uint8Array;
	flags?: string[];
	/** When it arrived; now by default. */
	internaldate?: Date | string;
	/** Its UID; the folder's next one by default. */
	uid?: number;
	/** Its Gmail thread ID, for the X-GM-EXT-1 plugin. */
	"X-GM-THRID"?: string;
	/** Its Gmail labels besides the folder it is in, for the same plugin. */
	"X-GM-LABELS"?: string[];
};

/** A folder of the storage: `{}` is an empty one. */
export type MockFolder = {
	messages?: MockMessage[];
	flags?: string[];
	/** The flags that it keeps, and whether it keeps new keywords too; all of them by default. */
	permanentFlags?: string[];
	allowPermanentFlags?: boolean;
	/** Its role (`\Drafts`), for the SPECIAL-USE plugin. */
	"special-use"?: string;
	/** The folders below it, by name. */
	folders?: Record<string, MockFolder>;
};

/** The storage a server starts with: INBOX and the namespaces (`""`, `"INBOX."`), by name; `type` is whose one is. */
export type MockStorage = Record<string, MockFolder & { separator?: string; type?: "personal" | "user" | "shared" }>;

/** A stored message of a running server. */
export type StoredMessage = {
	uid: number;
	flags: string[];
	/** Its arrival, as IMAP writes it. */
	internaldate: string;
	/** Its source, one character per byte. */
	raw: string;
};

/** A folder of a running server. A test may change it. */
export type Mailbox = {
	uidvalidity: number;
	uidnext: number;
	messages: StoredMessage[];
};

/** An item of a command or a response as the server's parser has it: `{ type: "ATOM", value: "UID" }`. */
export type ImapItem = { type: string; value: string };

/** A response a handler sends. */
export type MockResponse = {
	/** The command's tag, or `*`. */
	tag: string;
	command?: string;
	/** Its values: numbers, ImapItems, and lists of them. */
	attributes?: unknown[];
};

/** A command a client sent, parsed. */
export type MockCommand = {
	tag: string;
	command: string;
	/** Its arguments: ImapItems and lists of them; absent when it has none. */
	attributes?: unknown[];
};

/** A client's connection. */
export type MockConnection = {
	socket: Socket;
	/** Whether it is in TLS. */
	secureConnection: boolean;
	/** Sends a response to a command: its description, then the command, parsed and as sent, then what a plugin may read. */
	send: (response: MockResponse, description: string, parsed: MockCommand, data: string, ...extra: unknown[]) => void;
};

/** Answers a command, given parsed and as sent, and calls `callback` once it is done. */
export type CommandHandler = (
	connection: MockConnection,
	parsed: MockCommand,
	data: string,
	callback: () => void,
) => unknown;

/** A mock IMAP server. */
export type MockImapServer = EventEmitter & {
	/** The TCP server under it. */
	server: Server;
	/** The users it lets in, by name. */
	users: Record<string, { password: string }>;
	listen: (port: number, host: string, callback: () => void) => void;
	/** Stops listening and ends every connection; `callback` runs once they are gone. */
	close: (callback?: () => void) => void;
	address: () => AddressInfo;
	/** The folder at a path. Undefined when there is none, but the tests ask only for folders they know are there. */
	getMailbox: (path: string) => Mailbox;
	/** A command's handler; false for a command that neither the server nor a plugin has. */
	getCommandHandler: (command: string) => CommandHandler | false;
	setCommandHandler: (command: string, handler: CommandHandler) => void;
	/** Adds a capability to what the server says it can do. */
	registerCapability: (keyword: string) => void;
	appendMessage: (mailbox: string, flags: string[], internaldate: Date | string, raw: string) => void;
	/** A FETCH answers with the messages every one of these lets through. */
	fetchFilters: ((connection: MockConnection, message: StoredMessage) => boolean)[];
};

/** A plugin of the tests' own: it changes the server as it is made, before the storage is read. */
export type MockPlugin = (server: MockImapServer) => void;

/** What a server is made with. */
export type MockImapOptions = {
	/** Copied: the server never changes the caller's. */
	storage?: MockStorage;
	/** hoodiecrow-imap's own plugins by name, and the tests'. */
	plugins?: (string | MockPlugin)[];
	/** The users it lets in; testuser with testpass by default. */
	users?: Record<string, { password: string }>;
	/** Whether it is in TLS from the start. */
	secureConnection?: boolean;
	/** The space of the account's folders, for the QUOTA plugin: in KiB, as IMAP counts it. None by default. */
	quota?: { STORAGE: number };
	/** What it answers ID with, for the ID plugin; NIL by default. */
	id?: Record<string, string>;
};

const require = createRequire(import.meta.url);

/** Makes a mock IMAP server, not listening yet. */
export const hoodiecrow = require("hoodiecrow-imap") as (options?: MockImapOptions) => MockImapServer;
