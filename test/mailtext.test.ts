// The text of an email that is only HTML, or that has HTML built to be slow to turn into text (3.0's audit). The slow ones
// go to the server as a child process, so a server that hangs or ends fails its test and nothing else.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { simpleParser } from "mailparser";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { withoutFinalBreaks } from "../src/lib/format.ts";
import { isNestedTooDeep, MAX_HTML_CHARS, MAX_HTML_NESTING, readMail } from "../src/lib/mailText.ts";
import type { MockImapServer } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor, INDEX_PATH, indexEnv } from "./support/mcp.ts";
import { appendRaw, inspect, LAYOUTS, mime, startImap } from "./support/mocks.ts";

/** How long one call may take here: many times what it needs, and less than the old code took. */
const CALL_LIMIT = 10_000;

const HTML = "Content-Type: text/html; charset=utf-8\r\n\r\n";
const PDF =
	'Content-Type: application/pdf; name="a.pdf"\r\nContent-Disposition: attachment; filename="a.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERg==';
const PNG = "Content-Type: image/png\r\nContent-ID: <l>\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0K";

/** A message with a From, a To, a Subject, a Date and an ID, then `rest`: its other headers and body. */
const message = (id: string, rest: string): string =>
	`From: Eve <eve@example.com>\r\nTo: me@example.com\r\nSubject: ${id}\r\nMessage-ID: <${id}@example.com>\r\n` +
	`Date: Tue, 02 Jun 2026 09:30:00 +0000\r\n${rest}`;

/** `levels` quotes inside each other, around `inside`. */
const quotes = (levels: number, inside: string): string =>
	"<blockquote>".repeat(levels) + inside + "</blockquote>".repeat(levels);

const deep = quotes(990, "a<br>".repeat(35_000));
const long = "<b>x</b>".repeat(500_000);
const plainText = `Content-Type: text/plain\r\n\r\nfirst${"\r\n".repeat(400_000)}last`;

describe("HTML built to be slow to turn into text", () => {
	let imap: MockImapServer;
	let client: Client;

	/** Calls a tool, and checks that the answer came in time. */
	const quick: typeof call = async (c: Client, name: string, args?: object): Promise<never> => {
		const start = Date.now();
		const result = await call(c, name, { ...args });
		const took = Date.now() - start;
		assert.ok(took < CALL_LIMIT, `${name} answered after ${took} ms`);
		return result as never;
	};

	before(async () => {
		imap = await startImap("gmail");
		const { port } = imap.address() as AddressInfo;
		for (const [id, body] of [
			["deep", HTML + deep],
			["long", HTML + long],
			["plain", plainText],
			["fine", `${HTML}<p>Fine</p>`],
		] as const)
			await appendRaw(port, "Archive", message(id, body), []);
		client = new Client({ name: "test", version: "1.0.0" });
		await client.connect(
			new StdioClientTransport({
				command: process.execPath,
				args: [INDEX_PATH],
				env: indexEnv(envFor(port)),
				stderr: "ignore",
			}),
		);
	});

	after(async () => {
		await client.close();
		await new Promise<void>((done) => imap.close(() => done()));
	});

	for (const [uid, why, html] of [
		[1, "nested too deeply to turn into text", deep],
		[2, "too large to turn into text", long],
	] as const) {
		it(`get_email answers, says that the HTML is ${why}, and still gives it`, async () => {
			const [email, folders] = await Promise.all([
				quick(client, "get_email", { uid, folder: "Archive" }),
				quick(client, "list_folders"),
			]);
			assert.equal(email.text, "");
			assert.equal(email.html_skipped, `${why}; get_email with include_html: true gives the HTML`);
			assert.equal(email.has_html, true);
			assert.ok(Array.isArray(folders));

			const whole = await quick(client, "get_email", { uid, folder: "Archive", include_html: true, max_chars: 1000 });
			assert.equal(whole.html_skipped, why);
			assert.equal(whole.html, html.slice(0, 1000));
			assert.equal(whole.html_total_chars, html.length);
		});
	}

	it("get_thread with include_text says so too, and gives the HTML's presence", async () => {
		const thread = await quick(client, "get_thread", { uid: 1, folder: "Archive", include_text: true });
		const [found] = thread.messages;
		assert.equal(found?.text, "");
		assert.equal(
			found?.html_skipped,
			"nested too deeply to turn into text; get_email with include_html: true gives the HTML",
		);
		assert.equal(found?.has_html, true);
	});

	it("a reply's quote and a forward say so in the body, and a long text is quoted from its start", async () => {
		const { port } = imap.address() as AddressInfo;
		const line = "[the original is HTML that could not be turned into text]";
		const reply = { body: "ok", reply_to_folder: "Archive" };
		const forward = { body: "see", to: "you@example.com", forward_folder: "Archive" };
		for (const args of [
			{ ...reply, reply_to_uid: 1 },
			{ ...forward, forward_uid: 1 },
			{ ...reply, reply_to_uid: 2 },
			{ ...forward, forward_uid: 2 },
		]) {
			const made = await quick(client, "create_draft", args);
			assert.equal(made.created, true);
		}
		const texts = (await inspect(port, LAYOUTS.gmail.drafts)).slice(-4).map((m) => m.parsed.text ?? "");
		assert.match(texts[0] ?? "", / wrote:\n> \[the original is HTML/);
		assert.ok(texts[1]?.trimEnd().endsWith(line), texts[1]);
		assert.match(texts[2] ?? "", /\n> x{1000,}\n> \[quoted text truncated\]\s*$/);
		assert.match(texts[3] ?? "", /\nx{1000,}\n\[forwarded text truncated\]\s*$/);
	});

	it("a reply and a forward to a long plain text are made in time", async () => {
		const made = await quick(client, "create_draft", { body: "ok", reply_to_uid: 3, reply_to_folder: "Archive" });
		assert.equal(made.created, true);
		const forward = { body: "see", to: "you@example.com", forward_folder: "Archive", forward_uid: 3 };
		assert.equal((await quick(client, "create_draft", forward)).created, true);
	});

	it("the server is still there afterwards", async () => {
		assert.equal((await quick(client, "get_email", { uid: 4, folder: "Archive" })).text, "Fine");
	});
});

describe("which HTML is turned into text", () => {
	it("as many levels and characters as the limits, and no more", async () => {
		/** Reads HTML as a whole message. */
		const read = (html: string): ReturnType<typeof readMail> => readMail(Buffer.from(HTML + html));
		for (const levels of [10, MAX_HTML_NESTING]) {
			const html = quotes(levels, "<p>One</p><ul><li>Two</li></ul>".slice(0, levels === 10 ? undefined : 10));
			const { text, htmlSkipped } = await read(html);
			assert.equal(htmlSkipped, undefined);
			assert.equal(text, (await simpleParser(HTML + html)).text);
			assert.ok(text.startsWith(`${"> ".repeat(levels)}One`), text);
		}
		assert.equal((await read(quotes(MAX_HTML_NESTING + 1, "x"))).htmlSkipped, "nested too deeply to turn into text");
		assert.equal((await read("x".repeat(MAX_HTML_CHARS))).htmlSkipped, undefined);
		assert.equal((await read("x".repeat(MAX_HTML_CHARS + 1))).htmlSkipped, "too large to turn into text");
	});

	it("the plain text beside HTML that is left out is still given, and nothing is said of HTML that isn't needed", async () => {
		const html = HTML + quotes(MAX_HTML_NESTING + 1, "x");
		const plain = "Content-Type: text/plain\r\n\r\nPlain";
		const mixed = await readMail(Buffer.from(mime("mixed", [plain, html])));
		assert.equal(mixed.text.trim(), "Plain");
		assert.equal(mixed.htmlSkipped, "nested too deeply to turn into text");
		const alternative = await readMail(Buffer.from(mime("alternative", [plain, html])));
		assert.equal(alternative.text, "Plain");
		assert.equal(alternative.htmlSkipped, undefined);
	});

	it("a picture, a style sheet or a comment in the HTML doesn't count, and the words around it are read", async () => {
		const picture = `<img src="data:image/png;base64,${"iVBO".repeat(MAX_HTML_CHARS / 2)}">`;
		const style = `<style>${"p { color: red } ".repeat(MAX_HTML_CHARS / 8)}</style>`;
		const comment = `<!-- ${"x ".repeat(MAX_HTML_CHARS)} -->`;
		const html = `<p>Before</p>${style}${picture}${comment}<p>After</p>`;
		const expected = /^Before\s+\[data:image\/png;base64,\]\s+After$/;
		for (const raw of [HTML + html, mime("related", [HTML + html, PNG])]) {
			const { text, htmlSkipped, mail } = await readMail(Buffer.from(raw), { html: true });
			assert.match(text, expected);
			assert.equal(htmlSkipped, undefined);
			assert.equal(mail.html, html);
		}
		const { text } = await readMail(Buffer.from(mime("mixed", ["Content-Type: text/plain\r\n\r\nPlain", HTML + html])));
		assert.match(text, /^Plain\s+Before/);
	});

	it("an end tag counts only where the parser takes it for one", () => {
		const many = MAX_HTML_NESTING + 1;
		const open = "<blockquote>";
		const end = "</blockquote>";
		for (const flat of [
			`${open}${end}`,
			`${open}<br>${end}`,
			`${open}<p a='>' b=">" c=d/>x${end}`,
			`<BlockQuote\n>x</BLOCKQUOTE >`,
			`<!-- ${open} -->`,
			`<!-->${open}${end}`,
			`<title>${open}</title>`,
			"<li><a name=x></li>",
			"<p>x<h1>y</h1>",
		])
			assert.equal(isNestedTooDeep(`<ul>${flat.repeat(many * 4)}`), false, flat);
		for (const nested of [
			open,
			`${open}</ul>`,
			`${open}<!-- ${end} -->`,
			`${open}<!${end}>`,
			`${open}<!>${end}>`,
			`${open}<!->${end}>`,
			`${open}<?${end}>`,
			`${open}<![CDATA[>${end}]]>`,
			`${open}</1${end}>`,
			`${open}<i a="${end}">`,
			`${open}<i a='${end}'>`,
			`${open}<i a = b"c>`,
			`${open}<script>${end}</script >`,
			`${open}<p><h1></p>`,
			`${open}</blockquote/>`,
		])
			assert.equal(isNestedTooDeep(nested.repeat(many)), true, nested);
		assert.equal(isNestedTooDeep(`<!--${open.repeat(many)}`), false, "a comment that never ends");
	});

	it("withoutFinalBreaks takes off the line breaks at the end only", () => {
		assert.equal(withoutFinalBreaks("\na\r\nb\n\r\n\n"), "\na\r\nb");
		assert.equal(withoutFinalBreaks("a \n\r"), "a \n\r");
		assert.equal(withoutFinalBreaks("\r\n\n"), "");
	});
});

describe("an email that mailparser refuses to read", () => {
	it("the error says what still works", async (t) => {
		const imap = await startImap("gmail");
		t.after(() => new Promise<void>((done) => imap.close(() => done())));
		const { port } = imap.address() as AddressInfo;
		const parts = mime("mixed", Array<string>(1100).fill("Content-Type: text/plain\r\n\r\nx"));
		await appendRaw(port, "Archive", message("parts", parts), []);
		await appendRaw(port, "Archive", message("header", `X-Long: ${"x".repeat(1_100_000)}\r\n\r\nx`), []);
		const client = await connectMcp(envFor(port));
		t.after(() => client.close());
		for (const uid of [1, 2]) {
			const { error } = await call(client, "get_email", { uid, folder: "Archive" });
			assert.match(
				error,
				/^Error: This email has too many parts, or too long a header, to be read \(Max .* exceeded\)\. list_emails and search_emails still show .*, and download_attachment still saves its attachments\.$/,
			);
		}
		assert.equal((await call(client, "list_emails", { folder: "Archive" })).messages.length, 2);
	});
});

describe("an email with only HTML inside a multipart", () => {
	const text = "Please pay invoice 42 by Friday, café";
	const html = `${HTML}<html><head><title>T</title></head><body><p>${text}</p></body></html>`;
	const footer = `${HTML}<p>The list's footer</p>`;
	const cases: readonly [name: string, body: string, text: string][] = [
		["with a file", mime("mixed", [html, PDF]), text],
		["with an image", mime("related", [html, PNG]), text],
		["alone in an alternative", mime("alternative", [html]), text],
		["beside a blank plain text", mime("alternative", ["Content-Type: text/plain\r\n\r\n", html]), text],
		["with a second part after it", mime("mixed", [html, PDF, footer]), `${text}\n\nThe list's footer`],
		["with a second part before it", mime("mixed", [footer, PDF, html]), `The list's footer\n\n${text}`],
	];
	let imap: MockImapServer;
	let client: Client;

	before(async () => {
		imap = await startImap("gmail");
		const { port } = imap.address() as AddressInfo;
		for (const [name, body] of cases) {
			const raw = message(name.replaceAll(" ", "-"), body);
			await appendRaw(port, "Archive", raw, []);
			await appendRaw(port, LAYOUTS.gmail.drafts, raw);
		}
		await appendRaw(port, "Archive", message("image", mime("related", [`${HTML}<table><tr><td></table>`, PNG])), []);
		client = await connectMcp(envFor(port));
	});

	after(async () => {
		await client.close();
		await new Promise<void>((done) => imap.close(() => done()));
	});

	for (const [i, [name, , expected]] of cases.entries()) {
		it(`${name}: get_email, get_thread and get_draft give its text`, async () => {
			const at = { uid: i + 1, folder: "Archive" };
			const email = await call(client, "get_email", at);
			assert.equal(email.text.replace(/\n+/g, "\n\n"), expected);
			assert.equal(email.has_html, true);
			assert.equal(email.html_skipped, undefined);
			const trimmed = await call(client, "get_email", { ...at, trim: true });
			assert.equal(trimmed.text.replace(/\n+/g, "\n\n"), expected);
			const [found] = (await call(client, "get_thread", { ...at, include_text: true })).messages;
			assert.equal(found?.text?.replace(/\n+/g, "\n\n"), expected);
			assert.equal(found?.has_html, undefined);
			const { messages } = await call(client, "list_drafts", { limit: 50 });
			const draft = messages.find((m) => m.subject === name.replaceAll(" ", "-"));
			const read = await call(client, "get_draft", { uid: draft?.uid });
			assert.equal(read.text.replace(/\n+/g, "\n\n"), expected);
		});
	}

	it("get_thread says that there is HTML when it has no text", async () => {
		const at = { uid: cases.length + 1, folder: "Archive", include_text: true };
		const [found] = (await call(client, "get_thread", at)).messages;
		assert.equal(found?.text, "");
		assert.equal(found?.has_html, true);
		assert.equal(found?.html_skipped, undefined);
	});
});
