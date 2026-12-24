// Logging in to the real servers (B63): STARTTLS, a wrong password, and a certificate that isn't trusted or is for
// another name.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { call, INDEX_PATH, indexEnv } from "../support/mcp.ts";
import { accountEnv, CERTIFICATE, clearReceived, connect, contents, localConfig, received, reset } from "./servers.ts";

const MESSAGE = { to: "sam@example.net", subject: "Hello", body: "Hi" };

/** `fn(client)` on the server started with `env` in this process. */
async function withServer<T>(env: NodeJS.ProcessEnv, fn: (client: Client) => Promise<T>): Promise<T> {
	const client = await connect(env);
	try {
		return await fn(client);
	} finally {
		await client.close();
	}
}

/**
 * `fn(client)` on the server started as a program of its own, as an MCP client starts it. Unlike this process it
 * doesn't trust the servers' certificate, unless `trusted` gives it to Node as a user would.
 */
async function withProgram<T>(
	env: Record<string, string>,
	trusted: boolean,
	fn: (client: Client) => Promise<T>,
): Promise<T> {
	localConfig(env); // refuses any host but this machine
	const settings = indexEnv(env);
	delete settings.NODE_EXTRA_CA_CERTS;
	if (trusted) settings.NODE_EXTRA_CA_CERTS = CERTIFICATE;
	const client = new Client({ name: "test", version: "1.0.0" });
	await client.connect(
		new StdioClientTransport({ command: process.execPath, args: [INDEX_PATH], env: settings, stderr: "ignore" }),
	);
	try {
		return await fn(client);
	} finally {
		await client.close();
	}
}

describe("logging in to Dovecot and Mailpit", () => {
	before(async () => {
		await reset("alice");
		await clearReceived();
	});

	it("IMAP by STARTTLS works", async () => {
		await withServer(accountEnv("alice", { starttls: true }), async (mcp) => {
			assert.equal((await call(mcp, "list_emails")).total_matches, 0);
		});
	});

	for (const starttls of [false, true]) {
		it(`a wrong IMAP password is reported without it (${starttls ? "STARTTLS" : "TLS"})`, async () => {
			const env = accountEnv("alice", { starttls, IMAP_PASSWORD: "not-the-password" });
			await withServer(env, async (mcp) => {
				const { error } = await call(mcp, "list_emails");
				assert.match(error, /^Error: Login failed for account "default": .*Authentication failed/i);
				assert.ok(!error.includes("not-the-password"));
			});
		});
	}

	it("a certificate for another name is refused: IMAP and SMTP", async () => {
		// The certificate is for localhost only.
		await withServer(accountEnv("alice", { IMAP_HOST: "127.0.0.1" }), async (mcp) => {
			assert.match((await call(mcp, "list_emails")).error, /altnames|does not match/i);
		});
		await withServer(accountEnv("alice", { SMTP_HOST: "127.0.0.1" }), async (mcp) => {
			assert.match((await call(mcp, "send_email", MESSAGE)).error, /altnames|does not match/i);
		});
		assert.deepEqual(await received(), []);
	});

	it("an untrusted certificate is refused: IMAP with TLS and STARTTLS, and SMTP", async () => {
		await withProgram(accountEnv("alice"), false, async (mcp) => {
			assert.match((await call(mcp, "list_emails")).error, /self-signed certificate/);
			const { error } = await call(mcp, "send_email", MESSAGE);
			assert.match(error, /STARTTLS with the SMTP server failed \(.*self-signed certificate/);
			assert.match(error, /neither the password nor the message was sent/);
		});
		await withProgram(accountEnv("alice", { starttls: true }), false, async (mcp) => {
			const { error } = await call(mcp, "list_emails");
			assert.match(error, /STARTTLS with the IMAP server failed \(.*self-signed certificate/);
			assert.match(error, /the password was not sent/);
		});
		assert.deepEqual(await received(), []);
	});

	it("the same program works once Node is told to trust the certificate", async () => {
		await withProgram(accountEnv("alice"), true, async (mcp) => {
			assert.equal((await call(mcp, "list_emails")).total_matches, 0);
			assert.equal((await call(mcp, "send_email", MESSAGE)).sent, true);
		});
		assert.equal((await received()).length, 1);
		assert.equal((await contents("alice", "Sent")).length, 1);
	});
});
