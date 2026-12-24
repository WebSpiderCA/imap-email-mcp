/**
 * IMAP Email MCP Server (Enterprise Fork): writes docs/reference/tools.md, the tool reference, from the definitions the
 * server gives its clients (src/lib/server.ts's toolDefinitions). `npm run docs:tools` writes it; `npm run docs:check`
 * (`--check`, in CI) writes nothing and fails when the file isn't what this would write.
 *
 * It starts no server, connects nowhere, and reads none of this machine's settings: the definitions are made from the
 * fixed settings below. What needs a setting is found by leaving that setting out and comparing, never listed by hand.
 *
 * @license MIT
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { format, resolveConfig } from "prettier";

import { loadConfig, TOOL_GROUPS } from "../src/lib/config.ts";
import { toolDefinitions } from "../src/lib/server.ts";

/** The file written. */
const REFERENCE = fileURLToPath(new URL("../docs/reference/tools.md", import.meta.url));

/**
 * The settings that add a tool, an argument, a result field or a sentence, each with a value that turns it on (the
 * folders are only names: nothing opens them). test/docs.test.js checks that these are all of them.
 */
export const SWITCHES = {
	ALLOW_SEND: "true",
	ALLOW_PERMANENT_DELETE: "true",
	ATTACHMENT_DIR: "/attachments",
	IMAP_STATE_DIR: "/state",
	IGNORE_SENDERS: "noreply@",
};

/** The settings that change only a number in a description. The reference shows their defaults. Checked as SWITCHES is. */
export const LIMITS = ["MAX_BODY_CHARS", "MAX_ATTACHMENT_BYTES", "MAX_RECEIVED_BYTES"];

/** A value none of LIMITS has by default. */
const OTHER_LIMIT = "1000";

/** The server-wide setting among SWITCHES: with numbered accounts it keeps its own name. */
const SERVER_WIDE_SWITCHES = ["IMAP_STATE_DIR"];

/** The accounts of the example with several. */
const ACCOUNTS = ["work", "home"];

/** What a tool may do, in words, from its annotations. */
const EFFECTS = {
	reads: "Reads only",
	changes: "Makes changes, but deletes and sends nothing",
	destructive: "Deletes, replaces or sends: may not be undone",
};

/** The JSON Schema keywords this script puts into words. Any other stops it, so nothing is left out unseen. */
const KEYWORDS = new Set([
	"type",
	"description",
	"enum",
	"const",
	"anyOf",
	"items",
	"properties",
	"required",
	"minimum",
	"maximum",
	"minLength",
	"maxLength",
	"minItems",
	"maxItems",
	"uniqueItems",
]);

/**
 * The tool list for some settings.
 *
 * @param env The settings, and nothing else: this machine's environment is not read.
 * @return Each tool's definition by its name, in the server's order.
 */
export const toolsFor = (env) => new Map(toolDefinitions(loadConfig(env)).map((tool) => [tool.name, tool]));

/**
 * The settings without one of them.
 *
 * @param env The settings.
 * @param name The one to leave out.
 * @return A new object.
 */
const without = (env, name) => Object.fromEntries(Object.entries(env).filter(([key]) => key !== name));

/**
 * Text as Markdown that shows it as it is, in a paragraph or a table's cell.
 *
 * @param text The text, on one line.
 * @return The text with every character Markdown could read as markup escaped (a `_` inside a word is none).
 */
const escapeMarkdown = (text) => text.replace(/[\\`*<>[\]|#&~]|(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g, "\\$&");

/** Text as inline code: only for names and values, which hold no backtick and no `|`. */
const code = (text) => `\`${text}\``;

/** A setting as a reader sets it: `ALLOW_SEND=true` for a switch, the name alone for one that takes a path or a list. */
const setting = (name) => code(SWITCHES[name] === "true" ? `${name}=true` : name);

/** A Markdown table. */
const table = (head, rows) =>
	[head, head.map(() => "---"), ...rows].map((cells) => `| ${cells.join(" | ")} |`).join("\n");

/** Two JSON values compared, their keys in order. */
const isSame = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A schema's type in words.
 *
 * @param schema A JSON Schema, as tools/common.ts's toToolSchema makes it.
 * @return Such as `integer`, `"json" or "compact"` or `list of strings`; `any` for a schema that allows everything.
 *   Throws for a keyword this script doesn't know.
 */
function typeOf(schema) {
	const unknown = Object.keys(schema).filter((key) => !KEYWORDS.has(key));
	if (unknown.length) throw new Error(`no words for the schema keyword ${unknown.join(", ")}`);
	if (schema.anyOf) return schema.anyOf.map(typeOf).join(", or ");
	const values = schema.enum ?? ("const" in schema ? [schema.const] : null);
	if (values) return values.map((value) => code(JSON.stringify(value))).join(" or ");
	if (schema.type === "array") {
		const item = typeOf(schema.items);
		return /^\w+$/.test(item) ? `list of ${item}s` : `list of ${item}`;
	}
	return schema.type ?? "any";
}

/** A range in words, or null when the schema sets neither end. */
function range(min, max, unit) {
	if (max === undefined) return min === undefined ? null : `at least ${min}${unit}`;
	return min === undefined ? `at most ${max}${unit}` : `${min} to ${max}${unit}`;
}

/**
 * A schema's bounds in words.
 *
 * @param schema A JSON Schema.
 * @return Such as `1 to 100` or `1 to 200 items, each 1 to 4294967295`; "" when there are none.
 */
function boundsOf(schema) {
	if (schema.anyOf) return schema.anyOf.map(boundsOf).filter(Boolean).join("; ");
	if (schema.type !== "array") {
		return range(schema.minimum, schema.maximum, "") ?? range(schema.minLength, schema.maxLength, " characters") ?? "";
	}
	const each = boundsOf(schema.items);
	return [
		range(schema.minItems, schema.maxItems, " items"),
		schema.uniqueItems && "no item twice",
		each && `each ${each}`,
	]
		.filter(Boolean)
		.join(", ");
}

/**
 * The default an argument's description states. The schemas hold none: the server applies it, and the description says it.
 *
 * @param description The argument's description.
 * @return The text after "default" up to the end of its clause, or the quoted value before "(default)"; "" when the
 *   description states none.
 */
export function defaultOf(description) {
	const before = /("[^"]+") \(default\)/.exec(description);
	if (before) return before[1];
	return /\bdefault:? (.+?)(?=[;:)]|, max |\. |\.?$)/i.exec(description)?.[1] ?? "";
}

/**
 * A result's fields, those of its lists and objects included.
 *
 * @param schema The JSON Schema of the result, or of an object in it.
 * @param prefix The path of that object: "" for the result.
 * @return For each field its path (`messages[].uid`), its type in words, and whether that object always has it.
 */
function fieldsOf(schema, prefix = "") {
	return Object.entries(schema.properties).flatMap(([key, field]) => {
		const path = `${prefix}${key}`;
		const always = (schema.required ?? []).includes(key);
		const inner = field.type === "array" ? field.items : field;
		const isList = inner !== field;
		return [
			{ path, type: typeOf(field), always },
			...(inner.properties ? fieldsOf(inner, `${path}${isList ? "[]" : ""}.`) : []),
		];
	});
}

/**
 * A description in parts: what the tool always says, and what it says only with, or without, a setting.
 *
 * @param full The description with every setting on.
 * @param others For each setting that changes it, `name` and `text`, the description without that setting.
 * @return The parts in order: `text`, with `name` for one that needs the setting, and `instead` for what the
 *   description says there without it (""  when nothing). The parts' texts, joined by spaces, are `full`. Throws when
 *   two settings change the same sentences, which this can't show.
 */
export function descriptionParts(full, others) {
	const sentences = (text) => text.split(/(?<=[.!?]) /);
	const all = sentences(full);
	const changes = others.map(({ name, text }) => {
		const other = sentences(text);
		const shorter = Math.min(all.length, other.length);
		let start = 0;
		while (start < shorter && all[start] === other[start]) start++;
		let end = 0;
		while (end < shorter - start && all.at(-1 - end) === other.at(-1 - end)) end++;
		return { name, start, end: all.length - end, instead: other.slice(start, other.length - end).join(" ") };
	});
	changes.sort((a, b) => a.start - b.start);
	const parts = [];
	let done = 0;
	for (const { name, start, end, instead } of changes) {
		if (start < done || end <= start) throw new Error(`the description's part for ${name} can't be told apart`);
		if (start > done) parts.push({ text: all.slice(done, start).join(" ") });
		parts.push({ name, instead, text: all.slice(start, end).join(" ") });
		done = end;
	}
	if (done < all.length) parts.push({ text: all.slice(done).join(" ") });
	return parts;
}

/** A tool's effect in words. Throws when its annotations don't say. */
function effectOf({ name, annotations }) {
	if (annotations?.readOnlyHint === true) return EFFECTS.reads;
	if (annotations?.destructiveHint === false) return EFFECTS.changes;
	if (annotations?.destructiveHint === true) return EFFECTS.destructive;
	throw new Error(`${name}'s annotations don't say what it may do`);
}

/** The settings of `names` that `has` is false without. */
const neededBy = (names, has) => names.filter((name) => !has(name));

/** "Only with …" in italics before a text that needs settings; "" for one that needs none. */
const onlyWith = (names) => (names.length ? `_Only with ${names.map(setting).join(" and ")}._ ` : "");

/**
 * One tool's section.
 *
 * @param tool Its definition with every setting on.
 * @param lists `off`, the tool lists without each of SWITCHES, and `limits`, those with each of LIMITS changed, by name.
 * @return The section's Markdown, from its heading. Throws when a setting changes something the section can't show.
 */
function toolSection(tool, { off, limits }) {
	const { name, description, inputSchema, outputSchema } = tool;
	const needs = neededBy([...off.keys()], (key) => off.get(key).has(name));
	// The tool as it is without each setting it can do without.
	const variants = new Map(
		[...off].filter(([key]) => !needs.includes(key)).map(([key, list]) => [key, list.get(name)]),
	);
	const settings = [...variants.keys()];

	const others = settings
		.map((key) => ({ name: key, text: variants.get(key).description }))
		.filter(({ text }) => text !== description);
	const paragraphs = descriptionParts(description, others).flatMap((part) => {
		const text = escapeMarkdown(part.text.trim());
		if (!part.name) return [text];
		if (!part.instead) return [`**Only with ${setting(part.name)}:** ${text}`];
		return [
			`**With ${setting(part.name)}:** ${text}`,
			`**Without ${setting(part.name)}:** ${escapeMarkdown(part.instead.trim())}`,
		];
	});

	const args = Object.entries(inputSchema.properties).map(([key, schema]) => {
		const other = (variant) => variants.get(variant).inputSchema.properties[key];
		const argumentNeeds = neededBy(settings, (variant) => other(variant) !== undefined);
		const differs = settings.find((variant) => other(variant) !== undefined && !isSame(other(variant), schema));
		if (differs) throw new Error(`${name}'s ${key} differs without ${differs}, which the reference can't show`);
		return [
			code(key),
			typeOf(schema),
			(inputSchema.required ?? []).includes(key) ? "yes" : "no",
			boundsOf(schema),
			escapeMarkdown(defaultOf(schema.description)),
			onlyWith(argumentNeeds) + escapeMarkdown(schema.description),
		];
	});

	const variantFields = new Map(
		settings.map((key) => [
			key,
			new Set(fieldsOf(variants.get(key).outputSchema ?? { properties: {} }).map((f) => f.path)),
		]),
	);
	const fields = outputSchema
		? fieldsOf(outputSchema).map(({ path, type, always }) => [
				code(path),
				type,
				always ? "yes" : "no",
				neededBy(settings, (key) => variantFields.get(key).has(path))
					.map(setting)
					.join(", "),
			])
		: [];

	const shown = [...limits].filter(([, list]) => !isSame(list.get(name), tool)).map(([key]) => code(key));
	return [
		`### ${code(name)}`,
		`**Effect:** ${effectOf(tool)}.` + (needs.length ? ` **Needs:** ${needs.map(setting).join(" and ")}.` : ""),
		...(shown.length ? [`**Its numbers depend on:** ${shown.join(", ")}, shown here at the default.`] : []),
		...paragraphs,
		args.length
			? table(["Argument", "Type", "Required", "Bounds", "Default", "Meaning"], args)
			: "It takes no arguments.",
		...(fields.length
			? [
					"The result's fields:",
					fields.some((row) => row[3])
						? table(["Field", "Type", "Always there", "Only with"], fields)
						: table(
								["Field", "Type", "Always there"],
								fields.map((row) => row.slice(0, 3)),
							),
				]
			: []),
	].join("\n\n");
}

/** The settings of the example with several accounts: every one of SWITCHES on in each. */
function severalAccounts() {
	const own = Object.entries(SWITCHES).filter(([key]) => !SERVER_WIDE_SWITCHES.includes(key));
	return Object.assign(
		Object.fromEntries(SERVER_WIDE_SWITCHES.map((key) => [key, SWITCHES[key]])),
		...ACCOUNTS.map((account, i) => ({
			[`IMAP_${i + 1}_NAME`]: account,
			...Object.fromEntries(own.map(([key, value]) => [`IMAP_${i + 1}_${key}`, value])),
		})),
	);
}

/**
 * What several accounts add to one tool's description.
 *
 * @param tool The tool with several accounts.
 * @param single The same tool with one.
 * @return The added sentences; "" when there are none. Throws when several accounts change anything but that, the
 *   `account` argument and the result's fields, which the section on them can't show.
 */
export function accountsText(tool, single) {
	const { account: _account, ...properties } = tool.inputSchema.properties;
	if (!isSame(properties, single.inputSchema.properties) || !isSame(tool.annotations, single.annotations)) {
		throw new Error(`${tool.name}'s arguments or effect differ with several accounts, which the reference can't show`);
	}
	if (tool.description === single.description) return "";
	const parts = descriptionParts(tool.description, [{ name: "several accounts", text: single.description }]);
	const { instead, text } = parts.find((part) => part.name);
	if (instead) throw new Error(`${tool.name}'s text differs with several accounts, which the reference can't show`);
	return text.trim();
}

/**
 * The section on several accounts: the `account` argument, the text and the result's fields that come with them.
 *
 * @param tools The tools with one account.
 * @return The section's Markdown, from its heading.
 */
function accountsSection(tools) {
	// The tools whose `account` is the same, by that schema's text.
	const groups = new Map();
	// The tools whose results have the field, by the field's path.
	const added = new Map();
	// The tools whose description says more, by the text added.
	const texts = new Map();
	for (const [name, tool] of toolsFor(severalAccounts())) {
		const text = accountsText(tool, tools.get(name));
		if (text) texts.set(text, [...(texts.get(text) ?? []), name]);
		const { account } = tool.inputSchema.properties;
		const key = JSON.stringify(account);
		if (!groups.has(key)) groups.set(key, { account, names: [] });
		groups.get(key).names.push(name);
		if (!tool.outputSchema) continue;
		const own = new Set(fieldsOf(tools.get(name).outputSchema).map((field) => field.path));
		for (const { path, type } of fieldsOf(tool.outputSchema)) {
			// An entry of `accounts` repeats the tool's own fields.
			if (own.has(path) || own.has(path.replace(/^accounts\[\]\./, ""))) continue;
			if (!added.has(path)) added.set(path, { type, names: [] });
			added.get(path).names.push(name);
		}
	}
	const names = (list) => list.map(code).join(", ");
	return [
		"## With several accounts",
		`With [several accounts](../../README.md#several-accounts) every tool also takes \`account\`, and it is required. This is it for two accounts, ${ACCOUNTS.map(code).join(" and ")}, that both have every setting on.`,
		...[...groups.values()].flatMap(({ account, names: list }) => [
			`${names(list)} (${[typeOf(account), boundsOf(account)].filter(Boolean).join("; ")}):`,
			escapeMarkdown(account.description),
		]),
		...[...texts].flatMap(([text, list]) => [`The text of ${names(list)} then also says:`, escapeMarkdown(text)]),
		"The result's fields that come with it, for the tools that list their fields above. Each entry of `accounts` also has the tool's own fields.",
		table(
			["Field", "Type", "Tools"],
			[...added].map(([path, { type, names: list }]) => [code(path), type, names(list)]),
		),
	].join("\n\n");
}

/**
 * The reference.
 *
 * @return A promise of the file's text, as Prettier leaves it, with LF line breaks.
 */
export async function renderReference() {
	const tools = toolsFor(SWITCHES);
	const lists = {
		off: new Map(Object.keys(SWITCHES).map((name) => [name, toolsFor(without(SWITCHES, name))])),
		limits: new Map(LIMITS.map((name) => [name, toolsFor({ ...SWITCHES, [name]: OTHER_LIMIT })])),
	};
	const groupOf = (name) => Object.keys(TOOL_GROUPS).find((group) => TOOL_GROUPS[group].includes(name));
	const groups = [...new Set([...tools.keys()].map(groupOf))];
	const index = [...tools.values()].map((tool) => [
		`[${code(tool.name)}](#${tool.name})`,
		code(groupOf(tool.name)),
		effectOf(tool),
		neededBy(Object.keys(SWITCHES), (key) => lists.off.get(key).has(tool.name))
			.map(setting)
			.join(", "),
	]);
	const text = [
		"<!-- Written by `npm run docs:tools` from the definitions in src/lib/tools/. Change those, not this file. -->",
		"# Tool reference",
		"Every tool of the server, with every setting on. The text under a tool, and the meaning of an argument, are what the server tells the AI, word for word; that is why some of it speaks to the AI.",
		"- **Needs** names the setting without which the tool isn't there. See [the settings](../../README.md#optional-environment-variables).\n" +
			"- **Group** is the name `IMAP_TOOLS` takes for the tools together. See [Fewer tools, fewer tokens](../../README.md#fewer-tools-fewer-tokens).\n" +
			"- **Effect** comes from the hints the server gives your MCP client about each tool.\n" +
			"- **Default** is the default the meaning states. It is empty when the meaning states none.\n" +
			"- A tool without a table of result fields describes its result in its text.\n" +
			'- A field that isn\'t always there may depend on the arguments. `list_emails` and `search_emails` have none that is always there, since `account: "all"` gives a result by account.',
		table(["Tool", "Group", "Effect", "Needs"], index),
		...groups.flatMap((group) => [
			`## Group ${code(group)}`,
			...[...tools.values()].filter((tool) => groupOf(tool.name) === group).map((tool) => toolSection(tool, lists)),
		]),
		accountsSection(tools),
	].join("\n\n");
	return format(text, { ...(await resolveConfig(REFERENCE)), parser: "markdown", endOfLine: "lf" });
}

/**
 * Where the committed file differs from the one this script would write.
 *
 * @param committed The file's text; its line breaks may be CRLF, as Git checks it out on Windows.
 * @param expected renderReference's text.
 * @return The first line that differs, counted from 1; null when none does.
 */
export function firstDifference(committed, expected) {
	const [a, b] = [committed, expected].map((text) => text.replaceAll("\r\n", "\n").split("\n"));
	for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) return i + 1;
	return null;
}

/**
 * Write the reference, or with `--check` compare it with the committed one.
 *
 * @return A promise that resolves when done. With `--check` it rejects when the file is missing or differs.
 */
async function main() {
	const { values } = parseArgs({ options: { check: { type: "boolean", default: false } } });
	const expected = await renderReference();
	if (!values.check) {
		mkdirSync(dirname(REFERENCE), { recursive: true });
		writeFileSync(REFERENCE, expected);
		console.error("gen-tool-reference: docs/reference/tools.md written");
		return;
	}
	const line = firstDifference(readFileSync(REFERENCE, "utf8"), expected);
	if (line !== null) {
		throw new Error(
			`docs/reference/tools.md is not what the tool definitions give (first at line ${line}): run npm run docs:tools and commit it`,
		);
	}
	console.error("gen-tool-reference: docs/reference/tools.md is up to date");
}

// Run as a script, not when a test imports it.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	main().catch((err) => {
		console.error(`gen-tool-reference: ${err instanceof Error ? err.message : String(err)}`);
		process.exitCode = 1;
	});
}
