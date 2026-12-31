// B83: download_attachment with as_text: true gives a text file's text, and with PDF_TEXT a PDF's, and writes no file.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { MAX_TEXT_FILE_BYTES } from "../src/lib/attachmentContent.ts";
import { MAX_PDF_BYTES, MAX_PDF_PAGES, PdfReader } from "../src/lib/pdfReader.ts";
import type { ToolArgs } from "../src/types/index.ts";
import type { MockImapServer } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor } from "./support/mcp.ts";
import { hoodiecrow, mime, recordCommands } from "./support/mocks.ts";
import { pagesOf, pdfOf, swellingPdf } from "./support/pdf.ts";

/** What a call gives. */
type TextReply = {
	error: string;
	index: number;
	filename: string;
	content_type: string;
	size: number;
	text: string;
	text_truncated?: boolean;
	text_next_offset?: number;
	text_total_chars?: number;
	text_past_end?: boolean;
	pages?: number;
	pages_not_read?: number;
	text_incomplete?: string;
	no_text?: string;
};

/** The attached files, each with its declared type (and charset), name and bytes; a file's index is its place here. */
const FILES = {
	plain: ["text/plain; charset=utf-8", "a.txt", Buffer.from("Zoë\r\nline 2")],
	latin: ["text/plain; charset=iso-8859-1", "b.txt", Buffer.from("Zoë", "latin1")],
	unsaid: ["text/csv", "c.csv", Buffer.from("name;price\nCafé;3", "latin1")],
	ascii: ["text/csv; charset=us-ascii", "d.csv", Buffer.from("name,price\nCafé,3")],
	utf16: ["text/plain", "e.txt", Buffer.from("\ufeffZoë", "utf16le")],
	markdown: ["text/markdown", "f.md", Buffer.from("\ufeff# Title")],
	excel: ["application/vnd.ms-excel", "g.csv", Buffer.from("a,b")],
	any: ["application/octet-stream", "h.md", Buffer.from("*x*")],
	binary: ["text/plain", "i.txt", Buffer.from([0x4d, 0x5a, 0, 3])],
	html: ["text/html", "j.html", Buffer.from("<b>x</b>")],
	program: ["application/octet-stream", "k.exe", Buffer.from("MZ")],
	large: ["text/plain", "l.txt", Buffer.alloc(2 * MAX_TEXT_FILE_BYTES, "x")],
	strange: ["text/plain; charset=no-such-charset", "m.txt", Buffer.from("Zoë")],
	pdf: ["application/pdf", "n.pdf", pdfOf(pagesOf([["Invoice 42", "Total 10.00"], ["Page two"]]))],
	pdfByName: ["application/octet-stream", "o.pdf", pdfOf(pagesOf([["By name"]]))],
	scan: ["application/pdf", "p.pdf", pdfOf(pagesOf([[], []]))],
	long: [
		"application/pdf",
		"q.pdf",
		pdfOf(pagesOf(Array.from({ length: MAX_PDF_PAGES + 3 }, (_, i) => [`p${i + 1}`]))),
	],
	locked: [
		"application/pdf",
		"r.pdf",
		pdfOf(
			pagesOf([["Secret"]]),
			`/ID[<00><00>]/Encrypt<</Filter/Standard/V 1/R 2/P -4/O<${"11".repeat(32)}>/U<${"22".repeat(32)}>>>`,
		),
	],
	damaged: ["application/pdf", "s.pdf", Buffer.from("%PDF-1.7\nnothing more")],
	wrong: ["application/pdf", "t.pdf", Buffer.from("PK\x03\x04 a zip")],
	swelling: ["application/pdf", "u.pdf", swellingPdf(300)],
	largePdf: ["application/pdf", "v.pdf", Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(2 * MAX_PDF_BYTES)])],
} as const satisfies Record<string, readonly [string, string, Buffer]>;

/** A file's name in FILES. */
type FileKey = keyof typeof FILES;

/** The files' names, each at its index. */
const KEYS = Object.keys(FILES) as FileKey[];

describe("an attachment's text in the result (B83)", () => {
	const commands: string[] = [];
	let imap: MockImapServer;
	/** Without PDF_TEXT, and with it; neither has ATTACHMENT_DIR. */
	let plain: Client;
	let mcp: Client;

	before(async () => {
		const parts = Object.values(FILES).map(
			([type, name, bytes]) =>
				`Content-Type: ${type}\r\nContent-Disposition: attachment; filename="${name}"\r\n` +
				`Content-Transfer-Encoding: base64\r\n\r\n${bytes.toString("base64").replace(/.{76}/g, "$&\r\n")}`,
		);
		const raw = `From: ann@example.com\r\nSubject: s\r\nMessage-ID: <1@example.com>\r\n${mime("mixed", ["Content-Type: text/plain\r\n\r\nhello", ...parts])}`;
		imap = hoodiecrow({
			storage: { INBOX: { messages: [{ raw }] } },
			plugins: [recordCommands(["UID FETCH", "SELECT", "UID STORE"], commands)],
		});
		await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
		const { port } = imap.address();
		plain = await connectMcp(envFor(port));
		mcp = await connectMcp(envFor(port, { PDF_TEXT: "true" }));
	});
	after(async () => {
		await plain.close();
		await mcp.close();
		await new Promise<void>((resolve) => imap.close(resolve));
	});

	/** One call for a file. */
	const read = async (file: FileKey, args: ToolArgs = {}, client = mcp): Promise<TextReply> =>
		(await call(client, "download_attachment", {
			uid: 1,
			index: KEYS.indexOf(file),
			as_text: true,
			...args,
		})) as unknown as TextReply;

	it("is a text file's, in its charset, with the file's name, type and size", async () => {
		commands.length = 0;
		assert.deepEqual(await read("plain"), {
			index: 0,
			filename: "a.txt",
			content_type: "text/plain",
			size: 12,
			text: "Zoë\r\nline 2",
		});
		const texts = {
			latin: "Zoë",
			unsaid: "name;price\nCafé;3",
			ascii: "name,price\nCafé,3",
			utf16: "Zoë",
			strange: "Zoë",
		};
		for (const [file, text] of Object.entries(texts)) assert.equal((await read(file as FileKey)).text, text, file);
		assert.equal((await read("markdown")).text, "# Title");
		assert.ok(commands.length > 0);
		assert.deepEqual(
			commands.filter((c) => !/ UID FETCH .*BODY(?:STRUCTURE|\.PEEK)/i.test(c)),
			[],
			"the folder is opened read-only, and nothing is marked as read",
		);
	});

	it("goes by the name when the declared type says nothing", async () => {
		assert.equal((await read("excel")).text, "a,b");
		assert.equal((await read("any")).text, "*x*");
		assert.equal((await read("pdfByName")).text, "By name");
	});

	it("comes in windows, as get_email's does", async () => {
		const first = await read("pdf", { max_chars: 100 });
		assert.deepEqual([first.text, first.text_truncated], ["Invoice 42\nTotal 10.00\n\nPage two", undefined]);
		const cut = await read("long", { max_chars: 100, offset: 50 });
		assert.equal(cut.text.length, 100);
		assert.deepEqual([cut.text_truncated, cut.text_next_offset], [true, 150]);
		const rest = await read("long", { max_chars: 100, offset: cut.text_total_chars });
		assert.deepEqual([rest.text, rest.text_past_end], ["", true]);
	});

	it("isn't given for another kind of file, or for one whose bytes are no text", async () => {
		const only = "as_text: true gives only plain text, CSV and Markdown";
		const refused = async (file: FileKey, message: string, client = mcp): Promise<void> =>
			assert.equal(
				(await read(file, {}, client)).error,
				`Error: Attachment ${KEYS.indexOf(file)} of UID 1 ${message}`,
				file,
			);
		await refused("html", `is text/html: ${only}, and PDF`);
		await refused("html", `is text/html: ${only}`, plain);
		await refused("program", `is application/octet-stream: ${only}, and PDF`);
		await refused("binary", "says it is text/plain, but its bytes are no text");
		await refused("pdf", "is a PDF: as_text: true reads one only with PDF_TEXT=true", plain);
		await refused("wrong", "can't be read: it is damaged, or not a PDF");
		await refused("damaged", "can't be read: it is damaged, or not a PDF");
		await refused("locked", "is protected with a password");
	});

	it("isn't fetched when the file is clearly too large", async () => {
		commands.length = 0;
		assert.match(
			(await read("large")).error,
			/is about 104\d{5} bytes; the most that as_text: true reads is 5242880 bytes$/,
		);
		assert.match((await read("largePdf")).error, /; the most that as_text: true reads is 20971520 bytes of a PDF$/);
		assert.ok(commands.length > 0 && !commands.some((c) => /BODY/i.test(c.replace("BODYSTRUCTURE", ""))));
	});

	it("says how many pages a PDF has, and what is missing", async () => {
		assert.equal((await read("pdf")).pages, 2);
		const long = await read("long");
		assert.deepEqual([long.pages, long.pages_not_read], [MAX_PDF_PAGES + 3, 3]);
		assert.ok(long.text.endsWith(`p${MAX_PDF_PAGES}`));
		const scan = await read("scan");
		assert.deepEqual(
			[scan.text, scan.no_text],
			["", "the pages read have no text: they may be pictures, as in a scan"],
		);
	});

	it("leaves out a page that unpacks to too much, says so, and gives the others", async () => {
		const { text, pages, text_incomplete } = await read("swelling");
		assert.deepEqual([text, pages], ["First\n\nThird", 3]);
		assert.equal(text_incomplete, "a part of the PDF was too large or couldn't be read");
	});

	it("needs index, true or false, and not inline beside it", async () => {
		assert.equal(
			(await call(mcp, "download_attachment", { uid: 1, as_text: true })).error,
			"Error: as_text: true needs index: the attachment's index in get_email's attachments",
		);
		assert.equal((await read("plain", { as_text: 1 })).error, "Error: as_text must be true or false");
		assert.equal((await read("plain", { inline: true })).error, "Error: Give inline: true or as_text: true, not both");
		assert.match((await read("plain", { max_chars: 1 })).error, /^Error: max_chars must be a whole number/);
	});

	it("with several accounts, a PDF is read only for one that has PDF_TEXT", async (t) => {
		const account = (i: number, extra: Record<string, string>): Record<string, string> =>
			Object.fromEntries(
				Object.entries({
					NAME: `account${i}`,
					HOST: "127.0.0.1",
					PORT: String(imap.address().port),
					TLS: "false",
					REQUIRE_TLS: "false",
					USER: "testuser",
					PASSWORD: "testpass",
				})
					.map(([key, value]) => [`IMAP_${i}_${key}`, value])
					.concat(Object.entries(extra).map(([key, value]) => [`IMAP_${i}_${key}`, value])),
			);
		const two = await connectMcp({ ...account(1, { PDF_TEXT: "true" }), ...account(2, {}) });
		t.after(() => two.close());
		assert.equal((await read("pdf", { account: "account1" }, two)).pages, 2);
		assert.match((await read("pdf", { account: "account2" }, two)).error, /only with PDF_TEXT=true$/);
		assert.equal((await read("plain", { account: "account2" }, two)).text, "Zoë\r\nline 2");
	});
});

describe("the process that reads a PDF (B83)", () => {
	it("can read no file, write none, run nothing, make no code from text, and has no password", async (t) => {
		process.env.IMAP_PASSWORD_OF_THE_TEST = "secret";
		t.after(() => delete process.env.IMAP_PASSWORD_OF_THE_TEST);
		const reader = new PdfReader(undefined, fileURLToPath(new URL("support/snooper.ts", import.meta.url)));
		const answer = await reader.read(Buffer.from("%PDF-"));
		assert.ok("text" in answer, JSON.stringify(answer));
		assert.deepEqual(JSON.parse(answer.text), {
			read: "ERR_ACCESS_DENIED",
			write: "ERR_ACCESS_DENIED",
			run: "ERR_ACCESS_DENIED",
			evaluate: "EvalError",
			allocate: Array(5).fill("RangeError"),
			allocateOtherwise: ["RangeError", "RangeError", "RangeError", "ReferenceError", "undefined"],
			allocateOften: "RangeError",
			allocateSmall: "done",
			unpack: "undefined",
			variables: [],
		});
	});

	it("takes an answer that is none for a PDF that can't be read, and reads the next one", async (t) => {
		const folder = mkdtempSync(join(tmpdir(), "imap-mcp-pdf-"));
		t.after(() => rmSync(folder, { recursive: true, force: true }));
		mkdirSync(join(folder, "dist"));
		const library = join(folder, "dist", "library.mjs");
		const reader = new PdfReader(undefined, library);
		const page = "{getTextContent:async()=>({items:[]}),cleanup(){}}";
		for (const source of [
			// Ends without an answer.
			"export const getDocumentProxy = () => new Promise(() => {});",
			"process.stdout.write('null'); process.exitCode = 0; export const getDocumentProxy = () => new Promise(() => {});",
			'process.stdout.write(\'{"pages":1,"pages_read":1,"text":[],"incomplete":false}\'); export const getDocumentProxy = () => new Promise(() => {});',
			`process.stdout.write('x'); export const getDocumentProxy = async () => ({ numPages: 1, getPage: async () => (${page}) });`,
		]) {
			writeFileSync(library, source);
			assert.deepEqual(await reader.read(Buffer.from("%PDF-")), { problem: "unreadable" }, source);
		}
		writeFileSync(
			library,
			`export const getDocumentProxy = async () => ({ numPages: 1, getPage: async () => (${page}) });`,
		);
		assert.deepEqual(await reader.read(Buffer.from("%PDF-")), { pages: 1, pages_read: 1, text: "", incomplete: false });
	});

	it("isn't started from a folder with a star in its name", { skip: process.platform === "win32" }, async (t) => {
		const folder = mkdtempSync(join(tmpdir(), "imap-mcp-pdf*"));
		t.after(() => rmSync(folder, { recursive: true, force: true }));
		writeFileSync(join(folder, "library.mjs"), "");
		await assert.rejects(
			new PdfReader(undefined, join(folder, "library.mjs")).read(Buffer.from("%PDF-")),
			/has a \* in its name/,
		);
	});

	it("is stopped when it takes too long, and the next PDF is read all the same", async () => {
		const reader = new PdfReader(1);
		const pdf = pdfOf(pagesOf([["x"]]));
		assert.deepEqual(await reader.read(pdf), { problem: "slow" });
		assert.deepEqual(await Promise.all([reader.read(pdf), reader.read(pdf)]), [
			{ problem: "slow" },
			{ problem: "slow" },
		]);
	});
});
