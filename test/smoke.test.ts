// The live smoke test (B89), run here against mock mail servers: what it does to a mailbox, what it prints, and when it refuses.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { describeError, getAccountSettings, getServerEnv } from "../scripts/smoke.js";
import { SERVER_WIDE_SETTINGS } from "../src/lib/accounts.ts";
import { hoodiecrow } from "./support/hoodiecrow.ts";
import { envFor, INDEX_PATH, indexEnv, sendEnv } from "./support/mcp.ts";
import { appendRaw, inspect, LAYOUTS, refuse, startSmtp } from "./support/mocks.ts";
import type { LayoutName } from "./support/mocks.ts";
import { loadConfig } from "../src/lib/config.ts";
import { withImap } from "../src/lib/imapClient.ts";
import type { AccountConfig } from "../src/types/index.ts";
import type { MockPlugin } from "./support/hoodiecrow.ts";

const SCRIPT = fileURLToPath(new URL("../scripts/smoke.js", import.meta.url));

/** The server with a fault, which the setting WRONG names. */
const WRONG_SERVER = fileURLToPath(new URL("./support/wrongServer.ts", import.meta.url));

/** The mail login of the mock account: an address, which the test needs for sending. */
const LOGIN = "owner@mail.example";

/**
 * Starts a mock mail server with the Gmail layout, whose account has LOGIN as its login.
 *
 * @param options What it does otherwise than usual: `plugins` are added, `without` are left out. `layout` is Gmail's unless given.
 * @return A promise of the server's port, and of how to close it.
 */
async function startMail({
	plugins = [],
	without = [],
	layout = "gmail",
}: {
	plugins?: MockPlugin[];
	without?: string[];
	layout?: LayoutName;
}) {
	const { storage, plugins: own } = LAYOUTS[layout];
	const usual = [...new Set([...own, ...LAYOUTS.gmail.plugins, ...(layout === "plain" ? ["NAMESPACE"] : [])])];
	const boxes = storage();
	Object.assign(boxes[""]?.folders ?? {}, { Empty: {} });
	// The mock makes folders only where they are said to be the account's own.
	Object.assign(boxes["INBOX."] ?? {}, { type: "personal" });
	const server = hoodiecrow({
		storage: boxes,
		plugins: [...usual.filter((name) => !without.includes(String(name))), ...plugins],
		users: { [LOGIN]: { password: "testpass" }, testuser: { password: "testpass" } },
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return { port: server.address().port, close: () => server.close() };
}

/**
 * Runs the script.
 *
 * @param settings The settings it gets, over none of this machine's. With WRONG in them the server has that fault.
 * @return A promise of its exit code and of what it printed.
 */
function runSmoke(settings: Record<string, string>): Promise<{ status: number | null; output: string }> {
	return new Promise((resolve) => {
		const child = spawn(process.execPath, [SCRIPT], {
			env: { ...indexEnv(settings), IMAP_MCP_ENTRY: settings.WRONG ? WRONG_SERVER : INDEX_PATH },
		});
		let output = "";
		for (const stream of [child.stdout, child.stderr]) stream.on("data", (data: Buffer) => (output += data));
		child.on("close", (status) => resolve({ status, output }));
	});
}

/** The start of an answer to one of the test's emails. */
const ANSWER = `From: Ann <ann@example.org>\r\nTo: ${LOGIN}\r\nMessage-ID: <answer@example.org>\r\n`;

/**
 * Delivers what is sent into the INBOX, as the provider would, each with someone's answer to it, which has the test's word in its
 * subject too.
 *
 * @param smtp The sending server.
 * @param port The mail server's port.
 * @return What stops it.
 */
function deliver(smtp: Awaited<ReturnType<typeof startSmtp>>, port: number): () => void {
	let delivered = 0;
	const delivery = setInterval(() => {
		const next = smtp.received[delivered];
		if (!next) return;
		delivered++;
		void appendRaw(port, "INBOX", next.raw, []);
		const [, subject = ""] = /^Subject: (.*)$/m.exec(next.raw) ?? [];
		void appendRaw(port, "INBOX", `${ANSWER}Subject: Re: ${subject.trim()}\r\n\r\nThanks.`, []);
	}, 50);
	return () => clearInterval(delivery);
}

/** The names of the test's folders that a mail server has. */
const testFolders = async (port: number): Promise<string[]> =>
	withImap(loadConfig(envFor(port, { IMAP_USER: LOGIN })) as AccountConfig, async (client) =>
		(await client.list()).map(({ path }) => path).filter((path) => path.includes("imap-email-mcp-smoke-")),
	);

/** The lines of the checks that failed. */
const failures = (output: string): string[] => output.split("\n").filter((line) => line.startsWith("FAIL"));

/** The word that is in the subject of each of a run's emails. */
const MARK = /mcpsmoke[0-9a-f]{10}/;

/** The last line that was printed. */
const lastLine = (output: string): string => output.trim().split("\n").at(-1) ?? "";

/** The subjects in a folder. */
const subjects = async (port: number, folder: string): Promise<(string | undefined)[]> =>
	(await inspect(port, folder)).map(({ parsed }) => parsed.subject);

// Two at a time: each starts two or three processes, and more of them starve the tests of other files that measure time.
describe("the live smoke test (B89)", { concurrency: 2 }, () => {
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
		const mark = lastLine(output).match(MARK)?.[0] ?? "no mark";
		assert.ok(trash.length >= 6 && trash.every((subject) => subject?.includes(mark)), output);
		assert.ok(!output.includes("@"), "no address is printed");
		assert.deepEqual(await testFolders(mail.port), []);
	});

	it("works where the mail server puts INBOX. before a folder's name, and takes no other folder there either", async (t) => {
		const mail = await startMail({ layout: "plain" });
		t.after(mail.close);
		const settings = { ...envFor(mail.port, { IMAP_USER: LOGIN }), SMOKE_ACCOUNT: "default" };
		const { status, output } = await runSmoke(settings);
		assert.deepEqual(failures(output), []);
		assert.equal(status, 0, output);
		for (const wrong of ["a longer name", "in another folder, with dots"]) {
			const { output: refused } = await runSmoke({ ...settings, WRONG: wrong });
			assert.equal(failures(refused).filter((line) => line.startsWith("FAIL  create_folder  (")).length, 2, refused);
		}
	});

	it("sends two emails, to the account's own address alone", async (t) => {
		const mail = await startMail({});
		t.after(mail.close);
		const smtp = await startSmtp({});
		t.after(() => smtp.server.close());
		t.after(deliver(smtp, mail.port));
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
		const left = (await subjects(mail.port, "INBOX")).filter((subject) => subject?.includes("mcpsmoke"));
		assert.equal(left.length, 2);
		assert.ok(
			left.every((subject) => subject?.startsWith("Re: ")),
			"the answers aren't the test's, so they stay",
		);
		for (const folder of [LAYOUTS.gmail.sent, LAYOUTS.gmail.drafts])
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
		const lines = failures(output).map((line) => line.replace(/\(.*/, "").trim());
		assert.deepEqual([...new Set(lines)].sort(), [
			"FAIL  clean-up: Drafts",
			"FAIL  clean-up: a test folder",
			"FAIL  clean-up: a test folder is deleted",
		]);
		assert.match(output, /clean-up: Drafts {2}\(2 of the test's emails are still there, maybe marked as deleted;/);
		assert.match(output, /a test folder is deleted.*so it was left/);
		assert.equal((await subjects(mail.port, LAYOUTS.gmail.drafts)).length, 2);
	});

	it("sends no more than two on a mail server that doesn't say a draft's UID", async (t) => {
		const mail = await startMail({ without: ["UIDPLUS"] });
		t.after(mail.close);
		const smtp = await startSmtp({});
		t.after(() => smtp.server.close());
		const { output } = await runSmoke({
			...envFor(mail.port, { IMAP_USER: LOGIN }),
			...sendEnv(smtp),
			SMOKE_ACCOUNT: "default",
			SMOKE_SEND: "true",
			SMOKE_WAIT_MS: "1",
		});
		assert.match(output, /pass {2}send_draft/);
		assert.match(output, /pass {2}send_email: no more than SEND_LIMIT allows/);
		assert.match(
			output,
			/FAIL {2}what was sent arrived {2}\(not all 2 are in the INBOX yet, or .* Such an email stays there/,
		);
		assert.equal(smtp.received.length, 2);
	});

	for (const [wrong, failing] of [
		["another folder", "create_folder"],
		["a longer name", "create_folder"],
		["in another folder", "create_folder"],
		["another draft", "create_draft: with a file"],
		["another draft to send", "send_draft"],
		["an earlier draft to send", "send_draft"],
		["a draft to someone else", "send_draft"],
		["copied, not moved", "move_email: several"],
		["an error with words", "get_thread"],
		["an error without words", "get_thread"],
		["a folder made without a word", "clean-up: a test folder that create_folder didn't say it made"],
		["flagged ignored", "mark_email: read and flagged"],
		["empty INBOX", "list_emails: the INBOX"],
		["deleted elsewhere", "delete_email: to Trash"],
		["a draft added, not replaced", "update_draft"],
		["a draft without its file", "get_draft: the new text, and the file as before"],
		["a draft with another file", "get_draft: the new text, and the file as before"],
		["cleaned up elsewhere", "clean-up: a test folder"],
		["no folders", null],
	] as const) {
		it(`finds the fault "${wrong}", and touches nothing of the owner's`, async (t) => {
			const mail = await startMail({});
			t.after(mail.close);
			const smtp = await startSmtp({});
			t.after(() => smtp.server.close());
			const { drafts, sent } = LAYOUTS.gmail;
			await appendRaw(mail.port, drafts, "To: someone.else@example.org\r\nSubject: the owner's draft\r\n\r\nx");
			/** All that is the owner's, but Trash and Archive; without \Recent, which the first look at a folder takes away. */
			const owned = async (): Promise<unknown> =>
				Promise.all(
					["INBOX", drafts, sent, "Empty"].map(async (folder) =>
						(await inspect(mail.port, folder)).map(({ uid, flags, raw }) => [
							uid,
							flags.filter((flag) => flag !== "\\Recent").sort(),
							raw,
						]),
					),
				);
			const before = await owned();
			const uid = (await inspect(mail.port, drafts))[0]?.uid;
			const { status, output } = await runSmoke({
				...envFor(mail.port, { IMAP_USER: LOGIN }),
				...sendEnv(smtp),
				SMOKE_ACCOUNT: "default",
				SMOKE_SEND: String(wrong.includes("draft to")),
				SMOKE_WAIT_MS: "1",
				WRONG: wrong,
				WRONG_UID: String(uid),
			});
			if (failing)
				assert.ok(
					failures(output).some((line) => line.startsWith(`FAIL  ${failing}  (`)),
					output,
				);
			else assert.deepEqual(failures(output), []);
			assert.equal(status, failing ? 1 : 0);
			assert.deepEqual(await owned(), before);
			assert.ok(smtp.received.every(({ envelope }) => envelope.rcptTo.every(({ address }) => address === LOGIN)));
			if (failing === "create_folder") assert.match(output, /Look for imap-email-mcp-smoke-\d+;/);
			assert.doesNotMatch(output, /Private|@/);
			for (const folder of await testFolders(mail.port)) assert.ok(output.includes(`${folder} may be left`), output);
		});
	}

	/** Whether an APPEND is to Sent. */
	const isToSent = (data: string): boolean => data.includes(LAYOUTS.gmail.sent);

	for (const [wrong, what, settings, plugins, line] of [
		[
			"a lost answer",
			"the send",
			{},
			[],
			/^FAIL {2}send_email {2}\(no connection\. It may have been sent all the same;/m,
		],
		[
			"a lost answer",
			"what is left",
			{},
			[],
			/^FAIL {2}clean-up: Sent {2}\(1 with a subject of the test may be its own, but no tool/m,
		],
		[
			"INBOX cleaned up elsewhere",
			"what is in Trash",
			{},
			[],
			/^FAIL {2}clean-up: INBOX {2}\(2 of the test's emails went/m,
		],
		["another error at the limit", "the limit", {}, [], /^FAIL {2}send_email: no more than SEND_LIMIT allows/m],
		[
			"no copy in Sent",
			"the answer says there is one",
			{ SMTP_SAVE_SENT: "false" },
			[],
			/^FAIL {2}send_email {2}\(.* its copy isn't in Sent as/m,
		],
		[
			"no folders",
			"send_email's copy refused",
			{},
			[refuse("APPEND", isToSent)],
			/^FAIL {2}send_email {2}\(.* no copy was saved in Sent;/m,
		],
		[
			"no folders",
			"send_draft's copy refused",
			{},
			[refuse("APPEND", isToSent)],
			/^FAIL {2}send_draft {2}\(.* no copy was saved in Sent;/m,
		],
	] as const) {
		it(`when it sends, finds "${wrong}" (${what})`, async (t) => {
			const mail = await startMail({ plugins: [...plugins] });
			t.after(mail.close);
			const smtp = await startSmtp({});
			t.after(() => smtp.server.close());
			t.after(deliver(smtp, mail.port));
			const { status, output } = await runSmoke({
				...envFor(mail.port, { IMAP_USER: LOGIN }),
				...sendEnv(smtp),
				...settings,
				SMOKE_ACCOUNT: "default",
				SMOKE_SEND: "true",
				SMOKE_WAIT_MS: "200",
				WRONG: wrong,
			});
			assert.equal(status, 1);
			assert.match(output, line);
			assert.equal(smtp.received.length, 2);
			assert.doesNotMatch(output, /@/);
		});
	}

	it("names its folders without what the mail server puts before them", async (t) => {
		const mail = await startMail({ layout: "plain" });
		t.after(mail.close);
		const { output } = await runSmoke({
			...envFor(mail.port, { IMAP_USER: LOGIN }),
			SMOKE_ACCOUNT: "default",
			SMOKE_KEEP_FOLDERS: "true",
		});
		assert.equal(output.match(/^left {2}imap-email-mcp-smoke-\d+(-2)?,/gm)?.length, 2, output);
		assert.ok((await testFolders(mail.port)).every((folder) => folder.startsWith("INBOX.")));
	});

	it("says that a folder is still there when the mail server only said that it deleted it", async (t) => {
		const mail = await startMail({
			plugins: [
				(server) =>
					server.setCommandHandler("DELETE", (connection, parsed, _data, callback) => {
						connection.socket.write(`${parsed.tag} OK done\r\n`);
						return callback();
					}),
			],
		});
		t.after(mail.close);
		const { status, output } = await runSmoke({ ...envFor(mail.port, { IMAP_USER: LOGIN }), SMOKE_ACCOUNT: "default" });
		assert.equal(status, 1);
		const left = await testFolders(mail.port);
		assert.equal(left.length, 2);
		for (const folder of left) assert.ok(output.includes(`${folder} is still there after it was deleted`), output);
	});

	it("names the folders that the mail server refuses to delete", async (t) => {
		const mail = await startMail({ plugins: [refuse("DELETE", undefined, `not for ${LOGIN}`)] });
		t.after(mail.close);
		const { status, output } = await runSmoke({ ...envFor(mail.port, { IMAP_USER: LOGIN }), SMOKE_ACCOUNT: "default" });
		assert.equal(status, 1);
		const left = await testFolders(mail.port);
		assert.equal(left.length, 2);
		for (const folder of left)
			assert.ok(output.includes(`(${folder} may be left: the mail server refused it. Look at it by hand;`), output);
		assert.ok(!output.includes(LOGIN));
	});

	it("goes on to its last checks when the test's emails can't be found, and changes none then", async (t) => {
		const mail = await startMail({ plugins: [refuse("UID SEARCH")] });
		t.after(mail.close);
		const before = await inspect(mail.port, "INBOX");
		const { status, output } = await runSmoke({ ...envFor(mail.port, { IMAP_USER: LOGIN }), SMOKE_ACCOUNT: "default" });
		assert.equal(status, 1);
		assert.match(output, /^FAIL {2}the test's emails can be found {2}\(the mail server refused it;/m);
		assert.match(output, /^FAIL {2}every tool of the server was tried {2}\(not tried: .*move_email/m);
		assert.match(output, /^pass {2}the audit log has a line for each change/m);
		assert.match(lastLine(output), MARK);
		const left = await testFolders(mail.port);
		assert.equal(left.length, 1, "the empty one is deleted");
		for (const folder of left) assert.ok(output.includes(folder), output);
		assert.deepEqual(
			(await inspect(mail.port, "INBOX")).map(({ uid, raw }) => [uid, raw]),
			before.map(({ uid, raw }) => [uid, raw]),
		);
	});

	it("prints nothing of what the mail server says when it can't start", async (t) => {
		const mail = await startMail({
			plugins: ["LOGIN", "AUTHENTICATE PLAIN"].map((command) =>
				refuse(command, undefined, `no mail for ${LOGIN}, Ann`),
			),
		});
		t.after(mail.close);
		const settings = { ...envFor(mail.port, { IMAP_USER: LOGIN }), SMOKE_ACCOUNT: "default" };
		const { status, output } = await runSmoke(settings);
		assert.equal(status, 1);
		assert.match(output, /^smoke: the login failed/m);
		assert.doesNotMatch(output, /@|Ann|no mail/);
		const wrong = await runSmoke({ ...settings, IMAP_PORT: `9999999 ${LOGIN}` });
		assert.match(wrong.output, /^smoke: The account's settings aren't valid: IMAP_PORT\./m);
		assert.ok(!wrong.output.includes("@"));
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
		/** The account's settings that the test does without. */
		const LEFT_OUT = {
			MOVE_TARGETS: "Archive",
			IGNORE_SENDERS: "smoke.example",
			HIDE_AUTOMATED: true,
			SIGNATURE_FILE: join(folder, "signature.txt"),
			PDF_TEXT: true,
		};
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
						SEND_LIMIT: 500,
						ATTACHMENT_DIR: join(folder, "mine"),
						...LEFT_OUT,
					},
				},
			}),
		);
		const serverWide = Object.fromEntries(SERVER_WIDE_SETTINGS.map((name) => [name, "elsewhere"]));
		const env = { PATH: "x", ...serverWide, IMAP_ACCOUNTS_FILE: file, SMOKE_ACCOUNT: "home" };
		const settings: Record<string, string | undefined> = getServerEnv(env, folder, false);
		assert.equal(settings.IMAP_HOST, "home.example");
		assert.equal(settings.IMAP_PASSWORD_CREDENTIAL, "two");
		assert.equal(settings.PATH, "x");
		assert.equal(settings.ALLOW_SEND, "false");
		assert.equal(settings.ALLOW_PERMANENT_DELETE, "false");
		assert.equal(settings.SEND_LIMIT, "2");
		const own = { AUDIT_LOG_DIR: "audit", IMAP_STATE_DIR: "state", ATTACHMENT_DIR: "attachments" };
		for (const [name, path] of Object.entries(own)) assert.equal(settings[name], join(folder, path));
		for (const name of ["SMOKE_ACCOUNT", ...Object.keys(LEFT_OUT), ...SERVER_WIDE_SETTINGS])
			if (!(name in own)) assert.ok(!(name in settings), name);
		// Windows finds a variable in any case of its letters.
		const lower = getServerEnv({ ...env, imap_tools: "read", Imap_Log_File: "x" }, folder, false);
		assert.deepEqual(Object.keys(lower).sort(), Object.keys(settings).sort());
		assert.throws(() => getAccountSettings({ ...env, SMOKE_ACCOUNT: "default" }), /names no account/);
	});

	it("names an error's kind, code and settings, and none of its words", () => {
		for (const [error, shown] of [
			[new Error('The server refused to copy "Private" for a@b.example'), "the mail server refused it"],
			[Object.assign(new Error("x"), { code: "ECONNREFUSED" }), "an error, ECONNREFUSED"],
			[new Error("target_folder isn't allowed: MOVE_TARGETS"), "an error, MOVE_TARGETS"],
			[
				new Error('IMAP_2_NAME "IMAP_3_HOST" is not set, nor IMAP_2_SMTP_HOST'),
				"an error, IMAP_2_NAME, IMAP_2_SMTP_HOST",
			],
			[new Error("The mail server asks to wait a while"), "the mail server asks to wait"],
			[new Error(""), "an error"],
			["Private", "an error"],
		] as const)
			assert.equal(describeError(error), shown);
	});
});
