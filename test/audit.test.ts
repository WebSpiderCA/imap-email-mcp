// B88: AUDIT_LOG_DIR, one line of JSON for each call that changes or sends mail.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withAuditNotes } from "../src/lib/auditNotes.ts";
import { auditFields, auditFileName, AUDITED_TOOLS, MAX_REASON_CHARS, writeAudit } from "../src/lib/auditLog.ts";
import { loadConfig, TOOL_GROUPS, validateConfig } from "../src/lib/config.ts";
import { ImapError, InputError, SendOutcomeUnknownError } from "../src/lib/errors.ts";
import { toolDefinitions } from "../src/lib/server.ts";
import type { MockImapServer } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor, listedTool, sendEnv } from "./support/mcp.ts";
import { appendRaw, type CapturingSmtp, inspect, refuse, startImap, startSmtp } from "./support/mocks.ts";

const BASE = { IMAP_HOST: "h", IMAP_USER: "me@example.com", IMAP_PASSWORD: "p" };

const root = mkdtempSync(join(tmpdir(), "imap-audit-"));
after(() => rmSync(root, { recursive: true, force: true }));

/** A new folder for an audit log. */
const newDir = (name: string): string => {
	const dir = join(root, name);
	mkdirSync(dir, { mode: 0o700 });
	return dir;
};

/** The lines in an audit log's folder, parsed, without their times. */
const linesIn = (dir: string): Record<string, unknown>[] =>
	readdirSync(dir)
		.sort()
		.flatMap((name) => readFileSync(join(dir, name), "utf8").trimEnd().split("\n"))
		.map((line) => {
			const { time, ...fields } = JSON.parse(line) as Record<string, unknown>;
			assert.match(String(time), /^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
			return fields;
		});

describe("the audit log (B88)", () => {
	const dir = newDir("calls");
	let imap: MockImapServer;
	let smtp: CapturingSmtp;
	let port: number;
	let mcp: Client;
	before(async () => {
		imap = await startImap("gmail");
		port = (imap.address() as AddressInfo).port;
		smtp = await startSmtp();
		for (let i = 0; i < 6; i++) {
			await appendRaw(
				port,
				"Archive",
				`From: secret-sender@x.com\r\nSubject: secret subject ${i}\r\n\r\nsecret text\r\n`,
				[],
			);
		}
		const settings = {
			...sendEnv(smtp),
			EMAIL_FROM: "me@example.com",
			AUDIT_LOG_DIR: dir,
			MOVE_TARGETS: "INBOX,Archive",
		};
		mcp = await connectMcp(envFor(port, settings));
	});
	after(async () => {
		await mcp?.close();
		imap?.close();
		await new Promise<void>((resolve) => smtp.server.close(() => resolve()));
	});

	/** Runs a call and gives the line that it wrote; fails unless it is one. */
	const lineOf = async (tool: Parameters<typeof call>[1], args: Record<string, unknown>) => {
		const before = linesIn(dir).length;
		const result = await call(mcp, tool, args);
		const lines = linesIn(dir);
		assert.equal(lines.length, before + 1, `${tool}: ${result.error}`);
		return { line: lines.at(-1) as Record<string, unknown>, result };
	};

	before(() =>
		writeFileSync(join(dir, "audit-2000-01.jsonl"), '{"time":"2000-01-01T00:00:00.000Z"}\n', { mode: 0o600 }),
	);

	it("has a line for a sent email: how many get it, and never who", async () => {
		const mail = {
			to: "secret-one@x.com, Two <two@x.com>",
			bcc: "three@x.com",
			subject: "secret subject",
			body: "secret text",
		};
		const { line, result } = await lineOf("send_email", mail);
		const { message_id } = result as { message_id?: string };
		assert.deepEqual(line, { account: "default", tool: "send_email", outcome: "ok", message_id, recipients: 3 });
		const refused = await lineOf("send_email", { ...mail, to: "secret nobody" });
		assert.deepEqual(refused.line, { account: "default", tool: "send_email", outcome: "refused", error: "InputError" });
	});

	it("has a line for a draft that is made, changed and sent", async () => {
		const made = await lineOf("create_draft", {
			to: "a@x.com",
			cc: '"b, c@x.com" <b@x.com>',
			subject: "secret",
			body: "x",
		});
		const { uid } = made.result as unknown as { uid: number };
		assert.deepEqual(made.line, {
			account: "default",
			tool: "create_draft",
			outcome: "ok",
			folder: "[Gmail]/Drafts",
			new_uid: uid,
			recipients: 2,
		});
		const changed = await lineOf("update_draft", { uid, body: "y" });
		const { new_uid } = changed.result as unknown as { new_uid: number };
		assert.deepEqual(changed.line, { ...made.line, tool: "update_draft", uid, new_uid });
		const sent = await lineOf("send_draft", { uid: new_uid });
		assert.equal(sent.line.outcome, "ok");
		assert.deepEqual([sent.line.folder, sent.line.uid, sent.line.recipients], ["[Gmail]/Drafts", new_uid, 2]);
	});

	it("an empty group in a draft is no recipient", async () => {
		const to = ["a@x.com", ...Array.from({ length: 60 }, (_, i) => `Group number ${i}:;`)].join(", ");
		assert.equal((await lineOf("create_draft", { to, subject: "s", body: "b" })).line.recipients, 1);
		const { line, result } = await lineOf("create_draft", { to: "Nobody:;", subject: "s", body: "b" });
		assert.deepEqual([(result as { created?: boolean }).created, line.recipients], [true, undefined], result.error);
	});

	it("names the folder of a draft also when it wasn't sent, changed or made", async () => {
		for (const tool of ["send_draft", "update_draft"] as const) {
			const { line } = await lineOf(tool, { uid: 999, ...(tool === "update_draft" ? { body: "x" } : {}) });
			assert.deepEqual([line.outcome, line.folder, line.uid], ["refused", "[Gmail]/Drafts", 999], tool);
		}
	});

	it("names the folder that was made, with its blanks", async () => {
		for (const [path, made] of [
			["archive/Receipts", "Archive/Receipts"],
			["Tax  Receipts", "Tax  Receipts"],
		] as const)
			assert.equal((await lineOf("create_folder", { path })).line.folder, made);
	});

	it("has a line for a move, a mark, a copy and a deletion, with the folders, the UIDs and the reason", async () => {
		const [first, second, third] = (await inspect(port, "Archive")).slice(-3).map((m) => m.uid) as [
			number,
			number,
			number,
		];
		const moved = await lineOf("move_email", {
			uid: first,
			source_folder: "Archive",
			target_folder: "INBOX",
			reason: `  an invoice\r\n{"outcome":"ok"} ${"x".repeat(300)}`,
		});
		const { reason, new_uid, ...rest } = moved.line;
		assert.deepEqual(rest, {
			account: "default",
			tool: "move_email",
			outcome: "ok",
			folder: "Archive",
			uid: first,
			to_folder: "INBOX",
		});
		assert.equal(new_uid, (moved.result as { new_uid?: number }).new_uid ?? undefined);
		assert.equal(String(reason).length, MAX_REASON_CHARS);
		assert.ok(String(reason).startsWith('an invoice {"outcome":"ok"} x'));

		const marked = await lineOf("mark_email", { uids: [second, 9999], folder: "Archive", seen: true, flagged: false });
		assert.deepEqual(marked.line, {
			account: "default",
			tool: "mark_email",
			outcome: "partial",
			folder: "Archive",
			uids: [second, 9999],
			not_done: [9999],
			seen: true,
			flagged: false,
		});
		const copied = await lineOf("copy_email", { uids: [second, third], folder: "Archive", target_folder: "INBOX" });
		assert.deepEqual([copied.line.outcome, copied.line.folder, copied.line.to_folder], ["ok", "Archive", "INBOX"]);
		const none = await lineOf("move_email", { uids: [9998, 9999], target_folder: "Archive" });
		assert.deepEqual([none.line.outcome, none.line.folder, none.line.uids], ["refused", "INBOX", [9998, 9999]]);
		const deleted = await lineOf("delete_email", { uid: third, folder: "Archive", reason: "spam" });
		assert.deepEqual(
			[deleted.line.outcome, deleted.line.to_folder, deleted.line.reason, deleted.line.permanent],
			["ok", "[Gmail]/Trash", "spam", undefined],
		);
	});

	it("names the setting that a refusal is about, and has a line for a new folder", async () => {
		const refused = await lineOf("move_email", { uid: 1, target_folder: "Elsewhere" });
		assert.deepEqual(
			[refused.line.outcome, refused.line.setting, refused.line.to_folder],
			["refused", "MOVE_TARGETS", "Elsewhere"],
		);
		const made = await lineOf("create_folder", { path: "Made" });
		assert.deepEqual(made.line, { account: "default", tool: "create_folder", outcome: "ok", folder: "Made" });
	});

	it("has nothing of an email, no address, and no line for a tool that only reads", async () => {
		const before = linesIn(dir).length;
		await call(mcp, "list_emails", { folder: "Archive" });
		await call(mcp, "get_email", { folder: "Archive", uid: 1 });
		assert.equal(linesIn(dir).length, before);
		const text = readdirSync(dir)
			.map((name) => readFileSync(join(dir, name), "utf8"))
			.join("");
		assert.doesNotMatch(text, /secret|testpass|[\w.]+@x\.com|me@example/);
	});

	it(
		"is a file for each month that only its owner can read, and older ones are left as they are",
		{ skip: false },
		() => {
			assert.equal(readFileSync(join(dir, "audit-2000-01.jsonl"), "utf8"), '{"time":"2000-01-01T00:00:00.000Z"}\n');
			assert.deepEqual(readdirSync(dir), ["audit-2000-01.jsonl", auditFileName(new Date())]);
			if (process.platform !== "win32")
				assert.equal(statSync(join(dir, auditFileName(new Date()))).mode & 0o777, 0o600);
		},
	);

	it("a line that can't be written is said in the result, and what was done stands", async () => {
		const broken = newDir("broken");
		const client = await connectMcp(envFor(port, { AUDIT_LOG_DIR: broken }));
		try {
			mkdirSync(join(broken, auditFileName(new Date())));
			const res = await call(client, "create_draft", { to: "a@x.com", subject: "s", body: "b" });
			assert.equal(res.created, true);
			assert.match(String((res as { audit_error?: string }).audit_error), /^AUDIT_LOG_DIR/);
			const { error } = await call(client, "delete_email", { uid: 99999 });
			assert.match(error ?? "", /^Error: .*\(audit_error: AUDIT_LOG_DIR/);
		} finally {
			await client.close();
		}
	});

	it("reason is there only with AUDIT_LOG_DIR", async () => {
		const plain = await connectMcp(envFor(port));
		try {
			for (const name of ["move_email", "mark_email", "delete_email"] as const) {
				assert.ok((await listedTool(mcp, name)).inputSchema.properties?.reason, name);
				assert.equal((await listedTool(plain, name)).inputSchema.properties?.reason, undefined);
			}
		} finally {
			await plain.close();
		}
	});
});

describe("the audit log, when the server refuses a part (B88)", () => {
	it("says partial for an email that was changed in part, and for a copy for Sent that wasn't saved", async () => {
		const dir = newDir("parts");
		const plugins = [refuse("UID STORE", (data) => data.includes("+FLAGS")), refuse("APPEND")];
		const imap = await startImap("gmail", plugins);
		const smtp = await startSmtp();
		const env = { ...sendEnv(smtp), EMAIL_FROM: "me@example.com", AUDIT_LOG_DIR: dir, SMTP_SAVE_SENT: "true" };
		const mcp = await connectMcp(envFor((imap.address() as AddressInfo).port, env));
		try {
			const uid = 1;
			for (const [args, outcome] of [
				[{ seen: true, flagged: false }, "partial"],
				[{ seen: true }, "failed"],
			] as const) {
				const marked = await call(mcp, "mark_email", { uids: [uid], ...args });
				assert.deepEqual(marked.not_updated, [uid], marked.error);
				assert.equal(linesIn(dir).at(-1)?.outcome, outcome);
			}
			const sent = await call(mcp, "send_email", { to: "a@x.com", subject: "s", body: "b" });
			assert.match(String(sent.sent_copy), /^failed: /, sent.error);
			assert.equal(linesIn(dir).at(-1)?.outcome, "partial");
		} finally {
			await mcp.close();
			imap.close();
			await new Promise<void>((resolve) => smtp.server.close(() => resolve()));
		}
	});
});

describe("auditFields (B88)", () => {
	const time = new Date("2026-12-31T23:59:59.999Z");
	const base = { account: "work", tool: "send_email", args: {} };

	it("tells how a call ended", () => {
		for (const [call, expected] of [
			[{ result: { sent: true } }, "ok"],
			[{ result: { sent: true, partial: true } }, "partial"],
			[{ result: { sent: true, accepted: ["a@x.com"], rejected: ["b@x.com"] } }, "partial"],
			[{ result: { sent: true, accepted: ["a@x.com"], rejected: [] } }, "ok"],
			[{ result: { moved: false } }, "failed"],
			[{ result: { deleted: false, partial: true } }, "partial"],
			[{ result: { moved: [], failed: { 3: "nothing changed" } } }, "failed"],
			[{ result: { copied: [1], not_attempted: [2] } }, "partial"],
			[{ error: "Sending is disabled on this server" }, "refused"],
			[{ error: new InputError("x") }, "refused"],
			[{ error: new ImapError("x") }, "failed"],
			[{ error: new SendOutcomeUnknownError("x") }, "unknown"],
		] as const)
			assert.equal(auditFields({ ...base, ...call }, time).outcome, expected, JSON.stringify(call));
	});

	it("calls a send partial when its original wasn't marked, and a mark failed when the server refused all of it", async () => {
		const dir = newDir("unmarked");
		const plugins = [refuse("UID STORE", (data) => /Answered|Seen|-FLAGS.*Flagged/i.test(data))];
		const imap = await startImap("gmail", plugins);
		const port = (imap.address() as AddressInfo).port;
		const smtp = await startSmtp();
		const env = { ...sendEnv(smtp), EMAIL_FROM: "me@example.com", AUDIT_LOG_DIR: dir };
		const mcp = await connectMcp(envFor(port, env));
		/** The outcome in the last line. */
		const outcome = (): unknown => linesIn(dir).at(-1)?.outcome;
		try {
			const raw = "From: a@x.com\r\nMessage-ID: <first@x.com>\r\nSubject: s\r\n\r\nx";
			await appendRaw(port, "Archive", raw, ["\\Seen"]);
			await appendRaw(port, "INBOX", raw, []);
			const uid = (await inspect(port, "INBOX")).at(-1)?.uid;
			const reply = await call(mcp, "send_email", { reply_to_uid: uid, body: "b", reply_to_latest: false });
			assert.match(reply.answered, /^failed: /);
			assert.equal(outcome(), "partial");
			const draft = await call(mcp, "create_draft", { reply_to_uid: uid, body: "b", reply_to_latest: false });
			const drafts = await inspect(port, "[Gmail]/Drafts");
			assert.match((await call(mcp, "send_draft", { uid: drafts.at(-1)?.uid })).answered, /^failed: /, draft.error);
			assert.equal(outcome(), "partial");
			for (const [id, expected] of [
				["<gone@x.com>", "partial"],
				["no ID", "partial"],
				[undefined, "ok"],
			] as const) {
				const header = id ? `In-Reply-To: ${id}\r\n` : "";
				await appendRaw(port, "[Gmail]/Drafts", `From: me@example.com\r\nTo: a@x.com\r\n${header}Subject: s\r\n\r\nx`);
				const uid = (await inspect(port, "[Gmail]/Drafts")).at(-1)?.uid;
				assert.match((await call(mcp, "send_draft", { uid })).answered ?? "", id ? /^not / : /^$/);
				assert.equal(outcome(), expected, id);
			}
			// It is read and has no star already: what is refused all the same isn't done.
			for (const [change, expected] of [
				[{ seen: true, flagged: false }, "failed"],
				[{ seen: true, flagged: true }, "failed"],
				[{ seen: false, flagged: false }, "failed"],
			] as const) {
				await call(mcp, "mark_email", { uid: 1, folder: "Archive", ...change });
				assert.equal(outcome(), expected, JSON.stringify(change));
			}
			await call(mcp, "mark_email", { uid: 1, folder: "Archive", flagged: true, add_keywords: ["Seen1"] });
			assert.equal(outcome(), "partial");
		} finally {
			await mcp.close();
			imap.close();
			await new Promise<void>((resolve) => smtp.server.close(() => resolve()));
		}
	});

	it("tells a mark that was refused whole from one that was made in part", () => {
		for (const [args, isPartial, expected] of [
			[{ seen: true }, false, "failed"],
			[{ seen: true, flagged: false }, false, "failed"],
			[{ seen: true, flagged: false }, true, "partial"],
		] as const) {
			const call = {
				...base,
				tool: "mark_email",
				args,
				// The flags as they are say nothing of what was done: the tool notes it.
				result: withAuditNotes({ uid: 1, folder: "INBOX", not_updated: [1], flags: ["\\Seen"] }, { isPartial }),
			};
			assert.equal(auditFields(call, time).outcome, expected, JSON.stringify([args, isPartial]));
		}
	});

	it("has the UIDs as the tools read them: digits as text, each once, and as many as a call takes", () => {
		/** The fields of a line that are about UIDs. */
		const uidsOf = (args: Record<string, unknown>, result?: Record<string, unknown>): unknown[] => {
			const fields = auditFields({ ...base, tool: "move_email", args, result }, time);
			return [fields.uid, fields.uids, fields.not_done];
		};
		assert.deepEqual(uidsOf({ uid: " 42 " }), [42, undefined, undefined]);
		assert.deepEqual(uidsOf({ uids: ["42", 43, 43] }), [undefined, [42, 43], undefined]);
		const all = Array.from({ length: 200 }, (_, i) => i + 1);
		assert.deepEqual(uidsOf({ uids: all }, { moved: [], not_attempted: all }), [undefined, all, all]);
		assert.equal((uidsOf({ uids: [...all, 201] })[1] as number[]).length, 200);
	});

	it("has INBOX where the tool takes it, and only the arguments that the tool has", () => {
		for (const folder of ["", null, undefined])
			assert.equal(auditFields({ ...base, tool: "copy_email", args: { uid: 1, folder } }, time).folder, "INBOX");
		const args = { uid: 1, folder: "A", target_folder: "Archive", reason: "x", permanent: true, seen: true };
		/** The names of the fields that a call of this tool has. */
		const has = (tool: string, result = {}): string[] =>
			Object.keys(JSON.parse(JSON.stringify(auditFields({ ...base, tool, args, result }, time))) as object).slice(4);
		assert.deepEqual(has("send_email"), []);
		assert.deepEqual(has("create_draft"), []);
		assert.deepEqual(has("send_draft"), ["uid"]);
		assert.deepEqual(has("copy_email"), ["folder", "uid", "to_folder"]);
		const deleted = auditFields({ ...base, tool: "delete_email", args, result: { moved_to: "Trash" } }, time);
		assert.deepEqual(
			[deleted.to_folder, deleted.reason, deleted.permanent, deleted.seen],
			["Trash", "x", true, undefined],
		);
	});

	it("names the first setting in an error, and none that is only in quotes", () => {
		for (const [words, setting] of [
			["from can't be given: this account has no SEND_AS, so every email is from EMAIL_FROM", "SEND_AS"],
			['target_folder "SEND_LIMIT" isn\'t allowed: MOVE_TARGETS allows only "ALLOW_SEND"', "MOVE_TARGETS"],
			['No folder "SEND_LIMIT"', undefined],
			["IMAP_PASSWORD_CREDENTIAL is wrong", "IMAP_PASSWORD_CREDENTIAL"],
		] as const)
			for (const error of [words, new InputError(words)])
				assert.equal(auditFields({ ...base, error }, time).setting, setting, words);
	});

	it("takes nothing of a refused call's arguments that isn't of its type, and cuts what is long", () => {
		const args = {
			uid: "1:*",
			uids: ["*", 4],
			source_folder: { a: 1 },
			folder: "not its argument",
			seen: "yes",
			reason: 5,
			add_keywords: "x",
			target_folder: "f".repeat(5000),
		};
		const { time: at, to_folder, ...fields } = auditFields({ ...base, tool: "move_email", args, error: "no" }, time);
		assert.equal(at, "2026-12-31T23:59:59.999Z");
		assert.equal(String(to_folder).length, 1000);
		assert.deepEqual(JSON.parse(JSON.stringify(fields)), {
			account: "work",
			tool: "move_email",
			outcome: "refused",
			uids: [4],
		});
	});

	it("has what a tool noted beside its result", () => {
		const result = withAuditNotes({ updated: [], not_updated: [3] }, { recipients: 14, folder: "A  B\n" });
		const args = { uids: [3] };
		const fields = auditFields({ ...base, tool: "mark_email", args, result }, time);
		assert.deepEqual([fields.recipients, fields.folder, fields.outcome], [14, "A  B ", "failed"]);
		withAuditNotes(result, { isPartial: true });
		assert.equal(auditFields({ ...base, tool: "mark_email", args, result }, time).outcome, "partial");
	});

	it("never has an error's words", () => {
		const error = new InputError('ALLOW_SEND: "Private subject" from ann@x.com');
		const text = JSON.stringify(auditFields({ ...base, error }, time));
		assert.match(text, /"error":"InputError","setting":"ALLOW_SEND"/);
		assert.doesNotMatch(text, /Private|ann@/);
	});
});

describe("AUDIT_LOG_DIR (B88)", () => {
	it("is checked at startup, and nothing is made then", () => {
		const good = newDir("good");
		const file = join(root, "file");
		writeFileSync(file, "x");
		/** The settings' problems with this folder. */
		const problems = (dir: string, env: Record<string, string> = {}): string =>
			validateConfig(loadConfig({ ...BASE, ...env, AUDIT_LOG_DIR: dir })).join(" | ");
		assert.equal(problems(good), "");
		assert.deepEqual(readdirSync(good), []);
		assert.match(problems("audit"), /^AUDIT_LOG_DIR "audit" must be an absolute path/);
		assert.match(problems(join(root, "missing")), /does not exist; make it first$/);
		assert.match(problems(file), /is not a folder$/);
		const attachments = newDir("attachments");
		const inside = join(attachments, "outbox");
		mkdirSync(inside);
		assert.match(problems(inside, { ATTACHMENT_DIR: attachments }), /AUDIT_LOG_DIR .* is inside ATTACHMENT_DIR/);
		if (process.platform === "win32") return;
		chmodSync(good, 0o777);
		assert.match(problems(good), /writable by group or others/);
	});

	it("is one folder for all accounts, and each line names its account", async () => {
		const dir = newDir("several");
		const imap = await startImap("gmail");
		const one = envFor((imap.address() as AddressInfo).port);
		const env: Record<string, string> = { AUDIT_LOG_DIR: dir, IMAP_1_NAME: "work", IMAP_2_NAME: "home" };
		for (const [name, value] of Object.entries(one))
			for (const n of [1, 2]) env[`IMAP_${n}_${name.replace(/^IMAP_/, "")}`] = String(value);
		const mcp = await connectMcp(env);
		try {
			for (const account of ["work", "home"]) await call(mcp, "create_folder", { account, path: `For ${account}` });
			assert.deepEqual(
				linesIn(dir).map((line) => [line.account, line.folder]),
				[
					["work", "For work"],
					["home", "For home"],
				],
			);
		} finally {
			await mcp.close();
			imap.close();
		}
	});

	it("starts a line of its own below one that was cut, by whichever process", () => {
		const dir = newDir("cut");
		const path = join(dir, auditFileName(new Date()));
		writeFileSync(path, '{"time":"2', { mode: 0o600 });
		for (const account of ["work", "home"])
			assert.equal(writeAudit(dir, { account, tool: "move_email", args: {} }), null);
		const lines = readFileSync(path, "utf8").split("\n");
		assert.deepEqual([lines.length, lines[0], lines[3]], [4, '{"time":"2', ""]);
		assert.deepEqual(
			lines.slice(1, 3).map((line) => (JSON.parse(line) as { account: string }).account),
			["work", "home"],
		);
	});

	it("covers every tool that isn't read-only, but those that only save files here", () => {
		const env = {
			...BASE,
			ALLOW_SEND: "true",
			EMAIL_FROM: "me@example.com",
			ATTACHMENT_DIR: join(root, "attachments"),
			IMAP_STATE_DIR: root,
		};
		const changing = toolDefinitions(loadConfig(env))
			.filter((tool) => !tool.annotations?.readOnlyHint)
			.map((tool) => tool.name)
			.filter((name) => !AUDITED_TOOLS.has(name));
		assert.deepEqual(changing, ["download_attachment", "save_email"]);
		// By the groups too, in case a tool that changes something says that it only reads.
		const { organise, drafts, send } = TOOL_GROUPS;
		const reading = ["list_drafts", "get_draft"];
		assert.deepEqual(
			[...AUDITED_TOOLS].sort(),
			[...organise, ...drafts, ...send].filter((name) => !reading.includes(name)).sort(),
		);
	});
});
