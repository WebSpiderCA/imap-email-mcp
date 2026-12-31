// B86: check_account says whether an account works: both logins, the capabilities, the folders and the space. It opens no folder
// and sends nothing.
import { after, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { type AddressInfo, createServer, type Socket } from "node:net";
import { ImapFlow } from "imapflow";
import { SMTPServer, type SMTPServerOptions } from "smtp-server";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { loadConfig } from "../src/lib/config.ts";
import { toolDefinitions } from "../src/lib/server.ts";
import type { MockPlugin } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor, type Reply, sendEnv } from "./support/mcp.ts";
import { type LayoutName, recordCommands, refuse, startImap, startSmtp } from "./support/mocks.ts";

/** What closes everything a test started. */
const closers: (() => Promise<unknown>)[] = [];
after(async () => {
	for (const close of closers.reverse()) await close();
});

/** Every command that could open, read or change something. */
const OTHER_COMMANDS = ["SELECT", "EXAMINE", "UID FETCH", "UID STORE", "UID SEARCH", "APPEND", "CREATE", "UID COPY"];

/** A mail server and a client for it. */
const start = async (
	layout: LayoutName,
	env: Record<string, string> = {},
	plugins: (string | MockPlugin)[] = [],
): Promise<{ mcp: Client; port: number }> => {
	const imap = await startImap(layout, plugins);
	closers.push(() => new Promise<void>((resolve) => imap.close(resolve)));
	const { port } = imap.address();
	const mcp = await connectMcp(envFor(port, env));
	closers.push(() => mcp.close());
	return { mcp, port };
};

/** An SMTP server that refuses every login, with the password in its answer. */
const refusingSmtp = async (options: SMTPServerOptions = {}): Promise<{ port: number; logins: string[] }> => {
	const logins: string[] = [];
	const smtp = new SMTPServer({
		disabledCommands: ["STARTTLS"],
		allowInsecureAuth: true,
		logger: false,
		onAuth(auth, _session, cb) {
			logins.push(String(auth.username));
			cb(Object.assign(new Error(`bad password ${auth.password}`), { responseCode: 535 }));
		},
		...options,
	});
	await new Promise<void>((resolve) => smtp.listen(0, "127.0.0.1", resolve));
	closers.push(() => new Promise<void>((resolve) => smtp.close(resolve)));
	return { port: (smtp.server.address() as AddressInfo).port, logins };
};

/** A check_account call. */
const check = (mcp: Client): Promise<Reply<"check_account">> => call(mcp, "check_account");

describe("check_account (B86)", () => {
	it("says what works, opens no folder, and leaves the SMTP server alone without ALLOW_SEND", async () => {
		const commands: string[] = [];
		const logins: string[] = [];
		const smtp = await startSmtp();
		closers.push(() => new Promise<void>((resolve) => smtp.server.close(resolve)));
		const env = { SMTP_HOST: "127.0.0.1", SMTP_PORT: String(smtp.port), SMTP_SECURE: "false" };
		const { mcp } = await start("gmail", env, [
			recordCommands(OTHER_COMMANDS, commands),
			recordCommands(["LOGIN"], logins),
		]);
		const { imap, ...rest } = await check(mcp);
		assert.deepEqual(rest, {
			ok: true,
			folders: { drafts: "[Gmail]/Drafts", sent: "[Gmail]/Sent Mail", trash: "[Gmail]/Trash" },
		});
		const { ms, ...login } = imap;
		assert.ok(Number.isInteger(ms) && ms >= 0);
		assert.deepEqual(login, { login: "accepted", encryption: "none", capabilities: ["UIDPLUS", "MOVE"] });
		assert.deepEqual(commands, []);
		assert.equal(logins.length, 1);
		assert.deepEqual(smtp.auths, []);
	});

	it("with ALLOW_SEND logs in to the SMTP server too, sends nothing, and says what becomes of the copy", async () => {
		const smtp = await startSmtp({ starttls: true });
		closers.push(() => new Promise<void>((resolve) => smtp.server.close(resolve)));
		const secure = { SMTP_REQUIRE_TLS: "true", SMTP_TLS_REJECT_UNAUTHORIZED: "false" };
		const { mcp } = await start("plain", { ...sendEnv(smtp), ...secure });
		const { ok, smtp: got, sent_copy } = await check(mcp);
		assert.equal(ok, true);
		assert.deepEqual(got, { login: "accepted", ms: got.ms, encryption: "starttls" });
		assert.equal(sent_copy, 'saved to "INBOX.Sent"');
		assert.deepEqual(smtp.auths, [{ user: "testuser", secure: true }]);
		assert.deepEqual(smtp.received, []);
		const none = await start("plain", { ...sendEnv(smtp), ...secure, SMTP_SAVE_SENT: "false" });
		assert.equal((await check(none.mcp)).sent_copy, "skipped (SMTP_SAVE_SENT=false)");
	});

	it("gives a refused login as a result, after one try, without the password", async () => {
		const logins: string[] = [];
		const smtp = await refusingSmtp();
		const { mcp } = await start("plain", { ...sendEnv(smtp), IMAP_PASSWORD: "wrong-Secret-9" }, [
			recordCommands(["LOGIN"], logins),
		]);
		const res = await check(mcp);
		assert.equal(res.ok, false);
		assert.deepEqual(res.problems, [
			'IMAP: Login failed for account "default": Login failed: authentication failure',
			'SMTP: Login failed for account "default" (SMTP): 535 bad password [password]',
		]);
		assert.deepEqual([res.imap.login, res.smtp.login], ["failed", "failed"]);
		assert.deepEqual([res.folders, res.quota, res.sent_copy, res.imap.capabilities], Array(4).fill(undefined));
		assert.ok(!JSON.stringify(res).includes("Secret"));
		assert.deepEqual([logins.length, smtp.logins.length], [1, 1]);
	});

	it("says that the password was not sent when STARTTLS isn't there, and nothing of a message", async () => {
		const smtp = await refusingSmtp();
		const { mcp } = await start("plain", { ...sendEnv(smtp), SMTP_REQUIRE_TLS: "true" });
		const { problems, imap } = await check(mcp);
		assert.equal(problems.length, 1);
		assert.match(
			problems[0] as string,
			/^SMTP: The SMTP server did not offer STARTTLS, so the password was not sent\. Use SMTP_SECURE=true/,
		);
		assert.equal(imap.login, "accepted");
		assert.deepEqual(smtp.logins, []);
	});

	it("says when the SMTP server takes email without a login", async () => {
		const smtp = await refusingSmtp({ disabledCommands: ["STARTTLS", "AUTH"], authOptional: true });
		const { mcp } = await start("plain", sendEnv(smtp));
		const res = await check(mcp);
		assert.deepEqual([res.ok, res.smtp.login, res.smtp.encryption], [true, "not offered", "none"]);
	});

	it("gives up on a silent server after IMAP_CONNECTION_TIMEOUT, on both sides at once", async () => {
		const sockets = new Set<Socket>();
		const silent = createServer((socket) => sockets.add(socket.on("error", () => {})));
		await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
		closers.push(async () => {
			for (const socket of sockets) socket.destroy();
			await new Promise<void>((resolve) => silent.close(() => resolve()));
		});
		const { port } = silent.address() as AddressInfo;
		const mcp = await connectMcp(envFor(port, { ...sendEnv({ port }), IMAP_CONNECTION_TIMEOUT: "1000" }));
		closers.push(() => mcp.close());
		const from = performance.now();
		const res = await check(mcp);
		// One after the other, the two would take 2 seconds at least.
		assert.ok(performance.now() - from < 1900);
		assert.deepEqual([res.ok, res.imap.login, res.smtp.login], [false, "failed", "failed"]);
		assert.deepEqual(
			res.problems.map((p) => p.slice(0, 6)),
			["IMAP: ", "SMTP: "],
		);
	});

	it("names a folder that isn't there, whether a setting names it or none was found", async () => {
		const { mcp } = await start("plain", { IMAP_TRASH_FOLDER: "INBOX.Nowhere", IMAP_SENT_FOLDER: "INBOX.Sent" });
		const res = await check(mcp);
		assert.equal(res.folders.sent, "INBOX.Sent");
		assert.equal(res.folders.trash, null);
		assert.equal(res.problems.length, 1);
		assert.match(
			res.problems[0] as string,
			/^IMAP_TRASH_FOLDER is "INBOX\.Nowhere", which the mail server couldn't open.*so delete_email can't move email to Trash/,
		);
		// Nothing would be saved in Sent, so it needn't be there: it is only shown as missing.
		const smtp = await startSmtp();
		closers.push(() => new Promise<void>((resolve) => smtp.server.close(resolve)));
		const noCopy = { ...sendEnv(smtp), SMTP_SAVE_SENT: "false" };
		for (const [env, isProblem] of [
			[{}, false],
			[noCopy, false],
			[sendEnv(smtp), true],
		] as const) {
			const other = await check((await start("plain", { ...env, IMAP_SENT_FOLDER: "INBOX.Nowhere" })).mcp);
			assert.deepEqual([other.ok, other.folders.sent], [!isProblem, null]);
			assert.equal(other.problems?.length ?? 0, isProblem ? 1 : 0);
		}
		const patch = mock.method(ImapFlow.prototype, "list", async () => []);
		try {
			const bare = await start("plain");
			const { problems, folders, ok } = await check(bare.mcp);
			assert.equal(ok, false);
			assert.deepEqual(folders, { drafts: null, sent: null, trash: null });
			// Sending is off, so nothing needs Sent.
			assert.deepEqual(
				problems.map((p) => p.replace(/,.*/, "")),
				["No drafts folder was found", "No trash folder was found"],
			);
			const sending = await check((await start("plain", sendEnv(smtp))).mcp);
			assert.equal(sending.problems.length, 3);
			assert.equal(sending.sent_copy, "not saved");
		} finally {
			patch.mock.restore();
		}
	});

	it("gives the space used, when the server tells it", async () => {
		const { mcp } = await start("plain");
		for (const [answer, quota] of [
			[
				{ path: "INBOX", storage: { usage: 1536, limit: 2048 } },
				{ used_bytes: 1536, limit_bytes: 2048, used_percent: 75 },
			],
			[{ path: "INBOX", storage: { usage: 1024 } }, { used_bytes: 1024 }],
			[{ path: "INBOX" }, undefined],
			[false, undefined],
		] as const) {
			const patch = mock.method(ImapFlow.prototype, "getQuota", async () => answer);
			try {
				assert.deepEqual((await check(mcp)).quota, quota);
			} finally {
				patch.mock.restore();
			}
		}
	});

	it("keeps what it knew when a later step fails", async () => {
		const patch = mock.method(ImapFlow.prototype, "getQuota", async () => {
			throw new Error("Connection not available");
		});
		try {
			const { mcp } = await start("plain");
			const res = await check(mcp);
			assert.deepEqual([res.ok, res.imap.login, res.folders.trash], [false, "accepted", "INBOX.Trash"]);
			assert.deepEqual(res.problems, ["IMAP: Connection not available"]);
		} finally {
			patch.mock.restore();
		}
		const { mcp } = await start("plain", {}, [refuse("LIST", undefined, "not now")]);
		const res = await check(mcp);
		assert.equal(res.ok, false);
		assert.equal(res.imap.login, "accepted");
	});

	it('checks every account with "all", a broken one among them', async () => {
		const { port } = await start("plain");
		const base = { IMAP_HOST: "127.0.0.1", IMAP_PORT: String(port), IMAP_TLS: "false", IMAP_REQUIRE_TLS: "false" };
		const account = (n: number, name: string, password: string): Record<string, string> =>
			Object.fromEntries(
				Object.entries({ ...base, NAME: name, IMAP_USER: "testuser", IMAP_PASSWORD: password }).map(([key, value]) => [
					`IMAP_${n}_${key.replace(/^IMAP_/, "")}`,
					value,
				]),
			);
		const mcp = await connectMcp({ ...account(1, "work", "testpass"), ...account(2, "home", "wrong") });
		closers.push(() => mcp.close());
		const { accounts } = await call(mcp, "check_account", { account: "all" });
		assert.deepEqual(
			accounts.map((a) => [a.account, a.ok]),
			[
				["work", true],
				["home", false],
			],
		);
		assert.match(accounts[1]?.problems[0] as string, /^IMAP: Login failed for account "home"/);
	});

	it("is a tool that only reads", () => {
		const tool = toolDefinitions(loadConfig(envFor(1))).find((t) => t.name === "check_account");
		assert.deepEqual(tool?.annotations?.readOnlyHint, true);
		assert.match(tool?.description ?? "", /without sending anything/);
	});
});
