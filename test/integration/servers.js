// Support for the integration tests (B63): the real servers servers.sh started, the MCP client connected to them, and
// direct connections that seed a mailbox, look into it and read what Mailpit received. Everything here connects to
// this machine only: localConfig refuses any other host, and the direct connections have no host to choose.
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { accountsOf, loadConfig, validateConfig } from "../../src/lib/config.ts";
import { connectConfig } from "../support/mcp.ts";

/** The servers' host: the only name their certificate has. */
export const HOST = "localhost";

/** Every host a test may name: HOST, and the address that shows a certificate for another name is refused. */
const LOCAL_HOSTS = [HOST, "127.0.0.1"];

/** The folder servers.sh keeps the certificate and servers.json in. */
const SERVERS_DIR = process.env.IMAP_TEST_SERVERS || join(tmpdir(), "imap-mcp-servers");

/** The certificate the servers have. */
export const CERTIFICATE = join(SERVERS_DIR, "tls", "tls.crt");

/** The folders each Dovecot makes for itself; reset removes any other. */
const STANDARD_FOLDERS = ["INBOX", "Archive", "Drafts", "Junk", "Sent", "Trash"];

/** Set by servers(): servers.json's ports and passwords. */
let started;

/** servers.json, read once. From then on this process trusts the servers' certificate, as well as Node's own. */
function servers() {
	if (started) return started;
	let text;
	try {
		text = readFileSync(join(SERVERS_DIR, "servers.json"), "utf8");
	} catch (cause) {
		throw new Error("The servers aren't running. Start them with: bash test/integration/servers.sh up", { cause });
	}
	tls.setDefaultCACertificates([...tls.getCACertificates("default"), readFileSync(CERTIFICATE, "utf8")]);
	started = JSON.parse(text);
	return started;
}

/**
 * `env`'s config, as the server loads it, once every account's IMAP and SMTP host is known to be this machine and the
 * settings are valid. Every test's settings pass through here, so no test can reach a real mailbox.
 */
export function localConfig(env) {
	const config = loadConfig(env);
	for (const account of accountsOf(config)) {
		for (const host of [account.imap.host, account.smtp.host]) {
			if (!LOCAL_HOSTS.includes(host))
				throw new Error(`The integration tests connect to ${HOST} only, not to ${JSON.stringify(host)}`);
		}
	}
	assert.deepEqual(validateConfig(config), [], "the test's settings are valid");
	return config;
}

/** The MCP client connected in-process to a server with `env`'s settings. */
export const connect = (env) => connectConfig(localConfig(env));

/** `user`'s ("alice" or "bob") name and address, as EMAIL_FROM. */
export const fromOf = (user) => `${user[0].toUpperCase()}${user.slice(1)} Example <${user}@example.com>`;

/**
 * The settings of `user`'s account on Dovecot `server` ("full" or "basic") and Mailpit, sending and permanent delete
 * on. `starttls`: IMAP by STARTTLS instead of TLS from the start (SMTP is always STARTTLS). `extra` is added last.
 */
export function accountEnv(user, { server = "full", starttls = false, ...extra } = {}) {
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

/** `fn(client)` on a direct IMAP connection to `user`'s mailbox on Dovecot `server`. */
export async function asUser(user, server, fn) {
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

/** Empty `user`'s mailbox on Dovecot `server`: every message gone, every folder a test made removed. */
export const reset = (user, server = "full") =>
	asUser(user, server, async (client) => {
		const boxes = await client.list();
		for (const { path } of boxes.filter((box) => !STANDARD_FOLDERS.includes(box.name)))
			await client.mailboxDelete(path);
		const standard = boxes.filter((box) => STANDARD_FOLDERS.includes(box.name)).map((box) => box.path);
		for (const path of new Set(["INBOX", ...standard])) {
			const { exists } = await client.mailboxOpen(path);
			if (exists) assert.ok(await client.messageDelete("1:*"), `${path} is emptied`);
		}
	});

/**
 * Put `messages` (each `{ folder, raw, flags, date }`; folder INBOX by default) in `user`'s mailbox in this order, as
 * another client or a delivery would. The folders must be there. Resolves to their UIDs.
 */
export const seed = (user, messages, server = "full") =>
	asUser(user, server, async (client) => {
		const uids = [];
		for (const { folder = "INBOX", raw, flags = [], date } of messages) {
			const { uid } = await client.append(folder, raw, flags, date);
			assert.ok(Number.isInteger(uid), "Dovecot gave the new message's UID");
			uids.push(uid);
		}
		return uids;
	});

/** What `folder` holds, oldest UID first: uid, flags (sorted, without \Recent), raw and the parsed message. */
export const contents = (user, folder, server = "full") =>
	asUser(user, server, async (client) => {
		const { exists } = await client.mailboxOpen(folder, { readOnly: true });
		if (!exists) return [];
		const rows = await client.fetchAll("1:*", { uid: true, flags: true, source: true });
		return Promise.all(
			rows.map(async (row) => ({
				uid: row.uid,
				flags: [...row.flags].filter((flag) => flag !== "\\Recent").sort(),
				raw: row.source.toString("latin1"),
				parsed: await simpleParser(row.source),
			})),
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
}) =>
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

const mailpit = async (path, options) => {
	const response = await fetch(`http://127.0.0.1:${servers().mailpit}/api/v1/${path}`, {
		...options,
		signal: AbortSignal.timeout(10_000),
	});
	assert.ok(response.ok, `Mailpit answered ${response.status} to ${path}`);
	return response;
};

/** Forget every message Mailpit received. */
export const clearReceived = () => mailpit("messages", { method: "DELETE" });

/**
 * What Mailpit received, oldest first: the login it was sent with, the raw message and the parsed one. Mailpit stores
 * a message before it answers DATA, so there is nothing to wait for after a send.
 */
export async function received() {
	const { messages } = await (await mailpit("messages")).json();
	return Promise.all(
		messages.reverse().map(async ({ ID, Username }) => {
			const raw = Buffer.from(await (await mailpit(`message/${ID}/raw`)).arrayBuffer());
			return { login: Username, raw: raw.toString("latin1"), parsed: await simpleParser(raw) };
		}),
	);
}
