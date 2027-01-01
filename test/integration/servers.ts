// Support for the integration tests (B63): the real servers servers.sh started, the MCP client connected to them, and
// direct connections that seed a mailbox, look into it and read what Mailpit received. Everything here connects to
// this machine only: localConfig refuses any other host, and the direct connections have no host to choose.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ImapFlow } from "imapflow";
import { type ParsedMail, simpleParser } from "mailparser";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { accountsOf, loadConfig, validateConfig } from "../../src/lib/config.ts";
import { getErrorField } from "../../src/lib/errors.ts";
import type { Config } from "../../src/types/index.ts";
import { connectConfig } from "../support/mcp.ts";
import type { InspectedMessage } from "../support/mocks.ts";

/** A Dovecot of servers.sh: "full" lists UIDPLUS and MOVE, "basic" neither. */
export type DovecotName = "full" | "basic";

/** A user both Dovecots and Mailpit have. */
export type UserName = "alice" | "bob";

/** servers.json, as servers.sh writes it: each server's ports, and the users' passwords. */
type Servers = Record<DovecotName, { tls: number; starttls: number }> & {
	smtp: number;
	mailpit: number;
	passwords: Record<UserName, { imap: string; smtp: string }>;
};

/** accountEnv's options: which Dovecot, STARTTLS or not, and settings by their names. */
type AccountOptions = { server?: DovecotName; starttls?: boolean } & { [setting: `${string}_${string}`]: string };

/** A message seed puts in a mailbox. */
export type SeedMessage = {
	/** INBOX by default. */
	folder?: string | undefined;
	raw: string;
	flags?: string[];
	/** Its INTERNALDATE; now by default. */
	date?: Date;
};

/** What mail makes a message of; what isn't given has a default. */
type MailParts = {
	/** The Message-ID, without its domain. */
	id: string;
	subject: string;
	from?: string;
	to?: string;
	date?: string;
	/** Whole header lines. */
	headers?: string[];
	/** The text, or with a Content-Type header the MIME body. */
	body?: string;
};

/** A message Mailpit received (received). */
export type ReceivedMessage = {
	/** The login it was sent with. */
	login: string;
	raw: string;
	parsed: ParsedMail;
};

/** Mailpit's list of messages, newest first, as far as the tests read it. */
type MailpitList = { messages: { ID: string; Username: string }[] };

/** The servers' host: the only name their certificate has. */
export const HOST = "localhost";

/** Every host a test may name: HOST, and the address that shows a certificate for another name is refused. */
const LOCAL_HOSTS = [HOST, "127.0.0.1"];

const { IMAP_TEST_SERVERS, TMPDIR, TMP, TEMP } = process.env;

/** The folder servers.sh keeps the certificate and servers.json in, looked for as it does. */
const SERVERS_DIR = IMAP_TEST_SERVERS || join(TMPDIR || TMP || TEMP || tmpdir(), "imap-mcp-servers");

/** The certificate the servers have. */
export const CERTIFICATE = join(SERVERS_DIR, "tls", "tls.crt");

/** The folders each Dovecot makes for itself; reset removes any other. */
const STANDARD_FOLDERS = ["INBOX", "Archive", "Drafts", "Junk", "Sent", "Trash"];

/** Set by servers(): servers.json's ports and passwords. */
let started: Servers | undefined;

/** servers.json, read once. From then on this process trusts the servers' certificate, as well as Node's own. */
function servers(): Servers {
	if (started) return started;
	let text: string;
	try {
		text = readFileSync(join(SERVERS_DIR, "servers.json"), "utf8");
	} catch (cause) {
		throw new Error("The servers aren't running. Start them with: bash test/integration/servers.sh up", { cause });
	}
	tls.setDefaultCACertificates([...tls.getCACertificates("default"), readFileSync(CERTIFICATE, "utf8")]);
	started = JSON.parse(text) as Servers;
	return started;
}

/**
 * `env`'s config, as the server loads it, once every account's IMAP and SMTP host is known to be this machine and the
 * settings are valid. Every test's settings pass through here, so no test can reach a real mailbox.
 *
 * @param env The server's whole environment.
 * @return The config. Throws when a host is another one, and when a setting isn't valid.
 */
export function localConfig(env: NodeJS.ProcessEnv): Config {
	const config = loadConfig(env);
	for (const account of accountsOf(config)) {
		for (const host of [account.imap.host, account.smtp.host]) {
			// An unset host is refused too.
			if (!LOCAL_HOSTS.includes(host as string))
				throw new Error(`The integration tests connect to ${HOST} only, not to ${JSON.stringify(host)}`);
		}
	}
	assert.deepEqual(validateConfig(config), [], "the test's settings are valid");
	return config;
}

/** The MCP client connected in-process to a server with `env`'s settings. */
export const connect = (env: NodeJS.ProcessEnv): Promise<Client> => connectConfig(localConfig(env));

/** `user`'s ("alice" or "bob") name and address, as EMAIL_FROM. */
export const fromOf = (user: UserName): string =>
	`${user.charAt(0).toUpperCase()}${user.slice(1)} Example <${user}@example.com>`;

/**
 * The settings of `user`'s account on Dovecot `server` ("full" or "basic") and Mailpit, sending and permanent delete
 * on. `starttls`: IMAP by STARTTLS instead of TLS from the start (SMTP is always STARTTLS). `extra` is added last.
 *
 * @param user The user.
 * @param options Which Dovecot and how, and more settings, or others in place of these.
 * @return The settings, as environment variables.
 */
export function accountEnv(
	user: UserName,
	{ server = "full", starttls = false, ...extra }: AccountOptions = {},
): Record<string, string> {
	const all = servers();
	return {
		IMAP_HOST: HOST,
		IMAP_PORT: String(all[server][starttls ? "starttls" : "tls"]),
		IMAP_TLS: String(!starttls),
		IMAP_USER: user,
		IMAP_PASSWORD: all.passwords[user].imap,
		SMTP_HOST: HOST,
		SMTP_PORT: String(all.smtp),
		SMTP_SECURE: "false",
		SMTP_USER: user,
		SMTP_PASSWORD: all.passwords[user].smtp,
		EMAIL_FROM: fromOf(user),
		ALLOW_SEND: "true",
		ALLOW_PERMANENT_DELETE: "true",
		...extra,
	};
}

/**
 * Runs `fn` on a direct IMAP connection to a user's mailbox, then logs out.
 *
 * @param user The user.
 * @param server The Dovecot.
 * @param fn What to do, given the connected client.
 * @return A promise of what `fn` gives.
 */
export async function asUser<T>(user: UserName, server: DovecotName, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
	const all = servers();
	const client = new ImapFlow({
		host: HOST,
		port: all[server].tls,
		secure: true,
		auth: { user, pass: all.passwords[user].imap },
		logger: false,
	});
	await client.connect();
	try {
		return await fn(client);
	} finally {
		await client.logout();
	}
}

/** The name that the full Dovecot's public folders are under (full.conf). */
export const PUBLIC_ROOT = "Équipe";

/** Empty `user`'s mailbox on Dovecot `server`: every message gone, every folder a test made removed. */
export const reset = (user: UserName, server: DovecotName = "full"): Promise<void> =>
	asUser(user, server, async (client) => {
		// The server's own public folders stay; "Équipe" itself is only the parent of three with standard names.
		const boxes = (await client.list()).filter((box) => box.path !== PUBLIC_ROOT);
		// The inner ones first: Dovecot deletes no folder that has others in it.
		const made = boxes.filter((box) => !STANDARD_FOLDERS.includes(box.name)).map((box) => box.path);
		for (const path of made.sort((a, b) => b.length - a.length)) {
			try {
				await client.mailboxDelete(path);
			} catch (err) {
				// Dovecot takes away a parent that it made itself with its last folder.
				if (getErrorField(err, "serverResponseCode") !== "NONEXISTENT") throw err;
			}
		}
		const standard = boxes.filter((box) => STANDARD_FOLDERS.includes(box.name)).map((box) => box.path);
		for (const path of new Set(["INBOX", ...standard])) {
			const { exists } = await client.mailboxOpen(path);
			if (exists) assert.ok(await client.messageDelete("1:*"), `${path} is emptied`);
		}
	});

/**
 * Put `messages` (each `{ folder, raw, flags, date }`; folder INBOX by default) in `user`'s mailbox in this order, as
 * another client or a delivery would. The folders must be there.
 *
 * @param user The user.
 * @param messages The messages.
 * @param server The Dovecot.
 * @return A promise of their UIDs, in the same order.
 */
export const seed = (
	user: UserName,
	messages: readonly SeedMessage[],
	server: DovecotName = "full",
): Promise<number[]> =>
	asUser(user, server, async (client) => {
		const uids: number[] = [];
		for (const { folder = "INBOX", raw, flags = [], date } of messages) {
			// A refused APPEND gives false, which has no UID: the check below fails then.
			const { uid } = (await client.append(folder, raw, flags, date)) as { uid: number };
			assert.ok(Number.isInteger(uid), "Dovecot gave the new message's UID");
			uids.push(uid);
		}
		return uids;
	});

/**
 * What a folder holds, read-only.
 *
 * @param user The user.
 * @param folder The folder's path.
 * @param server The Dovecot.
 * @return A promise of its messages, oldest UID first; the flags are sorted and without \Recent.
 */
export const contents = (user: UserName, folder: string, server: DovecotName = "full"): Promise<InspectedMessage[]> =>
	asUser(user, server, async (client): Promise<InspectedMessage[]> => {
		const { exists } = await client.mailboxOpen(folder, { readOnly: true });
		if (!exists) return [];
		const rows = await client.fetchAll("1:*", { uid: true, flags: true, source: true });
		return Promise.all(
			rows.map(async (row) => {
				// Both were asked for, so both are there.
				const { flags, source } = row as typeof row & { flags: Set<string>; source: Buffer };
				return {
					uid: row.uid,
					flags: [...flags].filter((flag) => flag !== "\\Recent").sort(),
					raw: source.toString("latin1"),
					parsed: await simpleParser(source),
				};
			}),
		);
	});

/** A message's raw text. `headers` are whole lines; `body` is the text, or with a Content-Type header the MIME body. */
export const mail = ({
	id,
	subject,
	from = "Sam Sender <sam@example.net>",
	to = "alice@example.com",
	date = "Sun, 01 Mar 2026 12:00:00 +0000",
	headers = [],
	body = "Hello",
}: MailParts): string =>
	[
		`From: ${from}`,
		`To: ${to}`,
		`Subject: ${subject}`,
		`Message-ID: <${id}@example.net>`,
		`Date: ${date}`,
		"MIME-Version: 1.0",
		...headers,
		"",
		body,
		"",
	].join("\r\n");

/**
 * Asks Mailpit's API.
 *
 * @param path The path below /api/v1/.
 * @param options fetch's options.
 * @return A promise of the answer, an HTTP success.
 */
const mailpit = async (path: string, options: RequestInit = {}): Promise<Response> => {
	const response = await fetch(`http://127.0.0.1:${servers().mailpit}/api/v1/${path}`, {
		...options,
		signal: AbortSignal.timeout(10_000),
	});
	assert.ok(response.ok, `Mailpit answered ${response.status} to ${path}`);
	return response;
};

/** Forget every message Mailpit received. */
export const clearReceived = (): Promise<Response> => mailpit("messages", { method: "DELETE" });

/**
 * What Mailpit received, oldest first: the login it was sent with, the raw message and the parsed one. Mailpit stores
 * a message before it answers DATA, so there is nothing to wait for after a send.
 *
 * @return A promise of the messages.
 */
export async function received(): Promise<ReceivedMessage[]> {
	const { messages } = (await (await mailpit("messages")).json()) as MailpitList;
	return Promise.all(
		messages.reverse().map(async ({ ID, Username }) => {
			const raw = Buffer.from(await (await mailpit(`message/${ID}/raw`)).arrayBuffer());
			return { login: Username, raw: raw.toString("latin1"), parsed: await simpleParser(raw) };
		}),
	);
}
