// The documentation that is tied to the code (B74): the generated tool reference, the messages troubleshooting quotes,
// and the links and names in the guides.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import MarkdownIt, { type Token } from "markdown-it";
import ts from "typescript";
import {
	accountsText,
	defaultOf,
	descriptionParts,
	firstDifference,
	LIMITS,
	renderReference,
	requireSameRest,
	SWITCHES,
	toolsFor,
} from "../scripts/gen-tool-reference.js";
import { ACCOUNT_SETTINGS, othersMayWrite, OWNER_ONLY_ADVICE, SERVER_WIDE_SETTINGS } from "../src/lib/accounts.ts";
import { checkAttachmentDir } from "../src/lib/attachmentFolder.ts";
import { stateDirProblem } from "../src/lib/checkState.ts";
import { loadConfig, TOOL_GROUPS } from "../src/lib/config.ts";
import type { AccountConfig, ToolDefinition } from "../src/types/index.ts";
import { readMessages, type SourceFile } from "./support/messages.ts";

/** A JSON Schema of a tool list, as far as the reference shows it. */
type Schema = {
	type?: string;
	description?: string;
	enum?: unknown[];
	const?: unknown;
	anyOf?: Schema[];
	items?: Schema;
	properties?: Record<string, Schema>;
	required?: string[];
	minimum?: number;
	maximum?: number;
	minLength?: number;
	maxLength?: number;
	minItems?: number;
	maxItems?: number;
	uniqueItems?: boolean;
};

/** An argument's schema: it always has a description. */
type ArgumentSchema = Schema & { description: string };

/** A tool of a tool list, as the reference shows it. */
type ShownTool = {
	name: string;
	description: string;
	inputSchema: { properties: Record<string, ArgumentSchema>; required?: string[] };
	outputSchema?: Schema;
};

/** The settings of othersMayWrite and stateDirProblem that stand in for the system's. */
type FolderOptions = NonNullable<Parameters<typeof othersMayWrite>[1]>;

/** Gives a folder's owner, mode and kind, or throws. */
type StatFolder = () => ReturnType<NonNullable<FolderOptions["stat"]>>;

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8").replaceAll("\r\n", "\n");

const REFERENCE = "docs/reference/tools.md";
const CONFIGURATION = "docs/reference/configuration.md";
const BEHAVIOUR = "docs/reference/tool-behaviour.md";
const TROUBLESHOOTING = "docs/guide/troubleshooting.md";
const SAVING_TOKENS = "docs/guide/saving-tokens.md";
const GUIDES = [
	TROUBLESHOOTING,
	"docs/guide/faq.md",
	"docs/guide/index.md",
	"docs/guide/getting-started.md",
	"docs/guide/providers.md",
	"docs/guide/security.md",
	"docs/guide/several-accounts.md",
	"docs/guide/for-the-ai.md",
	"docs/guide/recipes.md",
	"docs/guide/checking-a-release.md",
	SAVING_TOKENS,
];

/** A Markdown file's tokens, as GitHub reads tables and inline code. */
const tokensOf = (text: string): Token[] => new MarkdownIt().parse(text, {});

/** An argument's bounds as the reference words them, written apart from the script that makes it. */
const boundsInWords = (schema: Schema): string => {
	if (schema.anyOf) return schema.anyOf.map(boundsInWords).filter(Boolean).join("; ");
	const { minimum, maximum, minLength, maxLength, minItems, maxItems, uniqueItems } = schema;
	if (schema.items) {
		const each = boundsInWords(schema.items);
		return `${minItems === undefined ? "at most" : `${minItems} to`} ${maxItems} items${uniqueItems ? ", no item twice" : ""}${each ? `, each ${each}` : ""}`;
	}
	if (maximum !== undefined) return `${minimum} to ${maximum}`;
	if (maxLength !== undefined)
		return `${minLength === undefined ? "at most" : `${minLength} to`} ${maxLength} characters`;
	assert.deepEqual([minimum, minLength], [undefined, undefined], "a lower bound alone has no words here");
	return "";
};

/** A type as the reference words it, code spans without their backquotes. */
const typeInWords = (schema: Schema): string => {
	if (schema.anyOf) return schema.anyOf.map(typeInWords).join(", or ");
	const values = valuesOf(schema.items ? {} : schema, ["enum", "const"]);
	if (values.length)
		return values
			.flat()
			.map((value) => JSON.stringify(value))
			.join(" or ");
	if (!schema.items) return schema.type ?? "any";
	const item = typeInWords(schema.items);
	return `list of ${item}${/^\w+$/.test(item) ? "s" : ""}`;
};

/** What a reader sees of an inline token, which always has children. */
const plain = ({ children }: Token): string => (children as Token[]).map(({ content }) => content).join("");

/** The tool list for some settings. */
const listTools = (env: Record<string, string>): Map<string, ShownTool> =>
	toolsFor(env) as Map<string, ToolDefinition> as Map<string, ShownTool>;

/** A result's or an argument list's fields by path, those of its lists and objects included, for comparing. */
const fieldPaths = (schema: Schema | undefined, prefix = ""): string[] =>
	Object.entries(schema?.properties ?? {}).flatMap(([key, field]) => [
		`${prefix}${key}`,
		...fieldPaths(field, `${prefix}${key}.`),
		...fieldPaths(field.items, `${prefix}${key}[].`),
	]);

/** The field that one of fieldPaths' paths names. */
const fieldAt = (schema: Schema | undefined, path: string): Schema => {
	let field = schema;
	for (const key of path.replaceAll("[].", "[]..").split("."))
		field = key === "" ? field?.items : field?.properties?.[key.replace("[]", "")];
	assert.ok(field, path);
	return field;
};

/** Every value of the JSON Schema keywords `keys` in a schema, those of its choices and items included. */
const valuesOf = (schema: Schema, keys: (keyof Schema)[]): unknown[] => [
	...keys.filter((key) => key in schema).flatMap((key) => schema[key]),
	...[...(schema.anyOf ?? []), ...(schema.items ? [schema.items] : [])].flatMap((part) => valuesOf(part, keys)),
];

describe("the tool reference (B74)", () => {
	const tools = listTools(SWITCHES);
	/** The tool lists that `names` settings give, each left out of SWITCHES. */
	const withoutEach = Object.keys(SWITCHES).map((name): [string, Map<string, ShownTool>] => {
		const { [name]: _own, ...others }: Record<string, string> = SWITCHES;
		return [name, listTools(others)];
	});
	/** Two accounts, each with every setting. */
	const severalSettings: Record<string, string> = { IMAP_STATE_DIR: SWITCHES.IMAP_STATE_DIR };
	for (const [i, account] of [
		[1, "work"],
		[2, "home"],
	] as const) {
		severalSettings[`IMAP_${i}_NAME`] = account;
		for (const [name, value] of Object.entries(SWITCHES)) {
			if (Object.hasOwn(ACCOUNT_SETTINGS, name)) severalSettings[`IMAP_${i}_${name}`] = value;
		}
	}
	const several = listTools(severalSettings);

	it("is what the tool definitions give: npm run docs:check, on this system's line endings", () => {
		const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<"docs:tools" | "docs:check", string> };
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
		const SAMPLES: Record<string, string[]> = {
			// SEND_AS takes only addresses.
			string: ["/sample", "sample@example.com"],
			number: ["1000"],
			boolean: ["true", "false"],
			password: ["sample"],
		};
		const skipped = ["IMAP_TOOLS", "IMAP_ACCOUNTS_FILE"];
		const types = {
			...Object.fromEntries(SERVER_WIDE_SETTINGS.map((name) => [name, undefined])),
			...ACCOUNT_SETTINGS,
		};
		const list = (env: Record<string, string>): string => JSON.stringify([...listTools(env)]);
		const changing = Object.entries(types)
			.filter(([name]) => !skipped.includes(name))
			.filter(([name, type]) => {
				const { [name]: _own, ...others }: Record<string, string> = SWITCHES;
				const samples = type ? (SAMPLES[type] as string[]) : Object.values(SAMPLES).flat();
				return samples.some((value) => list({ ...others, [name]: value }) !== list(others));
			})
			.map(([name]) => name);
		assert.deepEqual(changing.sort(), [...Object.keys(SWITCHES), ...LIMITS].sort());
	});

	it("shows every description word for word, and names what needs a setting", async () => {
		const tokens = tokensOf(await renderReference());
		const start = (text: string): number =>
			tokens.findIndex((token, i) => tokens[i - 1]?.type === "heading_open" && plain(token) === text);
		const WITH = /^(?:Only with|With) [A-Z_]+(?:=true)?: /;
		for (const { name, description, inputSchema } of tools.values()) {
			const from = start(name);
			const end = tokens.findIndex((token, i) => i > from && token.type === "heading_open");
			const section = tokens.slice(from + 1, end);
			const paragraphs = section
				.filter((token, i) => token.type === "inline" && section[i - 1]?.type === "paragraph_open")
				.map(plain)
				.filter(
					(text) => !/^(?:Effect|Its numbers depend on|Without [A-Z_]+(?:=true)?): |^The result's fields:$/.test(text),
				);
			const text = paragraphs.map((paragraph) => paragraph.replace(WITH, "")).join(" ");
			const args = Object.entries(inputSchema.properties);
			assert.equal(text, args.length ? description : `${description} It takes no arguments.`, name);
			const cells = section
				.filter((token, i) => token.type === "inline" && section[i - 1]?.type === "td_open")
				.map(plain);
			for (const [i, [key, schema]] of args.entries()) {
				const row = cells.slice(i * 6, i * 6 + 6) as [string, string, string, string, string, string];
				const [argument, type, required, bounds, byDefault, meaning] = row;
				assert.equal(argument, key, name);
				const values = valuesOf(schema, ["enum", "const"]).map((value) => JSON.stringify(value));
				if (values.length) assert.deepEqual(type.match(/"[^"]*"|\b(?:true|false)\b/g), values, `${name}.${key}`);
				else assert.equal(type, schema.items ? `list of ${schema.items.type}s` : schema.type, `${name}.${key}`);
				assert.equal(type.startsWith("list of "), schema.type === "array", `${name}.${key}`);
				assert.equal(bounds, boundsInWords(schema), `${name}.${key}`);
				assert.equal(byDefault, defaultOf(schema.description), `${name}.${key}`);
				assert.equal(required, (inputSchema.required ?? []).includes(key) ? "yes" : "no", `${name}.${key}`);
				assert.equal(meaning.replace(/^Only with [A-Z_]+(?:=true)?\. /, ""), schema.description, `${name}.${key}`);
			}
		}
		// What each tool needs, and whose number it shows.
		for (const [name, tool] of tools) {
			const from = start(name);
			const line = (label: string): string =>
				tokens
					.slice(from, from + 8)
					.filter(({ type }) => type === "inline")
					.map(plain)
					.find((text) => text.includes(label))
					?.split(label)[1] ?? "";
			const needs = withoutEach.filter(([, list]) => !list.has(name)).map(([key]) => key);
			assert.deepEqual(line("Needs: ").match(/[A-Z]+(?:_[A-Z]+)+/g) ?? [], needs, name);
			const numbers = LIMITS.filter(
				(key) => JSON.stringify(listTools({ ...SWITCHES, [key]: "1000" }).get(name)) !== JSON.stringify(tool),
			);
			assert.deepEqual(line("Its numbers depend on: ").match(/MAX_[A-Z_]+/g) ?? [], numbers, name);
		}
		const rows = read(REFERENCE).split("\n");
		const row = (start: string): string => (rows.find((line) => line.startsWith(start)) as string).replace(/ +/g, " ");
		assert.match(row("| [`send_draft`]"), /Deletes, replaces or sends: may not be undone \| `ALLOW_SEND=true` \|$/);
		assert.match(row("| [`list_attachments`]"), /Reads only \| `ATTACHMENT_DIR` \|$/);
		// What saves only with a setting reads only without it.
		const saving = tokens.slice(start("download_attachment")).find(({ type }, i) => i > 0 && type === "inline");
		assert.match(saving ? plain(saving) : "", /^Effect: Makes changes.* Without ATTACHMENT_DIR: Reads only\./);
		assert.match(row("| `new_only`"), /\| _Only with `IMAP_STATE_DIR`\._ Only the messages/);
		assert.match(row("| `permanent`"), /\| _Only with `ALLOW_PERMANENT_DELETE=true`\._ Delete for good/);
		assert.match(row("| `uids`"), /\| list of integers \| no \| 1 to 200 items, each 1 to 4294967295 \|/);
		assert.match(row("| `state_warning`"), /\| string \| no \| `IMAP_STATE_DIR` \|$/);
	});

	it("shows what several accounts add", async () => {
		const tokens = tokensOf(await renderReference());
		const from = tokens.findIndex((token) => token.type === "inline" && plain(token) === "With several accounts");
		const section = tokens.slice(from).filter(({ type }) => type === "inline");
		const shown = section.map(plain);

		// `account`: each tool once, above the text of its own.
		const toolNames = (text: string): string[] => (text.split(" (")[0] ?? "").split(", ");
		const groups = shown.flatMap((text, i): [string[], string | undefined][] =>
			/^[a-z_, ]+ \(.*\):$/.test(text) ? [[toolNames(text), shown[i + 1]]] : [],
		);
		const meanings = new Map(
			groups.flatMap(([names, meaning]) => names.map((name): [string, string | undefined] => [name, meaning])),
		);
		assert.equal(groups.flatMap(([names]) => names).length, several.size);
		const above = new Map(
			shown.flatMap((text) => {
				const [, list, kind] = /^([a-z_, ]+) \((.*)\):$/.exec(text) ?? [];
				return list && kind ? list.split(", ").map((name): [string, string] => [name, kind]) : [];
			}),
		);
		for (const [name, { inputSchema }] of several) {
			const account = inputSchema.properties.account as ArgumentSchema;
			assert.equal(meanings.get(name), account.description, name);
			assert.equal(above.get(name), [typeInWords(account), boundsInWords(account)].filter(Boolean).join("; "), name);
		}

		// The sentences added to a description.
		const longer = [...several].filter(([name, { description }]) => description !== tools.get(name)?.description);
		assert.deepEqual(
			longer.map(([name]) => name),
			["list_emails", "search_emails"],
		);
		assert.ok(shown.includes("The text of list_emails, search_emails then also says:"));
		for (const [name, tool] of longer) {
			const text = accountsText(tool, tools.get(name));
			assert.equal(tool.description.replace(` ${text}`, ""), tools.get(name)?.description, name);
			assert.ok(shown.includes(text), name);
		}

		// The fields added to a result, by the tools that have them. An entry of `accounts` repeats the tool's own.
		const expected = new Map<string | undefined, string[]>();
		const types = new Map<string | undefined, string>();
		for (const [name, { outputSchema }] of several) {
			const own = new Set(fieldPaths(tools.get(name)?.outputSchema));
			for (const path of fieldPaths(outputSchema)) {
				if (own.has(path) || own.has(path.replace("accounts[].", ""))) continue;
				expected.set(path, [...(expected.get(path) ?? []), name]);
				types.set(path, typeInWords(fieldAt(outputSchema, path)));
			}
		}
		const cells = section.filter((token) => tokens[tokens.indexOf(token) - 1]?.type === "td_open").map(plain);
		const rows = Array.from({ length: cells.length / 3 }, (_, i) => cells.slice(i * 3, i * 3 + 3));
		assert.deepEqual(new Map(rows.map(([path, , names]) => [path, names?.split(", ")])), expected);
		assert.deepEqual(new Map(rows.map(([path, type]) => [path, type])), types);
	});

	it("stops at a difference it has no place for", () => {
		const schema = (properties: Record<string, Schema>, required?: string[]): Schema => ({
			type: "object",
			properties,
			...(required ? { required } : {}),
		});
		const uid = { type: "integer", minimum: 1 };
		const text = { type: "string" };
		const single = {
			name: "a_tool",
			description: "One. Two.",
			inputSchema: schema({ uid }),
			outputSchema: schema({ list: { type: "array", items: schema({ uid }) } }),
		};
		const other = (changes: object): object => ({
			...single,
			inputSchema: schema({ uid, account: text }, ["account"]),
			...changes,
		});

		assert.equal(accountsText(other({ description: "One. More. Two." }), single), "More.");
		assert.throws(() => accountsText(other({ description: "One. Other." }), single), /a_tool's text differs/);
		for (const inputSchema of [
			schema({ uid: { ...uid, minimum: 2 }, account: text }, ["account"]),
			schema({ uid, account: text }, ["uid", "account"]),
			schema({ uid, account: text }),
			schema({ uid, account: text, more: text }, ["account"]),
			schema({ account: text }, ["account"]),
		]) {
			assert.throws(
				() => accountsText(other({ inputSchema }), single),
				/a_tool's arguments differ with several accounts/,
			);
		}

		// An argument or a field only one of the two has is shown, so it doesn't stop.
		const listOf = (properties: Record<string, Schema>, required?: string[]): Schema =>
			schema({ list: { type: "array", items: schema(properties, required) } });
		requireSameRest(other({ outputSchema: listOf({ uid, more: text }, ["more"]) }), single, "without A");
		for (const outputSchema of [
			listOf({ uid: text }),
			listOf({ uid }, ["uid"]),
			listOf({ more: text }),
			schema({ list: { type: "string" } }),
			undefined,
		]) {
			assert.throws(
				() => requireSameRest(other({ outputSchema }), single, "without A"),
				/a_tool's result differ without A/,
			);
		}
		const annotations = { readOnlyHint: true };
		assert.throws(() => requireSameRest(other({ annotations }), single, "without A"), /effect differs without A/);
	});

	it("gives the default each description states, and none where it states none", () => {
		const described = [...tools.values()].flatMap(({ name, inputSchema }) =>
			Object.entries(inputSchema.properties).map(([key, { description }]) => ({ name, key, description })),
		);
		const defaults = new Map<string, number>();
		for (const { name, key, description } of described) {
			const value = defaultOf(description);
			// "defaults" says what another field gets.
			assert.equal(value !== "", /\bdefault\b/i.test(description), `${name}.${key}: ${value}`);
			if (value) defaults.set(value, (defaults.get(value) ?? 0) + 1);
		}
		assert.deepEqual([...defaults.keys()].sort(), [
			'"address"',
			'"json"',
			'"text"',
			"0",
			"20",
			"20000",
			"EMAIL_FROM's, or for a reply, where REPLY_FROM_ALIAS is on, the one that the original came to",
			"INBOX",
			"every attachment that is not embedded",
			"false",
			"the account's HIDE_AUTOMATED, else false",
			"the draft's own, when it is one of these, else EMAIL_FROM's",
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
			quotes.filter((quote) => !found.get(quote)?.size),
			[],
		);
	});

	it("include every problem that stops the server at startup", () => {
		// The files that check the settings, and in each how a problem is reported: thrown, added to a list, or returned by
		// a function that gives it (or kept as `problem` first).
		const checks = ["accounts", "attachmentFolder", "checkState", "config", "credentials", "logFile", "signatureFile"];
		const reports = /^(?:ConfigError|fail|(?:problems|invalid)\.(?:push|unshift))$/;
		const givers = /^(?:failureReason|(?!outbox)\w*Problems?)$/;
		const isReported = (node: ts.Node): boolean => {
			for (let at: ts.Node | undefined = node.parent, isReturned = false; at; at = at.parent) {
				if ((ts.isNewExpression(at) || ts.isCallExpression(at)) && reports.test(at.expression.getText())) return true;
				if (ts.isBinaryExpression(at) && at.left.getText() === "problem") return true;
				isReturned ||= ts.isReturnStatement(at);
				if (ts.isFunctionDeclaration(at)) return isReturned && givers.test(at.name?.text ?? "");
			}
			return false;
		};
		const quoted = new Set([...found.values()].flatMap((items) => [...items]));
		const problems = checks
			.flatMap((name) => (files.get(join(ROOT, "src", "lib", `${name}.ts`)) as SourceFile).texts)
			.filter(({ texts, node }) => {
				const words = texts.join(" ").match(/\w+/g) ?? [];
				// One without words is a message put together from values, unless it is such a value itself.
				const isMessage = texts.length > 1 && !ts.findAncestor(node.parent, ts.isTemplateExpression);
				return (words.length > 1 || isMessage) && isReported(node);
			});
		assert.ok(problems.length > 90, `${problems.length} startup problems found`);
		assert.deepEqual(
			problems.filter((item) => !quoted.has(item)).map(({ texts }) => texts.join("<...>")),
			[],
		);
	});

	it("include every form of a startup problem that is put together from parts", (t) => {
		const dir = mkdtempSync(join(tmpdir(), "docs-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));

		// Whose folder it is, or who can write it: each problem, by the folder's owner, mode or error.
		const stat = (uid: number, mode: number): ReturnType<StatFolder> => ({ uid, mode, isDirectory: () => true });
		const fails = (): never => {
			throw Object.assign(new Error("no"), { code: "EACCES" });
		};
		const kinds: [StatFolder, StatFolder, StatFolder] = [() => stat(1000, 0o777), () => stat(1001, 0o700), fails];
		const options = (own: StatFolder, above: StatFolder): FolderOptions => ({
			platform: "linux",
			uid: 1000,
			realpath: () => "/home/state",
			stat: (path) => (path === "/home/state" ? own() : path === "/home" ? above() : stat(0, 0o755)),
		});
		const fine: StatFolder = () => stat(1000, 0o700);
		const problems = kinds.map((kind) => othersMayWrite("/home/state", options(kind, fine))?.problem);
		assert.equal(new Set(problems).size, 3);
		const messages = [
			...kinds.flatMap((kind) => [
				stateDirProblem(dir, options(kind, fine)),
				stateDirProblem(dir, options(fine, kind)),
			]),
			stateDirProblem(join(dir, "missing"), options(kinds[0], fine)),
			...problems.flatMap((problem) => [
				`IMAP_LOG_FILE "<path>": the folder "<folder>" ${problem}; ${OWNER_ONLY_ADVICE}`,
				...[` ${problem}`, `: the folder "<folder>" above it ${problem}`].map(
					(what) =>
						`IMAP_ACCOUNTS_FILE "<path>"${what}; someone else could point its accounts at their own server: ${OWNER_ONLY_ADVICE}`,
				),
			]),
		];

		// outbox/ as a file and as a link.
		mkdirSync(join(dir, "target"));
		const makers: ((path: string) => void)[] = [
			(path) => writeFileSync(path, ""),
			(path) => symlinkSync(join(dir, "target"), path, "junction"),
		];
		for (const make of makers) {
			make(join(dir, "outbox"));
			assert.throws(
				() => checkAttachmentDir(dir, { subfolders: true }),
				({ message }: Error) => messages.push(message.replace(dir, "<path>")) > 0,
			);
			rmSync(join(dir, "outbox"));
		}

		assert.equal(messages.length, 18);
		const isQuoted = (message: string): boolean =>
			quotes.some((quote) => (quote.endsWith(" …") ? message.startsWith(quote.slice(0, -2)) : message === quote));
		assert.deepEqual(
			messages
				.map((message) => (message ?? "null").replace("EACCES", "<code>"))
				.filter((message) => !isQuoted(message)),
			[],
		);
	});

	it("name each part that changes once", () => {
		const isTwice = (quote: string): boolean => {
			const markers = quote.match(/<[^<>]+>/g) ?? [];
			return new Set(markers).size < markers.length;
		};
		// The one that does name the same setting twice.
		const same = "<variable> is not an account setting (<setting> is server-wide: set it once, as <setting>)";
		assert.deepEqual(quotes.filter(isTwice), [same]);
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
		const has = (quote: string): boolean => readMessages(dir).find(quote).size > 0;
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
			const prose = (token.children as Token[]).filter(({ type }) => type === "text").map(({ content }) => content);
			assert.doesNotMatch(prose.join(" "), /["“”]/, token.content);
		}
	});
});

describe("the sizes in Saving tokens (B73)", () => {
	/** A text's lines without what differs between two runs or in the layout: each number is N, and tables aren't padded. */
	const formOf = (text: string): string[] =>
		text
			.replace(/\d{4}-\d\d-\d\d|\d+(?:\.\d+)+|\d{1,3}(?:,\d{3})+|\d+/g, "N")
			.replace(/-{3,}/g, "---")
			.replace(/ +/g, " ")
			.trim()
			.split("\n");

	it("have the form npm run docs:sizes prints, and each way to save does", () => {
		const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<"docs:sizes", string> };
		const [node, ...args] = scripts["docs:sizes"].split(" ");
		assert.equal(node, "node");
		const run = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8", timeout: 60000 });
		assert.equal(run.status, 0, run.stderr);
		const [measured, ...tables] = run.stdout.trim().split("\n\n");
		assert.match(measured as string, /^Version \d+\.\d+\.\d+\S*, measured on \d{4}-\d\d-\d\d\.$/);
		assert.equal(tables.length, 3);
		const page = formOf(read(SAVING_TOKENS)).join("\n");
		for (const table of tables) assert.ok(page.includes(`\n\n${formOf(table).join("\n")}\n\n`), table);

		// The first number of each row is what a reader compares; in the tool lists it follows the number of tools.
		const sizes = tables.map((table, i) =>
			table
				.split("\n")
				.slice(2)
				.map((row) => Number(row.split(" | ")[i ? 1 : 2]?.replaceAll(",", ""))),
		);
		const [lists, listings, readings] = sizes as [number[], number[], number[]];
		assert.ok([...lists, ...listings, ...readings].every((size) => size > 0));
		assert.equal(Math.max(...lists), lists.at(-1), "everything on is the longest tool list");
		const [json, noPreviews, compact, both] = listings as [number, number, number, number];
		assert.ok(json > noPreviews && noPreviews > compact && compact > both, String(listings));
		const [whole, trimmed, email, trimmedEmail] = readings as [number, number, number, number];
		assert.ok(whole > trimmed && email > trimmedEmail, String(readings));
	});
});

describe("the files and tests that the project's documents name (B72)", () => {
	const DOCS = ["SECURITY.md", "CONTRIBUTING.md", "docs/architecture.md"];
	/** Names in backquotes that look like a file's, and are none of this repository's: a user's own, or made and not kept. */
	const OTHERS = ["state.json", "accounts.json", "docs/api/"];
	const files = ["src", "test", "scripts", ".github", "docs", "plugin"].flatMap((dir) =>
		(readdirSync(join(ROOT, dir), { recursive: true }) as string[]).map(
			(path) => `${dir}/${path.replaceAll("\\", "/")}`,
		),
	);

	it("a file named in backquotes is there", () => {
		let count = 0;
		for (const doc of DOCS) {
			const names = tokensOf(read(doc)).flatMap(({ children }) =>
				(children ?? []).filter(({ type }) => type === "code_inline").map(({ content }) => content),
			);
			for (const name of names) {
				if (!/^(?:[\w./-]+\.(?:ts|js|md|yml|json|sh)|(?:src|test|docs|scripts|plugin)\/[\w./-]*)$/.test(name)) continue;
				if (OTHERS.includes(name)) continue;
				assert.ok(existsSync(join(ROOT, name)) || files.some((file) => file.endsWith(`/${name}`)), `${doc}: ${name}`);
				count++;
			}
		}
		assert.ok(count > 50, `${count} files`);
	});

	/** The titles of a test file's tests and groups, as the source has them, each on one line. */
	const titlesOf = (path: string): string[] => {
		const titles: string[] = [];
		const visit = (node: ts.Node): void => {
			if (ts.isCallExpression(node) && /^(?:it|describe)$/.test(node.expression.getText(source))) {
				const [title] = node.arguments;
				// A title put together from parts keeps their names: `${tool}: ...`.
				if (title)
					titles.push((ts.isStringLiteralLike(title) ? title.text : title.getText(source)).replace(/\s+/g, " "));
			}
			ts.forEachChild(node, visit);
		};
		const source = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true);
		visit(source);
		return titles;
	};

	it("a test named by its title, or a part of it, is in the file linked before it", () => {
		let count = 0;
		for (const doc of DOCS) {
			for (const { content } of tokensOf(read(doc)).filter(({ type }) => type === "inline")) {
				const linked = /\[`([\w/]+\.test\.ts)`\]\([^)]*\)((?:,?\s*(?:and the same for SMTP|"[^"]+"),?)*)/g;
				for (const [, file, quotes = ""] of content.matchAll(linked)) {
					const titles = titlesOf(`test/${file}`);
					const named = [...quotes.matchAll(/"([^"]+)"/g)].map(([, title = ""]) =>
						title.replace(/\s+/g, " ").replaceAll("\\\\", "\\"),
					);
					for (const title of named) {
						assert.ok(
							titles.some((text) => text.includes(title)),
							`${doc}: no test in ${file}: ${title}`,
						);
						count++;
					}
				}
			}
		}
		assert.ok(count > 50, `${count} tests`);
	});
});

describe("the configuration reference and the README (README-3.0)", () => {
	/** The rows of a document's tables, each as its cells' texts. */
	const rowsOf = (path: string): string[][] => {
		const tokens = tokensOf(read(path));
		const rows: string[][] = [];
		for (const [i, token] of tokens.entries()) {
			if (token.type === "tr_open") rows.push([]);
			else if (token.type === "inline" && tokens[i - 1]?.type === "td_open") rows.at(-1)?.push(plain(token));
		}
		return rows.filter((row) => row.length > 0);
	};

	it("have each setting once in the tables, with the default the server uses", () => {
		const known = [...Object.keys(ACCOUNT_SETTINGS), ...SERVER_WIDE_SETTINGS] as string[];
		const text = read(CONFIGURATION);
		const section = text.slice(text.indexOf("\n## Every setting\n"), text.indexOf("\n## Passwords\n"));
		const rows = rowsOf(CONFIGURATION).filter(
			([name = ""]) => known.includes(name) && section.includes(`\n| \`${name}\` `),
		);
		const defaults = new Map(rows.filter((row) => row.length === 3).map(([name, value]) => [name as string, value]));
		assert.deepEqual([...defaults.keys()].sort(), [...known].sort());
		for (const name of known) assert.equal(section.split(`\n| \`${name}\` `).length, 2, name);

		const { imap, smtp, ...config } = loadConfig({}) as AccountConfig;
		const used: Record<string, unknown> = {
			IMAP_PORT: imap.port,
			IMAP_TLS: imap.secure,
			IMAP_REQUIRE_TLS: imap.requireTls,
			IMAP_TLS_REJECT_UNAUTHORIZED: imap.rejectUnauthorized,
			IMAP_CONNECTION_TIMEOUT: imap.connectionTimeout,
			IMAP_SOCKET_TIMEOUT: imap.socketTimeout,
			SMTP_PORT: smtp.port,
			SMTP_SECURE: smtp.secure,
			SMTP_REQUIRE_TLS: smtp.requireTls,
			SMTP_TLS_REJECT_UNAUTHORIZED: smtp.rejectUnauthorized,
			SMTP_SAVE_SENT: config.saveSent,
			HIDE_AUTOMATED: config.hideAutomated,
			REPLY_FROM_ALIAS: config.replyFromAlias,
			SEND_LIMIT: config.sendLimit,
			SPAM_HEADERS: config.spamHeaders,
			ALLOW_SEND: config.allowSend,
			ALLOW_PERMANENT_DELETE: config.allowPermanentDelete,
			PDF_TEXT: config.pdfText,
			MAX_BODY_CHARS: config.maxBodyChars,
			MAX_ATTACHMENT_BYTES: config.maxAttachmentBytes,
			MAX_RECEIVED_BYTES: config.maxReceivedBytes,
			IMAP_LOG_CONTENT: config.log.content,
		};
		for (const [name, value] of Object.entries(used)) assert.equal(defaults.get(name), String(value), name);
		// The rest has no value of its own: text, not a number or a switch.
		for (const name of known.filter((key) => !(key in used)))
			assert.doesNotMatch(defaults.get(name) ?? "", /^(?:\d+|true|false|auto)$/, name);
	});

	it("give each group's tools", () => {
		for (const file of ["README.md", CONFIGURATION]) {
			const shown = rowsOf(file)
				.filter(([group = ""]) => Object.hasOwn(TOOL_GROUPS, group))
				.map(([group, tools = ""]) => [group, tools.match(/[a-z]+_[a-z]+/g)?.sort()]);
			const groups = Object.entries(TOOL_GROUPS).map(([group, tools]) => [group, [...tools].sort()]);
			assert.deepEqual(shown.sort(), groups.sort(), file);
		}
	});
});

describe(".env.example", () => {
	const text = read(".env.example");

	it("shows only settings there are, and each account setting", () => {
		// Whole names, before their "=": IMAP_PASSWORD isn't there because IMAP_PASSWORD_CREDENTIAL is.
		const named = new Set([...text.matchAll(/^(?:# *)?([A-Z][A-Z0-9_]*)=/gm)].map(([, name]) => name as string));
		const known = [...Object.keys(ACCOUNT_SETTINGS), ...SERVER_WIDE_SETTINGS] as string[];
		assert.deepEqual(
			[...named].filter((name) => !known.includes(name) && !/^IMAP_\d_/.test(name)),
			[],
		);
		assert.deepEqual(
			known.filter((name) => !named.has(name)),
			["IMAP_AUTH_TIMEOUT"],
			"but for the old name of IMAP_CONNECTION_TIMEOUT",
		);
	});

	it("doesn't say that the server reads such a file, and has no account of Microsoft's, which take no password", () => {
		assert.doesNotMatch(text, /(?<!\w)\.env\b/);
		assert.doesNotMatch(text, /_HOST=\S*(?:office365|outlook)/i);
	});
});

describe("the guides' links and names (B74)", () => {
	/** A heading's anchor on GitHub. */
	const anchorOf = (heading: string): string =>
		heading
			.toLowerCase()
			.replace(/[^\p{L}\p{N}\s_-]/gu, "")
			.replaceAll(" ", "-");
	const anchors = new Map<string, Set<string>>();
	const anchorsOf = (path: string): Set<string> => {
		const known = anchors.get(path);
		if (known) return known;
		const tokens = tokensOf(readFileSync(path, "utf8"));
		const headings = tokens.filter((_, i) => tokens[i - 1]?.type === "heading_open");
		const found = new Set(headings.map((token) => anchorOf(plain(token))));
		anchors.set(path, found);
		return found;
	};

	it("lead to a file and a heading that are there", () => {
		let count = 0;
		const others = ["README.md", "CHANGELOG.md", "CONTRIBUTING.md", "SECURITY.md", "docs/architecture.md"];
		const own = "https://github.com/WebSpiderCA/imap-email-mcp";
		for (const file of [...others, "plugin/README.md", REFERENCE, CONFIGURATION, BEHAVIOUR, ...GUIDES]) {
			// The changelog's entries up to 2.3.1 link into the README of their time, which their tags have.
			const text = file === "CHANGELOG.md" ? (read(file).split("\n## [2.3.1]")[0] as string) : read(file);
			const links = tokensOf(text).flatMap(({ children }) =>
				(children ?? []).filter(({ type }) => type === "link_open").map((token) => token.attrGet("href") as string),
			);
			for (const link of links) {
				// A full address of this repository's files, as the plugin's README has them, or of its README on the front page.
				const isOwn = link.startsWith(`${own}/blob/main/`) || link.startsWith(`${own}#`);
				if (/^[a-z]+:/i.test(link) && !isOwn) continue;
				const [path = "", anchor] = link.replace(`${own}/blob/main/`, "").replace(`${own}#`, "README.md#").split("#");
				const target = path ? join(ROOT, isOwn ? "" : dirname(file), path) : join(ROOT, file);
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
		// Names of Node.js and npm, and the fields whose names the code puts together.
		const cut = ["kept_attachments", "removed_images"].map((name) => `${name}_not_listed`);
		const others = ["NODE_EXTRA_CA_CERTS", "node_modules", "outbox_truncated", "received_truncated", ...cut];
		const known = new Set([...(source.match(/\w+/g) ?? []), ...others]);
		// A numbered account's variable: the setting's name after IMAP_<n>_, without its own IMAP_.
		const isNumbered = (name: string): boolean => {
			const rest = /^IMAP_\d_(\w+)$/.exec(name)?.[1] ?? "";
			return [rest, `IMAP_${rest}`].some((setting) => Object.hasOwn(ACCOUNT_SETTINGS, setting));
		};
		let count = 0;
		for (const file of ["README.md", CONFIGURATION, BEHAVIOUR, ...GUIDES]) {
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
