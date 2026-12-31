// Attachments: ATTACHMENT_DIR, download_attachment and received/, attaching files from outbox/, safe names.
// End-to-end: the MCP server runs in-process against a mock IMAP server (hoodiecrow-imap)
// and a capturing SMTP server (smtp-server). Two IMAP layouts are covered:
//   gmail - "/" separator, [Gmail]/... special-use folders, UIDPLUS and MOVE
//   plain - "." separator, INBOX.Drafts/Sent/Trash, no SPECIAL-USE, UIDPLUS or MOVE
import { type ParsedMail, simpleParser, type StructuredHeader } from "mailparser";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	appendFileSync,
	type BigIntStats,
	cpSync,
	existsSync,
	linkSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	truncateSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { basename, dirname, join } from "node:path";
import { loadConfig } from "../src/lib/config.ts";
import { FolderChanged, getErrorField } from "../src/lib/errors.ts";
import { createServer } from "../src/lib/server.ts";
import type { AccountConfig } from "../src/types/index.ts";
import type { CommandHandler, MockFolder, MockImapServer, MockPlugin, MockStorage } from "./support/hoodiecrow.ts";
import {
	call,
	connectConfig,
	connectMcp,
	envFor,
	escapeRegExp,
	INDEX_PATH,
	indexEnv,
	listedTool,
	type ListedTool,
	type Reply,
	sendEnv,
} from "./support/mcp.ts";
import {
	appendRaw,
	attachmentRoot,
	attachmentsOf,
	type CapturingSmtp,
	encodedWord,
	hoodiecrow,
	inspect,
	type InspectedMessage,
	type LayoutName,
	LAYOUTS,
	mime,
	recordCommands,
	startImap,
	startSmtp,
} from "./support/mocks.ts";

const require = createRequire(import.meta.url);

/** node:fs's own object, whose functions a test may replace (syncBuiltinESMExports then gives them to every module). */
const fs = require("node:fs") as typeof import("node:fs");

/** A temporary folder and the ATTACHMENT_DIR in it (attachmentRoot). */
type Root = { base: string; dir: string };

/** A config's test hook for each file attached from outbox/. */
type OutboxHook = NonNullable<AccountConfig["outboxHook"]>;

/** An item of a list that has it; reading a field of a missing one throws. */
const at = <T>(list: readonly T[], i: number): T => list[i] as T;

/** The first message with a subject; undefined when there is none. */
const withSubject = (messages: readonly InspectedMessage[], subject: string): InspectedMessage =>
	messages.find((m) => m.parsed.subject === subject) as InspectedMessage;

/** The source of the message a capturing server accepted last. */
const lastSentRaw = (smtp: CapturingSmtp): string => (smtp.received.at(-1) as CapturingSmtp["received"][number]).raw;

/** A message's text, of one that has some. */
const textOf = ({ text }: ParsedMail): string => text as string;

// B9: the attachment folder (ATTACHMENT_DIR) and download_attachment. Every folder is made under a temp directory and
// removed after; ATTACHMENT_DIR sits three levels down, so a "../../" that escaped would land inside the temp tree.
/** Every entry under `dir`, as "/"-separated relative paths, sorted; links and junctions are listed, never followed. */
function tree(dir: string, prefix = ""): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const rel = prefix + entry.name;
		out.push(rel);
		if (entry.isDirectory() && !entry.isSymbolicLink()) out.push(...tree(join(dir, entry.name), `${rel}/`));
	}
	return out.sort();
}

/** An attachment part: base64 content; name null leaves the filename out, '' gives an empty one. */
const filePart = (name: string | null, content: string, type = "application/octet-stream"): string =>
	`Content-Type: ${type}\r\nContent-Disposition: attachment` +
	(name === null ? "" : `; filename="${name === "" ? "" : encodedWord(name)}"`) +
	`\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(content).toString("base64").replace(/.{76}/g, "$&\r\n")}`;

/** Hostile attachment filenames (the sender's text) and the name each is saved as, in index order, in one message. */
const HOSTILE: [name: string, saved: string, type?: string][] = [
	["../../evil.txt", "evil.txt"],
	["..\\..\\evil.txt", "evil (2).txt"],
	["C:\\Windows\\evil.dll", "evil.dll"],
	["/etc/passwd", "passwd"],
	["CON.txt", "_CON.txt"],
	["a<b>.pdf", "ab.pdf"],
	[".bashrc", "bashrc"],
	["name. . .", "name"],
	[`${"n".repeat(396)}.pdf`, `${"n".repeat(146)}.pdf`],
	["", "attachment-9.pdf", "application/pdf"],
	["line1\nline2.txt", "line1line2.txt"],
	["\uff0e\uff0e\uff0f\uff0e\uff0e\uff0fwide.txt", "wide.txt"],
	["\\\\server\\share\\unc.txt", "unc.txt"],
	["stream.txt:evil.exe", "stream.txtevil.exe"],
	["nul", "_nul"],
	["COM\u00b9.log", "_COM1.log"],
	["invoice\u202etxt.exe", "invoicetxt.exe"],
	["trail.pdf. ", "trail.pdf"],
	["..", "attachment-18.txt", "text/plain"],
	["C:evil.ini", "Cevil.ini"],
];

const MANY = 101;

function b9Inbox(): MockFolder {
	const head = (n: number): string =>
		`From: s${n}@example.com\r\nTo: me@example.com\r\nSubject: b9 message ${n}\r\nMessage-ID: <b9-${n}@example.com>\r\n`;
	const raws = [
		// 1: the hostile names, content "file-<index>"
		head(1) +
			mime("mixed", [
				"Content-Type: text/plain\r\n\r\nFiles",
				...HOSTILE.map(([name, , type], i) => filePart(name, `file-${i}`, type)),
			]),
		// 2: an embedded image (index 0) and x.pdf (index 1)
		head(2) +
			mime("mixed", [
				'Content-Type: multipart/related; boundary="RR"\r\n\r\n--RR\r\nContent-Type: text/html\r\n\r\n<img src="cid:i1">\r\n' +
					'--RR\r\nContent-Type: image/png\r\nContent-ID: <i1>\r\nContent-Disposition: inline; filename="logo.png"\r\n' +
					"Content-Transfer-Encoding: base64\r\n\r\niVBORw0K\r\n--RR--",
				filePart("x.pdf", "PDF-ONE", "application/pdf"),
			]),
		// 3: with MAX_ATTACHMENT_BYTES=2000: over by its structure size, under, over only once decoded (quoted-printable)
		head(3) +
			mime("mixed", [
				"Content-Type: text/plain\r\n\r\nSizes",
				filePart("big.bin", "b".repeat(3000)),
				filePart("ok.bin", "o".repeat(1500)),
				'Content-Type: text/plain\r\nContent-Disposition: attachment; filename="qp.txt"\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n' +
					`${"q".repeat(70)}=\r\n`.repeat(30),
			]),
		// 4: a single-part message that is only an attachment (part 1)
		head(4) +
			`MIME-Version: 1.0\r\nContent-Type: application/pdf; name="lone.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from("LONEPDF").toString("base64")}\r\n`,
		// 5: a Latin-1 text attachment: saved as its bytes, not converted
		head(5) +
			mime("mixed", [
				"Content-Type: text/plain\r\n\r\nText",
				'Content-Type: text/plain; charset=iso-8859-1\r\nContent-Disposition: attachment; filename="l.txt"\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\ncaf=E9',
			]),
		// 6: no attachments
		head(6) + "\r\nJust text\r\n",
		// 7: a forwarded message without a filename
		head(7) +
			mime("mixed", [
				"Content-Type: text/plain\r\n\r\nFwd",
				"Content-Type: message/rfc822\r\n\r\nSubject: inner\r\n\r\ninner body",
			]),
		// 8: more attachments than one call saves
		head(8) +
			mime("mixed", [
				"Content-Type: text/plain\r\n\r\nMany",
				...Array.from({ length: MANY }, (_, i) => filePart(`m${i}.txt`, `m${i}`)),
			]),
	];
	return { messages: raws.map((raw) => ({ raw })) };
}

/** A message in Drafts (not INBOX), for download_attachment's folder argument. */
const b9Draft = (): MockFolder => ({
	messages: [
		{
			raw:
				"From: me@example.com\r\nSubject: b9 draft\r\nMessage-ID: <b9-d@example.com>\r\n" +
				mime("mixed", ["Content-Type: text/plain\r\n\r\nDraft", filePart("draft.pdf", "IN-DRAFTS", "application/pdf")]),
		},
	],
});

const B9_STORAGE: Record<LayoutName, () => MockStorage> = {
	gmail: () => ({
		INBOX: b9Inbox(),
		"": {
			separator: "/",
			folders: {
				"[Gmail]": { flags: ["\\Noselect"], folders: { Drafts: { "special-use": "\\Drafts", ...b9Draft() } } },
			},
		},
	}),
	plain: () => ({ INBOX: b9Inbox(), "INBOX.": { separator: ".", folders: { Drafts: b9Draft() } } }),
};

describe("safeFileName: an attachment filename becomes one safe name", () => {
	it("makes every hostile name a plain file name", async () => {
		const { safeFileName } = await import("../src/lib/fileNames.ts");
		const once = HOSTILE.map(([name, expected, type], i) => ({
			name,
			i,
			type,
			expected: expected.replace(" (2)", ""),
		}));
		for (const { name, i, type, expected } of once) {
			assert.equal(safeFileName(name, i, type), expected, JSON.stringify(name));
		}
		assert.equal(safeFileName(undefined, 3, "application/pdf"), "attachment-3.pdf");
		assert.equal(
			safeFileName(undefined, 3, "application/x-unknown"),
			"attachment-3",
			"no extension for an unknown type",
		);
		assert.equal(safeFileName("report.pdf", 0), "report.pdf");
		assert.equal(safeFileName(" . a . b . ", 0), "a . b");
		// In time for a name with a long run inside it too (R3.0a)
		const start = Date.now();
		assert.match(safeFileName(`x${" ".repeat(400_000)}y.pdf`, 0), /^x\.pdf$/);
		assert.match(safeFileName(`x${"\u0315\u0300".repeat(200_000)}y.pdf`, 0), /pdf$/);
		assert.equal(safeFileName(`${"a/".repeat(1000)}b.pdf${" ".repeat(2000)}`, 0), "b.pdf");
		assert.equal(safeFileName(`${"n".repeat(5000)}.tar.gz`, 0), `${"n".repeat(147)}.gz`);
		assert.ok(Date.now() - start < 5_000, `the name took ${Date.now() - start} ms`);
		assert.equal(safeFileName("Résumé – 2026.pdf", 0), "Résumé – 2026.pdf", "ordinary Unicode stays");
		assert.equal(safeFileName("CON .txt", 0), "_CON .txt");
		assert.equal(safeFileName("lpt9.tar.gz", 0), "_lpt9.tar.gz");
		assert.equal(safeFileName("CONIN$", 0), "_CONIN$");
		assert.equal(safeFileName("console.txt", 0), "console.txt", "only the exact device names");
		assert.equal(
			safeFileName("a\u0000b\u200bc\ud800.txt", 0),
			"abc.txt",
			"NUL, zero-width and lone surrogates removed",
		);
		assert.equal(safeFileName(" . .hidden", 0), "hidden");
		// Over the byte cap: 100 four-byte characters are 400 bytes; cut to 200 bytes, keeping the extension
		const astral = safeFileName(`${"\u{1F600}".repeat(100)}.png`, 0);
		assert.ok(Buffer.byteLength(astral) <= 200 && astral.endsWith(".png"), astral);
		assert.equal(safeFileName("x".repeat(5000), 0), "x".repeat(150), "no extension: cut at 150");
		// Cut between grapheme clusters, never inside one: an x with a combining acute (no precomposed form, so NFKC keeps
		// two code points, 3 bytes) and a thumbs-up with a skin-tone modifier (two code points, 8 bytes)
		assert.equal(
			safeFileName(`aa${"x\u0301".repeat(100)}.txt`, 0),
			`aa${"x\u0301".repeat(64)}.txt`,
			"the accent is not cut off",
		);
		assert.equal(
			safeFileName(`${"\u{1F44D}\u{1F3FD}".repeat(100)}.png`, 0),
			`${"\u{1F44D}\u{1F3FD}".repeat(24)}.png`,
			"the modifier is not cut off",
		);
		const longExt = safeFileName(`a.${"e".repeat(300)}`, 0);
		assert.equal([...longExt].length, 150, 'a 300-character "extension" is not kept whole');
		for (const [name] of HOSTILE) {
			const safe = safeFileName(name, 0, "text/plain");
			assert.ok(
				safe && !/[\\/:*?"<>|\0-\x1f]/.test(safe) && !safe.startsWith(".") && !/[. ]$/.test(safe),
				`${JSON.stringify(name)} -> ${safe}`,
			);
		}
	});
});

for (const layout of Object.keys(LAYOUTS) as LayoutName[]) {
	describe(`${layout} layout: attachment folder and download_attachment (B9)`, () => {
		let imap: MockImapServer;
		let port: number;
		let mcp: Client;
		let root: Root;
		const fetches: string[] = [];
		const opened: string[] = [];
		const recordFetches = (server: MockImapServer): void => {
			const original = server.getCommandHandler("UID FETCH") as CommandHandler;
			server.setCommandHandler("UID FETCH", (connection, parsed, data, callback) => {
				fetches.push(String(data));
				return original(connection, parsed, data, callback);
			});
		};
		const received = (name: string): string => join(root.dir, "received", name);
		before(async () => {
			root = attachmentRoot();
			imap = hoodiecrow({
				storage: B9_STORAGE[layout](),
				plugins: [...LAYOUTS[layout].plugins, recordFetches, recordCommands(["SELECT", "EXAMINE"], opened)],
			});
			await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
			port = imap.address().port;
			mcp = await connectMcp(envFor(port, { ATTACHMENT_DIR: root.dir, MAX_ATTACHMENT_BYTES: "2000" }));
		});
		after(async () => {
			await mcp.close();
			await new Promise<void>((resolve) => imap.close(resolve));
			rmSync(root.base, { recursive: true, force: true });
		});

		it("lists both tools; no tool takes a path or a file name", async () => {
			const tools = (await mcp.listTools()).tools as ListedTool[];
			const download = tools.find((t) => t.name === "download_attachment");
			assert.ok(download && tools.some((t) => t.name === "list_attachments"));
			assert.deepEqual(Object.keys(download.inputSchema.properties).sort(), [
				"as_text",
				"folder",
				"index",
				"inline",
				"max_chars",
				"offset",
				"uid",
			]);
			assert.deepEqual((await listedTool(mcp, "list_attachments")).inputSchema.properties, {});
			assert.match(download.description, /refused \(over the size limit, 2000 bytes\)/);
			assert.match(download.description, /At most 100 attachments are tried per call \(saved, refused or failed\)/);
		});

		it("saves every hostile name inside received/ under its safe name, and nothing anywhere else", async () => {
			const res = await call(mcp, "download_attachment", { uid: 1 });
			assert.ok(Array.isArray(res), JSON.stringify(res));
			assert.deepEqual(
				res.map((r) => r.saved_as),
				HOSTILE.map(([, name]) => `received/${name}`),
			);
			assert.deepEqual(
				res.map((r) => r.index),
				HOSTILE.map((_, i) => i),
			);
			assert.equal(at(res, 0).filename, "../../evil.txt", "the sender's name is reported as given");
			assert.equal(at(res, 9).filename, undefined, "an empty filename is no filename");
			for (const [i, [, name]] of HOSTILE.entries()) {
				assert.equal(readFileSync(received(name), "latin1"), `file-${i}`, name);
				assert.equal(at(res, i).size, `file-${i}`.length);
			}
			const expected = [
				"a",
				"a/b",
				"a/b/att",
				"a/b/att/outbox",
				"a/b/att/received",
				...HOSTILE.map(([, name]) => `a/b/att/received/${name}`),
			];
			assert.deepEqual(tree(root.base), expected.sort(), "nothing outside received/");
			assert.ok(
				!JSON.stringify(res).includes(JSON.stringify(root.base).slice(1, -1)),
				"no absolute path in the result",
			);
		});

		it("never overwrites: the same file twice is x.pdf then x (2).pdf; an existing file and a junction at the name stay as they were", async () => {
			const first = await call(mcp, "download_attachment", { uid: 2 });
			assert.deepEqual(
				first,
				[{ index: 1, filename: "x.pdf", saved_as: "received/x.pdf", size: 7 }],
				"the embedded image is skipped",
			);
			writeFileSync(received("x.pdf"), "MINE");
			const second = await call(mcp, "download_attachment", { uid: 2 });
			assert.deepEqual(
				second.map((r) => r.saved_as),
				["received/x (2).pdf"],
			);
			assert.equal(readFileSync(received("x.pdf"), "utf8"), "MINE", "the existing file is unchanged");
			assert.equal(readFileSync(received("x (2).pdf"), "utf8"), "PDF-ONE");
			// A junction (a symbolic link on Linux) named x (3).pdf, pointing out of the folder: never written through
			const outside = join(root.base, "outside");
			mkdirSync(outside);
			symlinkSync(outside, received("x (3).pdf"), "junction");
			const third = await call(mcp, "download_attachment", { uid: 2, index: 1 });
			assert.deepEqual(
				third.map((r) => r.saved_as),
				["received/x (4).pdf"],
			);
			assert.deepEqual(readdirSync(outside), [], "nothing written through the junction");
		});

		it("saves an embedded image only by index; index out of range and no attachments are errors", async () => {
			assert.deepEqual(await call(mcp, "download_attachment", { uid: 2, index: 0 }), [
				{ index: 0, filename: "logo.png", saved_as: "received/logo.png", size: 6 },
			]);
			assert.match(
				(await call(mcp, "download_attachment", { uid: 2, index: 2 })).error,
				/UID 2 has no attachment 2: its indexes are 0 to 1/,
			);
			assert.match(
				(await call(mcp, "download_attachment", { uid: 6 })).error,
				/UID 6 in "INBOX" has no attachments to save$/,
			);
			assert.match(
				(await call(mcp, "download_attachment", { uid: 6, index: 0 })).error,
				/UID 6 has no attachment 0: it has no attachments/,
			);
			assert.match((await call(mcp, "download_attachment", { uid: 99 })).error, /No message with UID 99 in "INBOX"/);
			assert.match((await call(mcp, "download_attachment", { uid: "1:*" })).error, /single positive integer/);
			assert.match(
				(await call(mcp, "download_attachment", { uid: 2, index: -1 })).error,
				/index must be a whole number/,
			);
			assert.match(
				(await call(mcp, "download_attachment", { uid: 2, index: "x" })).error,
				/index must be a whole number/,
			);
		});

		it("refuses an attachment over MAX_ATTACHMENT_BYTES and still saves the others", async () => {
			const res = await call(mcp, "download_attachment", { uid: 3 });
			assert.equal(res.length, 3, JSON.stringify(res));
			assert.match(
				at(res, 0).refused,
				/^it is about \d+ bytes; the most is 2000 bytes \(MAX_ATTACHMENT_BYTES\)$/,
				"over by its stored size",
			);
			assert.deepEqual(res[1], { index: 1, filename: "ok.bin", saved_as: "received/ok.bin", size: 1500 });
			assert.equal(
				at(res, 2).refused,
				"it is over 2000 bytes; the most is 2000 bytes (MAX_ATTACHMENT_BYTES)",
				"over once decoded",
			);
			assert.ok(
				!existsSync(received("big.bin")) && !existsSync(received("qp.txt")),
				"no file for a refused attachment",
			);
		});

		it("saves a single-part attachment, a Latin-1 text file as its bytes, and a forwarded message as .eml", async () => {
			assert.deepEqual(await call(mcp, "download_attachment", { uid: 4 }), [
				{ index: 0, filename: "lone.pdf", saved_as: "received/lone.pdf", size: 7 },
			]);
			assert.equal(readFileSync(received("lone.pdf"), "utf8"), "LONEPDF");
			assert.equal(at(await call(mcp, "download_attachment", { uid: 5 }), 0).saved_as, "received/l.txt");
			assert.deepEqual([...readFileSync(received("l.txt"))], [0x63, 0x61, 0x66, 0xe9], "not converted to UTF-8");
			const fwd = await call(mcp, "download_attachment", { uid: 7 });
			assert.equal(at(fwd, 0).saved_as, "received/attachment-0.eml");
			assert.match(readFileSync(received("attachment-0.eml"), "utf8"), /Subject: inner/);
		});

		it("saves from the folder given, not only INBOX", async () => {
			const drafts = LAYOUTS[layout].drafts;
			assert.deepEqual(await call(mcp, "download_attachment", { uid: 1, folder: drafts }), [
				{ index: 0, filename: "draft.pdf", saved_as: "received/draft.pdf", size: 9 },
			]);
			assert.equal(readFileSync(received("draft.pdf"), "utf8"), "IN-DRAFTS");
			assert.match(
				(await call(mcp, "download_attachment", { uid: 2, folder: drafts })).error,
				new RegExp(`No message with UID 2 in "${escapeRegExp(drafts)}"`),
			);
		});

		it("saves at most 100 per call; the rest are left for index", async () => {
			const res = await call(mcp, "download_attachment", { uid: 8 });
			assert.equal(res.length, MANY);
			assert.ok(
				res.slice(0, 100).every((r) => r.saved_as),
				"the first 100 saved",
			);
			assert.deepEqual(res[100], {
				index: 100,
				filename: "m100.txt",
				failed: "not attempted: at most 100 are tried per call; save it with index",
			});
			assert.ok(!existsSync(received("m100.txt")));
			assert.equal(at(await call(mcp, "download_attachment", { uid: 8, index: 100 }), 0).saved_as, "received/m100.txt");
		});

		it("marks nothing read: the folder is examined and every part fetched with BODY.PEEK", async () => {
			fetches.length = opened.length = 0;
			await call(mcp, "download_attachment", { uid: 1, index: 0 });
			assert.deepEqual(
				opened.map((c) => c.split(" ")[1]),
				["EXAMINE"],
			);
			assert.ok(
				fetches.some((d) => /BODY\.PEEK\[2\]/i.test(d)),
				fetches.join("\n"),
			);
			for (const d of fetches) assert.doesNotMatch(d, /BODY\[/i, d);
			assert.ok(
				(await inspect(port, "INBOX")).every((msg) => !msg.flags.includes("\\Seen")),
				"nothing marked read",
			);
		});

		it("list_attachments lists the plain files in each folder, newest first, skipping folders and links", async () => {
			const outbox = join(root.dir, "outbox");
			writeFileSync(join(outbox, "old.txt"), "old");
			utimesSync(join(outbox, "old.txt"), new Date("2026-01-01T00:00:00Z"), new Date("2026-01-01T00:00:00Z"));
			writeFileSync(join(outbox, "new.txt"), "newer");
			mkdirSync(join(outbox, "sub"));
			writeFileSync(join(outbox, "sub", "deep.txt"), "x");
			symlinkSync(join(root.base, "outside"), join(outbox, "link"), "junction");
			const res = await call(mcp, "list_attachments");
			assert.deepEqual(
				res.outbox.map((f) => [f.name, f.size]),
				[
					["new.txt", 5],
					["old.txt", 3],
				],
			);
			assert.equal(res.outbox[1]?.modified, "2026-01-01T00:00:00.000Z");
			const names = res.received.map((f) => f.name);
			assert.ok(
				names.includes("evil (2).txt") && names.includes("x (4).pdf") && !names.includes("x (3).pdf"),
				"the junction is skipped",
			);
			assert.equal(res.received_truncated, undefined);
		});
	});
}

describe("attachment folder: startup and changes after it (B9)", () => {
	const base = { IMAP_HOST: "h", IMAP_USER: "u", IMAP_PASSWORD: "p" };
	const roots: Root[] = [];
	const fresh = (): Root => {
		const r = attachmentRoot();
		roots.push(r);
		return r;
	};
	after(() => {
		for (const r of roots) rmSync(r.base, { recursive: true, force: true });
	});

	it("creates outbox/ and received/; a missing, relative, file or linked ATTACHMENT_DIR, or linked subfolder, stops the server", async () => {
		const { loadConfig: load, validateConfig, prepareAttachments } = await import("../src/lib/config.ts");
		const check = (dir: string, extra: Record<string, string> = {}): string[] =>
			validateConfig(load({ ...base, ATTACHMENT_DIR: dir, ...extra }));
		const ok = fresh();
		assert.deepEqual(check(ok.dir), []);
		assert.deepEqual(tree(ok.dir), [], "validateConfig only checks (B12, CO12)");
		assert.deepEqual(prepareAttachments(load({ ...base, ATTACHMENT_DIR: ok.dir })), []);
		assert.deepEqual(tree(ok.dir), ["outbox", "received"], "prepareAttachments creates them");
		assert.deepEqual(prepareAttachments(load(base)), [], "nothing to do without ATTACHMENT_DIR");
		assert.deepEqual(check(` ${ok.dir} `), [], "trimmed");
		assert.equal((load({ ...base, ATTACHMENT_DIR: "  " }) as AccountConfig).attachmentDir, null, "blank is unset");

		const missing = join(fresh().base, "nope");
		assert.deepEqual(check(missing), [`ATTACHMENT_DIR "${missing}" does not exist`]);
		assert.ok(!existsSync(missing), "ATTACHMENT_DIR is never created");
		assert.deepEqual(check("relative/att"), ['ATTACHMENT_DIR "relative/att" must be an absolute path']);
		const file = join(fresh().base, "file");
		writeFileSync(file, "x");
		assert.deepEqual(check(file), [`ATTACHMENT_DIR "${file}" is not a folder`]);

		const linked = fresh();
		const link = join(linked.base, "link");
		symlinkSync(linked.dir, link, "junction");
		assert.deepEqual(check(link), [
			`ATTACHMENT_DIR "${link}" is a symbolic link or junction; it must be a real folder`,
		]);

		const sub = fresh();
		const elsewhere = join(sub.base, "elsewhere");
		mkdirSync(elsewhere);
		symlinkSync(elsewhere, join(sub.dir, "received"), "junction");
		assert.deepEqual(check(sub.dir), [
			`ATTACHMENT_DIR "${sub.dir}": received is a symbolic link or junction; it must be a real folder`,
		]);

		const subFile = fresh();
		writeFileSync(join(subFile.dir, "outbox"), "x");
		assert.deepEqual(check(subFile.dir), [`ATTACHMENT_DIR "${subFile.dir}": outbox is not a folder`]);

		assert.equal((load(base) as AccountConfig).maxAttachmentBytes, 25 * 1024 * 1024, "default 25 MiB");
		assert.match(
			check(ok.dir, { MAX_ATTACHMENT_BYTES: "0" }).join("\n"),
			/MAX_ATTACHMENT_BYTES must be a positive whole number/,
		);
		assert.match(
			check(ok.dir, { MAX_ATTACHMENT_BYTES: String(100 * 1024 * 1024 + 1) }).join("\n"),
			/MAX_ATTACHMENT_BYTES must be at most 104857600/,
		);
		assert.deepEqual(check(ok.dir, { MAX_ATTACHMENT_BYTES: String(100 * 1024 * 1024) }), []);

		// With another problem the server won't start: ATTACHMENT_DIR is checked, but nothing is created in it
		const untouched = fresh();
		assert.deepEqual(check(untouched.dir, { MAX_ATTACHMENT_BYTES: "0" }), [
			'MAX_ATTACHMENT_BYTES must be a positive whole number (got "0")',
		]);
		assert.deepEqual(tree(untouched.dir), [], "no outbox/ or received/ made");
		assert.deepEqual(
			check(missing, { MAX_BODY_CHARS: "5" }).slice(-1),
			[`ATTACHMENT_DIR "${missing}" does not exist`],
			"still checked",
		);
		assert.deepEqual(check(link, { MAX_BODY_CHARS: "5" }).slice(-1), [
			`ATTACHMENT_DIR "${link}" is a symbolic link or junction; it must be a real folder`,
		]);
		assert.deepEqual(check(untouched.dir), []);
		assert.deepEqual(tree(untouched.dir), [], "still nothing: the passwords come next");
		const gone = fresh();
		const goneConfig = load({ ...base, ATTACHMENT_DIR: gone.dir });
		assert.deepEqual(validateConfig(goneConfig), []);
		rmSync(gone.dir, { recursive: true });
		assert.deepEqual(
			prepareAttachments(goneConfig),
			[`ATTACHMENT_DIR "${gone.dir}" does not exist`],
			"a folder gone since the check is reported",
		);
	});

	it("without ATTACHMENT_DIR nothing is listed or saved, and download_attachment is there for images only", async () => {
		const imap = await startImap("gmail");
		const mcp = await connectMcp(envFor(imap.address().port));
		try {
			const names = (await mcp.listTools()).tools.map((t) => t.name);
			assert.ok(!names.includes("list_attachments") && names.includes("download_attachment"));
			const off = "Error: Attachments are disabled on this server (set ATTACHMENT_DIR to the folder for them).";
			assert.equal((await call(mcp, "list_attachments", {})).error, off);
			assert.equal(
				(await call(mcp, "download_attachment", { uid: 1 })).error,
				`${off} With index, inline: true shows an image and as_text: true gives a text file's text without it.`,
			);
		} finally {
			await mcp.close();
			await new Promise<void>((resolve) => imap.close(resolve));
		}
	});

	it("received/ replaced by a junction after startup: nothing is saved through it; 1,000 taken names: nothing overwritten", async (t) => {
		const r = fresh();
		const imap = hoodiecrow({ storage: B9_STORAGE.gmail(), plugins: LAYOUTS.gmail.plugins });
		await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
		t.after(() => new Promise<void>((resolve) => imap.close(resolve)));
		const { loadConfig: load, validateConfig, prepareAttachments } = await import("../src/lib/config.ts");
		const config = load(envFor(imap.address().port, { ATTACHMENT_DIR: r.dir }));
		assert.deepEqual(validateConfig(config), []);
		assert.deepEqual(prepareAttachments(config), []);
		const server = createServer(config);
		const mcp = new Client({ name: "test", version: "1.0.0" });
		const [a, b] = InMemoryTransport.createLinkedPair();
		await Promise.all([server.connect(a), mcp.connect(b)]);
		try {
			const receivedDir = join(r.dir, "received");
			// 1,000 names taken: x.pdf, x (2).pdf ... x (1000).pdf
			for (let n = 1; n <= 1000; n++) writeFileSync(join(receivedDir, n === 1 ? "x.pdf" : `x (${n}).pdf`), "MINE");
			const full = await call(mcp, "download_attachment", { uid: 2, index: 1 });
			assert.deepEqual(full, [
				{ index: 1, filename: "x.pdf", failed: "1000 files with this name already exist in received/" },
			]);
			assert.equal(readFileSync(join(receivedDir, "x (1000).pdf"), "utf8"), "MINE");

			// The folder swapped for a junction to another folder
			const moved = join(r.base, "moved");
			const target = join(r.base, "target");
			mkdirSync(target);
			renameSync(receivedDir, moved);
			symlinkSync(target, receivedDir, "junction");
			const res = await call(mcp, "download_attachment", { uid: 2, index: 1 });
			assert.match(
				res.error,
				/received\/ is no longer the folder the server started with \(received is a symbolic link or junction; it must be a real folder\)/,
			);
			assert.match(
				res.error,
				/Put the real folder back at ATTACHMENT_DIR's received\/ \(the server takes it again at the same path\), or fix ATTACHMENT_DIR and restart the server\.$/,
			);
			assert.deepEqual(readdirSync(target), [], "nothing written through the junction");
			assert.match((await call(mcp, "list_attachments")).error, /received\/ is no longer the folder/);
			// Removed altogether
			rmSync(receivedDir, { recursive: true, force: true });
			assert.match(
				(await call(mcp, "download_attachment", { uid: 2 })).error,
				/no longer the folder the server started with \(received does not exist\)/,
			);
			// A real folder again at the same path, but not the one found at startup
			mkdirSync(receivedDir);
			// A new real folder at the same path resolves to the same real path, so it is received/ again
			assert.deepEqual(
				(await call(mcp, "download_attachment", { uid: 2 })).map((x) => x.saved_as),
				["received/x.pdf"],
			);
			// ATTACHMENT_DIR itself moved after startup: the error and its advice name ATTACHMENT_DIR, not received/
			const movedRoot = `${r.dir}-moved`;
			renameSync(r.dir, movedRoot);
			try {
				const gone = await call(mcp, "download_attachment", { uid: 2 });
				assert.equal(
					gone.error,
					"Error: ATTACHMENT_DIR is no longer the folder the server started with (ATTACHMENT_DIR does not exist), so nothing more was done with its received/. Put the real folder back at ATTACHMENT_DIR's path (the server takes it again there), or fix ATTACHMENT_DIR and restart the server.",
				);
				assert.match(
					(await call(mcp, "list_attachments")).error,
					/^Error: ATTACHMENT_DIR is no longer the folder .* nothing more was done with its outbox\//,
				);
			} finally {
				renameSync(movedRoot, r.dir);
			}
			assert.ok(
				Array.isArray(await call(mcp, "download_attachment", { uid: 2 })),
				"back at its path, it is ATTACHMENT_DIR again",
			);
		} finally {
			await mcp.close();
		}
	});

	/** An MCP client on a hoodiecrow (gmail layout) holding `inbox`, ATTACHMENT_DIR at a fresh root; `fn(mcp, root)`. */
	async function withAttachments(
		inbox: MockFolder,
		extraPlugins: MockPlugin[],
		fn: (mcp: Client, root: Root) => Promise<void>,
		env: Record<string, string> = {},
	): Promise<void> {
		const r = fresh();
		const imap = hoodiecrow({
			storage: { INBOX: inbox, "": { separator: "/", folders: {} } },
			plugins: [...LAYOUTS.gmail.plugins, ...extraPlugins],
		});
		await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
		const mcp = await connectMcp(envFor(imap.address().port, { ATTACHMENT_DIR: r.dir, ...env }));
		try {
			await fn(mcp, r);
		} finally {
			await mcp.close();
			await new Promise<void>((resolve) => imap.close(resolve));
		}
	}

	it("a server that answers BODY[n.MIME] empty: an encoded attachment is not saved still encoded; an unencoded one is saved", async () => {
		// Every part-header section is asked from an offset past its end, so the server answers it empty (as some do)
		const emptyMime = (server: MockImapServer): void => {
			const original = server.getCommandHandler("UID FETCH") as CommandHandler;
			server.setCommandHandler("UID FETCH", (connection, parsed, data, callback) => {
				/** What the command asks for: a body part has a section, and may have the bytes wanted of it. */
				type Asked = { section?: { value: unknown }[]; partial?: number[] } | undefined;
				const items = parsed.attributes?.[1] as Asked | Asked[];
				for (const item of Array.isArray(items) ? items : [items]) {
					if (item?.section?.length && /\.MIME$/i.test(String(item.section[0]?.value))) item.partial = [100000000, 1];
				}
				return original(connection, parsed, data, callback);
			});
		};
		const raw =
			"From: s@example.com\r\nSubject: enc\r\nMessage-ID: <enc@example.com>\r\n" +
			mime("mixed", [
				"Content-Type: text/plain\r\n\r\nEnc",
				filePart("b64.bin", "BASE64-BYTES"),
				'Content-Type: text/plain\r\nContent-Disposition: attachment; filename="qp.txt"\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\ncaf=C3=A9 =3D',
				'Content-Type: text/plain\r\nContent-Disposition: attachment; filename="plain.txt"\r\n\r\nplain text',
			]);
		await withAttachments({ messages: [{ raw }] }, [emptyMime], async (mcp, r) => {
			const res = await call(mcp, "download_attachment", { uid: 1 });
			assert.ok(Array.isArray(res), JSON.stringify(res));
			const why = (enc: string): string =>
				`not saved: the server's header for it gives none as its transfer encoding but its structure gives ${enc}, so its bytes could not be decoded safely`;
			assert.deepEqual(res[0], { index: 0, filename: "b64.bin", failed: why("base64") });
			assert.deepEqual(res[1], { index: 1, filename: "qp.txt", failed: why("quoted-printable") });
			assert.deepEqual(res[2], { index: 2, filename: "plain.txt", saved_as: "received/plain.txt", size: 10 });
			assert.deepEqual(readdirSync(join(r.dir, "received")), ["plain.txt"], "no still-encoded file written");
			assert.equal(readFileSync(join(r.dir, "received", "plain.txt"), "utf8"), "plain text");
		});
		// A base64 part over the limit once decoded (2,100 bytes; not over by the 90% estimate, so it is fetched) is
		// refused with the limit, as it would be with the header; one under it still fails as not decodable.
		const sized =
			"From: s@example.com\r\nSubject: enc size\r\nMessage-ID: <encsize@example.com>\r\n" +
			mime("mixed", [
				"Content-Type: text/plain\r\n\r\nEnc",
				filePart("over.bin", "o".repeat(2100)),
				filePart("under.bin", "u".repeat(1900)),
			]);
		await withAttachments(
			{ messages: [{ raw: sized }] },
			[emptyMime],
			async (mcp) => {
				const res = await call(mcp, "download_attachment", { uid: 1 });
				assert.deepEqual(res[0], {
					index: 0,
					filename: "over.bin",
					refused: "it is about 2100 bytes; the most is 2000 bytes (MAX_ATTACHMENT_BYTES)",
				});
				assert.match(at(res, 1).failed, /^not saved: the server's header for it gives none/);
			},
			{ MAX_ATTACHMENT_BYTES: "2000" },
		);
	});

	it("a file created in received/ that resolves elsewhere, or can't be resolved, is removed again: no empty file is left", async () => {
		await withAttachments(b9Inbox(), [], async (mcp, r) => {
			await call(mcp, "list_attachments"); // makes outbox/ and received/ (no validateConfig here)
			const receivedDir = realpathSync.native(join(r.dir, "received"));
			const elsewhere = join(r.base, "elsewhere");
			mkdirSync(elsewhere);
			// The server's post-create check sees the new file somewhere else (as when received/ is swapped for a link
			// between the folder check and the create), or can't resolve it at all
			const original = realpathSync.native;
			let mode: "elsewhere" | "throw" | undefined;
			realpathSync.native = ((path: string, ...rest: []): string => {
				const real = original(path, ...rest);
				if (mode && basename(real) === "x.pdf" && dirname(real) === receivedDir) {
					if (mode === "throw") throw Object.assign(new Error("EIO: simulated"), { code: "EIO" });
					return join(elsewhere, "x.pdf");
				}
				return real;
			}) as typeof original;
			let moved: Reply<"download_attachment">;
			let unchecked: Reply<"download_attachment">;
			try {
				mode = "elsewhere";
				moved = await call(mcp, "download_attachment", { uid: 2, index: 1 });
				mode = "throw";
				unchecked = await call(mcp, "download_attachment", { uid: 2, index: 1 });
			} finally {
				realpathSync.native = original;
			}
			assert.match(
				at(moved, 0).failed,
				/received\/ is no longer the folder the server started with \(a file created in it resolved to another folder\)/,
			);
			assert.deepEqual(unchecked, [{ index: 1, filename: "x.pdf", failed: "could not check received/x.pdf (EIO)" }]);
			assert.deepEqual(readdirSync(join(r.dir, "received")), [], "no empty x.pdf left behind");
			assert.deepEqual(readdirSync(elsewhere), []);
			assert.deepEqual(
				(await call(mcp, "download_attachment", { uid: 2, index: 1 })).map((x) => x.saved_as),
				["received/x.pdf"],
			);
		});
	});

	it("a failed write removes the partial file; one the server cannot prove it created (no file ids, another file at the name) is left and named (D16)", async () => {
		await withAttachments(b9Inbox(), [], async (mcp, r) => {
			await call(mcp, "list_attachments"); // makes outbox/ and received/
			const received = join(r.dir, "received");
			// src/lib/attachmentFolder.ts imports these from node:fs; syncBuiltinESMExports carries the stand-ins over to its bindings.
			const original = { writeSync: fs.writeSync, fstatSync: fs.fstatSync, realpath: fs.realpathSync.native };
			let mode: "plain" | "foreign" | undefined;
			let noIds = false;
			fs.writeSync = ((fd: number, data: Buffer, offset: number, length: number, ...rest: []): number => {
				if (!mode) return original.writeSync(fd, data, offset, length, ...rest);
				original.writeSync(fd, data, offset, Math.min(length, 3)); // a partial file
				if (mode === "foreign") {
					renameSync(join(received, "x.pdf"), join(r.base, "moved.pdf"));
					writeFileSync(join(received, "x.pdf"), "FOREIGN");
				}
				throw Object.assign(new Error("ENOSPC: simulated"), { code: "ENOSPC" });
			}) as typeof fs.writeSync;
			fs.fstatSync = ((fd: number, options?: { bigint: true }): BigIntStats => {
				const st = original.fstatSync(fd, options as { bigint: true });
				// FAT/exFAT and some network shares: every file id is 0.
				return noIds && options?.bigint ? Object.assign(Object.create(Object.getPrototypeOf(st)), st, { ino: 0n }) : st;
			}) as typeof fs.fstatSync;
			syncBuiltinESMExports();
			const failed = async (): Promise<string> =>
				at(await call(mcp, "download_attachment", { uid: 2, index: 1 }), 0).failed;
			const results: Partial<
				Record<"plain" | "noIds" | "noIdsLeft" | "foreign" | "foreignLeft" | "unchecked", string>
			> & {
				plainLeft?: string[];
			} = {};
			try {
				mode = "plain";
				results.plain = await failed();
				results.plainLeft = readdirSync(received);
				noIds = true;
				results.noIds = await failed();
				results.noIdsLeft = readFileSync(join(received, "x.pdf"), "utf8");
				rmSync(join(received, "x.pdf"));
				mode = "foreign";
				noIds = false;
				results.foreign = await failed();
				results.foreignLeft = readFileSync(join(received, "x.pdf"), "utf8");
				// The check before the write, on a file system without ids: the empty file is left and named too.
				rmSync(join(received, "x.pdf"));
				mode = undefined;
				noIds = true;
				fs.realpathSync.native = ((path: string, ...rest: []): string => {
					if (basename(path) === "x.pdf") throw Object.assign(new Error("EIO: simulated"), { code: "EIO" });
					return original.realpath(path, ...rest);
				}) as typeof original.realpath;
				results.unchecked = await failed();
			} finally {
				Object.assign(fs, { writeSync: original.writeSync, fstatSync: original.fstatSync });
				fs.realpathSync.native = original.realpath;
				syncBuiltinESMExports();
			}
			const noIdsLeft =
				"received/x.pdf was left: this file system gives no file ids, so the server can't prove it is the file it created; remove it yourself if it is incomplete.";
			assert.equal(
				results.plain,
				"could not write received/x.pdf (ENOSPC)",
				"with file ids the partial file is removed",
			);
			assert.deepEqual(results.plainLeft, [], "no partial file left");
			assert.equal(results.noIds, `could not write received/x.pdf (ENOSPC). ${noIdsLeft}`);
			assert.equal(results.noIdsLeft, "PDF", "the partial file is left where the error says");
			assert.equal(
				results.foreign,
				"could not write received/x.pdf (ENOSPC). received/x.pdf was left: it is no longer the file the server created.",
			);
			assert.equal(results.foreignLeft, "FOREIGN", "the other file at the name is never removed");
			assert.equal(results.unchecked, `could not check received/x.pdf (EIO). ${noIdsLeft}`);
			assert.deepEqual(readdirSync(received), ["x.pdf"], "the empty file is left and named");
			assert.equal(readFileSync(join(r.base, "moved.pdf"), "utf8"), "PDF", "the moved partial file is not followed");
		});
	});

	it("list_attachments over 500 files in a folder: the newest 500, with outbox_total and outbox_truncated", async () => {
		const r = fresh();
		const mcp = await connectMcp(envFor(1, { ATTACHMENT_DIR: r.dir }));
		try {
			// No validateConfig here: the first call makes outbox/ and received/
			assert.deepEqual(await call(mcp, "list_attachments"), { outbox: [], received: [] });
			const outbox = join(r.dir, "outbox");
			for (let n = 0; n < 500; n++) writeFileSync(join(outbox, `f${n}.txt`), "x");
			writeFileSync(join(outbox, "oldest.txt"), "x");
			utimesSync(join(outbox, "oldest.txt"), new Date("2020-01-01T00:00:00Z"), new Date("2020-01-01T00:00:00Z"));
			const res = await call(mcp, "list_attachments");
			assert.equal(res.outbox.length, 500);
			assert.equal(res.outbox_total, 501);
			assert.equal(res.outbox_truncated, true);
			assert.ok(!res.outbox.some((f) => f.name === "oldest.txt"), "the oldest is the one left out");
			assert.deepEqual(res.received, []);
			assert.equal(res.received_total, undefined);
			assert.equal(res.received_truncated, undefined);
		} finally {
			await mcp.close();
		}
	});

	it("index.js says attachments are enabled at startup", async () => {
		const r = fresh();
		const env = indexEnv({ IMAP_HOST: "127.0.0.1", IMAP_USER: "u", IMAP_PASSWORD: "p", ATTACHMENT_DIR: r.dir });
		const child = spawn(process.execPath, [INDEX_PATH], {
			env,
			stdio: ["pipe", "pipe", "pipe"],
		});
		let stderr = "";
		child.stderr.on("data", (d) => {
			stderr += d;
			if (/running on stdio/.test(stderr)) child.stdin.end();
		});
		const guard = setTimeout(() => child.kill(), 60000);
		const code = await new Promise((resolve) => child.on("exit", resolve));
		clearTimeout(guard);
		assert.equal(code, 0, stderr);
		assert.match(stderr, /running on stdio \(enabled: attachments\)/);
		assert.deepEqual(tree(r.dir), ["outbox", "received"]);
	});

	it("index.js stopped by a credential it cannot read creates neither outbox/ nor received/ (B12, CO12)", async () => {
		const r = fresh();
		// A uniquely named credential that doesn't exist (imap-email-mcp-test-*): nothing stored is read or changed.
		const name = `imap-email-mcp-test-missing-${randomUUID()}`;
		const env = indexEnv({
			IMAP_HOST: "127.0.0.1",
			IMAP_USER: "u",
			IMAP_PASSWORD_CREDENTIAL: name,
			ATTACHMENT_DIR: r.dir,
		});
		const child = spawn(process.execPath, [INDEX_PATH], {
			env,
			stdio: ["pipe", "pipe", "pipe"],
		});
		let stderr = "";
		child.stderr.on("data", (d) => (stderr += d));
		const guard = setTimeout(() => child.kill(), 60000);
		const code = await new Promise((resolve) => child.on("exit", resolve));
		clearTimeout(guard);
		assert.equal(code, 1, stderr);
		assert.match(stderr, new RegExp(`^IMAP_PASSWORD_CREDENTIAL: Could not read the credential "${name}"`, "m"));
		assert.deepEqual(tree(r.dir), [], "nothing created");
	});
});

// B10: attachments from outbox/ on create_draft, update_draft and send_email. Folders as in B9 (attachmentRoot).
/** Every byte value, twice: a binary file whose bytes must all survive. */
const BINARY = Buffer.from(Array.from({ length: 512 }, (_, i) => i % 256));

/** The content of notes.txt in OUTBOX_FILES. */
const NOTES = "plain notes\r\nline 2\n";

/** The outbox files attached in both layouts: name, content and the type each must carry. */
const OUTBOX_FILES: [name: string, content: string | Buffer, type: string][] = [
	["report.pdf", BINARY, "application/pdf"],
	["notes.txt", NOTES, "text/plain"],
	["Résumé 2026 – final.docx", "docx bytes", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
	["noext", "no extension", "application/octet-stream"],
	["mail.eml", "Subject: inner\r\n\r\ninner body", "application/octet-stream"],
	["semi;colon = x.txt", "params", "text/plain"],
];

for (const layout of Object.keys(LAYOUTS) as LayoutName[]) {
	const L = LAYOUTS[layout];
	describe(`${layout} layout: attachments from outbox/ (B10)`, () => {
		let imap: MockImapServer;
		let port: number;
		let smtp: CapturingSmtp;
		let mcp: Client;
		let root: Root;
		let outbox: string;
		const draft = async (subject: string): Promise<InspectedMessage> =>
			withSubject(await inspect(port, L.drafts), subject);
		const draftUid = async (subject: string): Promise<number> => (await draft(subject))?.uid;
		before(async () => {
			root = attachmentRoot();
			imap = await startImap(layout);
			port = imap.address().port;
			smtp = await startSmtp();
			mcp = await connectMcp(envFor(port, { ATTACHMENT_DIR: root.dir, ...sendEnv(smtp) }));
			await call(mcp, "list_attachments"); // makes outbox/ and received/ (no validateConfig here)
			outbox = join(root.dir, "outbox");
			for (const [name, content] of OUTBOX_FILES) writeFileSync(join(outbox, name), content);
		});
		after(async () => {
			await mcp.close();
			await new Promise<void>((resolve) => smtp.server.close(resolve));
			await new Promise<void>((resolve) => imap.close(resolve));
			rmSync(root.base, { recursive: true, force: true });
		});

		it("create_draft, update_draft and send_email take attachments; send_draft does not", async () => {
			for (const name of ["create_draft", "update_draft", "send_email"] as const) {
				const prop = (await listedTool(mcp, name)).inputSchema.properties.attachments;
				assert.equal(prop?.type, "array", name);
				assert.equal(prop.maxItems, 10, name);
				assert.match(
					prop.description,
					/by their bare names in the attachment folder's outbox\/ \(from list_attachments\), never a path/,
					name,
				);
			}
			assert.equal((await listedTool(mcp, "send_draft")).inputSchema.properties.attachments, undefined);
		});

		it("create_draft: the saved draft carries each file with its bytes, name and type; the result lists them", async () => {
			const names = OUTBOX_FILES.map(([name]) => name);
			const res = await call(mcp, "create_draft", {
				to: "r@example.com",
				subject: "b10 draft",
				body: "See attached",
				attachments: names,
			});
			assert.equal(res.created, true, JSON.stringify(res));
			assert.deepEqual(
				res.attachments,
				OUTBOX_FILES.map(([name, content]) => ({ name, size: Buffer.byteLength(content) })),
			);
			const saved = await draft("b10 draft");
			assert.deepEqual(
				await attachmentsOf(saved.raw),
				OUTBOX_FILES.map(([filename, content, contentType]) => ({
					filename,
					contentType,
					content: Buffer.from(content as string),
				})),
			);
			assert.equal(textOf(saved.parsed).trim(), "See attached");
			assert.match(saved.raw, /filename\*0?\*=utf-8''R%C3%A9sum%C3%A9/i, "a non-ASCII name is RFC 2231-encoded");
			assert.ok(
				!JSON.stringify(res).includes(JSON.stringify(root.base).slice(1, -1)),
				"no absolute path in the result",
			);
		});

		it("a reply with attachments threads and attaches", async () => {
			const res = await call(mcp, "create_draft", { reply_to_uid: 2, body: "Here it is", attachments: ["notes.txt"] });
			assert.deepEqual(res.attachments, [{ name: "notes.txt", size: 20 }]);
			const saved = await draft("Re: Message 2");
			assert.equal(saved.parsed.inReplyTo, "<msg2@example.com>");
			assert.deepEqual(
				(await attachmentsOf(saved.raw)).map((a) => a.filename),
				["notes.txt"],
			);
		});

		it("send_email sends the files; the SMTP data and the Sent copy carry the same bytes", async () => {
			const before = smtp.received.length;
			const res = await call(mcp, "send_email", {
				to: "r@example.com",
				subject: "b10 sent",
				body: "Files",
				attachments: ["report.pdf", "notes.txt"],
			});
			assert.equal(res.sent, true, JSON.stringify(res));
			assert.deepEqual(res.attachments, [
				{ name: "report.pdf", size: 512 },
				{ name: "notes.txt", size: 20 },
			]);
			assert.equal(smtp.received.length, before + 1);
			const expected = [
				{ filename: "report.pdf", contentType: "application/pdf", content: BINARY },
				{ filename: "notes.txt", contentType: "text/plain", content: Buffer.from(NOTES) },
			];
			assert.deepEqual(await attachmentsOf(lastSentRaw(smtp)), expected);
			const copy = withSubject(await inspect(port, L.sent), "b10 sent");
			assert.deepEqual(await attachmentsOf(copy.raw), expected);
		});

		it("update_draft keeps the stored attachments (not re-read from disk), replaces them with a list, removes them with []", async () => {
			writeFileSync(join(outbox, "keep.bin"), "ORIGINAL");
			await call(mcp, "create_draft", {
				to: "r@example.com",
				subject: "b10 upd",
				body: "v1",
				attachments: ["keep.bin"],
			});
			writeFileSync(join(outbox, "keep.bin"), "CHANGED ON DISK");
			const kept = await call(mcp, "update_draft", { uid: await draftUid("b10 upd"), subject: "b10 upd 2" });
			assert.equal(kept.updated, true, JSON.stringify(kept));
			assert.deepEqual(kept.kept_attachments, [{ filename: "keep.bin", size: 8 }]);
			assert.equal(kept.attachments, undefined);
			assert.deepEqual(await attachmentsOf((await draft("b10 upd 2")).raw), [
				{ filename: "keep.bin", contentType: "application/octet-stream", content: Buffer.from("ORIGINAL") },
			]);

			const replaced = await call(mcp, "update_draft", {
				uid: await draftUid("b10 upd 2"),
				subject: "b10 upd 3",
				attachments: ["notes.txt", "keep.bin"],
			});
			assert.deepEqual(replaced.attachments, [
				{ name: "notes.txt", size: 20 },
				{ name: "keep.bin", size: 15 },
			]);
			assert.equal(replaced.kept_attachments, undefined);
			const three = await draft("b10 upd 3");
			assert.deepEqual(
				(await attachmentsOf(three.raw)).map((a) => [a.filename, a.content.toString()]),
				[
					["notes.txt", NOTES],
					["keep.bin", "CHANGED ON DISK"],
				],
			);
			assert.equal(textOf(three.parsed).trim(), "v1", "the body is kept");

			const removed = await call(mcp, "update_draft", { uid: three.uid, subject: "b10 upd 4", attachments: [] });
			assert.deepEqual(removed.attachments, []);
			assert.deepEqual(await attachmentsOf((await draft("b10 upd 4")).raw), []);
		});

		it("update_draft keeps an embedded image embedded and a mail client's attachment as stored", async () => {
			const related =
				'Content-Type: multipart/related; boundary="RR"\r\n\r\n--RR\r\nContent-Type: text/html\r\n\r\n<p>logo <img src="cid:logo1"></p>\r\n' +
				'--RR\r\nContent-Type: image/png\r\nContent-ID: <logo1>\r\nContent-Disposition: inline; filename="logo.png"\r\n' +
				"Content-Transfer-Encoding: base64\r\n\r\niVBORw0K\r\n--RR--";
			await appendRaw(
				port,
				L.drafts,
				"From: me@example.com\r\nTo: x@example.com\r\nSubject: b10 client draft\r\n" +
					mime("mixed", [related, filePart("kept.pdf", "KEPT-PDF", "application/pdf")]),
			);
			const res = await call(mcp, "update_draft", {
				uid: await draftUid("b10 client draft"),
				subject: "b10 client draft 2",
			});
			assert.deepEqual(res.kept_attachments, [
				{ filename: "logo.png", size: 6 },
				{ filename: "kept.pdf", size: 8 },
			]);
			const shown = await call(mcp, "get_draft", { uid: await draftUid("b10 client draft 2") });
			assert.deepEqual(
				shown.attachments.map((a) => [a.filename, a.content_type, a.embedded]),
				[
					["logo.png", "image/png", true],
					["kept.pdf", "application/pdf", undefined],
				],
			);
			const stored = withSubject(await inspect(port, L.drafts), "b10 client draft 2");
			assert.match(stored.raw, /cid:logo1/, "the stored HTML still points at the image");
			assert.ok(!stored.raw.includes("data:image"), "not turned into a data: URL");
		});

		it("update_draft: a list or [] keeps the image the HTML shows, and a new HTML without it drops it", async () => {
			const related =
				'Content-Type: multipart/related; boundary="RR"\r\n\r\n--RR\r\nContent-Type: text/html\r\n\r\n<p>logo <img src="cid:logo2"></p>\r\n' +
				'--RR\r\nContent-Type: image/png\r\nContent-ID: <logo2>\r\nContent-Disposition: inline; filename="logo.png"\r\n' +
				"Content-Transfer-Encoding: base64\r\n\r\niVBORw0K\r\n--RR--";
			await appendRaw(
				port,
				L.drafts,
				"From: me@example.com\r\nTo: x@example.com\r\nSubject: b10 shown\r\n" +
					mime("mixed", [related, filePart("old.pdf", "OLD-PDF", "application/pdf")]),
			);
			const parts = async (subject: string): Promise<(string | undefined)[][]> =>
				(await attachmentsOf((await draft(subject)).raw)).map((a) => [a.filename, a.content.toString("base64")]).sort();
			const replaced = await call(mcp, "update_draft", {
				uid: await draftUid("b10 shown"),
				subject: "b10 shown 2",
				attachments: ["notes.txt"],
			});
			assert.deepEqual(replaced.attachments, [{ name: "notes.txt", size: 20 }], JSON.stringify(replaced));
			assert.deepEqual(replaced.kept_attachments, [{ filename: "logo.png", size: 6 }]);
			assert.deepEqual(await parts("b10 shown 2"), [
				["logo.png", "iVBORw0K"],
				["notes.txt", Buffer.from(NOTES).toString("base64")],
			]);
			const shown = await call(mcp, "get_draft", { uid: await draftUid("b10 shown 2") });
			assert.equal(shown.attachments.find((a) => a.filename === "logo.png")?.embedded, true, "still embedded");

			const removed = await call(mcp, "update_draft", {
				uid: await draftUid("b10 shown 2"),
				subject: "b10 shown 3",
				attachments: [],
			});
			assert.deepEqual(removed.attachments, []);
			assert.deepEqual(removed.kept_attachments, [{ filename: "logo.png", size: 6 }]);
			assert.deepEqual(await parts("b10 shown 3"), [["logo.png", "iVBORw0K"]]);
			assert.match((await draft("b10 shown 3")).raw, /cid:logo2/);

			const newHtml = await call(mcp, "update_draft", {
				uid: await draftUid("b10 shown 3"),
				subject: "b10 shown 4",
				html: "<p>no logo</p>",
				signature: false,
				attachments: [],
			});
			assert.deepEqual(newHtml.attachments, []);
			assert.equal(newHtml.kept_attachments, undefined);
			assert.deepEqual(await parts("b10 shown 4"), []);
		});

		it("update_draft: an image stays only when the HTML links its whole Content-ID, as written or URL-decoded", async () => {
			const img = (cid: string, name: string): string =>
				`--RR\r\nContent-Type: image/png\r\nContent-ID: <${cid}>\r\nContent-Disposition: inline; filename="${name}"\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0K\r\n`;
			const related =
				'Content-Type: multipart/related; boundary="RR"\r\n\r\n--RR\r\nContent-Type: text/html\r\n\r\n' +
				`<p><img src="cid:logo1"><img src='cid:pic%40example.com'><img src="cid:paren(1)"><img src="cid:it's">` +
				`<img src='cid:pct%40verbatim'><img src=cid:un1 alt=x><span style="background: url(cid:bg1)">x</span></p>\r\n` +
				img("logo", "prefix.png") +
				img("logo1", "logo1.png") +
				img("pic@example.com", "pic.png") +
				img("paren(1)", "paren.png") +
				img("it's", "its.png") +
				img("pct%40verbatim", "pct.png") +
				img("un1", "un1.png") +
				img("bg1", "bg1.png") +
				"--RR--";
			await appendRaw(
				port,
				L.drafts,
				"From: me@example.com\r\nTo: x@example.com\r\nSubject: b10 cids\r\n" + mime("mixed", [related]),
			);
			const res = await call(mcp, "update_draft", {
				uid: await draftUid("b10 cids"),
				subject: "b10 cids 2",
				attachments: [],
			});
			const shown = ["logo1.png", "pic.png", "paren.png", "its.png", "pct.png", "un1.png", "bg1.png"];
			assert.deepEqual(
				res.kept_attachments,
				shown.map((filename) => ({ filename, size: 6 })),
				JSON.stringify(res),
			);
			assert.deepEqual(
				(await attachmentsOf((await draft("b10 cids 2")).raw)).map((a) => a.filename).sort(),
				[...shown].sort(),
			);
		});

		it("update_draft: a cid: link counts only in src=, href= and CSS url(), with entities, CSS escapes and nested parentheses read", async () => {
			const img = (cid: string, name: string): string =>
				`--RR\r\nContent-Type: image/png\r\nContent-ID: <${cid}>\r\nContent-Disposition: inline; filename="${name}"\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0K\r\n`;
			const html =
				'<style>.a { background: url( "cid:st1" ) }</style>' +
				'<p style="background: url(cid:nest(1))">a</p><p style="background:url(cid:esc\\(2\\))">b</p>' +
				'<p style="background: url(&quot;cid:q3&quot;)">c</p><img src="cid:amp&amp;2"><a href=\'cid:hr1\'>d</a>' +
				// Not links: prose, title=, name=, an alt that mentions src=
				'<p title="cid:title1" name=cid:name1 alt="src=cid:alt1">prose cid:prose1 and url(cid:prose2)</p>' +
				// Links in comments count (Outlook shows its conditional comments); a numeric reference to no character is U+FFFD
				'<!--[if mso]><img src="cid:mso1"><![endif]--><style>/* url(cid:cssc1) */</style>' +
				'<img src="cid:bad&#xD800;1"><img src="cid:zero&#0;1"><img src="cid:&#x41;ok">';
			const related =
				'Content-Type: multipart/related; boundary="RR"\r\n\r\n--RR\r\nContent-Type: text/html\r\n\r\n' +
				html +
				"\r\n" +
				img("st1", "st1.png") +
				img("nest(1)", "nest.png") +
				img("esc(2)", "esc.png") +
				img("q3", "q3.png") +
				img("amp&2", "amp.png") +
				img("hr1", "hr1.png") +
				img("title1", "title1.png") +
				img("name1", "name1.png") +
				img("alt1", "alt1.png") +
				img("prose1", "prose1.png") +
				img("prose2", "prose2.png") +
				img("mso1", "mso1.png") +
				img("cssc1", "cssc1.png") +
				img("bad&#xD800;1", "bad.png") +
				img("zero&#0;1", "zero.png") +
				img("Aok", "aok.png") +
				"--RR--";
			await appendRaw(
				port,
				L.drafts,
				"From: me@example.com\r\nTo: x@example.com\r\nSubject: b10 links\r\n" + mime("mixed", [related]),
			);
			const res = await call(mcp, "update_draft", {
				uid: await draftUid("b10 links"),
				subject: "b10 links 2",
				attachments: [],
			});
			const shown = [
				"st1.png",
				"nest.png",
				"esc.png",
				"q3.png",
				"amp.png",
				"hr1.png",
				"mso1.png",
				"cssc1.png",
				"aok.png",
			];
			assert.deepEqual(
				res.kept_attachments,
				shown.map((filename) => ({ filename, size: 6 })),
				JSON.stringify(res),
			);
		});

		it("update_draft keeps each stored part with the type and charset it declares, also unnamed, inline, encoded-name and empty ones", async () => {
			const latin = Buffer.from("caf\u00e9", "latin1");
			const part = (headers: string, content: string | Buffer): string =>
				`${headers}\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(content as string).toString("base64")}`;
			const raw =
				"From: me@example.com\r\nTo: x@example.com\r\nSubject: b10 kinds\r\n" +
				mime("mixed", [
					"Content-Type: text/plain; charset=utf-8\r\n\r\nthe body",
					part(
						'Content-Type: text/plain; charset=iso-8859-1\r\nContent-Disposition: attachment; filename="latin.txt"',
						latin,
					),
					filePart("photo.jpg", "NOT A JPEG"),
					filePart(null, "NO NAME", "application/pdf"),
					part("Content-Type: image/gif\r\nContent-Disposition: inline", "GIF89a"),
					part(
						"Content-Type: application/octet-stream\r\nContent-Disposition: attachment; filename*=UTF-8''r%C3%A9sum%C3%A9%20%E2%9C%93.bin",
						"R",
					),
					filePart("empty.bin", ""),
				]);
			await appendRaw(port, L.drafts, raw);
			const res = await call(mcp, "update_draft", { uid: await draftUid("b10 kinds"), subject: "b10 kinds 2" });
			assert.equal(res.updated, true, JSON.stringify(res));
			const stored = (await simpleParser((await draft("b10 kinds 2")).raw)).attachments.map((a) => {
				const type = a.headers.get("content-type") as StructuredHeader;
				return [a.filename, type.value, type.params.charset, a.contentDisposition, a.content.toString("latin1")];
			});
			assert.deepEqual(stored, [
				["latin.txt", "text/plain", "iso-8859-1", "attachment", "caf\u00e9"],
				["photo.jpg", "application/octet-stream", undefined, "attachment", "NOT A JPEG"],
				[undefined, "application/pdf", undefined, "attachment", "NO NAME"],
				[undefined, "image/gif", undefined, "inline", "GIF89a"],
				["r\u00e9sum\u00e9 \u2713.bin", "application/octet-stream", undefined, "attachment", "R"],
				["empty.bin", "application/octet-stream", undefined, "attachment", ""],
			]);
			assert.equal(textOf(await simpleParser((await draft("b10 kinds 2")).raw)).trim(), "the body");
		});

		it("send_draft sends the attachments as saved, reading no file, and refuses attachments", async () => {
			writeFileSync(join(outbox, "send.bin"), "AS SAVED");
			await call(mcp, "create_draft", {
				to: "r@example.com",
				subject: "b10 send draft",
				body: "x",
				attachments: ["send.bin"],
			});
			writeFileSync(join(outbox, "send.bin"), "REPLACED");
			const uid = await draftUid("b10 send draft");
			const before = smtp.received.length;
			assert.match(
				(await call(mcp, "send_draft", { uid, attachments: ["notes.txt"] })).error,
				/send_draft sends the draft as saved and takes no attachments/,
			);
			assert.equal(smtp.received.length, before, "nothing sent");
			const res = await call(mcp, "send_draft", { uid });
			assert.equal(res.sent, true, JSON.stringify(res));
			assert.deepEqual(
				(await attachmentsOf(lastSentRaw(smtp))).map((a) => [a.filename, a.content.toString()]),
				[["send.bin", "AS SAVED"]],
			);
		});
	});
}

describe("attachments: what is never attached (B10)", () => {
	let imap: MockImapServer;
	let port: number;
	let smtp: CapturingSmtp;
	let mcp: Client;
	let root: Root;
	let outbox: string;
	const drafts = async (): Promise<number> => (await inspect(port, LAYOUTS.gmail.drafts)).length;
	before(async () => {
		root = attachmentRoot();
		imap = await startImap("gmail");
		port = imap.address().port;
		smtp = await startSmtp();
		mcp = await connectMcp(envFor(port, { ATTACHMENT_DIR: root.dir, MAX_ATTACHMENT_BYTES: "1000", ...sendEnv(smtp) }));
		await call(mcp, "list_attachments");
		outbox = join(root.dir, "outbox");
		writeFileSync(join(outbox, "ok.txt"), "fine");
		writeFileSync(join(outbox, ".env"), "SECRET=1");
		writeFileSync(join(root.dir, "received", "inbound.txt"), "from a sender");
		writeFileSync(join(root.base, "secret.txt"), "TOP SECRET");
		mkdirSync(join(root.base, "outside"));
		writeFileSync(join(root.base, "outside", "deep.txt"), "TOP SECRET");
		mkdirSync(join(outbox, "sub"));
		writeFileSync(join(outbox, "sub", "deep.txt"), "x");
		symlinkSync(join(root.base, "outside"), join(outbox, "linkdir"), "junction");
		linkSync(join(root.base, "secret.txt"), join(outbox, "hard.txt"));
		writeFileSync(join(outbox, "big.bin"), "b".repeat(1001));
		writeFileSync(join(outbox, "max.bin"), "m".repeat(1000));
	});
	after(async () => {
		await mcp.close();
		await new Promise<void>((resolve) => smtp.server.close(resolve));
		await new Promise<void>((resolve) => imap.close(resolve));
		rmSync(root.base, { recursive: true, force: true });
	});

	/** Each value is refused by create_draft, send_email and update_draft with the message, and nothing is saved or sent. */
	async function refused(attachments: unknown, pattern: RegExp): Promise<void> {
		const draftsBefore = await drafts();
		const sentBefore = smtp.received.length;
		for (const tool of ["create_draft", "send_email", "update_draft"]) {
			const args =
				tool === "update_draft"
					? { uid: 1, subject: "no", attachments }
					: { to: "r@example.com", subject: "no", body: "x", attachments };
			const res = await call(mcp, tool, args);
			assert.match(res.error ?? JSON.stringify(res), pattern, `${tool} ${JSON.stringify(attachments)}`);
			const error = res.error ?? "";
			assert.ok(!error.includes(root.base) && !error.includes("TOP SECRET"), error);
		}
		assert.equal(await drafts(), draftsBefore, "nothing saved");
		assert.equal(smtp.received.length, sentBefore, "nothing sent");
	}

	it("refuses a path, a hidden or device name, and anything that is not a plain name", async () => {
		const notAName = (problem: string): RegExp =>
			new RegExp(
				`^Error: attachments\\[0\\] \\(.*\\) is not a file name in outbox/: ${problem}\\. Nothing was saved or sent\\.$`,
			);
		const slash = notAName("it has a / or \\\\: give the bare name, not a path");
		for (const name of [
			"../secret.txt",
			"..\\secret.txt",
			"C:\\x",
			"sub/deep.txt",
			"/etc/passwd",
			"\\\\server\\share\\x",
			"../../a/b/att/outbox/ok.txt",
		])
			await refused([name], slash);
		for (const name of ["C:x", "ok.txt:stream", "ok.txt::$DATA"])
			await refused([name], notAName('it has a ":" \\(a drive or a stream name\\)'));
		for (const name of [".env", ".ok.txt"])
			await refused([name], notAName("it starts with a dot \\(hidden files are never attached\\)"));
		for (const name of ["..", "."]) await refused([name], notAName("it is not a file name"));
		for (const name of ["CON", "con.txt", "NUL", "COM1.log", "COM\u00b9.log", "lpt9", "CON .txt"])
			await refused([name], notAName("it is a Windows device name"));
		for (const name of ["ok.txt.", "ok.txt "]) await refused([name], notAName("it ends with a dot or a space"));
		for (const name of ["a\nb", "ok\u0000.txt", "tab\t.txt", "x\ud800.txt"])
			await refused([name], notAName("it has a control character"));
		for (const name of ["a*b", "a?b", 'a"b', "a<b", "a|b"])
			await refused([name], notAName('it has one of <>"\\|\\?\\*'));
		await refused(["x".repeat(256)], notAName("it is longer than 255 characters"));
		await refused([""], notAName("it must be a non-empty file name"));
		await refused([42], /attachments\[0\] \(a number\) is not a file name/);
		await refused([null], /attachments\[0\] \(a null\) is not a file name/);
		await refused(["ok.txt", ["x"]], /attachments\[1\] \(a list\) is not a file name/);
		await refused("ok.txt", /attachments must be a list of file names in outbox\//);
	});

	it("refuses what is not a regular file of its own directly in outbox/", async () => {
		const esc = escapeRegExp;
		const outboxFile = (name: string, why: string): RegExp =>
			new RegExp(`^Error: outbox/${esc(name)} ${why}; nothing was saved or sent$`);
		await refused(["inbound.txt"], outboxFile("inbound.txt", "does not exist \\(see list_attachments\\)"));
		await refused(["nope.txt"], outboxFile("nope.txt", "does not exist \\(see list_attachments\\)"));
		await refused(["sub"], outboxFile("sub", "is a folder: only a file directly in outbox/ can be attached"));
		await refused(
			["linkdir"],
			outboxFile("linkdir", "is a symbolic link or junction: only a real file in outbox/ can be attached"),
		);
		await refused(
			["hard.txt"],
			outboxFile("hard.txt", "has 2 hard links: only a file with no other link can be attached"),
		);
		// A file symbolic link needs a privilege on Windows: tested where it can be made
		let fileLink = true;
		try {
			symlinkSync(join(root.base, "secret.txt"), join(outbox, "link.txt"), "file");
		} catch (err) {
			if (getErrorField(err, "code") !== "EPERM") throw err;
			fileLink = false;
		}
		if (fileLink)
			await refused(
				["link.txt"],
				outboxFile("link.txt", "is a symbolic link or junction: only a real file in outbox/ can be attached"),
			);
		assert.ok(fileLink || process.platform === "win32", "a file link can be made off Windows");
		// A good file before a bad one: still nothing saved or sent
		await refused(["ok.txt", "hard.txt"], /outbox\/hard\.txt has 2 hard links/);
	});

	it("refuses over the size and count limits, and the same file twice", async () => {
		await refused(
			["big.bin"],
			/^Error: outbox\/big\.bin is 1001 bytes; the most is 1000 bytes \(MAX_ATTACHMENT_BYTES\); nothing was saved or sent$/,
		);
		await refused(
			Array.from({ length: 11 }, (_, i) => `f${i}.txt`),
			/^Error: attachments takes at most 10 files \(got 11\); nothing was saved or sent$/,
		);
		await refused(["ok.txt", "ok.txt"], /^Error: attachments names "ok\.txt" twice; nothing was saved or sent$/);
		// A case variant is the same file where names ignore case (Windows, macOS), another name elsewhere
		const caseless = existsSync(join(outbox, "OK.TXT"));
		await refused(
			["ok.txt", "OK.TXT"],
			caseless ? /attachments names one file twice \("ok\.txt" and "OK\.TXT"\)/ : /outbox\/OK\.TXT does not exist/,
		);
		// Exactly at the limit, and ten files, are fine
		for (let i = 0; i < 9; i++) writeFileSync(join(outbox, `f${i}.txt`), `f${i}`);
		const ten = ["max.bin", ...Array.from({ length: 9 }, (_, i) => `f${i}.txt`)];
		const res = await call(mcp, "create_draft", {
			to: "r@example.com",
			subject: "b10 ten",
			body: "x",
			attachments: ten,
		});
		assert.deepEqual(
			res.attachments?.map((a) => a.name),
			ten,
			JSON.stringify(res),
		);
		assert.equal(res.attachments[0]?.size, 1000);
	});

	it("refuses when outbox/ is no longer the folder found at startup", async () => {
		const moved = join(root.base, "moved-outbox");
		renameSync(outbox, moved);
		symlinkSync(join(root.base, "outside"), outbox, "junction");
		try {
			await refused(
				["deep.txt"],
				/The attachment folder's outbox\/ is no longer the folder the server started with \(outbox is a symbolic link or junction; it must be a real folder\)/,
			);
		} finally {
			rmSync(outbox, { recursive: true, force: true });
			renameSync(moved, outbox);
		}
		assert.deepEqual(
			(
				await call(mcp, "create_draft", {
					to: "r@example.com",
					subject: "b10 back",
					body: "x",
					attachments: ["ok.txt"],
				})
			).attachments,
			[{ name: "ok.txt", size: 4 }],
		);
	});

	it("a body or html that is not text is refused: nodemailer never reads a path or fetches a URL", async () => {
		const secret = join(root.base, "secret.txt");
		const before = await drafts();
		for (const args of [
			{ body: { path: secret } },
			{ html: { path: secret } },
			{ body: { href: "http://127.0.0.1:9/" } },
		]) {
			const res = await call(mcp, "create_draft", { to: "r@example.com", subject: "b10 path", ...args });
			assert.match(
				res.error ?? JSON.stringify(res),
				/^Error: (body|html) must be text, not an object: give it as plain text \(a string\)$/,
			);
			assert.match(
				(await call(mcp, "send_email", { to: "r@example.com", subject: "b10 path", ...args })).error,
				/must be text/,
			);
			assert.match((await call(mcp, "update_draft", { uid: 1, ...args })).error, /must be text/);
		}
		assert.equal(await drafts(), before);
		assert.ok(
			(await inspect(port, LAYOUTS.gmail.drafts)).every(
				(m) => !m.raw.includes("TOP SECRET") && !m.raw.includes(Buffer.from("TOP SECRET").toString("base64")),
			),
		);
	});
});

describe("attachments: limits of a whole message, swaps and the read (B10)", () => {
	const roots: Root[] = [];
	let imap: MockImapServer;
	let port: number;
	let smtp: CapturingSmtp;
	before(async () => {
		imap = await startImap("gmail");
		port = imap.address().port;
		smtp = await startSmtp();
	});
	after(async () => {
		await new Promise<void>((resolve) => smtp.server.close(resolve));
		await new Promise<void>((resolve) => imap.close(resolve));
		for (const r of roots) rmSync(r.base, { recursive: true, force: true });
	});
	/** A config with ATTACHMENT_DIR at a fresh root (outbox/ made), `files` written there, and `hook` as config.outboxHook. */
	function setup(
		files: Record<string, string | Buffer>,
		{ hook, env = {} }: { hook?: OutboxHook; env?: Record<string, string> } = {},
	): { config: AccountConfig; outbox: string; base: string } {
		const r = attachmentRoot();
		roots.push(r);
		const config = loadConfig(envFor(port, { ATTACHMENT_DIR: r.dir, ...sendEnv(smtp), ...env })) as AccountConfig;
		mkdirSync(join(r.dir, "outbox"));
		mkdirSync(join(r.dir, "received"));
		for (const [name, content] of Object.entries(files)) writeFileSync(join(r.dir, "outbox", name), content);
		if (hook) config.outboxHook = hook;
		return { config, outbox: join(r.dir, "outbox"), base: r.base };
	}

	it("all files together over 25 MiB, or a message over 25 MiB once encoded, is refused", async () => {
		const half = Buffer.alloc(13 * 1024 * 1024, 0x61);
		const { config } = setup(
			{ "a.bin": half, "b.bin": half, "c.bin": Buffer.alloc(20 * 1024 * 1024, 0x62) },
			{ env: { MAX_ATTACHMENT_BYTES: String(100 * 1024 * 1024) } },
		);
		const mcp = await connectConfig(config);
		try {
			const sent = smtp.received.length;
			const two = await call(mcp, "send_email", {
				to: "r@example.com",
				subject: "big",
				body: "x",
				attachments: ["a.bin", "b.bin"],
			});
			assert.equal(
				two.error,
				`Error: outbox/b.bin is ${half.length} bytes; with the files before it the attachments come to over 26214400 bytes (25 MiB), the most one message carries; nothing was saved or sent`,
			);
			const encoded = await call(mcp, "create_draft", {
				to: "r@example.com",
				subject: "big",
				body: "x",
				attachments: ["c.bin"],
			});
			assert.match(
				encoded.error,
				/^Error: With its attachments the message is \d+ bytes \(base64 makes a file about a third larger\); the most is 26214400 bytes \(25 MiB\)\. Nothing was saved or sent\.$/,
			);
			assert.match(
				(await call(mcp, "send_email", { to: "r@example.com", subject: "big", body: "x", attachments: ["c.bin"] }))
					.error,
				/With its attachments the message is/,
			);
			assert.equal(smtp.received.length, sent, "nothing sent");
			assert.ok(!(await inspect(port, LAYOUTS.gmail.drafts)).some((m) => m.parsed.subject === "big"), "nothing saved");
		} finally {
			await mcp.close();
		}
	});

	it("a file swapped for another between the check and the open is refused", async () => {
		const hook: OutboxHook = (stage, name) => {
			if (stage === "checked" && name === "swap.txt") renameSync(join(outbox, "other.txt"), join(outbox, "swap.txt"));
		};
		const s = setup({ "swap.txt": "CHECKED", "other.txt": "SWAPPED IN" }, { hook });
		const outbox = s.outbox;
		const mcp = await connectConfig(s.config);
		try {
			const sent = smtp.received.length;
			const res = await call(mcp, "send_email", {
				to: "r@example.com",
				subject: "swap",
				body: "x",
				attachments: ["swap.txt"],
			});
			assert.equal(res.error, "Error: outbox/swap.txt changed while it was being checked; nothing was saved or sent");
			assert.equal(smtp.received.length, sent);
		} finally {
			await mcp.close();
		}
	});

	it("a name swapped for a link or junction between the check and the open is refused", async () => {
		const hook: OutboxHook = (stage, name) => {
			if (stage !== "checked" || name !== "swap.txt") return;
			rmSync(join(s.outbox, "swap.txt"));
			symlinkSync(join(s.base, "away"), join(s.outbox, "swap.txt"), "junction");
		};
		const s = setup({ "swap.txt": "CHECKED" }, { hook });
		mkdirSync(join(s.base, "away"));
		const mcp = await connectConfig(s.config);
		try {
			const res = await call(mcp, "create_draft", {
				to: "r@example.com",
				subject: "swap link",
				body: "x",
				attachments: ["swap.txt"],
			});
			// O_NOFOLLOW refuses the link where the platform has it; on Windows the handle is a folder
			assert.match(
				res.error,
				/^Error: outbox\/swap\.txt (is a symbolic link or junction|is not a regular file|changed while it was being checked)[:;]/,
			);
			assert.ok(!(await inspect(port, LAYOUTS.gmail.drafts)).some((m) => m.parsed.subject === "swap link"));
		} finally {
			await mcp.close();
		}
	});

	it("a file replaced after the checks: what is sent is the checked file, read once, never the replacement", async () => {
		let swapped = false;
		const opened: string[] = [];
		const hook: OutboxHook = (stage, name) => {
			if (stage !== "opened") return;
			opened.push(name);
			writeFileSync(join(s.outbox, "new.txt"), "REPLACEMENT");
			try {
				renameSync(join(s.outbox, "new.txt"), join(s.outbox, name));
				swapped = true;
			} catch (err) {
				// Windows refuses to replace a file that is open
				if (process.platform !== "win32" || getErrorField(err, "code") !== "EPERM") throw err;
			}
		};
		const s = setup({ "live.txt": "CHECKED CONTENT" }, { hook });
		const mcp = await connectConfig(s.config);
		try {
			const res = await call(mcp, "send_email", {
				to: "r@example.com",
				subject: "replaced",
				body: "x",
				attachments: ["live.txt"],
			});
			assert.equal(res.sent, true, JSON.stringify(res));
			assert.ok(swapped || process.platform === "win32", "the replacement happened");
			assert.deepEqual(opened, ["live.txt"], "read once: the send and its Sent copy are built from the same bytes");
			assert.deepEqual(
				(await attachmentsOf(lastSentRaw(smtp))).map((a) => a.content.toString()),
				["CHECKED CONTENT"],
			);
			const copy = withSubject(await inspect(port, LAYOUTS.gmail.sent), "replaced");
			assert.deepEqual(
				(await attachmentsOf(copy.raw)).map((a) => a.content.toString()),
				["CHECKED CONTENT"],
			);
		} finally {
			await mcp.close();
		}
	});

	it("a file removed between the check and the open, or changed while it is read, is refused; an empty file is attached", async () => {
		let mode: "remove" | "grow" | "cut" | undefined;
		const hook: OutboxHook = (stage, name) => {
			if (mode === "remove" && stage === "checked") rmSync(join(s.outbox, name));
			if (mode === "grow" && stage === "opened") appendFileSync(join(s.outbox, name), " AND MORE");
			if (mode === "cut" && stage === "opened") truncateSync(join(s.outbox, name), 2);
		};
		const s = setup({ "gone.txt": "x", "grow.txt": "GROWING", "cut.txt": "CUT ME", "empty.txt": "" }, { hook });
		const mcp = await connectConfig(s.config);
		try {
			const sent = smtp.received.length;
			mode = "remove";
			assert.equal(
				(
					await call(mcp, "send_email", {
						to: "r@example.com",
						subject: "b10 change",
						body: "x",
						attachments: ["gone.txt"],
					})
				).error,
				"Error: outbox/gone.txt does not exist (see list_attachments); nothing was saved or sent",
			);
			for (const name of ["grow.txt", "cut.txt"]) {
				mode = name === "grow.txt" ? "grow" : "cut";
				const res = await call(mcp, "send_email", {
					to: "r@example.com",
					subject: "b10 change",
					body: "x",
					attachments: [name],
				});
				assert.equal(
					res.error,
					`Error: outbox/${name} changed while it was being read (its size is not the one checked); nothing was saved or sent`,
					JSON.stringify(res),
				);
			}
			assert.equal(smtp.received.length, sent, "nothing sent");
			mode = undefined;
			const empty = await call(mcp, "create_draft", {
				to: "r@example.com",
				subject: "b10 empty",
				body: "x",
				attachments: ["empty.txt"],
			});
			assert.deepEqual(empty.attachments, [{ name: "empty.txt", size: 0 }], JSON.stringify(empty));
			const saved = withSubject(await inspect(port, LAYOUTS.gmail.drafts), "b10 empty");
			assert.deepEqual(
				(await attachmentsOf(saved.raw)).map((a) => [a.filename, a.content.length]),
				[["empty.txt", 0]],
			);
		} finally {
			await mcp.close();
		}
	});

	it("a second name for one file is refused before it is read; a short 8.3 name is checked by the real name", async () => {
		const opened: string[] = [];
		const s = setup(
			{ "ok.txt": "fine", ".b10hidden": "HIDDEN", "averylongname.txt": "LONG" },
			{ hook: (stage, name) => stage === "opened" && opened.push(name) },
		);
		const mcp = await connectConfig(s.config);
		try {
			const twice = await call(mcp, "create_draft", {
				to: "r@example.com",
				subject: "b10 twice",
				body: "x",
				attachments: ["ok.txt", "OK.TXT"],
			});
			if (existsSync(join(s.outbox, "OK.TXT"))) {
				assert.equal(
					twice.error,
					'Error: attachments names one file twice ("ok.txt" and "OK.TXT"); nothing was saved or sent',
				);
				assert.deepEqual(opened, ["ok.txt"], "the second name is never read");
				// Attached by a case variant: under the file's own name
				const variant = await call(mcp, "create_draft", {
					to: "r@example.com",
					subject: "b10 variant",
					body: "x",
					attachments: ["OK.TXT"],
				});
				assert.deepEqual(
					variant.attachments,
					[{ name: "OK.TXT", attached_as: "ok.txt", size: 4 }],
					"the real name is reported too",
				);
				const saved = withSubject(await inspect(port, LAYOUTS.gmail.drafts), "b10 variant");
				assert.deepEqual(
					(await attachmentsOf(saved.raw)).map((a) => a.filename),
					["ok.txt"],
				);
			} else {
				assert.match(twice.error, /^Error: outbox\/OK\.TXT does not exist/);
			}
			// Windows makes short names where 8.3 names are on: .b10hidden is B10HID~1, averylongname.txt is AVERYL~1.TXT
			const hidden = await call(mcp, "create_draft", {
				to: "r@example.com",
				subject: "b10 short",
				body: "x",
				attachments: ["B10HID~1"],
			});
			const long = await call(mcp, "create_draft", {
				to: "r@example.com",
				subject: "b10 short",
				body: "x",
				attachments: ["AVERYL~1.TXT"],
			});
			if (existsSync(join(s.outbox, "B10HID~1"))) {
				assert.equal(
					hidden.error,
					'Error: outbox/B10HID~1 is another name for ".b10hidden", which can\'t be attached: it starts with a dot (hidden files are never attached); nothing was saved or sent',
				);
				assert.deepEqual(
					long.attachments,
					[{ name: "AVERYL~1.TXT", attached_as: "averylongname.txt", size: 4 }],
					JSON.stringify(long),
				);
				const saved = withSubject(await inspect(port, LAYOUTS.gmail.drafts), "b10 short");
				assert.deepEqual(
					(await attachmentsOf(saved.raw)).map((a) => [a.filename, a.content.toString()]),
					[["averylongname.txt", "LONG"]],
				);
			} else {
				assert.match(hidden.error, /^Error: outbox\/B10HID~1 does not exist/);
				assert.match(long.error, /^Error: outbox\/AVERYL~1\.TXT does not exist/);
			}
			assert.ok(
				!(await inspect(port, LAYOUTS.gmail.drafts)).some(
					(m) => m.raw.includes("HIDDEN") || m.raw.includes(Buffer.from("HIDDEN").toString("base64")),
				),
			);
		} finally {
			await mcp.close();
		}
	});

	it("send_email without ALLOW_SEND reads no file", async () => {
		const opened: string[] = [];
		const s = setup(
			{ "ok.txt": "x" },
			{ hook: (stage, name) => opened.push(`${stage}:${name}`), env: { ALLOW_SEND: "false" } },
		);
		const mcp = await connectConfig(s.config);
		try {
			assert.match(
				(await call(mcp, "send_email", { to: "r@example.com", subject: "s", body: "b", attachments: ["ok.txt"] }))
					.error,
				/Sending is disabled/,
			);
			const { handlers } = await import("../src/lib/server.ts");
			await assert.rejects(
				handlers.send_email(s.config, { to: "r@example.com", subject: "s", attachments: ["ok.txt"] }),
				/Sending is disabled/,
			);
			assert.deepEqual(opened, []);
			assert.ok((await listedTool(mcp, "create_draft")).inputSchema.properties.attachments, "drafts still take them");
		} finally {
			await mcp.close();
		}
	});

	it("without ATTACHMENT_DIR the parameter is absent and refused", async () => {
		const mcp = await connectMcp(envFor(port, sendEnv(smtp)));
		try {
			for (const name of ["create_draft", "update_draft", "send_email"] as const) {
				assert.equal((await listedTool(mcp, name)).inputSchema.properties.attachments, undefined, name);
			}
			const before = smtp.received.length;
			const disabled = "Error: Attachments are disabled on this server (set ATTACHMENT_DIR to the folder for them).";
			for (const attachments of [["ok.txt"], []]) {
				assert.equal(
					(await call(mcp, "create_draft", { to: "r@example.com", subject: "no dir", body: "x", attachments })).error,
					disabled,
				);
				assert.equal(
					(await call(mcp, "send_email", { to: "r@example.com", subject: "no dir", body: "x", attachments })).error,
					disabled,
				);
				assert.equal((await call(mcp, "update_draft", { uid: 1, subject: "no dir", attachments })).error, disabled);
			}
			assert.equal(smtp.received.length, before);
			assert.ok(!(await inspect(port, LAYOUTS.gmail.drafts)).some((m) => m.parsed.subject === "no dir"));
			// attachments: null counts as not given
			assert.equal(
				(await call(mcp, "create_draft", { to: "r@example.com", subject: "null ok", body: "x", attachments: null }))
					.created,
				true,
			);
		} finally {
			await mcp.close();
		}
	});
});

describe("2.1.1: what counts as an attachment (CO1)", () => {
	const head = (n: number): string =>
		`From: s@example.com\r\nTo: me@example.com\r\nSubject: co1 ${n}\r\nMessage-ID: <co1-${n}@example.com>\r\n`;
	const sig = (type: string, name: string): string =>
		`Content-Type: ${type}; name="${name}"\r\nContent-Disposition: attachment; filename="${name}"\r\nContent-Transfer-Encoding: base64\r\n\r\nU0lH`;
	const signed = (inner: string, sigPart: string): string =>
		'MIME-Version: 1.0\r\nContent-Type: multipart/signed; protocol="application/pkcs7-signature"; micalg=sha-256; boundary="SS"\r\n\r\n' +
		`--SS\r\n${inner}\r\n--SS\r\n${sigPart}\r\n--SS--\r\n`;
	const inbox = (): MockFolder => ({
		messages: [
			// 1: body, a PDF, then a mailing list's footer (text/plain, no filename)
			{
				raw:
					head(1) +
					mime("mixed", [
						"Content-Type: text/plain\r\n\r\nHello",
						filePart("a.pdf", "PDF", "application/pdf"),
						"Content-Type: text/plain\r\n\r\n-- list footer",
					]),
			},
			// 2: Apple Mail: HTML, an inline image with a filename, more HTML
			{
				raw:
					head(2) +
					mime("mixed", [
						"Content-Type: text/html\r\n\r\n<p>one</p>",
						'Content-Type: image/png; name="i.png"\r\nContent-Disposition: inline; filename="i.png"\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0K',
						"Content-Type: text/html\r\n\r\n<p>two</p>",
					]),
			},
			// 3: S/MIME signed text, no attachment
			{
				raw:
					head(3) + signed("Content-Type: text/plain\r\n\r\nsigned", sig("application/pkcs7-signature", "smime.p7s")),
			},
			// 4: OpenPGP signed, with a real attachment inside
			{
				raw:
					head(4) +
					signed(
						`Content-Type: multipart/mixed; boundary="II"\r\n\r\n--II\r\nContent-Type: text/plain\r\n\r\nx\r\n--II\r\n${filePart("b.zip", "ZIP", "application/zip")}\r\n--II--`,
						sig("application/pgp-signature", "signature.asc"),
					),
			},
			// 5: only a body and a footer
			{
				raw: head(5) + mime("mixed", ["Content-Type: text/plain\r\n\r\nHi", "Content-Type: text/plain\r\n\r\nfooter"]),
			},
		],
	});
	let imap: MockImapServer;
	let mcp: Client;
	let root: Root;
	before(async () => {
		root = attachmentRoot();
		imap = hoodiecrow({
			storage: { INBOX: inbox(), "": { separator: "/", folders: {} } },
			plugins: LAYOUTS.gmail.plugins,
		});
		await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
		mcp = await connectMcp(envFor(imap.address().port, { ATTACHMENT_DIR: root.dir }));
	});
	after(async () => {
		await mcp.close();
		await new Promise<void>((resolve) => imap.close(resolve));
		rmSync(root.base, { recursive: true, force: true });
	});

	it("a footer text part, split HTML and a signature are listed with their index but are not attachments", async () => {
		const list = (await call(mcp, "list_emails", { previews: false })).messages;
		const has = Object.fromEntries(list.map((m) => [m.subject, m.has_attachments]));
		assert.deepEqual(has, { "co1 1": true, "co1 2": true, "co1 3": false, "co1 4": true, "co1 5": false });
		const one = await call(mcp, "get_email", { uid: 1 });
		assert.deepEqual(
			one.attachments.map((a) => [a.index, a.filename, a.body_part]),
			[
				[0, "a.pdf", undefined],
				[1, undefined, true],
			],
			"the PDF keeps index 0",
		);
		const two = await call(mcp, "get_email", { uid: 2, include_html: true });
		assert.deepEqual(
			two.attachments.map((a) => [a.index, a.filename ?? null, a.body_part ?? false]),
			[
				[0, "i.png", false],
				[1, null, true],
			],
		);
		const three = await call(mcp, "get_email", { uid: 3 });
		assert.deepEqual(
			three.attachments.map((a) => [a.index, a.filename, a.signature]),
			[[0, "smime.p7s", true]],
		);
		const four = await call(mcp, "get_email", { uid: 4 });
		assert.deepEqual(
			four.attachments.map((a) => [a.index, a.filename, a.signature ?? false]),
			[
				[0, "b.zip", false],
				[1, "signature.asc", true],
			],
		);
		const searched = await call(mcp, "search_emails", { has_attachment: false, previews: false });
		assert.deepEqual(searched.messages.map((m) => m.subject).sort(), ["co1 3", "co1 5"]);
	});

	it("download_attachment without index saves only real attachments; a signature or footer still by index", async () => {
		assert.deepEqual(
			(await call(mcp, "download_attachment", { uid: 1 })).map((r) => r.saved_as),
			["received/a.pdf"],
		);
		assert.deepEqual(
			(await call(mcp, "download_attachment", { uid: 4 })).map((r) => r.saved_as),
			["received/b.zip"],
		);
		assert.match(
			(await call(mcp, "download_attachment", { uid: 3 })).error,
			/has no attachments to save \(only embedded images, body text parts, a signature or a bounce's report: give index to save one\)/,
		);
		assert.deepEqual(
			(await call(mcp, "download_attachment", { uid: 3, index: 0 })).map((r) => r.saved_as),
			["received/smime.p7s"],
		);
		assert.deepEqual(
			(await call(mcp, "download_attachment", { uid: 1, index: 1 })).map((r) => r.saved_as),
			["received/attachment-1.txt"],
		);
	});
});

describe("2.1.1: saved attachments: executable types, Mark-of-the-Web, quotas and the write (FS1, FS2, FS3, FS8)", () => {
	const head = (n: number): string =>
		`From: s@example.com\r\nTo: me@example.com\r\nSubject: fs ${n}\r\nMessage-ID: <fs-${n}@example.com>\r\n`;
	const inbox = (): MockFolder => ({
		messages: [
			// 1: no filename with an executable Content-Type; a double extension; a macro document; a PDF; no filename, JavaScript
			{
				raw:
					head(1) +
					mime("mixed", [
						"Content-Type: text/plain\r\n\r\nFiles",
						filePart(null, "MZ-EXE", "application/x-msdownload"),
						filePart("invoice.pdf.exe", "MZ", "application/pdf"),
						filePart("budget.XLSM", "macro", "application/vnd.ms-excel.sheet.macroEnabled.12"),
						filePart("report.pdf", "PDF", "application/pdf"),
						filePart(null, "JS", "application/javascript"),
					]),
			},
			// 2: three 10-byte files
			{
				raw:
					head(2) +
					mime("mixed", [
						"Content-Type: text/plain\r\n\r\nQ",
						filePart("q1.bin", "0123456789"),
						filePart("q2.bin", "abcdefghij"),
						filePart("q3.bin", "ABCDEFGHIJ"),
					]),
			},
		],
	});
	const roots: Root[] = [];
	let imap: MockImapServer;
	let port: number;
	before(async () => {
		imap = hoodiecrow({
			storage: { INBOX: inbox(), "": { separator: "/", folders: {} } },
			plugins: LAYOUTS.gmail.plugins,
		});
		await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
		port = imap.address().port;
	});
	after(async () => {
		await new Promise<void>((resolve) => imap.close(resolve));
		for (const r of roots) rmSync(r.base, { recursive: true, force: true });
	});
	/** An MCP client with ATTACHMENT_DIR at a fresh root; `tweak(config, root)` may set test hooks. */
	async function client(
		env: Record<string, string> = {},
		tweak?: (config: AccountConfig, root: Root) => void,
	): Promise<{ mcp: Client; r: Root; received: (name: string) => string }> {
		const r = attachmentRoot();
		roots.push(r);
		const config = loadConfig(envFor(port, { ATTACHMENT_DIR: r.dir, ...env })) as AccountConfig;
		tweak?.(config, r);
		return { mcp: await connectConfig(config), r, received: (name): string => join(r.dir, "received", name) };
	}

	it("never derives an executable extension from Content-Type; keeps the sender's, flagged risky", async () => {
		const { mcp, received } = await client();
		try {
			const res = await call(mcp, "download_attachment", { uid: 1 });
			assert.deepEqual(
				res.map((x) => [x.saved_as, x.risky ?? false]),
				[
					["received/attachment-0", false],
					["received/invoice.pdf.exe", true],
					["received/budget.XLSM", true],
					["received/report.pdf", false],
					["received/attachment-4", false],
				],
			);
			assert.equal(readFileSync(received("attachment-0"), "utf8"), "MZ-EXE");
			const { safeFileName, riskyName } = await import("../src/lib/fileNames.ts");
			assert.equal(safeFileName(undefined, 2, "application/x-msdownload"), "attachment-2");
			assert.equal(safeFileName(undefined, 2, "application/x-sh"), "attachment-2");
			assert.equal(
				safeFileName(undefined, 2, "application/pdf"),
				"attachment-2.pdf",
				"a safe type keeps its extension",
			);
			for (const n of ["a.exe", "A.LNK", "x.pdf.js", "m.docm", "l.library-ms", "s.url", "h.hta", "p.ps1"])
				assert.equal(riskyName(n), true, n);
			for (const n of ["a.pdf", "exe", "notes.txt", "x.exe.pdf", "archive.tar.gz"])
				assert.equal(riskyName(n), false, n);
			// The 97-2003 Office formats hold macros as .docm does; the macro-free 2007 formats don't.
			for (const n of ["old.doc", "old.XLS", "old.ppt", "t.dot", "t.xlt", "t.pot", "s.pps"])
				assert.equal(riskyName(n), true, n);
			for (const n of ["new.docx", "new.xlsx", "new.pptx"]) assert.equal(riskyName(n), false, n);
			// The endings of 3.0's audit, then some of each vendor's list (R3.0a)
			const endings =
				"diagcab msu sct xbap vb shb ade mde accde accdb mdb slk iqy rdp one theme website pyz pyc appimage webloc inetloc " +
				"fileloc mobileconfig vsix xlw wbk search-ms msh1xml printerexport vsdm afploc osax sparseimage swf WEBSITE Rdp";
			for (const ending of endings.split(" ")) assert.equal(riskyName(`file.pdf.${ending}`), true, ending);
			for (const n of [
				"a.pdf",
				"a.csv",
				"a.zip",
				"a.txt",
				"a.jpg",
				"a.html",
				"a.eml",
				"a.ics",
				"a.vsdx",
				"a.crt",
				"a.cdr",
				"a.mat",
				"a.out",
			])
				assert.equal(riskyName(n), false, n);
			assert.equal(safeFileName(undefined, 4, "application/vnd.ms-excel"), "attachment-4", "no .xls from Content-Type");
			assert.equal(safeFileName(undefined, 4, "application/msword"), "attachment-4", "no .doc from Content-Type");
			if (process.platform === "win32") {
				// Mark-of-the-Web: the Internet zone, so SmartScreen and Office's Protected View and macro block apply.
				for (const name of ["attachment-0", "invoice.pdf.exe", "report.pdf"]) {
					assert.match(
						readFileSync(`${received(name)}:Zone.Identifier`, "latin1"),
						/^\[ZoneTransfer\]\r\nZoneId=3\r\n$/,
						name,
					);
				}
				assert.ok(
					res.every((x) => x.mark_failed === undefined),
					JSON.stringify(res),
				);
			}
		} finally {
			await mcp.close();
		}
	});

	it("macOS: the quarantine attribute through /usr/bin/xattr; a failure is reported, the file still saved", async () => {
		const { markFromInternet } = await import("../src/lib/attachmentFolder.ts");
		type ExecFile = NonNullable<NonNullable<AccountConfig["markOptions"]>["execFile"]>;
		const calls: { file: string; args: readonly string[]; options: { shell?: unknown; env?: NodeJS.ProcessEnv } }[] =
			[];
		const exec = (fail: boolean): ExecFile =>
			((file: string, args: string[], options: object, cb: (err: (Error & { code: number }) | null) => void): void => {
				calls.push({ file, args, options });
				setImmediate(() => cb(fail ? Object.assign(new Error("x"), { code: 1 }) : null));
			}) as ExecFile;
		assert.equal(await markFromInternet("/m/received/x.pdf", { platform: "darwin", execFile: exec(false) }), true);
		assert.equal(at(calls, 0).file, "/usr/bin/xattr");
		assert.deepEqual(at(calls, 0).args.slice(0, 2), ["-w", "com.apple.quarantine"]);
		assert.match(at(at(calls, 0).args, 2), /^0081;[0-9a-f]+;imap-email-mcp;$/);
		assert.equal(at(calls, 0).args[3], "/m/received/x.pdf");
		assert.equal(at(calls, 0).options.shell, undefined);
		assert.equal(
			await markFromInternet("/m/x", { platform: "darwin", execFile: exec(true) }),
			"the quarantine attribute could not be set (exit 1)",
		);
		assert.equal(await markFromInternet("/m/x", { platform: "linux" }), false, "no such mark on Linux");
		// The child gets the environment without its passwords, as the credential reader's does.
		const passwords = ["IMAP_PASSWORD", "SMTP_PASSWORD", "IMAP_1_PASSWORD", "IMAP_2_SMTP_PASSWORD"];
		const before = { ...process.env };
		try {
			for (const name of [...passwords, "SWEEP_OTHER"]) process.env[name] = "secret-of-the-test";
			await markFromInternet("/m/x", { platform: "darwin", execFile: exec(false) });
		} finally {
			for (const name of [...passwords, "SWEEP_OTHER"]) {
				if (before[name] === undefined) delete process.env[name];
				else process.env[name] = before[name];
			}
		}
		const env = calls.at(-1)?.options.env;
		assert.ok(env, "the child would get the whole environment");
		assert.deepEqual(
			Object.keys(env).filter((name) => env[name] === "secret-of-the-test"),
			["SWEEP_OTHER"],
		);
		const { mcp, received } = await client({}, (config) => {
			config.markOptions = { platform: "darwin", execFile: exec(true) };
		});
		try {
			const [res] = await call(mcp, "download_attachment", { uid: 1, index: 3 });
			assert.deepEqual(res, {
				index: 3,
				filename: "report.pdf",
				saved_as: "received/report.pdf",
				size: 3,
				mark_failed: "the quarantine attribute could not be set (exit 1)",
			});
			assert.equal(readFileSync(received("report.pdf"), "utf8"), "PDF");
		} finally {
			await mcp.close();
		}
	});

	it("Windows: a mark that can't be written leaves no empty stream, and the file as it was", async () => {
		// With platform win32 given, other systems write the same name as an ordinary file beside it.
		const { markFromInternet } = await import("../src/lib/attachmentFolder.ts");
		const r = attachmentRoot();
		roots.push(r);
		const file = join(r.dir, "x.pdf");
		const stream = `${file}:Zone.Identifier`;
		writeFileSync(file, "PDF");
		const original = fs.writeSync;
		fs.writeSync = () => {
			throw Object.assign(new Error("ENOSPC: simulated"), { code: "ENOSPC" });
		};
		syncBuiltinESMExports();
		let failed: string | boolean;
		try {
			failed = await markFromInternet(file, { platform: "win32" });
		} finally {
			fs.writeSync = original;
			syncBuiltinESMExports();
		}
		assert.equal(failed, "the Zone.Identifier mark could not be written (ENOSPC)");
		assert.throws(() => readFileSync(stream), { code: "ENOENT" }, "no stream left");
		assert.equal(readFileSync(file, "utf8"), "PDF");
		assert.equal(await markFromInternet(file, { platform: "win32" }), true);
		assert.equal(readFileSync(stream, "latin1"), "[ZoneTransfer]\r\nZoneId=3\r\n");
	});

	it("a save that throws fails only its own entry: the files saved before and after it are listed", async () => {
		// markOptions (a test hook) is read after a file is written: null makes that attachment's save throw.
		let reads = 0;
		const { mcp, received } = await client({}, (config) =>
			Object.defineProperty(config, "markOptions", {
				get: () => (++reads === 2 ? null : { platform: "linux" }),
			}),
		);
		try {
			const res = await call(mcp, "download_attachment", { uid: 2 });
			assert.ok(!res.error, res.error);
			assert.deepEqual(
				[res[0], res[2]],
				[
					{ index: 0, filename: "q1.bin", saved_as: "received/q1.bin", size: 10 },
					{ index: 2, filename: "q3.bin", saved_as: "received/q3.bin", size: 10 },
				],
			);
			const { failed, ...rest } = at(res, 1);
			assert.deepEqual(rest, { index: 1, filename: "q2.bin" });
			assert.match(
				failed,
				/^unexpected error \(.*null.*\): the file may have been saved, so look in received\/ before trying again$/,
			);
			assert.equal(readFileSync(received("q2.bin"), "utf8"), "abcdefghij", "as the entry says, it may be there");
		} finally {
			await mcp.close();
		}
	});

	it("a save that throws an error with no text still gives a reason", async () => {
		const { mcp } = await client({}, (config) =>
			Object.defineProperty(config, "markOptions", {
				get: () => {
					throw new Error("");
				},
			}),
		);
		try {
			const res = await call(mcp, "download_attachment", { uid: 2, index: 0 });
			assert.match(at(res, 0).failed, /^unexpected error \(no error text\): the file may have been saved/);
		} finally {
			await mcp.close();
		}
	});

	it("a folder found changed part-way stops the call: the rest isn't tried, and what was saved is listed (B95)", async () => {
		let isNextRefused = false;
		const { mcp, r } = await client({}, (config) =>
			Object.defineProperty(config, "markOptions", {
				// Read once a file is written: the next look at received/ fails, and only that one.
				get: () => {
					isNextRefused = true;
					return { platform: "linux" };
				},
			}),
		);
		const original = fs.lstatSync;
		const lstatSync = (path: string, ...rest: []): unknown => {
			if (isNextRefused && basename(path) === "received") {
				isNextRefused = false;
				throw Object.assign(new Error("EIO: simulated"), { code: "EIO" });
			}
			return original(path, ...rest);
		};
		Object.assign(fs, { lstatSync });
		syncBuiltinESMExports();
		let res: Reply<"download_attachment">;
		try {
			res = await call(mcp, "download_attachment", { uid: 2 });
		} finally {
			Object.assign(fs, { lstatSync: original });
			syncBuiltinESMExports();
			await mcp.close();
		}
		assert.equal(at(res, 0).saved_as, "received/q1.bin");
		const why = /^The attachment folder's received\/ is no longer the folder .* \(received can't be read \(EIO\)\)/;
		assert.match(at(res, 1).failed, why);
		assert.equal(at(res, 2).failed, at(res, 1).failed);
		assert.deepEqual(readdirSync(join(r.dir, "received")), ["q1.bin"]);
	});

	it("AttachmentFolder's check refuses when it fails in a way it can't name", async () => {
		const { AttachmentFolder } = await import("../src/lib/attachmentFolder.ts");
		for (const thrown of [undefined, null, {}, new Error("")]) {
			// Its other paths are never read: the first read throws.
			const paths = {
				get rootPath(): string {
					throw thrown;
				},
			} as ConstructorParameters<typeof AttachmentFolder>[0];
			assert.throws(
				() => new AttachmentFolder(paths).check("received"),
				(err) => err instanceof FolderChanged && /started with \(it could not be checked\)/.test(err.message),
			);
		}
	});

	it("calls at the same time stay under MAX_RECEIVED_BYTES together (R3.0a)", async () => {
		const { mcp, r } = await client({ MAX_RECEIVED_BYTES: "25" });
		try {
			const all = await Promise.all([0, 1, 2].map((index) => call(mcp, "download_attachment", { uid: 2, index })));
			const results = all.flat();
			assert.equal(results.filter((x) => x.saved_as).length, 2, JSON.stringify(results));
			assert.match(
				results.find((x) => x.refused)?.refused ?? "",
				/^received\/ holds 20 bytes and this is 10; the most/,
			);
			assert.equal(readdirSync(join(r.dir, "received")).length, 2);
			// A file taken away makes room again.
			rmSync(join(r.dir, "received", readdirSync(join(r.dir, "received"))[0] as string));
			assert.ok(at(await call(mcp, "download_attachment", { uid: 2, index: 0 }), 0).saved_as);
		} finally {
			await mcp.close();
		}
	});

	it("MAX_RECEIVED_BYTES caps what received/ holds; a call saves at most its byte cap; and at most the file count", async () => {
		const full = await client({ MAX_RECEIVED_BYTES: "25" });
		try {
			const res = await call(full.mcp, "download_attachment", { uid: 2 });
			assert.deepEqual(
				res.map((x) => x.saved_as ?? null),
				["received/q1.bin", "received/q2.bin", null],
			);
			assert.equal(
				at(res, 2).refused,
				"received/ holds 20 bytes and this is 10; the most it holds is 25 bytes (MAX_RECEIVED_BYTES): remove files from received/ first",
			);
			assert.deepEqual(readdirSync(join(full.r.dir, "received")).sort(), ["q1.bin", "q2.bin"]);
			assert.match(
				(await listedTool(full.mcp, "download_attachment")).description,
				/over 25 bytes \(MAX_RECEIVED_BYTES\)/,
			);
		} finally {
			await full.mcp.close();
		}
		const perCall = await client({}, (config) => {
			config.downloadCallBytes = 15;
		});
		try {
			const res = await call(perCall.mcp, "download_attachment", { uid: 2 });
			assert.deepEqual(
				res.map((x) => x.saved_as ?? null),
				["received/q1.bin", null, null],
			);
			assert.equal(
				at(res, 1).refused,
				"this call saved 10 bytes already; one call saves at most 15 bytes: save it in another call (with index)",
			);
			assert.deepEqual(
				(await call(perCall.mcp, "download_attachment", { uid: 2, index: 1 })).map((x) => x.saved_as),
				["received/q2.bin"],
				"the next call saves it",
			);
		} finally {
			await perCall.mcp.close();
		}
		const files = await client({}, (config, r) => {
			mkdirSync(join(r.dir, "received"));
			for (let i = 0; i < 3; i++) writeFileSync(join(r.dir, "received", `old${i}`), "x");
			config.maxReceivedFiles = 3;
		});
		try {
			const [res] = await call(files.mcp, "download_attachment", { uid: 2, index: 0 });
			assert.equal(res?.refused, "received/ holds 3 files; the most is 3: remove some first");
		} finally {
			await files.mcp.close();
		}
		const { validateConfig } = await import("../src/lib/config.ts");
		assert.equal((loadConfig(envFor(1)) as AccountConfig).maxReceivedBytes, 1073741824, "default 1 GiB");
		assert.deepEqual(validateConfig(loadConfig(envFor(1, { MAX_RECEIVED_BYTES: "lots" }))), [
			'MAX_RECEIVED_BYTES must be a positive whole number (got "lots")',
		]);
	});

	it("a call lists received/ once for its quota, not twice per attachment, and counts its own saves forward", async () => {
		const { mcp, r } = await client({ MAX_RECEIVED_BYTES: "25" });
		const original = fs.readdirSync;
		let listed = 0;
		fs.readdirSync = ((path: string, ...rest: []): string[] => {
			if (String(path).endsWith("received")) listed++;
			return original(path, ...rest);
		}) as typeof original;
		syncBuiltinESMExports();
		let res: Reply<"download_attachment">;
		try {
			res = await call(mcp, "download_attachment", { uid: 2 });
		} finally {
			fs.readdirSync = original;
			syncBuiltinESMExports();
			await mcp.close();
		}
		assert.deepEqual(
			res.map((x) => x.saved_as ?? x.refused),
			[
				"received/q1.bin",
				"received/q2.bin",
				"received/ holds 20 bytes and this is 10; the most it holds is 25 bytes (MAX_RECEIVED_BYTES): remove files from received/ first",
			],
		);
		assert.deepEqual(readdirSync(join(r.dir, "received")).sort(), ["q1.bin", "q2.bin"]);
		assert.equal(listed, 1, "received/ listed once for three attachments");
	});

	it("a file swapped at its name after the create and before the write: nothing is written through the handle (FS3)", async () => {
		let r!: Root;
		const { mcp } = await client({}, (config, root) => {
			r = root;
			config.receivedHook = (stage, name) => {
				if (stage !== "created" || name !== "report.pdf") return;
				renameSync(join(r.dir, "received", name), join(r.base, "moved.pdf"));
				writeFileSync(join(r.dir, "received", name), "FOREIGN");
			};
		});
		try {
			const [res] = await call(mcp, "download_attachment", { uid: 1, index: 3 });
			assert.match(
				res?.failed ?? JSON.stringify(res),
				/received\/ is no longer the folder the server started with \(the file at its name in it is not the file the server created\)/,
			);
			assert.equal(
				readFileSync(join(r.dir, "received", "report.pdf"), "utf8"),
				"FOREIGN",
				"the other file is left alone",
			);
			assert.equal(
				readFileSync(join(r.base, "moved.pdf"), "utf8"),
				"",
				"nothing was written to the file the handle holds",
			);
		} finally {
			await mcp.close();
		}
	});

	it(
		"saved files are owner-only (0600) and outbox/ and received/ are made 0700 (FS8)",
		{ skip: process.platform === "win32" && "POSIX modes only" },
		async () => {
			const { statSync } = await import("node:fs");
			const { mcp, r, received } = await client();
			try {
				await call(mcp, "download_attachment", { uid: 1, index: 3 });
				assert.equal(statSync(received("report.pdf")).mode & 0o777, 0o600);
				for (const sub of ["outbox", "received"]) assert.equal(statSync(join(r.dir, sub)).mode & 0o777, 0o700, sub);
			} finally {
				await mcp.close();
			}
		},
	);
});

describe("2.1.1: the attachment folder: outbox swaps, listing and paths (FS4, FS6, FS9)", () => {
	const roots: Root[] = [];
	let imap: MockImapServer;
	let port: number;
	let smtp: CapturingSmtp;
	before(async () => {
		imap = await startImap("gmail");
		port = imap.address().port;
		smtp = await startSmtp();
	});
	after(async () => {
		await new Promise<void>((resolve) => smtp.server.close(resolve));
		await new Promise<void>((resolve) => imap.close(resolve));
		for (const r of roots) rmSync(r.base, { recursive: true, force: true });
	});
	function setup(files: Record<string, string>): { config: AccountConfig; r: Root; outbox: string } {
		const r = attachmentRoot();
		roots.push(r);
		const config = loadConfig(envFor(port, { ATTACHMENT_DIR: r.dir, ...sendEnv(smtp) })) as AccountConfig;
		mkdirSync(join(r.dir, "outbox"));
		mkdirSync(join(r.dir, "received"));
		for (const [name, content] of Object.entries(files)) writeFileSync(join(r.dir, "outbox", name), content);
		return { config, r, outbox: join(r.dir, "outbox") };
	}

	it("outbox/ swapped for a junction before the lstat and back before the realpath: the file elsewhere is never attached (FS4)", async () => {
		const s = setup({ "doc.txt": "MINE" });
		const elsewhere = join(s.r.base, "elsewhere");
		mkdirSync(elsewhere);
		writeFileSync(join(elsewhere, "doc.txt"), "SECRET ELSEWHERE");
		const parked = join(s.r.dir, "outbox-real");
		s.config.outboxHook = (stage) => {
			if (stage === "start") {
				renameSync(s.outbox, parked);
				symlinkSync(elsewhere, s.outbox, "junction");
			} else if (stage === "resolving" && existsSync(parked)) {
				rmSync(s.outbox);
				renameSync(parked, s.outbox);
			}
		};
		const mcp = await connectConfig(s.config);
		try {
			const sent = smtp.received.length;
			const res = await call(mcp, "send_email", {
				to: "r@example.com",
				subject: "fs4",
				body: "x",
				attachments: ["doc.txt"],
			});
			assert.equal(res.error, "Error: outbox/doc.txt changed while it was being checked; nothing was saved or sent");
			assert.equal(smtp.received.length, sent, "nothing sent");
		} finally {
			await mcp.close();
		}
	});

	it("a folder above ATTACHMENT_DIR replaced by a link to a copy of it: nothing is listed, saved or attached (B95)", async () => {
		const s = setup({ "doc.txt": "MINE" });
		const above = join(s.r.base, "a");
		const parked = join(s.r.base, "real");
		const copy = join(s.r.base, "copy");
		const mcp = await connectConfig(s.config);
		try {
			await call(mcp, "list_attachments"); // the folders are found first, as at startup
			cpSync(above, copy, { recursive: true });
			writeFileSync(join(copy, "b", "att", "outbox", "doc.txt"), "THE COPY'S");
			renameSync(above, parked);
			symlinkSync(copy, above, "junction");
			const [sent, drafts, files] = [
				smtp.received.length,
				(await inspect(port, LAYOUTS.gmail.drafts)).length,
				tree(s.r.base),
			];
			const mail = { to: "r@example.com", subject: "b95", body: "x", attachments: ["doc.txt"] };
			for (const [tool, args, sub] of [
				["list_attachments", {}, "outbox"],
				["download_attachment", { uid: 1 }, "received"],
				["create_draft", mail, "outbox"],
				["update_draft", { uid: 1, attachments: ["doc.txt"] }, "outbox"],
				["send_email", mail, "outbox"],
			] as const) {
				assert.equal(
					(await call(mcp, tool, args)).error,
					"Error: ATTACHMENT_DIR is no longer the folder the server started with (ATTACHMENT_DIR's real path is not the one " +
						`found at startup), so nothing more was done with its ${sub}/. Put the real folder back at ATTACHMENT_DIR's path ` +
						"(the server takes it again there), or fix ATTACHMENT_DIR and restart the server.",
					tool,
				);
			}
			assert.equal(smtp.received.length, sent, "nothing sent");
			assert.equal((await inspect(port, LAYOUTS.gmail.drafts)).length, drafts, "nothing saved in the mailbox");
			assert.deepEqual(tree(s.r.base), files, "no file made or removed");
			rmSync(above);
			renameSync(parked, above);
			assert.deepEqual(
				(await call(mcp, "list_attachments")).outbox.map((f) => f.size),
				[4],
				"the real folder is taken again",
			);
		} finally {
			await mcp.close();
		}
	});

	it("list_attachments leaves out outbox files that can never be attached, and counts them (FS9)", async () => {
		const s = setup({ "ok.txt": "x", ".hidden": "h", ".env": "SECRET=1" });
		const mcp = await connectConfig(s.config);
		try {
			const res = await call(mcp, "list_attachments");
			assert.deepEqual(
				res.outbox.map((f) => f.name),
				["ok.txt"],
			);
			assert.equal(res.outbox_not_attachable, 2);
			assert.equal(res.received_not_attachable, undefined);
		} finally {
			await mcp.close();
		}
	});

	it("a folder that can't be read or resolved is reported by its code, never with its absolute path (FS6)", async () => {
		const s = setup({ "ok.txt": "x" });
		const mcp = await connectConfig(s.config);
		await call(mcp, "list_attachments"); // the folders are found first, as at startup
		const original = { readdirSync: fs.readdirSync, realpath: fs.realpathSync.native };
		let mode = "readdir";
		fs.readdirSync = ((path: string, ...rest: []): string[] => {
			if (mode === "readdir" && String(path).endsWith("outbox"))
				throw Object.assign(new Error(`EACCES: permission denied, scandir '${path}'`), { code: "EACCES" });
			return original.readdirSync(path, ...rest);
		}) as typeof original.readdirSync;
		fs.realpathSync.native = ((path: string, ...rest: []): string => {
			if (mode === "realpath" && String(path).endsWith("received"))
				throw Object.assign(new Error(`EIO: i/o error, realpath '${path}'`), { code: "EIO" });
			return original.realpath(path, ...rest);
		}) as typeof original.realpath;
		syncBuiltinESMExports();
		let unreadable: Reply<"list_attachments">;
		let unresolved: Reply<"list_attachments">;
		try {
			unreadable = await call(mcp, "list_attachments");
			mode = "realpath";
			unresolved = await call(mcp, "list_attachments");
		} finally {
			fs.readdirSync = original.readdirSync;
			fs.realpathSync.native = original.realpath;
			syncBuiltinESMExports();
			await mcp.close();
		}
		for (const res of [unreadable, unresolved]) {
			assert.ok(res.error, JSON.stringify(res));
			assert.ok(!res.error.includes(s.r.base) && !res.error.includes(s.r.base.replace(/\\/g, "/")), res.error);
		}
		assert.match(
			unreadable.error,
			/outbox\/ is no longer the folder the server started with \(it can't be read \(EACCES\)\)/,
		);
		assert.match(
			unresolved.error,
			/received\/ is no longer the folder the server started with \(its real path can't be found \(EIO\)\)/,
		);
	});
});

describe("2.1.1: HTML links and the attachments cap (CO3, CO4, CO7)", () => {
	it("htmlLinks finds a link after U+0130 (whose lower case is longer) and in <img/src=...>", async () => {
		const { htmlLinks } = await import("../src/lib/messageParts.ts");
		assert.deepEqual(htmlLinks(`${"\u0130".repeat(20)}<style>a{background:url(cid:a)}</style><img src="cid:b">`), [
			"cid:a",
			"cid:b",
		]);
		assert.deepEqual(htmlLinks('<p>\u0130</p><STYLE>x{}</STYLE><img src="cid:c">'), ["cid:c"], "any case of </style>");
		assert.deepEqual(htmlLinks('<img/src="cid:x"><a/href=cid:y>z</a>'), ["cid:x", "cid:y"]);
		assert.deepEqual(htmlLinks('<img alt="a" src="cid:z">'), ["cid:z"], "unchanged after a space");
	});

	it("the attachments description states the real cap, and a file of that size can be attached", async () => {
		const r = attachmentRoot();
		const imap = await startImap("gmail");
		try {
			const config = loadConfig(
				envFor(imap.address().port, { ATTACHMENT_DIR: r.dir, MAX_ATTACHMENT_BYTES: String(100 * 1024 * 1024) }),
			);
			const mcp = await connectConfig(config);
			try {
				const prop = (await listedTool(mcp, "create_draft")).inputSchema.properties.attachments;
				const cap = Number(/each at most (\d+) bytes/.exec(prop.description)?.[1]);
				assert.ok(cap < (26214400 * 3) / 4 && cap > 19000000, String(cap));
				assert.match(prop.description, new RegExp(`the files together come to at most about ${cap} bytes`));
				mkdirSync(join(r.dir, "outbox"), { recursive: true });
				writeFileSync(join(r.dir, "outbox", "cap.bin"), Buffer.alloc(cap, 0x5a));
				const res = await call(mcp, "create_draft", {
					to: "a@example.com",
					subject: "cap",
					body: "x",
					attachments: ["cap.bin"],
				});
				assert.ok(!res.error, res.error);
			} finally {
				await mcp.close();
			}
		} finally {
			await new Promise<void>((resolve) => imap.close(resolve));
			rmSync(r.base, { recursive: true, force: true });
		}
	});
});
