// The documentation that is tied to the code (B74): the generated tool reference, the messages troubleshooting quotes,
// and the links and names in the guides.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import MarkdownIt from "markdown-it";
import ts from "typescript";
import {
	accountsText,
	defaultOf,
	descriptionParts,
	firstDifference,
	LIMITS,
	renderReference,
	SWITCHES,
	toolsFor,
} from "../scripts/gen-tool-reference.js";
import { ACCOUNT_SETTINGS, SERVER_WIDE_SETTINGS } from "../src/lib/accounts.ts";
import { readMessages } from "./support/messages.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), "utf8").replaceAll("\r\n", "\n");

const REFERENCE = "docs/reference/tools.md";
const TROUBLESHOOTING = "docs/guide/troubleshooting.md";
const GUIDES = [
	TROUBLESHOOTING,
	"docs/guide/faq.md",
	"docs/guide/index.md",
	"docs/guide/getting-started.md",
	"docs/guide/providers.md",
	"docs/guide/security.md",
	"docs/guide/several-accounts.md",
	"docs/guide/for-the-ai.md",
];

/** A Markdown file's tokens, as GitHub reads tables and inline code. */
const tokensOf = (text) => new MarkdownIt().parse(text, {});

/** What a reader sees of an inline token. */
const plain = ({ children }) => children.map(({ content }) => content).join("");

describe("the tool reference (B74)", () => {
	const tools = toolsFor(SWITCHES);

	it("is what the tool definitions give: npm run docs:check, on this system's line endings", () => {
		const { scripts } = JSON.parse(read("package.json"));
		assert.equal(scripts["docs:check"], `${scripts["docs:tools"]} --check`);
		assert.match(read(".github/workflows/ci.yml"), /^ {6}- run: npm run docs:check$/m);
		const before = readFileSync(join(ROOT, REFERENCE));
		const run = spawnSync(process.execPath, [...scripts["docs:check"].split(" ").slice(1)], {
			cwd: ROOT,
			encoding: "utf8",
			timeout: 60000,
		});
		assert.equal(run.stderr, "gen-tool-reference: docs/reference/tools.md is up to date\n");
		assert.equal(run.status, 0);
		assert.deepEqual(readFileSync(join(ROOT, REFERENCE)), before);
	});

	it("finds the first line that differs, whatever the line breaks", () => {
		assert.equal(firstDifference("a\r\nb\r\n", "a\nb\n"), null);
		assert.equal(firstDifference("a\nb\n", "a\nc\n"), 2);
		assert.equal(firstDifference("a\n", "a\nb\n"), 2);
		assert.equal(firstDifference("a\nb\nc", "a\nb"), 3);
	});

	it("knows every setting that changes the tool list", () => {
		// What a setting of each type is tried with. IMAP_TOOLS only leaves tools out; IMAP_ACCOUNTS_FILE names a file to read.
		const SAMPLES = { string: ["/sample"], number: ["1000"], boolean: ["true", "false"], password: ["sample"] };
		const skipped = ["IMAP_TOOLS", "IMAP_ACCOUNTS_FILE"];
		const types = {
			...Object.fromEntries(SERVER_WIDE_SETTINGS.map((name) => [name, undefined])),
			...ACCOUNT_SETTINGS,
		};
		const list = (env) => JSON.stringify([...toolsFor(env)]);
		const changing = Object.entries(types)
			.filter(([name]) => !skipped.includes(name))
			.filter(([name, type]) => {
				const { [name]: _own, ...others } = SWITCHES;
				const samples = type ? SAMPLES[type] : Object.values(SAMPLES).flat();
				return samples.some((value) => list({ ...others, [name]: value }) !== list(others));
			})
			.map(([name]) => name);
		assert.deepEqual(changing.sort(), [...Object.keys(SWITCHES), ...LIMITS].sort());
	});

	it("shows every description word for word, and names what needs a setting", async () => {
		const tokens = tokensOf(await renderReference());
		const start = (text) =>
			tokens.findIndex((token, i) => tokens[i - 1]?.type === "heading_open" && plain(token) === text);
		const WITH = /^(?:Only with|With) [A-Z_]+(?:=true)?: /;
		for (const { name, description, inputSchema } of tools.values()) {
			const from = start(name);
			const end = tokens.findIndex((token, i) => i > from && token.type === "heading_open");
			const section = tokens.slice(from + 1, end);
			const paragraphs = section
				.filter((token, i) => token.type === "inline" && section[i - 1].type === "paragraph_open")
				.map(plain)
				.filter(
					(text) => !/^(?:Effect|Its numbers depend on|Without [A-Z_]+=true): |^The result's fields:$/.test(text),
				);
			const text = paragraphs.map((paragraph) => paragraph.replace(WITH, "")).join(" ");
			const args = Object.entries(inputSchema.properties);
			assert.equal(text, args.length ? description : `${description} It takes no arguments.`, name);
			const cells = section
				.filter((token, i) => token.type === "inline" && section[i - 1].type === "td_open")
				.map(plain);
			for (const [i, [key, schema]] of args.entries()) {
				const [argument, , required, , , meaning] = cells.slice(i * 6, i * 6 + 6);
				assert.equal(argument, key, name);
				assert.equal(required, (inputSchema.required ?? []).includes(key) ? "yes" : "no", `${name}.${key}`);
				assert.equal(meaning.replace(/^Only with [A-Z_]+(?:=true)?\. /, ""), schema.description, `${name}.${key}`);
			}
		}
		const rows = read(REFERENCE).split("\n");
		const row = (start) => rows.find((line) => line.startsWith(start)).replace(/ +/g, " ");
		assert.match(row("| [`send_draft`]"), /Deletes, replaces or sends: may not be undone \| `ALLOW_SEND=true` \|$/);
		assert.match(row("| [`list_attachments`]"), /Reads only \| `ATTACHMENT_DIR` \|$/);
		assert.match(row("| `new_only`"), /\| _Only with `IMAP_STATE_DIR`\._ Only the messages/);
		assert.match(row("| `permanent`"), /\| _Only with `ALLOW_PERMANENT_DELETE=true`\._ Delete for good/);
		assert.match(row("| `uids`"), /\| list of integers \| no \| 1 to 200 items, each 1 to 4294967295 \|/);
		assert.match(row("| `state_warning`"), /\| string \| no \| `IMAP_STATE_DIR` \|$/);
	});

	it("shows what several accounts add to a description, or stops", async () => {
		const settings = { IMAP_STATE_DIR: SWITCHES.IMAP_STATE_DIR };
		for (const i of [1, 2]) {
			settings[`IMAP_${i}_NAME`] = `account${i}`;
			for (const [name, value] of Object.entries(SWITCHES)) {
				if (Object.hasOwn(ACCOUNT_SETTINGS, name)) settings[`IMAP_${i}_${name}`] = value;
			}
		}
		const tokens = tokensOf(await renderReference());
		const shown = tokens.filter(({ type }) => type === "inline").map(plain);
		const longer = [];
		for (const [name, tool] of toolsFor(settings)) {
			const single = tools.get(name);
			const text = accountsText(tool, single);
			assert.equal(text !== "", tool.description !== single.description, name);
			if (!text) continue;
			longer.push(name);
			assert.equal(tool.description.replace(` ${text}`, ""), single.description, name);
			assert.ok(shown.includes(text), name);
		}
		assert.deepEqual(longer, ["list_emails", "search_emails"]);
		assert.ok(shown.includes("The text of list_emails, search_emails then also says:"));

		const single = { name: "a_tool", description: "One. Two.", inputSchema: { properties: { uid: {} } } };
		const other = (changes) => ({ ...single, ...changes });
		assert.equal(accountsText(other({ description: "One. More. Two." }), single), "More.");
		assert.throws(() => accountsText(other({ description: "One. Other." }), single), /a_tool's text differs/);
		const inputSchema = { properties: { uid: { minimum: 1 }, account: {} } };
		assert.throws(() => accountsText(other({ inputSchema }), single), /a_tool's arguments or effect differ/);
		assert.throws(
			() => accountsText(other({ annotations: { readOnlyHint: true } }), single),
			/arguments or effect differ/,
		);
	});

	it("gives the default each description states, and none where it states none", () => {
		const described = [...tools.values()].flatMap(({ name, inputSchema }) =>
			Object.entries(inputSchema.properties).map(([key, { description }]) => ({ name, key, description })),
		);
		const defaults = new Map();
		for (const { name, key, description } of described) {
			const value = defaultOf(description);
			// "defaults" says what another field gets.
			assert.equal(value !== "", /\bdefault\b/i.test(description), `${name}.${key}: ${value}`);
			if (value) defaults.set(value, (defaults.get(value) ?? 0) + 1);
		}
		assert.deepEqual([...defaults.keys()].sort(), [
			'"json"',
			'"text"',
			"0",
			"20",
			"20000",
			"INBOX",
			"every attachment that is not embedded",
			"false",
			"the account's HIDE_AUTOMATED, else false",
			"true",
		]);
	});

	it("tells a description's parts apart by setting, or stops", () => {
		const full = "One. Two with A. Three. Four with B.";
		assert.deepEqual(
			descriptionParts(full, [
				{ name: "B", text: "One. Two with A. Three. Four." },
				{ name: "A", text: "One. Three. Four with B." },
			]),
			[
				{ text: "One." },
				{ name: "A", instead: "", text: "Two with A." },
				{ text: "Three." },
				{ name: "B", instead: "Four.", text: "Four with B." },
			],
		);
		assert.deepEqual(descriptionParts(full, []), [{ text: full }]);
		// Two settings that change one sentence, and one that only takes a sentence away.
		const twice = ["A", "B"].map((name) => ({ name, text: "One. Three. Four with B." }));
		assert.throws(() => descriptionParts(full, twice), /the description's part for B can't be told apart/);
		assert.throws(() => descriptionParts("One.", [{ name: "A", text: "One. Two." }]), /part for A can't be told apart/);
	});
});

describe("the messages troubleshooting quotes (B74)", () => {
	const { files, find } = readMessages();
	const quotes = tokensOf(read(TROUBLESHOOTING))
		.filter(({ type, info }) => type === "fence" && info === "text")
		.flatMap(({ content }) => content.trimEnd().split("\n"));
	const found = new Map(quotes.map((quote) => [quote, find(quote)]));

	it("are all in src/, word for word", () => {
		assert.ok(quotes.length > 150, `${quotes.length} messages quoted`);
		assert.deepEqual(
			quotes.filter((quote) => !found.get(quote).size),
			[],
		);
	});

	it("include every problem that stops the server at startup", () => {
		// The files that check the settings, and in each how a problem is reported: thrown, added to a list, or returned by
		// a function that gives it (or kept as `problem` first).
		const checks = ["accounts", "attachments", "checkState", "config", "credentials", "logFile", "signatureFile"];
		const reports = /^(?:ConfigError|fail|problems\.push|invalid\.push)$/;
		const givers = /^(?:failureReason|(?!outbox)\w*Problem)$/;
		const isReported = (node) => {
			for (let at = node.parent, isReturned = false; at; at = at.parent) {
				if ((ts.isNewExpression(at) || ts.isCallExpression(at)) && reports.test(at.expression.getText())) return true;
				if (ts.isBinaryExpression(at) && at.left.getText() === "problem") return true;
				isReturned ||= ts.isReturnStatement(at);
				if (ts.isFunctionDeclaration(at)) return isReturned && givers.test(at.name.text);
			}
			return false;
		};
		const quoted = new Set([...found.values()].flatMap((items) => [...items]));
		const problems = checks
			.flatMap((name) => files.get(join(ROOT, "src", "lib", `${name}.ts`)).texts)
			.filter(({ texts, node }) => (texts.join(" ").match(/\w+/g) ?? []).length > 1 && isReported(node));
		assert.ok(problems.length > 90, `${problems.length} startup problems found`);
		assert.deepEqual(
			problems.filter((item) => !quoted.has(item)).map(({ texts }) => texts.join("<...>")),
			[],
		);
	});

	it("would be missed after one changed word, and a text too short to tell is never found", (t) => {
		const dir = mkdtempSync(join(tmpdir(), "docs-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		mkdirSync(join(dir, "lib"));
		writeFileSync(
			join(dir, "names.ts"),
			'export const NAME = "THE_FILE";\nexport const OTHER = "A_FILE";\nexport const ADVICE = "Make it first.";\n' +
				"export const MAX_FILES = 20;\nexport const WAIT_MS = 5_000;\n",
		);
		writeFileSync(
			join(dir, "lib", "other.ts"),
			'export const far = "is far away";\nexport const KINDS = { drafts: 1 };\n' +
				"export const folder = (kind) => `No ${kind} folder. Set ${kind.toUpperCase()}_DIR`;\n",
		);
		writeFileSync(
			join(dir, "main.ts"),
			'import { ADVICE, MAX_FILES as MOST, NAME, OTHER, WAIT_MS } from "./names.ts";\nconst MAX = 10 * 1024;\n' +
				"// It does not exist at all.\n" +
				'const where = (path) => `${NAME} "${path}"`;\n' +
				'const problem = (path, n) => n ? `${where(path)} is ${n} bytes; the ` + `most is ${MAX}` : where(path) + " does not exist. " + ADVICE;\n' +
				"const joined = (a, b) => `${a} ${b}`;\n" +
				"const full = (config) => { const most = config.most ?? MOST; return `${NAME} holds ${most} files, the most`; };\n" +
				"const late = () => { const NAME = OTHER; return `${NAME} was held for ${WAIT_MS / 1000} seconds`; };\n" +
				"const wrong = (NAME) => `${NAME} is not a setting`;\n" +
				"const again = (n) => (n ? again(n - 1) : `no more`);\nconst end = (n) => `There is ${again(n)}`;\n",
		);
		const has = (quote) => readMessages(dir).find(quote).size > 0;
		for (const quote of [
			'THE_FILE "<path>" does not exist. Make it first.',
			'THE_FILE "<path>" is <n> bytes; the most is 10240',
			'THE_FILE "<path>" does not exist. Make …',
			'THE_FILE "<path>" does …',
			"No drafts folder. Set DRAFTS_DIR",
			"No <kind> folder. Set <KIND>_DIR",
			"THE_FILE holds 20 files, the most",
			"A_FILE was held for 5 seconds",
			"<name> is not a setting",
			"A_FILE is not a setting",
		]) {
			assert.ok(has(quote), quote);
		}
		for (const quote of [
			'THE_FILE "<path>" does not exists. Make it first.',
			'THE_FILE "<path>" does not exist. Make it now.',
			'THE_FILE "<path>" does not exist.',
			'A_FILE "<path>" does not exist. Make it first.',
			'THE_FILE "<path>" is <n> bytes; the most is 10241',
			'THE_FILE "<path>" does not exist. Do …',
			"No sent folder. Set SENT_DIR",
			// Another constant's value, or a marker where there is only one value.
			'THE_FILE "<path>" is <n> bytes; the most is 20',
			"THE_FILE holds 10240 files, the most",
			"THE_FILE holds <n> files, the most",
			"A_FILE holds 20 files, the most",
			"<name> holds 20 files, the most",
			"THE_FILE was held for 5 seconds",
			"A_FILE was held for 5000 seconds",
			// In a comment; in a file that this one doesn't import; and too little to go by.
			"It does not exist at all.",
			'THE_FILE "<path>" is far away',
			"drafts",
			"THE_FILE",
			"<path>",
			"<a> <b>",
			"",
		]) {
			assert.ok(!has(quote), quote);
		}
	});

	it("are quoted only in the blocks that are checked", () => {
		for (const token of tokensOf(read(TROUBLESHOOTING)).filter(({ type }) => type === "inline")) {
			const prose = token.children.filter(({ type }) => type === "text").map(({ content }) => content);
			assert.doesNotMatch(prose.join(" "), /["“”]/, token.content);
		}
	});
});

describe("the guides' links and names (B74)", () => {
	/** A heading's anchor on GitHub. */
	const anchorOf = (heading) =>
		heading
			.toLowerCase()
			.replace(/[^\p{L}\p{N}\s_-]/gu, "")
			.replaceAll(" ", "-");
	const anchors = new Map();
	const anchorsOf = (path) => {
		if (!anchors.has(path)) {
			const tokens = tokensOf(readFileSync(path, "utf8"));
			const headings = tokens.filter((_, i) => tokens[i - 1]?.type === "heading_open");
			anchors.set(path, new Set(headings.map((token) => anchorOf(plain(token)))));
		}
		return anchors.get(path);
	};

	it("lead to a file and a heading that are there", () => {
		let count = 0;
		const others = ["README.md", "CHANGELOG.md", "CONTRIBUTING.md", "SECURITY.md", "docs/architecture.md"];
		for (const file of [...others, REFERENCE, ...GUIDES]) {
			const links = tokensOf(read(file)).flatMap(({ children }) =>
				(children ?? []).filter(({ type }) => type === "link_open").map((token) => token.attrGet("href")),
			);
			for (const link of links.filter((href) => !/^[a-z]+:/i.test(href))) {
				const [path, anchor] = link.split("#");
				const target = path ? join(ROOT, dirname(file), path) : join(ROOT, file);
				assert.ok(existsSync(target), `${file}: ${link}`);
				if (anchor)
					assert.ok(anchorsOf(target).has(anchor), `${file}: ${link} (${relative(ROOT, target)} has no such heading)`);
				count++;
			}
		}
		assert.ok(count > 100, `${count} links`);
	});

	it("are the code's: each setting, tool, argument and result field", () => {
		const source = [...readMessages().files.keys()].map((path) => readFileSync(path, "utf8")).join("\n");
		const known = new Set(source.match(/\w+/g));
		// A numbered account's variable: the setting's name after IMAP_<n>_, without its own IMAP_.
		const isNumbered = (name) => {
			const rest = /^IMAP_\d_(\w+)$/.exec(name)?.[1];
			return [rest, `IMAP_${rest}`].some((setting) => Object.hasOwn(ACCOUNT_SETTINGS, setting));
		};
		let count = 0;
		for (const file of GUIDES) {
			for (const { children } of tokensOf(read(file))) {
				for (const { content } of (children ?? []).filter(({ type }) => type === "code_inline")) {
					for (const name of content.match(/\b[A-Za-z]+_\w+/g) ?? []) {
						assert.ok(known.has(name) || isNumbered(name), `${file}: ${name}`);
						count++;
					}
				}
			}
		}
		assert.ok(count > 80, `${count} names`);
	});
});
