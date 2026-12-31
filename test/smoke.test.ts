// The live smoke test (B89), run here against mock mail servers: what it does to a mailbox, what it prints, and when it refuses.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { getAccountSettings, getServerEnv, hideContent } from "../scripts/smoke.js";
import { hoodiecrow } from "./support/hoodiecrow.ts";
import { envFor, INDEX_PATH, indexEnv, sendEnv } from "./support/mcp.ts";
import { appendRaw, inspect, LAYOUTS, refuse, startSmtp } from "./support/mocks.ts";

const SCRIPT = fileURLToPath(new URL("../scripts/smoke.js", import.meta.url));

/** The mail login of the mock account: an address, which the test needs for sending. */
const LOGIN = "owner@mail.example";

/**
 * Starts a mock mail server with the Gmail layout, whose account has LOGIN as its login.
 *
 * @param options What it does otherwise than usual: `plugins` are added, `without` are left out.
 * @return A promise of the server's port, and of how to close it.
 */
async function startMail({
	plugins = [],
	without = [],
}: {
	plugins?: ReturnType<typeof refuse>[];
	without?: string[];
}) {
	const { storage, plugins: usual } = LAYOUTS.gmail;
	const server = hoodiecrow({
		storage: storage(),
		plugins: [...usual.filter((name) => !without.includes(String(name))), ...plugins],
		users: { [LOGIN]: { password: "testpass" }, testuser: { password: "testpass" } },
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return { port: server.address().port, close: () => server.close() };
}

/**
 * Runs the script.
 *
 * @param settings The settings it gets, over none of this machine's.
 * @return A promise of its exit code and of what it printed.
 */
function runSmoke(settings: Record<string, string>): Promise<{ status: number | null; output: string }> {
	return new Promise((resolve) => {
		const child = spawn(process.execPath, [SCRIPT], { env: { ...indexEnv(settings), IMAP_MCP_ENTRY: INDEX_PATH } });
		let output = "";
		for (const stream of [child.stdout, child.stderr]) stream.on("data", (data: Buffer) => (output += data));
		child.on("close", (status) => resolve({ status, output }));
	});
}

/** The lines of the checks that failed. */
const failures = (output: string): string[] => output.split("\n").filter((line) => line.startsWith("FAIL"));

/** The subjects in a folder. */
const subjects = async (port: number, folder: string): Promise<(string | undefined)[]> =>
	(await inspect(port, folder)).map(({ parsed }) => parsed.subject);

describe("the live smoke test (B89)", { concurrency: true }, () => {
	it("tries every tool, and leaves the mailbox as it was", async (t) => {
		const mail = await startMail({});
		t.after(mail.close);
		await appendRaw(mail.port, LAYOUTS.gmail.drafts, "Subject: the owner's draft\r\n\r\nx");
		const before = await inspect(mail.port, "INBOX");
		const { status, output } = await runSmoke({ ...envFor(mail.port, { IMAP_USER: LOGIN }), SMOKE_ACCOUNT: "default" });
		assert.deepEqual(failures(output), []);
		assert.equal(status, 0, output);
		assert.match(output, /pass {2}every tool of the server was tried/);
		const show = (list: typeof before): unknown => list.map(({ uid, flags, raw }) => [uid, [...flags].sort(), raw]);
		assert.deepEqual(show(await inspect(mail.port, "INBOX")), show(before));
		assert.deepEqual(await subjects(mail.port, LAYOUTS.gmail.drafts), ["the owner's draft"]);
		const trash = await subjects(mail.port, LAYOUTS.gmail.trash);
		assert.ok(trash.length >= 6 && trash.every((subject) => subject?.includes("mcpsmoke")));
		assert.ok(!output.includes("@"), "no address is printed");
	});

	it("sends two emails, to the account's own address alone", async (t) => {
		const mail = await startMail({});
		t.after(mail.close);
		// Delivers what was sent, as the provider would.
		const smtp = await startSmtp({});
		t.after(() => smtp.server.close());
		let delivered = 0;
		const delivery = setInterval(() => {
			const next = smtp.received[delivered];
			if (!next) return;
			delivered++;
			void appendRaw(mail.port, "INBOX", next.raw, []);
		}, 50);
		t.after(() => clearInterval(delivery));
		const { status, output } = await runSmoke({
			...envFor(mail.port, { IMAP_USER: LOGIN }),
			...sendEnv(smtp),
			SMOKE_ACCOUNT: "default",
			SMOKE_SEND: "true",
		});
		assert.deepEqual(failures(output), []);
		assert.equal(status, 0, output);
		assert.equal(smtp.received.length, 2);
		for (const { envelope } of smtp.received)
			assert.deepEqual(
				envelope.rcptTo.map(({ address }) => address),
				[LOGIN],
			);
		for (const folder of ["INBOX", LAYOUTS.gmail.sent, LAYOUTS.gmail.drafts])
			assert.ok(!(await subjects(mail.port, folder)).some((subject) => subject?.includes("mcpsmoke")), folder);
	});

	it("doesn't send unless SMOKE_SEND says so, whatever the account allows", async (t) => {
		const mail = await startMail({});
		t.after(mail.close);
		const smtp = await startSmtp({});
		t.after(() => smtp.server.close());
		const settings = { ...envFor(mail.port, { IMAP_USER: LOGIN }), ...sendEnv(smtp), SMOKE_ACCOUNT: "default" };
		const { status, output } = await runSmoke(settings);
		assert.equal(status, 0, output);
		assert.equal(smtp.received.length, 0);
	});

	it("says which tool failed, cleans up, and exits with 1", async (t) => {
		const mail = await startMail({ plugins: [refuse("UID COPY", undefined, `no copy for ${LOGIN}`)] });
		t.after(mail.close);
		const { status, output } = await runSmoke({ ...envFor(mail.port, { IMAP_USER: LOGIN }), SMOKE_ACCOUNT: "default" });
		assert.equal(status, 1);
		assert.match(output, /^FAIL {2}copy_email/m);
		assert.match(output, /pass {2}clean-up: a test folder is deleted[^]*pass {2}clean-up: a test folder is deleted/);
		assert.ok(!output.includes(LOGIN));
	});

	it("leaves a test folder that still has an email in it, and says so", async (t) => {
		// Without MOVE an email stays in its folder, flagged as deleted.
		const mail = await startMail({ without: ["MOVE", "UIDPLUS"] });
		t.after(mail.close);
		const { status, output } = await runSmoke({ ...envFor(mail.port, { IMAP_USER: LOGIN }), SMOKE_ACCOUNT: "default" });
		assert.equal(status, 1);
		assert.ok(failures(output).length > 0);
		for (const line of failures(output)) assert.match(line, /clean-up: a test folder is deleted.*so it was left/);
	});

	it("does nothing without SMOKE_ACCOUNT, or when it names no account", async (t) => {
		const mail = await startMail({ plugins: [] });
		t.after(mail.close);
		const settings = envFor(mail.port, { IMAP_USER: LOGIN });
		for (const extra of [{}, { SMOKE_ACCOUNT: " " }, { SMOKE_ACCOUNT: "work" }]) {
			const { status, output } = await runSmoke({ ...settings, ...extra });
			assert.equal(status, 1);
			assert.match(output, /^smoke: SMOKE_ACCOUNT (?:is not set|names no account)/);
		}
	});

	it("takes the named account's settings, and only what the test may have", (t) => {
		const folder = mkdtempSync(join(tmpdir(), "smoke-test-"));
		t.after(() => rmSync(folder, { recursive: true }));
		const file = join(folder, "accounts.json");
		writeFileSync(
			file,
			JSON.stringify({
				accounts: {
					work: { IMAP_HOST: "work.example", IMAP_USER: "w@work.example", IMAP_PASSWORD_CREDENTIAL: "one" },
					home: {
						IMAP_HOST: "home.example",
						IMAP_USER: "h@home.example",
						IMAP_PASSWORD_CREDENTIAL: "two",
						ALLOW_SEND: true,
						ALLOW_PERMANENT_DELETE: true,
						MOVE_TARGETS: "Archive",
					},
				},
			}),
		);
		const env = { PATH: "x", IMAP_ACCOUNTS_FILE: file, AUDIT_LOG_DIR: "elsewhere", SMOKE_ACCOUNT: "home" };
		const settings: Record<string, string | undefined> = getServerEnv(env, folder, false);
		assert.equal(settings.IMAP_HOST, "home.example");
		assert.equal(settings.IMAP_PASSWORD_CREDENTIAL, "two");
		assert.equal(settings.PATH, "x");
		assert.equal(settings.ALLOW_SEND, "false");
		assert.equal(settings.ALLOW_PERMANENT_DELETE, "false");
		assert.equal(settings.SEND_LIMIT, "2");
		assert.equal(settings.AUDIT_LOG_DIR, join(folder, "audit"));
		for (const name of ["IMAP_ACCOUNTS_FILE", "SMOKE_ACCOUNT", "MOVE_TARGETS"]) assert.ok(!(name in settings), name);
		assert.throws(() => getAccountSettings({ ...env, SMOKE_ACCOUNT: "default" }), /names no account/);
	});

	it("takes addresses, quoted words and details out of an error", () => {
		const shown = hideContent(new Error('No "Private" for a@b.example (the server said "x@y.example")\nsecond line'));
		assert.equal(shown, 'No "…" for <address> (…)');
	});
});
