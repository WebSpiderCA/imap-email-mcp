// Markdown bodies (B68): what renderMarkdown makes of a source, a hostile one too, checked with an HTML parser; and
// body_format on create_draft, update_draft and send_email.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { parseDocument as parseHtml } from "htmlparser2";
import { simpleParser } from "mailparser";
import { after, before, describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bodyArgs } from "../src/lib/compose.ts";
import { MAX_MARKDOWN_CHARS, renderMarkdown } from "../src/lib/markdown.ts";
import type { ToolArgs, ToolName } from "../src/types/index.ts";
import type { MockImapServer } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor, type Reply, sendEnv } from "./support/mcp.ts";
import {
	appendRaw,
	type CapturingSmtp,
	inspect,
	type InspectedMessage,
	type LayoutName,
	LAYOUTS,
	startImap,
	startSmtp,
} from "./support/mocks.ts";

/** A link of the HTML: its address, the text it shows, and its title. */
type HtmlLink = { href: string; text: string; title?: string };

/** What the tests read of a node of the parser's: a text has `data`, a tag and the root the rest. */
type HtmlNode = {
	type: string;
	data: string;
	name: string;
	/** A link's: no other element may have one of these. */
	attribs: Omit<HtmlLink, "text">;
	children: HtmlNode[];
};

/** renderMarkdown's result, and its HTML as readHtml reads it. */
type Rendered = { text: string; html: string; shown: string; links: HtmlLink[] };

/** Reads HTML as a tree. The parser is a development dependency of its own: none of what the server runs is checked with itself. */
const parseDocument = (html: string): HtmlNode => parseHtml(html) as unknown as HtmlNode;

/** The only elements the HTML may have, each with the only attributes it may have. */
const ALLOWED: Record<string, string[]> = {
	...Object.fromEntries(
		"p br hr h1 h2 h3 h4 h5 h6 ul li blockquote pre code em strong s".split(" ").map((e) => [e, []]),
	),
	...Object.fromEntries("table thead tbody tr".split(" ").map((e) => [e, []])),
	ol: ["start"],
	th: ["align"],
	td: ["align"],
	a: ["href", "title"],
};

/**
 * Fails when a link stands in a link. The tags are read as they are written: the parser, as a browser does, ends a link where the
 * next one starts, so its tree never shows one. A `<` that isn't a tag's is escaped in this HTML.
 */
function checkLinks(html: string): void {
	let open = 0;
	for (const [, end] of html.matchAll(/<(\/?)a[\s>]/g)) {
		open += end ? -1 : 1;
		assert.ok(open === 0 || open === 1, `a link in a link in ${html}`);
	}
	assert.equal(open, 0, `a link without an end in ${html}`);
}

/** The HTML's text as it is shown, and its links; anything ALLOWED doesn't name fails the test. */
function readHtml(html: string): { text: string; links: HtmlLink[] } {
	checkLinks(html);
	const links: HtmlLink[] = [];
	const read = (node: HtmlNode): string => {
		if (node.type === "text") return node.data;
		assert.ok(["tag", "root"].includes(node.type), `${node.type} in ${html}`);
		const isLink = node.name === "a";
		if (node.type === "tag") {
			assert.ok(Object.hasOwn(ALLOWED, node.name), `<${node.name}> in ${html}`);
			for (const name of Object.keys(node.attribs)) {
				assert.ok(ALLOWED[node.name]?.includes(name), `<${node.name} ${name}> in ${html}`);
			}
		}
		const text = node.children.map((child) => read(child)).join("");
		if (isLink) links.push({ ...node.attribs, text });
		return text;
	};
	return { text: read(parseDocument(html)), links };
}

/** renderMarkdown's result with the HTML read, after the checks every source must pass. */
function render(source: string): Rendered {
	const { text, html } = renderMarkdown(source);
	const read = readHtml(html);
	for (const { href, text: shown } of read.links) {
		assert.match(href, /^(https?:[\x21-\x7e]+|mailto:[\x21-\x7e]*)$/i, source);
		assert.ok(shown.trim(), `a link that shows nothing: ${source}`);
		assert.ok(text.includes(href.replace(/^mailto:/i, "")), `the text shows ${href}: ${text}`);
	}
	return { text, html, shown: read.text, links: read.links };
}

describe("renderMarkdown: the HTML (B68)", () => {
	it("a link in a link would fail these tests", () => {
		assert.throws(() => readHtml('<a href="a">x<a href="b">y</a></a>'), /a link in a link/);
		assert.equal(readHtml('<a href="a">x</a><a href="b">y</a>').links.length, 2);
	});

	const CASES: Record<string, [source: string, html: string]> = {
		"a heading": ["# One\n\nTwo\n===", "<h1>One</h1>\n<h1>Two</h1>\n"],
		"a paragraph, its line breaks kept": ["Thanks,\nDaryl", "<p>Thanks,<br>\nDaryl</p>\n"],
		emphasis: ["*a* __b__ ~~c~~ `d*e*`", "<p><em>a</em> <strong>b</strong> <s>c</s> <code>d*e*</code></p>\n"],
		lists: ["- a\n- b", "<ul>\n<li>a</li>\n<li>b</li>\n</ul>\n"],
		"a list from 3": ["3. a", '<ol start="3">\n<li>a</li>\n</ol>\n'],
		"a quote and a rule": ["> a\n\n---", "<blockquote>\n<p>a</p>\n</blockquote>\n<hr>\n"],
		"code, without its language": [
			"```js x\na<b\n```\n\n    c",
			"<pre><code>a&lt;b\n</code></pre>\n<pre><code>c\n</code></pre>\n",
		],
		"a table, aligned without a style": [
			"|a|b|\n|-|-:|\n|1|2|",
			'<table>\n<thead>\n<tr>\n<th>a</th>\n<th align="right">b</th>\n</tr>\n</thead>\n' +
				'<tbody>\n<tr>\n<td>1</td>\n<td align="right">2</td>\n</tr>\n</tbody>\n</table>\n',
		],
	};
	for (const [what, [source, html]] of Object.entries(CASES)) {
		it(what, () => {
			const got = render(source);
			assert.equal(got.html, html);
			assert.equal(got.text, source, "the text is the source");
		});
	}

	it("the user's characters stay: no smart quotes, no link made of a bare word", () => {
		const source = `"a" 'b' -- ... (c) +- readme.md www.example.com https://example.com me@example.com`;
		const { text, shown, links } = render(source);
		assert.deepEqual([text, shown, links], [source, `${source}\n`, []]);
	});
});

describe("renderMarkdown: links (B68)", () => {
	/** A source, its text, and its links as [address, the text shown, title]. */
	const CASES: [source: string, text: string, ...links: string[][]][] = [
		["[a](https://b.c/d)", "a (https://b.c/d)", ["https://b.c/d", "a"]],
		["[a](MAILTO:x@y.z)", "a (MAILTO:x@y.z)", ["MAILTO:x@y.z", "a"]],
		// The text shows where a link goes when the link's own words say something else.
		[
			"[https://bank.com](http://evil.com)",
			"https://bank.com (http://evil.com)",
			["http://evil.com", "https://bank.com"],
		],
		[
			"<https://\u0430pple.com>",
			"https://\u0430pple.com (https://xn--pple-43d.com)",
			["https://xn--pple-43d.com", "https://\u0430pple.com"],
		],
		["[<https://a.com>](https://b.com)", "https://a.com (https://b.com)", ["https://b.com", "https://a.com"]],
		// Nothing is written twice.
		["<https://b.c> <x@y.z>", "https://b.c x@y.z", ["https://b.c", "https://b.c"], ["mailto:x@y.z", "x@y.z"]],
		["[https://b.c](https://b.c)", "https://b.c", ["https://b.c", "https://b.c"]],
		["[](MAILTO:) [](mailto:)", "MAILTO: mailto:", ["MAILTO:", "MAILTO:"], ["mailto:", "mailto:"]],
		["[x@y.z](MAILTO:x@y.z)", "x@y.z", ["MAILTO:x@y.z", "x@y.z"]],
		// Titles, quotes and tags in them.
		[
			`[a](https://b.c "x\\"><img src=y>\nz")`,
			`a (https://b.c "x"><img src=y> z")`,
			["https://b.c", "a", 'x"><img src=y>\nz'],
		],
		[`[https://b.c](https://b.c 't')`, `https://b.c ("t")`, ["https://b.c", "https://b.c", "t"]],
		// References, wherever they are defined.
		[
			"[*a*][r] [r]\n\n[r]: https://b.c",
			"*a* (https://b.c) r (https://b.c)\n\n[r]: https://b.c",
			["https://b.c", "a"],
			["https://b.c", "r"],
		],
		// An image is a link: with its alt text, or its address without one; in a link, only its alt text.
		['![a "b" <c>](https://b.c/d.png)', 'a "b" <c> (https://b.c/d.png)', ["https://b.c/d.png", 'a "b" <c>']],
		["![a [b](https://b.c) c](https://d.e)", "![a b (https://b.c) c](https://d.e)", ["https://b.c", "b"]],
		["![](https://b.c/d.png)", "https://b.c/d.png", ["https://b.c/d.png", "https://b.c/d.png"]],
		["[![a](https://i.c/d.png)](https://b.c)", "a (https://b.c)", ["https://b.c", "a"]],
		["[![](https://i.c/d.png)](https://b.c)", "https://b.c", ["https://b.c", "https://b.c"]],
		["[ \n ](https://b.c)", " \n https://b.c", ["https://b.c", "https://b.c\n"]],
		["[*` `*](https://b.c)", "*` `*https://b.c", ["https://b.c", "https://b.c "]],
		// In a table, whose cells escape "|"; in a list in a quote, over several lines; in a heading.
		[
			"|x|y|\n|-|-|\n|a\\|b [p\\|q](https://b.c) z|[p](https://b.c)|\n|[p](https://b.c)||",
			"|x|y|\n|-|-|\n|a\\|b p\\|q (https://b.c) z|p (https://b.c)|\n|p (https://b.c)||",
			["https://b.c", "p|q"],
			["https://b.c", "p"],
			["https://b.c", "p"],
		],
		[
			"> - a [b\n>   c](<https://b.c>\n>   't') d\n>\n> \t[e](https://b.c)",
			'> - a b\n>   c (https://b.c "t") d\n>\n> \te (https://b.c)',
			["https://b.c", "b\nc", "t"],
			["https://b.c", "e"],
		],
		[
			"`[a](https://b.c)`\n\n|[a](https://b.c)|[a](https://b.c)|\n|-|-|",
			"`[a](https://b.c)`\n\n|a (https://b.c)|a (https://b.c)|\n|-|-|",
			["https://b.c", "a"],
			["https://b.c", "a"],
		],
		["- a\n\t[b](https://b.c)", "- a\n\tb (https://b.c)", ["https://b.c", "b"]],
		[
			"## # [a](https://b.c) ##\n\n[d](https://b.c)\n---",
			"## # a (https://b.c) ##\n\nd (https://b.c)\n---",
			["https://b.c", "a"],
			["https://b.c", "d"],
		],
		["a\0 [b](https://b.c)", "a\uFFFD b (https://b.c)", ["https://b.c", "b"]],
		["a\r\n[b](https://b.c)\r\n", "a\r\nb (https://b.c)\r\n", ["https://b.c", "b"]],
	];
	for (const [source, text, ...links] of CASES) {
		it(JSON.stringify(source), () => {
			const got = render(source);
			assert.equal(got.text, text);
			assert.deepEqual(
				got.links.map(({ href, text: shown, title }) => [href, shown, ...(title === undefined ? [] : [title])]),
				links,
			);
		});
	}

	it("only to http:, https: and mailto:, however another address is written; it is left as text", () => {
		const addresses = [
			"javascript:alert(1)",
			"JaVaScRiPt:alert(1)",
			"java&#115;cript:alert(1)",
			"java&#x0A;script:alert(1)",
			"java&Tab;script:alert(1)",
			"&#1;javascript:alert(1)",
			"\\javascript:alert(1)",
			"javascript&colon;alert(1)",
			"<java\tscript:alert(1)>",
			"< javascript:alert(1)>",
			"\u0001javascript:alert(1)",
			"vbscript:x",
			"DATA:text/html;base64,PHNjcmlwdD4=",
			"data:image/png;base64,AAAA",
			"file:///etc/passwd",
			"cid:a@b",
			"ftp://b.c",
			"//b.c/d",
			"/d",
			"d.html",
			"#d",
			" https&#58;//b.c".replace("https", "x-https"),
			"<>",
			"",
			" \n ",
		];
		for (const address of addresses) {
			for (const source of [
				`[a](${address})`,
				`![a](${address})`,
				`[a](${address} "t")`,
				`[a][r]\n\n[r]: ${address}`,
			]) {
				const { text, shown, links } = render(source);
				assert.deepEqual(links, [], source);
				assert.equal(text, source.replaceAll("\0", "\uFFFD"));
				assert.ok(shown.includes("[a]"), `${source} is shown: ${shown}`);
			}
		}
		for (const address of ["javascript:alert(1)", "JAVASCRIPT:x", "data:text/html,x", "vbscript:x", "cid:x"]) {
			assert.deepEqual(render(`<${address}>`).links, [], address);
			assert.equal(render(`<${address}>`).shown, `<${address}>\n`);
		}
	});
});

describe("renderMarkdown: raw HTML is text (B68)", () => {
	const TAGS = [
		"<script>alert(1)</script>",
		"<img src=https://b.c/x.png onerror=alert(1)>",
		'<a href="javascript:alert(1)" onclick="x">y</a>',
		'<p style="color:red" class="x">y</p>',
		"<!-- x --><![CDATA[y]]><?php z ?><!DOCTYPE html>",
		"</p></blockquote></td></code></pre><iframe src=//b.c>",
		"&lt;script&gt;&#60;b&#62;",
	];
	/** Every place Markdown has for text, with X where the tag goes. */
	const PLACES = [
		"X",
		"a X b",
		"# X",
		"X\n===",
		"- X\n  X",
		"1. X",
		"> X",
		"*X* **X** ~~X~~",
		"`X`",
		"``` X\nX\n```",
		"~~~X\nX\n~~~",
		"    X",
		"|X|b|\n|-|-|\n|X|X|",
		"[X](https://b.c)",
		'[a](https://b.c "X")',
		"[a](https://b.c 'X')",
		"[a](<https://b.c/X>)",
		"[a](https://b.c/X)",
		"![X](https://b.c)",
		"[X][r]\n\n[r]: https://b.c (X)",
		"[r]: https://b.c 'X'\n\n[r]",
		"<https://b.c/X>",
		"X\n\n<div>\nX\n</div>\n\nX",
	];
	for (const tag of TAGS) {
		it(tag, () => {
			for (const place of PLACES) {
				const source = place.replaceAll("X", tag);
				const { shown, text } = render(source);
				if (["X", "a X b", "# X", "> X", "    X"].includes(place)) {
					const typed = tag.startsWith("&") && place !== "    X" ? "<script><b>" : tag;
					assert.ok(shown.includes(typed), `${source} shows ${shown}`);
					assert.equal(text, source);
				}
			}
		});
	}
});

describe("renderMarkdown: its limits (B68)", () => {
	const nested = /^body nests lists or quotes too deep: Markdown takes at most 99 levels/;

	it("nothing is left out unseen: what is nested too deep is refused", () => {
		for (const [mark, most] of [
			[">", 99],
			["- ", 49],
		] as const) {
			assert.ok(render(`${mark.repeat(most)}end`).shown.includes("end"), `${most} x ${mark}`);
			assert.throws(() => renderMarkdown(`${mark.repeat(most + 1)}end`), { name: "InputError", message: nested });
		}
	});

	it("nothing is left out unseen: a table row with text in more cells than the header is refused", () => {
		const table = (row: string, mark = ""): string =>
			["| item | price |", "| --- | --- |", row, ""].map((l) => mark + l).join("\n");
		const message =
			/^body has a table row with more cells than the table's header, so "(.*)" would be left out of the HTML\./;
		for (const [row, lost] of [
			["| a | 10 | not incl. tax |", "not incl. tax |"],
			["a | 10 | x", "x"],
			["|  |  | x | y |", "x | y |"],
			["| a |  | x |", "x |"],
			["| a \\| b | 10 | x |", "x |"],
			["| [a](https://b.c) | 10 | x |", "x |"],
		] as const) {
			for (const mark of ["", "> ", "- "]) {
				const source = mark === "- " ? table(row, "  ").replace("  ", mark) : table(row, mark);
				assert.throws(
					() => renderMarkdown(source),
					(err: Error) => err.name === "InputError" && err.message.match(message)?.[1] === lost,
					source,
				);
			}
		}
		for (const row of [
			"| a | 10 |",
			"| a | 10 | |",
			"a | 10",
			"| a |",
			"|  |  |",
			"| | | |",
			"| a \\| b | \\| |",
			"| `x` | 10 |  ",
		]) {
			for (const mark of ["", "> "]) assert.match(render(table(row, mark)).html, /<table>/, row);
		}
	});

	it("a source over MAX_MARKDOWN_CHARS is refused", () => {
		assert.equal(renderMarkdown("a".repeat(MAX_MARKDOWN_CHARS)).text.length, MAX_MARKDOWN_CHARS);
		assert.throws(() => renderMarkdown("a".repeat(MAX_MARKDOWN_CHARS + 1)), {
			name: "InputError",
			message: "body has 1000001 characters of Markdown; at most 1000000 are taken. Nothing was saved or sent.",
		});
	});

	it("one long reference used many times is refused, not written out", () => {
		const long = "x".repeat(200_000);
		for (const definition of [`https://b.c/${long}`, `https://b.c "${long}"`]) {
			const source = `[a]: ${definition}\n\n${"[a] ".repeat(50)}`;
			assert.throws(() => renderMarkdown(source), { name: "InputError", message: /^body's links have over 10000000 / });
			assert.equal(render(source.slice(0, -4)).links.length, 49);
		}
	});

	it("a reference used often is a link each time", () => {
		// markdown-it leaves those after 100,000 characters as typed.
		const source = `[a]: https://b.c/${"x".repeat(5_000)}\n\n${"[a] ".repeat(100)}`;
		assert.equal(render(source).links.length, 100);
	});

	/** How long `run` takes, in seconds, the better of two runs: a test's timeout can't stop code that never waits. */
	const secondsOf = (run: () => void): number => {
		const once = (): number => {
			const start = process.hrtime.bigint();
			run();
			return Number(process.hrtime.bigint() - start) / 1e9;
		};
		return Math.min(once(), once());
	};

	/**
	 * Fails when `slow` takes longer than `limit` gives for the time of `fast`. Just over it (less than twice), both are
	 * timed again, up to 4 times, and the best times count: a busy machine can slow down one run, but not every one.
	 */
	const assertTime = (fast: () => void, slow: () => void, limit: (seconds: number) => number, what: string): void => {
		let [fastest, slowest] = [secondsOf(fast), secondsOf(slow)];
		for (let again = 0; again < 4 && slowest >= limit(fastest) && slowest < 2 * limit(fastest); again++) {
			[fastest, slowest] = [Math.min(fastest, secondsOf(fast)), Math.min(slowest, secondsOf(slow))];
		}
		assert.ok(slowest < limit(fastest), `${what}: ${slowest} s, against ${fastest} s`);
	};

	/** Stop the module's clock for a test (a mock would keep a record of each of the many looks at it). */
	const stopClock = (t: TestContext): void => {
		Object.defineProperty(performance, "now", { value: () => 0, configurable: true });
		// Its own `now` goes, and its prototype's shows again.
		t.after(() => delete (performance as { now?: () => number }).now);
	};

	// These compare two times, with the module's clock stopped, so that a slow machine or a coverage run changes nothing.
	it("a long hostile source takes time in proportion to its length", (t) => {
		stopClock(t);
		for (const part of ["*", "[", "`", "`a``", "[a](", "![", "*[a_ ", "- a\n", "[a](https://b.c)\n", "|a", "<a"]) {
			const [short, long] = [25_000, 100_000].map(
				(length) => () => assert.ok(renderMarkdown(part.repeat(length / part.length)).text.length > 0),
			) as [() => void, () => void];
			assertTime(short, long, (seconds) => 8 * seconds + 0.05, `${part}, 4 times as long`);
		}
	});

	it("many images in one link, or many quoted attributions, are read once each", (t) => {
		stopClock(t);
		// Images in a link take about as long as the images alone, and at least 13 times that when read again and again.
		// Attributions take about 4 times as long as other lines, over 8 on CI's Windows, and about 330 when read again and
		// again: so their limit is wide.
		const images = "![](https://b.c)".repeat(40_000);
		const inLink = (): void => assert.equal(renderMarkdown(`[${images}](https://d.e)`).text, "https://d.e");
		assertTime(
			() => renderMarkdown(images),
			inLink,
			(seconds) => 8 * seconds,
			"images in a link",
		);
		const quoted = (line: string): (() => void) => {
			const body = `${line.repeat(20_000)}x`;
			return () => assert.equal(bodyArgs({ body, body_format: "markdown" }).body, body);
		};
		assertTime(quoted("> written\n"), quoted("> wrote:\n"), (seconds) => 40 * seconds, "attributions");
	});

	const slow = {
		name: "InputError",
		message:
			'body takes over 5 seconds to read as Markdown: shorten it, or send it as "text". Nothing was saved or sent.',
	};

	it("a source markdown-it reads in quadratic time is stopped", () => {
		const source = ">-\nb\n".repeat(MAX_MARKDOWN_CHARS / 5);
		const start = performance.now();
		assert.throws(() => renderMarkdown(source), slow);
		assert.ok(performance.now() - start < 15_000);
	});

	it("the time is checked at blocks, at the lines of one, and in a line", (t) => {
		let now = 0;
		// Each look at the clock is 0.1 seconds after the one before.
		t.mock.method(performance, "now", () => (now += 100));
		for (const part of ["a\n\n", "a\n", "> a\nb\n", "*a* "]) {
			assert.throws(() => renderMarkdown(part.repeat(100)), slow, part);
		}
		assert.equal(renderMarkdown("a").html, "<p>a</p>\n");
	});
});

const SIGNATURE = "Daryl *Q*\n<b>W</b> [x](https://w.example)";
const SIGNATURE_HTML = "Daryl *Q*<br>&lt;b&gt;W&lt;/b&gt; [x](https://w.example)";
const QUOTED = "*not* [a link](https://evil.example)\r\n# <i>nor</i>\r\n-- \r\nBob";

for (const layout of Object.keys(LAYOUTS) as LayoutName[]) {
	const L = LAYOUTS[layout];
	describe(`${layout} layout: body_format (B68)`, () => {
		let imap: MockImapServer;
		let port: number;
		let smtp: CapturingSmtp;
		let dir: string;
		let client: Client;
		before(async () => {
			imap = await startImap(layout);
			port = imap.address().port;
			smtp = await startSmtp();
			dir = mkdtempSync(join(tmpdir(), "imap-mcp-md-"));
			writeFileSync(join(dir, "signature.txt"), SIGNATURE);
			client = await connectMcp(
				envFor(port, { ...sendEnv(smtp), SMTP_SAVE_SENT: "false", SIGNATURE_FILE: join(dir, "signature.txt") }),
			);
			await appendRaw(
				port,
				L.archive,
				"From: Bob <bob@example.com>\r\nTo: me@example.com\r\nSubject: q\r\nMessage-ID: <q@example.com>\r\n" +
					`Date: Thu, 01 Jan 2026 12:00:00 +0000\r\n\r\n${QUOTED}\r\n`,
				[],
			);
		});
		after(async () => {
			await client.close();
			await new Promise<void>((resolve) => imap.close(resolve));
			await new Promise<void>((resolve) => smtp.server.close(resolve));
			rmSync(dir, { recursive: true, force: true });
		});

		const markdown = { to: "x@example.com", subject: "s", body_format: "markdown" };
		/** A tool's result, which must not be an error. */
		const done = async <Name extends ToolName>(tool: Name, args: ToolArgs): Promise<Reply<Name>> => {
			const res = await call(client, tool, args);
			assert.ok(!res.error, res.error);
			return res;
		};
		/** The newest draft's UID: without UIDPLUS a result doesn't say. */
		const newestUid = async (): Promise<number> => ((await inspect(port, L.drafts)).at(-1) as InspectedMessage).uid;
		/** The text (without its last line breaks) and the HTML of the newest draft. */
		const newest = async (): Promise<{ text: string; html: string | false | undefined }> => {
			const { text, html } = ((await inspect(port, L.drafts)).at(-1) as InspectedMessage).parsed;
			return { text: (text as string).replace(/\n+$/, ""), html };
		};
		/** Replaces the newest draft. */
		const update = async (args: ToolArgs): Promise<Reply<"update_draft">> =>
			done("update_draft", { uid: await newestUid(), body_format: "markdown", ...args });

		it("send_email and create_draft send both parts, the signature as it is", async () => {
			const args = { ...markdown, body: "**Hi** [you](https://b.c)\n" };
			await done("send_email", args);
			await done("create_draft", args);
			const sent = await simpleParser(smtp.received.at(-1)?.raw as string);
			for (const { text, html } of [sent, await newest()]) {
				assert.equal(text?.trimEnd(), `**Hi** you (https://b.c)\n\n-- \n${SIGNATURE}`);
				assert.equal(
					html,
					`<p><strong>Hi</strong> <a href="https://b.c">you</a></p>\n<br><br>-- <br>${SIGNATURE_HTML}`,
				);
			}
			await done("create_draft", { ...markdown, body: "" });
			assert.deepEqual(await newest(), { text: `-- \n${SIGNATURE}`, html: false }, "an empty body has no HTML");
		});

		const QUOTE_LINES = ["*not* [a link](https://evil.example)", "# <i>nor</i>", "-- ", "Bob"];
		const QUOTE_HTML = ["*not* [a link](https://evil.example)", "# &lt;i&gt;nor&lt;/i&gt;", "-- ", "Bob"];

		it("a reply's quote is as typed, and stays so when its draft is updated", async () => {
			await done("create_draft", {
				body: "*Yes*",
				body_format: "markdown",
				reply_to_uid: 1,
				reply_to_folder: L.archive,
			});
			const said = "On Thu, 01 Jan 2026 12:00:00 +0000, Bob wrote:";
			const draft = await newest();
			const tail = `-- \n${SIGNATURE}\n\n${[said, ...QUOTE_LINES.map((l) => `> ${l}`)].join("\n")}`;
			assert.equal(draft.text, `*Yes*\n\n${tail}`);
			assert.equal(
				draft.html,
				`<p><em>Yes</em></p>\n<br><br>-- <br>${SIGNATURE_HTML}<p>${said}</p><blockquote>${QUOTE_HTML.join("<br>")}</blockquote>`,
			);
			// The draft's own body, edited: neither the signature nor the quote is read as Markdown, and no second signature
			// is added, to either part, though the file has another one by now.
			writeFileSync(join(dir, "signature.txt"), "Another");
			await update({ body: draft.text.replace("*Yes*", "**No**") });
			writeFileSync(join(dir, "signature.txt"), SIGNATURE);
			const updated = await newest();
			assert.equal(updated.text, `**No**\n\n${tail}`);
			assert.equal(
				updated.html,
				`<p><strong>No</strong></p>\n<br><br>-- <br>${SIGNATURE_HTML}<br><br>${said}<br>${QUOTE_HTML.map((l) => `&gt; ${l}`).join("<br>")}`,
			);
		});

		it("without a signature too; a quote with the user's own text below it is Markdown", async () => {
			const quote = "On 2026-01-01, Bob wrote:\n> *a*\n> [b](https://b.c)";
			await done("create_draft", { ...markdown, signature: false, body: `*x*\n\n${quote}` });
			assert.deepEqual(await newest(), {
				text: `*x*\n\n${quote}`,
				html: "<p><em>x</em></p>\n<br><br>On 2026-01-01, Bob wrote:<br>&gt; *a*<br>&gt; [b](https://b.c)",
			});
			// The attribution of a message without a date, from a sender whose name starts with ">".
			await done("create_draft", { ...markdown, signature: false, body: "*x*\r\n\r\n> Bob wrote:\r\n> *a*\r\n> *b*" });
			assert.equal((await newest()).html, "<p><em>x</em></p>\n<br><br>&gt; Bob wrote:<br>&gt; *a*<br>&gt; *b*");
			await done("create_draft", { ...markdown, signature: false, body: `${quote}\n\n*x*` });
			assert.match(
				(await newest()).html as string,
				/<blockquote>\n<p><em>a<\/em><br>\n<a href="https:\/\/b\.c">b<\/a>/,
			);
		});

		for (const signature of [true, false]) {
			it(`a forwarded text is as typed, and stays so when its draft is updated (signature: ${signature})`, async () => {
				const forward = { forward_uid: 1, forward_folder: L.archive };
				await done("create_draft", { ...markdown, body: "*See*", signature, ...forward });
				const draft = await newest();
				const html = draft.html as string;
				const [, text] = draft.text.split("\n\n---------- Forwarded message ----------\n") as [string, string];
				const [own, block] = html.split("<br><br><div>---------- Forwarded message ----------<br>") as [string, string];
				assert.ok(text.endsWith(QUOTE_LINES.join("\n")), text);
				assert.equal(own, `<p><em>See</em></p>\n${signature ? `<br><br>-- <br>${SIGNATURE_HTML}` : ""}`);
				assert.ok(block.endsWith(`<br><br>${QUOTE_HTML.join("<br>")}</div>`), block);
				await update({ body: draft.text.replace("*See*", "**Look**"), signature });
				const updated = await newest();
				assert.equal(updated.text, draft.text.replace("*See*", "**Look**"));
				assert.equal(updated.html, html.replace("<em>See</em>", "<strong>Look</strong>"));
			});
		}

		it("update_draft replaces both parts, and signs a body that has no signature", async () => {
			await done("create_draft", { ...markdown, body: "*a*", signature: false });
			await update({ body: "**b**\n-- x" });
			assert.deepEqual(await newest(), {
				text: `**b**\n-- x\n\n-- \n${SIGNATURE}`,
				html: `<p><strong>b</strong><br>\n-- x</p>\n<br><br>-- <br>${SIGNATURE_HTML}`,
			});
		});

		it("update_draft: an embedded image the old HTML showed goes by the rule for a replaced HTML", async () => {
			const raw = (subject: string): string =>
				`From: me@example.com\r\nTo: x@example.com\r\nSubject: ${subject}\r\nMIME-Version: 1.0\r\n` +
				'Content-Type: multipart/related; boundary="BB"\r\n\r\n' +
				'--BB\r\nContent-Type: text/html\r\n\r\n<p>x <img src="cid:pic@x"></p>\r\n' +
				'--BB\r\nContent-Type: image/png; name="pic.png"\r\nContent-ID: <pic@x>\r\nContent-Disposition: inline; filename="pic.png"\r\n' +
				"Content-Transfer-Encoding: base64\r\n\r\niVBORw0KGgo=\r\n--BB--\r\n";
			await appendRaw(port, L.drafts, raw("image"));
			const res = await update({ body: "![x](https://b.c/x.png)", signature: false });
			assert.deepEqual(res.kept_attachments, [{ filename: "pic.png", size: 8 }], "kept, as with any new HTML");
			assert.equal((await newest()).html, '<p><a href="https://b.c/x.png">x</a></p>\n');
		});

		it("update_draft: a new body without body_format makes the draft plain text (D61)", async () => {
			await done("create_draft", { ...markdown, body: "*a*", signature: false });
			const res = await update({ body: "*b*", body_format: undefined, signature: false });
			assert.match(res.html, /^removed: /);
			assert.deepEqual(await newest(), { text: "*b*", html: false });
		});

		it('"text", null and no body_format are the same: the body is sent as typed, without HTML', async () => {
			for (const body_format of ["text", null, undefined]) {
				await done("create_draft", { ...markdown, body: "**a** [b](https://b.c)", body_format, signature: false });
				assert.deepEqual(await newest(), { text: "**a** [b](https://b.c)", html: false });
			}
		});
	});
}

describe("body_format is checked before any connection (B68)", () => {
	let client: Client;
	before(async () => {
		// Nothing listens on port 1: a call that got as far as connecting would say so.
		client = await connectMcp(envFor(1, { ALLOW_SEND: "true", SMTP_HOST: "127.0.0.1", SMTP_PORT: "1" }));
	});
	after(() => client.close());

	const FORMAT = 'body_format must be "text" or "markdown"';
	const CASES: [args: ToolArgs, message: string][] = [
		[{ body: "a", html: "<p>a</p>" }, 'html can\'t be given with body_format "markdown": the HTML is made from body'],
		[{ body: "a", html: "" }, 'html can\'t be given with body_format "markdown": the HTML is made from body'],
		[{}, 'body is required with body_format "markdown"'],
		[{ body: null }, 'body is required with body_format "markdown"'],
		[{ body: { path: "x" } }, "body must be text, not an object: give it as plain text (a string)"],
		[{ body: "a", body_format: "html" }, FORMAT],
		[{ body: "a", body_format: ["markdown"] }, FORMAT],
		[
			{ body: ">".repeat(200) },
			"body nests lists or quotes too deep: Markdown takes at most 99 levels (a list is two). Nothing was saved or sent.",
		],
	];
	for (const tool of ["create_draft", "update_draft", "send_email"] as const) {
		it(tool, async () => {
			const target = tool === "update_draft" ? { uid: 1 } : { to: "x@example.com", subject: "s" };
			for (const [args, message] of CASES) {
				const { error } = await call(client, tool, { ...target, body_format: "markdown", ...args });
				assert.equal(error, `Error: ${message}`);
			}
		});
	}
});

it("markdown-it has an exact version: the module leans on its inside, and an installed package has no lock file (B68)", () => {
	const { dependencies } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
		dependencies: Record<string, string>;
	};
	assert.match(dependencies["markdown-it"] as string, /^\d+\.\d+\.\d+$/);
});
