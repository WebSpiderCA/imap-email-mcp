// Rules of the threat model and of the documents that no other test holds (3.0's audit): each was seen to be missing from
// the tests by switching it off. The servers that break a rule on purpose are ImapFlow with one method replaced.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ImapFlow } from "imapflow";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { after, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { loadConfig, validateConfig } from "../src/lib/config.ts";
import type { MockImapServer } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor, sendEnv } from "./support/mcp.ts";
import {
	appendRaw,
	attachmentRoot,
	type CapturingSmtp,
	inspect,
	LAYOUTS,
	mime,
	recordCommands,
	startImap,
	startSmtp,
} from "./support/mocks.ts";

/** A method of ImapFlow's as a test replaces it. */
type Method = (this: ImapFlow, ...args: unknown[]) => unknown;

/** What a FETCH gives, as far as a test changes it. */
type Row = { size?: number; source?: Buffer; bodyStructure?: unknown } | false;

const { drafts } = LAYOUTS.gmail;
const MESSAGE = { subject: "s", body: "b" };

describe("rules that hold whatever the call or the server says", () => {
	const commands: string[] = [];
	let imap: MockImapServer;
	let port: number;
	let smtp: CapturingSmtp;
	let root: { base: string; dir: string };
	let mcp: Client;
	let uid: number;

	before(async () => {
		imap = await startImap("gmail", [recordCommands(["SELECT", "EXAMINE", "UID STORE", "STORE"], commands)]);
		({ port } = imap.address() as AddressInfo);
		smtp = await startSmtp();
		root = attachmentRoot();
		mcp = await connectMcp(envFor(port, { ...sendEnv(smtp), ATTACHMENT_DIR: root.dir }));
		const file =
			'Content-Type: application/pdf; name="a.pdf"\r\nContent-Disposition: attachment; filename="a.pdf"\r\n' +
			"Content-Transfer-Encoding: base64\r\n\r\nJVBERg==";
		await appendRaw(
			port,
			"INBOX",
			"From: Sam <sam@example.com>\r\nTo: me@example.com\r\nSubject: with a file\r\nMessage-ID: <file@example.com>\r\n" +
				mime("mixed", ["Content-Type: text/plain\r\n\r\nhello", file]),
			[],
		);
		uid = (await inspect(port, "INBOX")).at(-1)?.uid as number;
	});
	beforeEach(() => {
		commands.length = 0;
		smtp.received.length = 0;
	});
	after(async () => {
		await mcp.close();
		await new Promise<void>((done) => imap.close(done));
		await new Promise<void>((done) => smtp.server.close(done));
		rmSync(root.base, { recursive: true, force: true });
	});

	/** `fn()` with a method of ImapFlow's replaced; restored whatever happens. */
	async function patched<T>(
		name: "fetchOne" | "download",
		make: (original: Method) => Method,
		fn: () => Promise<T>,
	): Promise<T> {
		const patch = mock.method(ImapFlow.prototype, name, make(ImapFlow.prototype[name] as unknown as Method));
		try {
			return await fn();
		} finally {
			patch.mock.restore();
		}
	}

	/** fetchOne, each row changed by `change`. */
	const fetching =
		(change: (row: Exclude<Row, false>) => Row) =>
		(original: Method): Method =>
			async function (...args) {
				const row = (await original.apply(this, args)) as Row;
				return row && change(row);
			};

	const draftUids = async (): Promise<number[]> => (await inspect(port, drafts)).map((m) => m.uid);

	it("a download, a reply, a forward and a conversation's texts open the folder read-only", async () => {
		for (const [tool, args] of [
			["download_attachment", { uid }],
			["save_email", { uid }],
			["create_draft", { reply_to_uid: uid, body: "b" }],
			["create_draft", { forward_uid: uid, to: "a@example.com", body: "b" }],
			["get_thread", { uid, include_text: true }],
			["get_email", { uid }],
			["list_emails", {}],
			["search_emails", { subject: "file" }],
			["sender_stats", {}],
		] as const) {
			commands.length = 0;
			const res = await call(mcp, tool, args);
			assert.ok(!res.error, res.error);
			assert.ok(
				commands.some((c) => /EXAMINE "?INBOX/i.test(c)),
				`${tool}: ${commands.join(" | ")}`,
			);
			assert.deepEqual(
				commands.filter((c) => !/ EXAMINE /i.test(c)),
				[],
				tool,
			);
		}
	});

	it("a folder name with a line break or NUL never reaches the mail library", async () => {
		for (const folder of ["INBOX\r\nA1 DELETE INBOX", "INBOX\n", "\0INBOX"]) {
			for (const [tool, args, field] of [
				["list_emails", { folder }, "folder"],
				["get_email", { uid: 1, folder }, "folder"],
				["move_email", { uid: 1, target_folder: folder }, "target_folder"],
				["create_draft", { ...MESSAGE, reply_to_uid: 1, reply_to_folder: folder }, "reply_to_folder"],
			] as const) {
				const error = `Error: ${field} must be a folder name without line breaks`;
				assert.equal((await call(mcp, tool, args)).error, error, `${tool} ${JSON.stringify(folder)}`);
			}
		}
		assert.deepEqual(commands, []);
	});

	it("to and subject are required, whatever else is given", async () => {
		const kept = await draftUids();
		const noTo = "Error: to is required (or give reply_to_uid to reply to the sender)";
		for (const tool of ["send_email", "create_draft"] as const) {
			for (const to of [undefined, null, "", " \n "]) {
				assert.equal(
					(await call(mcp, tool, { ...MESSAGE, to, cc: "a@example.com", bcc: "b@example.com" })).error,
					noTo,
				);
			}
			for (const subject of [undefined, null]) {
				const { error } = await call(mcp, tool, { to: "a@example.com", body: "b", subject });
				assert.equal(error, "Error: subject is required");
			}
		}
		assert.equal(smtp.received.length, 0);
		assert.deepEqual(await draftUids(), kept);
	});

	it("a draft that is larger than the server said isn't sent cut off", async () => {
		const most = 25 * 1024 * 1024;
		const draft = await call(mcp, "create_draft", { ...MESSAGE, to: "a@example.com" });
		const larger = fetching((row) => ({
			...row,
			...(row.size === undefined ? {} : { size: 100 }),
			...(row.source ? { source: Buffer.concat([row.source, Buffer.alloc(most + 1 - row.source.length, "x")]) } : {}),
		}));
		const { error } = await patched("fetchOne", larger, () => call(mcp, "send_draft", { uid: draft.uid }));
		assert.equal(
			error,
			`Error: Draft UID ${draft.uid} is ${most + 1} bytes; send_draft sends at most ${most} bytes (25 MiB)`,
		);
		assert.equal(smtp.received.length, 0);
	});

	it("\\Answered isn't set when the original is gone by the time the reply is sent", async (t) => {
		const gone = await startImap("gmail");
		t.after(() => gone.close());
		const out = await startSmtp({
			onMessage: () => {
				const inbox = gone.getMailbox("INBOX");
				inbox.messages = inbox.messages.filter((m) => m.uid !== 5);
			},
		});
		t.after(() => out.server.close());
		const client = await connectMcp(envFor((gone.address() as AddressInfo).port, sendEnv(out)));
		t.after(() => client.close());
		const res = await call(client, "send_email", { reply_to_uid: 5, body: "b" });
		assert.equal(res.sent, true, res.error);
		assert.equal(res.answered, 'failed: UID 5 is no longer in "INBOX"');
	});

	it("SMTP_SAVE_SENT with a value it doesn't take stops the server", () => {
		const env = envFor(port, sendEnv(smtp));
		for (const value of ["yes", "0", "autos"]) {
			assert.deepEqual(validateConfig(loadConfig({ ...env, SMTP_SAVE_SENT: value })), [
				`SMTP_SAVE_SENT must be auto, true or false (got "${value}")`,
			]);
		}
		for (const value of ["AUTO", " true ", "False", ""]) {
			assert.deepEqual(validateConfig(loadConfig({ ...env, SMTP_SAVE_SENT: value })), [], value);
		}
	});

	it("a forward whose attachment can't be read whole and rightly is refused, not made without it", async () => {
		const kept = await draftUids();
		const forward = { forward_uid: uid, to: "a@example.com", body: "b" };
		const nothing = "Nothing was saved or sent.";
		const without = `give include_attachments: false to forward it without its attachments. ${nothing}`;
		/** A download that gives so many bytes, a new stream each time, or nothing. */
		const giving =
			(size: number | undefined, encoding = "base64") =>
			(): Method =>
			async () => ({
				content: size === undefined ? undefined : Readable.from([Buffer.alloc(size)]),
				meta: { encoding },
			});
		// The structure says 8 bytes, so only the bytes that come show that it is too large.
		const large = 25 * 1024 * 1024 + 1;
		for (const [make, error] of [
			[giving(undefined), `Attachment 0 of UID ${uid} came back empty from the server; ${without}`],
			[
				giving(4, "7bit"),
				new RegExp(`^Error: Attachment 0 of UID ${uid} can't be forwarded: the server's header for it gives none as `),
			],
			[giving(large), /^Error: The original's attachments come to over 26214400 bytes \(25 MiB\)/],
		] as const) {
			for (const tool of ["create_draft", "send_email"] as const) {
				const res = await patched("download", make, () => call(mcp, tool, forward));
				if (typeof error === "string") assert.equal(res.error, `Error: ${error}`);
				else assert.match(res.error, error);
				assert.ok(res.error.endsWith(nothing), res.error);
			}
		}
		assert.equal(smtp.received.length, 0);
		assert.deepEqual(await draftUids(), kept);
	});

	it("a forward and a download need the message's structure, and a part number that is one", async () => {
		const kept = await draftUids();
		const forward = { forward_uid: uid, to: "a@example.com", body: "b" };
		const none = fetching(({ bodyStructure: _, ...row }) => row);
		assert.equal(
			(await patched("fetchOne", none, () => call(mcp, "download_attachment", { uid }))).error,
			`Error: The server gave no structure for UID ${uid}, so its attachments can't be told apart; nothing was saved`,
		);
		const odd = fetching((row) => {
			const structure = row.bodyStructure as { childNodes: { part: string }[] } | undefined;
			if (structure) (structure.childNodes[1] as { part: string }).part = "2]<0.5> BODY[1";
			return row;
		});
		const { error } = await patched("fetchOne", odd, () => call(mcp, "create_draft", forward));
		assert.match(
			error,
			/^Error: Attachment 0 of UID \d+ has a part number \(2\]<0\.5> BODY\[1\) that can't be fetched; /,
		);
		assert.deepEqual(await draftUids(), kept);
		assert.equal(smtp.received.length, 0);
	});
});
