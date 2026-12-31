// B107: save_email writes one whole email into received/ as an .eml file, byte for byte, and changes nothing in the mailbox.
import { after, before, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { ImapFlow } from "imapflow";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { emailFileName } from "../src/lib/emailFile.ts";
import type { MockImapServer } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor, listedTool } from "./support/mcp.ts";
import { attachmentRoot, hoodiecrow, mime, recordCommands } from "./support/mocks.ts";

/** The day the test's emails arrived. */
const ARRIVED = "14-Sep-2026 21:22:28 -0300";

/** A whole email, with bytes that no charset conversion would leave alone. */
const mailOf = (subject: string | null, more = ""): string =>
	`From: ann@example.com\r\n${subject === null ? "" : `Subject: ${subject}\r\n`}Message-ID: <1@example.com>\r\n` +
	mime("mixed", [
		"Content-Type: text/plain; charset=iso-8859-1\r\nContent-Transfer-Encoding: 8bit\r\n\r\nZo\xeb \x80\xff",
		`Content-Type: application/pdf\r\nContent-Disposition: attachment; filename="a.pdf"\r\n\r\nJVBERi0=${more}`,
	]);

/** The emails, UID 1 on. */
const RAWS = [
	mailOf("Invoice 42/2026: ../../evil"),
	mailOf(null),
	mailOf("big", "x".repeat(5000)),
	mailOf("=?utf-8?B?WsO8cmljaCDigK4uZXhl?="),
];

describe("an email's file name (B107)", () => {
	it("is the day it arrived and its subject, made safe", () => {
		const day = new Date("2026-09-15T00:22:28Z");
		for (const [subject, name] of [
			["Invoice 42", "2026-09-15 Invoice 42.eml"],
			["a/b\\c: d?", "2026-09-15 a-b-c d.eml"],
			["../../etc/passwd", "2026-09-15 ..-..-etc-passwd.eml"],
			["a\uff0fb\uff3cc", "2026-09-15 a-b-c.eml"], // full-width slashes
			["run.exe", "2026-09-15 run.exe.eml"],
			["line\r\nbreak\0", "2026-09-15 linebreak.eml"],
			["", "2026-09-15 no subject.eml"],
			["  ", "2026-09-15 no subject.eml"],
			[undefined, "2026-09-15 no subject.eml"],
		] as const)
			assert.equal(emailFileName(day, subject), name, JSON.stringify(subject));
		assert.equal(emailFileName(undefined, "CON"), "_CON.eml", "a device's name, without a date before it");
		assert.equal(emailFileName(new Date(NaN), "x"), "x.eml");
		for (const subject of [".", "..", ":", "\u202e", "\0"])
			assert.equal(emailFileName(undefined, subject), "no subject.eml", JSON.stringify(subject));
	});

	it("keeps its ending however long the subject is", () => {
		for (const subject of ["x".repeat(100_000), "日本".repeat(500), "😀".repeat(500)]) {
			const name = emailFileName(new Date(0), subject);
			assert.match(name, /^1970-01-01 .+\.eml$/u);
			assert.ok(Buffer.byteLength(name) <= 200 && !name.includes("\ufffd") && encodeURIComponent(name), name);
		}
	});
});

describe("save_email (B107)", () => {
	const commands: string[] = [];
	const roots: string[] = [];
	const clients: Client[] = [];
	let imap: MockImapServer;
	let port: number;

	before(async () => {
		imap = hoodiecrow({
			storage: { INBOX: { messages: RAWS.map((raw) => ({ raw, internaldate: ARRIVED })) } },
			plugins: [recordCommands(["UID FETCH", "SELECT", "EXAMINE", "UID STORE"], commands)],
		});
		await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
		({ port } = imap.address());
	});
	after(async () => {
		for (const client of clients) await client.close();
		for (const root of roots) rmSync(root, { recursive: true, force: true });
		await new Promise<void>((resolve) => imap.close(resolve));
	});

	/** A server with a new attachment folder: the client, and received/. */
	const start = async (env: Record<string, string> = {}): Promise<{ mcp: Client; received: string }> => {
		const { base, dir } = attachmentRoot();
		roots.push(base);
		const mcp = await connectMcp(envFor(port, { ATTACHMENT_DIR: dir, ...env }));
		clients.push(mcp);
		return { mcp, received: join(dir, "received") };
	};

	it("saves the server's own bytes, says only name and size, and leaves the email unread", async () => {
		const { mcp, received } = await start();
		commands.length = 0;
		const res = await call(mcp, "save_email", { uid: 1 });
		const name = "2026-09-15 Invoice 42-2026 ..-..-evil.eml";
		const raw = Buffer.from(RAWS[0] as string, "latin1");
		assert.deepEqual(res, { uid: 1, folder: "INBOX", saved_as: `received/${name}`, size: raw.length });
		const saved = readFileSync(join(received, name));
		assert.equal(saved.length, raw.length);
		assert.ok(saved.equals(raw), "byte for byte");
		assert.ok(commands.length && commands.every((c) => /EXAMINE|FETCH/i.test(c)), commands.join(" | "));
		assert.ok(!commands.some((c) => /BODY\[/i.test(c)), "only BODY.PEEK");
		if (process.platform === "win32")
			assert.match(readFileSync(`${join(received, name)}:Zone.Identifier`, "latin1"), /ZoneId=3/);
	});

	it("never overwrites, and names an email without a subject, or with a hidden character in it", async () => {
		const { mcp, received } = await start();
		const names: string[] = [];
		for (const uid of [2, 2, 4]) names.push((await call(mcp, "save_email", { uid })).saved_as);
		assert.deepEqual(names, [
			"received/2026-09-15 no subject.eml",
			"received/2026-09-15 no subject (2).eml",
			"received/2026-09-15 Zürich .exe.eml",
		]);
		assert.equal(readdirSync(received).length, 3);
	});

	it("refuses one over MAX_ATTACHMENT_BYTES without fetching it, and one that received/ has no room for", async () => {
		const small = await start({ MAX_ATTACHMENT_BYTES: "3000" });
		commands.length = 0;
		const size = (RAWS[2] as string).length;
		assert.equal(
			(await call(small.mcp, "save_email", { uid: 3 })).error,
			`Error: UID 3 in "INBOX" wasn't saved: it is ${size} bytes; the most is 3000 bytes (MAX_ATTACHMENT_BYTES)`,
		);
		assert.ok(!commands.some((c) => /BODY/i.test(c)), commands.join(" | "));
		assert.deepEqual(readdirSync(small.received), []);
		const first = (RAWS[0] as string).length;
		const full = await start({ MAX_RECEIVED_BYTES: String(first + 10) });
		assert.ok((await call(full.mcp, "save_email", { uid: 1 })).saved_as);
		assert.match(
			(await call(full.mcp, "save_email", { uid: 2 })).error,
			/^Error: UID 2 in "INBOX" wasn't saved: received\/ holds \d+ bytes and this is .*\(MAX_RECEIVED_BYTES\)/,
		);
		assert.equal(readdirSync(full.received).length, 1);
	});

	it("goes by the bytes that came when the server states no size, or a wrong one", async () => {
		const { mcp, received } = await start({ MAX_ATTACHMENT_BYTES: "3000" });
		const original = ImapFlow.prototype.fetchOne;
		for (const size of [undefined, 10]) {
			const patch = mock.method(ImapFlow.prototype, "fetchOne", async function (
				this: ImapFlow,
				...args: Parameters<typeof original>
			) {
				const row = await original.apply(this, args);
				return row && (size === undefined ? (({ size: _size, ...rest }) => rest)(row) : { ...row, size });
			} as typeof original);
			commands.length = 0;
			try {
				assert.equal(
					(await call(mcp, "save_email", { uid: 3 })).error,
					`Error: UID 3 in "INBOX" wasn't saved: it is over 3000 bytes; the most is 3000 bytes (MAX_ATTACHMENT_BYTES)`,
				);
			} finally {
				patch.mock.restore();
			}
			const asked = commands.filter((c) => c.includes("BODY.PEEK[]"));
			assert.deepEqual([asked.length, asked.every((c) => c.includes("BODY.PEEK[]<0.3001>"))], [1, true], asked.join());
		}
		assert.deepEqual(readdirSync(received), []);
	});

	it("refuses what isn't one email, before it writes anything", async () => {
		const { mcp, received } = await start();
		assert.equal((await call(mcp, "save_email", { uid: 99 })).error, 'Error: No message with UID 99 in "INBOX"');
		assert.match((await call(mcp, "save_email", { uid: "1:*" })).error, /uid/);
		assert.match((await call(mcp, "save_email", {})).error, /uid/);
		assert.match((await call(mcp, "save_email", { uid: 1, folder: "a\r\nb" })).error, /folder/);
		assert.deepEqual(readdirSync(received), []);
	});

	it("stops when received/ became a link or is gone, and writes nothing where it leads", async () => {
		const { mcp, received } = await start();
		// The first use makes the folder.
		assert.ok((await call(mcp, "save_email", { uid: 2 })).saved_as);
		const elsewhere = `${received}-elsewhere`;
		mkdirSync(elsewhere);
		rmSync(received, { recursive: true });
		const gone = /received\/ is no longer the folder the server started with \(received does not exist\)/;
		assert.match((await call(mcp, "save_email", { uid: 1 })).error, gone);
		symlinkSync(elsewhere, received, "junction");
		const linked =
			/received\/ is no longer the folder the server started with \(received is a symbolic link or junction/;
		assert.match((await call(mcp, "save_email", { uid: 1 })).error, linked);
		assert.deepEqual(readdirSync(elsewhere), []);
	});

	it("isn't there without ATTACHMENT_DIR, and a call says why", async () => {
		const mcp = await connectMcp(envFor(port));
		clients.push(mcp);
		const { tools } = await mcp.listTools();
		assert.ok(!tools.some((t) => t.name === "save_email"));
		assert.match((await call(mcp, "save_email", { uid: 1 })).error, /^Error: Attachments are disabled/);
	});

	it("is listed as a tool that writes but destroys nothing, with its limits", async () => {
		const { mcp } = await start({ MAX_ATTACHMENT_BYTES: "3000", MAX_RECEIVED_BYTES: "5000" });
		const { description, annotations } = await listedTool(mcp, "save_email");
		assert.match(description, /over 3000 bytes.*over 5000 bytes \(MAX_RECEIVED_BYTES\) or 10000 files/);
		assert.deepEqual(
			[annotations?.readOnlyHint, annotations?.destructiveHint, annotations?.idempotentHint],
			[false, false, false],
		);
	});
});
