// The tools' schemas (B59): the JSON Schema a client sees, made from the zod definitions; that the arguments' bounds are
// the ones the validators keep; and the structured results.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { TextContent } from "@modelcontextprotocol/sdk/types.js";
import { rmSync } from "node:fs";
import { loadConfig } from "../src/lib/config.ts";
import { toolDefinitions } from "../src/lib/server.ts";
import type { ToolArgs, ToolDefinition, ToolName } from "../src/types/index.ts";
import type { MockImapServer } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor, type JsonSchema, type ListedTool } from "./support/mcp.ts";
import { attachmentRoot, startImap } from "./support/mocks.ts";

/** A JSON Schema written out here, to compare with a listed one. */
type Schema = { [keyword: string]: unknown };

/** An object's fields and their schemas. */
type Fields = Record<string, Schema>;

/** An object's fields, then the names of those it requires. */
type FieldsAndRequired = [fields: Fields, ...required: string[]];

/** Every switch that adds a tool or an argument, for one account. `dir` is any absolute path: nothing reads it here. */
const everything = (dir: string): Record<string, string> => ({
	...envFor(1),
	ALLOW_SEND: "true",
	ALLOW_PERMANENT_DELETE: "true",
	ATTACHMENT_DIR: dir,
	IMAP_STATE_DIR: dir,
});

/** Accounts 1 to n of a numbered setup, by name, the first with every per-account switch on. */
const numbered = (names: string[], dir: string): Record<string, string> =>
	Object.assign(
		{
			IMAP_STATE_DIR: dir,
			IMAP_1_ALLOW_SEND: "true",
			IMAP_1_ALLOW_PERMANENT_DELETE: "true",
			IMAP_1_ATTACHMENT_DIR: dir,
		},
		...names.map((name, i) => ({
			[`IMAP_${i + 1}_NAME`]: name,
			[`IMAP_${i + 1}_HOST`]: "127.0.0.1",
			[`IMAP_${i + 1}_PORT`]: "1",
			[`IMAP_${i + 1}_USER`]: `user${i}`,
			[`IMAP_${i + 1}_PASSWORD`]: "pass",
		})),
	);

const TEXT = { type: "string" };
const FLAG = { type: "boolean" };
const FORMAT = { type: "string", enum: ["json", "compact"] };
const CRITERION = { type: "string", maxLength: 1000 };
const between = (minimum: number, maximum: number): Schema => ({ type: "integer", minimum, maximum });
const UID = between(1, 4294967295);
const OFFSET = between(0, 1000000000);
const LIMIT = between(1, 100);
const WINDOW = { max_chars: between(100, 100000), offset: OFFSET, html_offset: OFFSET };
const UIDS = { type: "array", items: UID, minItems: 1, maxItems: 200 };
const ATTACHMENTS = { type: "array", items: { type: "string", minLength: 1, maxLength: 255 }, maxItems: 10 };
const KEYWORDS = { type: "array", items: { type: "string", minLength: 1, maxLength: 225 }, minItems: 1, maxItems: 20 };
const LISTING = {
	keywords: KEYWORDS,
	without_keywords: KEYWORDS,
	unanswered: FLAG,
	include_ignored: FLAG,
	hide_automated: FLAG,
	format: FORMAT,
	include_text: FLAG,
	trim: FLAG,
};
const GROUP = { type: "string", enum: ["address", "domain"] };
const BODY_FORMAT = { type: "string", enum: ["text", "markdown"] };
const MESSAGE = {
	to: TEXT,
	subject: TEXT,
	body: TEXT,
	html: TEXT,
	body_format: BODY_FORMAT,
	cc: TEXT,
	bcc: TEXT,
	signature: FLAG,
};
const NEW_MESSAGE = {
	...MESSAGE,
	reply_to_uid: UID,
	reply_to_folder: TEXT,
	reply_all: FLAG,
	quote_original: FLAG,
	reply_to_latest: FLAG,
	forward_uid: UID,
	forward_folder: TEXT,
	include_attachments: FLAG,
	attachments: ATTACHMENTS,
};

/** Every tool's arguments without their descriptions, and those it requires, written out. */
const SCHEMAS: Record<ToolName, FieldsAndRequired> = {
	list_folders: [{ counts: FLAG, keywords: FLAG }],
	list_emails: [
		{
			folder: TEXT,
			limit: LIMIT,
			unseen_only: FLAG,
			since_date: TEXT,
			before_date: TEXT,
			previews: FLAG,
			new_only: FLAG,
			mark_checked: FLAG,
			...LISTING,
		},
	],
	get_email: [{ uid: UID, folder: TEXT, message_id: TEXT, include_html: FLAG, trim: FLAG, ...WINDOW }],
	search_emails: [
		{
			folder: TEXT,
			subject: CRITERION,
			from: CRITERION,
			to: CRITERION,
			body: CRITERION,
			text: CRITERION,
			since_date: TEXT,
			before_date: TEXT,
			unseen_only: FLAG,
			flagged: FLAG,
			has_attachment: FLAG,
			all_folders: FLAG,
			shared_folders: FLAG,
			limit: LIMIT,
			previews: FLAG,
			...LISTING,
		},
	],
	get_thread: [{ uid: UID, folder: TEXT, previews: FLAG, include_text: FLAG, trim: FLAG }, "uid"],
	sender_stats: [{ folder: TEXT, all_folders: FLAG, since_date: TEXT, before_date: TEXT, group_by: GROUP }],
	check_account: [{}],
	list_drafts: [{ limit: LIMIT, previews: FLAG }],
	get_draft: [{ uid: UID, ...WINDOW }, "uid"],
	create_draft: [NEW_MESSAGE],
	update_draft: [{ uid: UID, ...MESSAGE, attachments: ATTACHMENTS }, "uid"],
	move_email: [{ uid: UID, uids: UIDS, source_folder: TEXT, target_folder: TEXT }, "target_folder"],
	mark_email: [
		{
			uid: UID,
			uids: UIDS,
			folder: TEXT,
			seen: FLAG,
			flagged: FLAG,
			add_keywords: KEYWORDS,
			remove_keywords: KEYWORDS,
		},
	],
	delete_email: [{ uid: UID, uids: UIDS, folder: TEXT, permanent: FLAG }],
	create_folder: [{ path: TEXT }, "path"],
	copy_email: [{ uid: UID, uids: UIDS, folder: TEXT, target_folder: TEXT }, "target_folder"],
	list_attachments: [{}],
	download_attachment: [
		{
			uid: UID,
			folder: TEXT,
			index: between(0, 100000),
			inline: FLAG,
			as_text: FLAG,
			max_chars: WINDOW.max_chars,
			offset: WINDOW.offset,
		},
		"uid",
	],
	save_email: [{ uid: UID, folder: TEXT }, "uid"],
	send_email: [NEW_MESSAGE],
	send_draft: [{ uid: UID }, "uid"],
};

const MESSAGE_UID = "Message UID (a single number from list_emails or search_emails)";
const FOLDER = "Folder path as shown by list_folders (default: INBOX)";
/** What each tool's uid and folders are said to be. Most share a text, so one that needs its own could lose it unseen. */
const TARGETS: Partial<Record<ToolName, Record<string, string>>> = {
	list_emails: { folder: FOLDER },
	get_email: { uid: MESSAGE_UID, folder: FOLDER },
	search_emails: { folder: "Folder to search (default: INBOX; ignored with all_folders)" },
	get_thread: { uid: MESSAGE_UID, folder: FOLDER },
	sender_stats: { folder: "Folder to count in (default: INBOX; ignored with all_folders)" },
	get_draft: { uid: "Draft UID (from list_drafts)" },
	create_draft: {
		reply_to_folder: "Folder holding the message being replied to (default: INBOX)",
		forward_folder: "Only with forward_uid: the folder holding the message to forward (default: INBOX)",
	},
	update_draft: { uid: "UID of the draft to replace (from list_drafts)" },
	move_email: {
		uid: `${MESSAGE_UID}; or give uids`,
		source_folder: "Folder the emails are in now (default: INBOX)",
		target_folder: "Destination folder (see list_folders)",
	},
	mark_email: { uid: `${MESSAGE_UID}; or give uids`, folder: FOLDER },
	delete_email: { uid: `${MESSAGE_UID}; or give uids`, folder: FOLDER },
	copy_email: {
		uid: `${MESSAGE_UID}; or give uids`,
		folder: FOLDER,
		target_folder: "Folder to copy to (see list_folders)",
	},
	download_attachment: { uid: MESSAGE_UID, folder: FOLDER },
	save_email: { uid: MESSAGE_UID, folder: FOLDER },
	send_email: {
		reply_to_folder: "Folder holding the message being replied to (default: INBOX)",
		forward_folder: "Only with forward_uid: the folder holding the message to forward (default: INBOX)",
	},
	send_draft: { uid: "UID of the draft to send (from list_drafts)" },
};

/** The listed schemas in SCHEMAS' form, each property's description (checked to be there) taken out. */
function described(tools: ToolDefinition[]): Record<string, FieldsAndRequired> {
	return Object.fromEntries(
		tools.map(({ name, inputSchema: { type, properties, required = [], ...rest } }): [string, FieldsAndRequired] => {
			assert.equal(type, "object", name);
			assert.deepEqual(rest, {}, `${name}: nothing but type, properties and required`);
			const bare = Object.entries(properties as Fields).map(([key, { description, ...prop }]) => {
				assert.ok(typeof description === "string" && description.length > 5, `${name}.${key} has a description`);
				return [key, prop] as const;
			});
			return [name, [Object.fromEntries(bare), ...required]];
		}),
	);
}

describe("the tools' input schemas (B59)", () => {
	let base: string;
	let dir: string;
	before(() => {
		({ base, dir } = attachmentRoot());
	});
	after(() => rmSync(base, { recursive: true, force: true }));

	it("are the ones written out here: no key, bound or required argument that zod adds or leaves out", () => {
		assert.deepEqual(described(toolDefinitions(loadConfig(everything(dir)))), SCHEMAS);
	});

	it("say which message and folder each tool means", () => {
		const got = toolDefinitions(loadConfig(everything(dir))).map(
			({ name, inputSchema: { properties } }) =>
				[
					name,
					Object.fromEntries(
						Object.entries(properties as Fields)
							.filter(([key]) => key === "uid" || key.endsWith("folder"))
							.map(([key, { description }]) => [key, description]),
					),
				] as const,
		);
		assert.deepEqual(Object.fromEntries(got.filter(([, targets]) => Object.keys(targets).length > 0)), TARGETS);
	});

	it("with several accounts, have account first and required, its names in the order configured", () => {
		// "10" and "9" too: as an object's keys, names that are whole numbers would come first and sorted.
		const names = ["work", "10", "9", "home"];
		const one = { type: "string", enum: names };
		const several = {
			anyOf: [
				{ type: "string", enum: [...names, "all"] },
				{ type: "array", items: one, minItems: 1, maxItems: 4, uniqueItems: true },
			],
		};
		const got = described(toolDefinitions(loadConfig(numbered(names, dir))));
		const reads = ["list_folders", "list_emails", "search_emails", "sender_stats", "check_account"];
		assert.deepEqual(
			got,
			Object.fromEntries(
				Object.entries(SCHEMAS).map(([name, [props, ...required]]) => [
					name,
					[{ account: reads.includes(name) ? several : one, ...props }, "account", ...required],
				]),
			),
		);
		for (const [name, [props]] of Object.entries(got)) assert.equal(Object.keys(props)[0], "account", name);
	});
});

describe("the input schemas' bounds are the validators' (B59)", () => {
	let imap: MockImapServer;
	let mcp: Client;
	let base: string;
	let dir: string;
	let tools: ListedTool[];
	before(async () => {
		({ base, dir } = attachmentRoot());
		imap = await startImap("plain");
		// Sending goes to a port nothing listens on: an argument that is taken ends there at the latest.
		mcp = await connectMcp({
			...everything(dir),
			...envFor(imap.address().port),
			SMTP_HOST: "127.0.0.1",
			SMTP_PORT: "1",
		});
		tools = (await mcp.listTools()).tools as ListedTool[];
	});
	after(async () => {
		await mcp.close();
		await new Promise<void>((resolve) => imap.close(resolve));
		rmSync(base, { recursive: true, force: true });
	});

	/** What a call needs besides the argument tested. A UID's own tools get it from the test. */
	const NEEDED: Partial<Record<ToolName, ToolArgs>> = {
		get_email: { uid: 1 },
		get_draft: { uid: 1 },
		download_attachment: { uid: 1 },
		update_draft: { uid: 1 },
		move_email: { target_folder: "INBOX.Archive" },
		mark_email: { seen: true },
		create_draft: { to: "x@example.com", subject: "s", body: "b" },
		send_email: { to: "x@example.com", subject: "s", body: "b" },
	};

	/** Whether the tool refuses the argument's value: an error that starts with the argument's name (or an entry's). */
	async function refused(tool: ToolName, key: string, value: unknown): Promise<boolean> {
		// mark_email's uid is tested by itself, but its keywords are only looked at next to one.
		const uid = tool === "mark_email" && key.endsWith("_keywords") ? { uid: 1 } : {};
		const { error = "" } = await call(mcp, tool, { ...NEEDED[tool], ...uid, [key]: value });
		return new RegExp(`^Error: ${key}(\\[\\d+\\])? (\\(.*\\) )?(must|takes|is not)`, "s").test(error);
	}
	const takes = async (tool: ToolName, key: string, value: unknown, shown = value): Promise<void> =>
		assert.equal(await refused(tool, key, value), false, `${tool} takes ${key}: ${shown}`);
	const refuses = async (tool: ToolName, key: string, value: unknown, shown = value): Promise<void> =>
		assert.equal(await refused(tool, key, value), true, `${tool} refuses ${key}: ${shown}`);
	/** Every listed argument whose schema `test` picks, as [tool, argument, schema]. */
	const args = (test: (prop: JsonSchema) => unknown): [ToolName, string, JsonSchema][] =>
		tools.flatMap((t) =>
			Object.entries(t.inputSchema.properties)
				.filter(([, prop]) => test(prop))
				.map(([key, prop]): [ToolName, string, JsonSchema] => [t.name, key, prop]),
		);

	it("for every whole number", async () => {
		const numbers = args((p) => p.type === "integer");
		assert.equal(numbers.length, 27);
		for (const [tool, key, { minimum, maximum }] of numbers) {
			await takes(tool, key, minimum);
			await refuses(tool, key, minimum - 1);
			await refuses(tool, key, "x");
			await takes(tool, key, maximum);
			// A limit over the maximum is cut to it, not refused.
			if (key === "limit") await takes(tool, key, maximum + 1);
			else await refuses(tool, key, maximum + 1);
		}
	});

	it("for every fixed set of values", async () => {
		const sets = args((p) => p.enum);
		assert.deepEqual(
			sets.map(([tool, key]) => `${tool}.${key}`),
			[
				"list_emails.format",
				"search_emails.format",
				"sender_stats.group_by",
				"create_draft.body_format",
				"update_draft.body_format",
				"send_email.body_format",
			],
		);
		for (const [tool, key, prop] of sets) {
			for (const value of prop.enum) await takes(tool, key, value);
			for (const value of ["", "JSON", "csv", 1]) await refuses(tool, key, value);
		}
	});

	it("for every switch: neither text nor a number", async () => {
		// These say something only next to another argument, which each refuses to do without.
		const WITH: Record<string, ToolArgs> = { reply_all: { reply_to_uid: 1 }, include_attachments: { forward_uid: 1 } };
		const switches = args((p) => p.type === "boolean");
		assert.equal(switches.length, 45);
		for (const [tool, key] of switches) {
			for (const value of ["true", 1]) {
				const { error = "" } = await call(mcp, tool, { ...NEEDED[tool], uid: 1, ...WITH[key], [key]: value });
				assert.equal(error, `Error: ${key} must be true or false`, `${tool} ${key}: ${JSON.stringify(value)}`);
			}
		}
	});

	it("for every list's length and entries, and every text's length", async () => {
		const lists = args((p) => p.type === "array");
		assert.equal(lists.length, 13);
		for (const [tool, key, { items, minItems = 0, maxItems }] of lists) {
			const entry = (i: number): number | string => (items.type === "integer" ? items.minimum + i : `missing-${i}.txt`);
			const list = (n: number): (number | string)[] => Array.from({ length: n }, (_, i) => entry(i));
			await takes(tool, key, list(minItems), `${minItems} entries`);
			if (minItems > 0) await refuses(tool, key, list(minItems - 1), `${minItems - 1} entries`);
			await takes(tool, key, list(maxItems), `${maxItems} entries`);
			await refuses(tool, key, list(maxItems + 1), `${maxItems + 1} entries`);
			if (items.type === "integer") {
				await refuses(tool, key, [items.minimum - 1]);
				await takes(tool, key, [items.maximum]);
				await refuses(tool, key, [items.maximum + 1]);
			} else {
				await takes(tool, key, ["a".repeat(items.minLength)]);
				await refuses(tool, key, ["a".repeat(items.minLength - 1)]);
				await takes(tool, key, ["a".repeat(items.maxLength)], `${items.maxLength} characters`);
				await refuses(tool, key, ["a".repeat(items.maxLength + 1)], `${items.maxLength + 1} characters`);
			}
		}
		const texts = args((p) => p.maxLength !== undefined);
		assert.equal(texts.length, 5);
		for (const [tool, key, { maxLength }] of texts) {
			await takes(tool, key, "a".repeat(maxLength), `${maxLength} characters`);
			await refuses(tool, key, "a".repeat(maxLength + 1), `${maxLength + 1} characters`);
		}
	});
});

const NUMBER = { type: "integer" };
const TRUE = { type: "boolean", const: true };
const TEXTS = { type: "array", items: TEXT };
const list = (properties: Fields, ...required: string[]): Schema => ({
	type: "array",
	items: { type: "object", properties, required },
});
const LISTED = {
	uid: NUMBER,
	date: TEXT,
	from: TEXT,
	to: TEXT,
	subject: TEXT,
	flags: TEXTS,
	seen: FLAG,
	flagged: FLAG,
	has_attachments: FLAG,
	bulk: { type: "string", enum: ["newsletter", "automated"] },
	preview: TEXT,
};
/** What include_text adds to a message. */
const TEXT_FIELDS = {
	text: TEXT,
	text_truncated: TRUE,
	text_omitted: TEXT,
	trimmed: {
		type: "object",
		properties: { quoted: NUMBER, header_block: NUMBER, signature: NUMBER, footer: NUMBER },
	},
	text_untrimmed_chars: NUMBER,
	kept_inline_quotes: TRUE,
	trim_skipped: TEXT,
	html_skipped: TEXT,
	has_html: TRUE,
	encrypted: { type: "string", enum: ["smime", "pgp"] },
	no_text: TEXT,
	body_from_attached_message: TRUE,
};
/** A message of a read of several folders. */
const FOUND = { ...LISTED, folder: TEXT, duplicate_message_id: TRUE };
const ALWAYS = ["uid", "flags", "seen", "flagged"];
const FAILED = list({ folder: TEXT, error: {} }, "folder", "error");
const HIDDEN = {
	keywords_as: { type: "string", enum: ["imap_keywords", "gmail_labels"] },
	ignored_hidden: NUMBER,
	automated_hidden: NUMBER,
	text_budget_reached: TRUE,
};
const COMPACT = {
	format: { type: "string", const: "compact" },
	columns: TEXTS,
	lines: TEXTS,
	texts: list({ uid: NUMBER, folder: TEXT, ...TEXT_FIELDS }, "uid"),
};
const NEW_ONLY = {
	new_only: TRUE,
	first_check: TRUE,
	uidvalidity_changed: TRUE,
	stored_uid: NUMBER,
	more_new: TRUE,
	marked_checked_uid: NUMBER,
	state_warning: TEXT,
};

/** Every result a schema describes: its fields for one account, and those that are in every result. */
const RESULTS: Record<"list_emails" | "search_emails" | "get_thread" | "list_drafts", FieldsAndRequired> = {
	list_emails: [
		{
			folder: TEXT,
			total_matches: NUMBER,
			scanned: NUMBER,
			scan_limit_reached: TRUE,
			messages: list({ ...LISTED, ...TEXT_FIELDS }, ...ALWAYS),
			...HIDDEN,
			...COMPACT,
			...NEW_ONLY,
		},
	],
	search_emails: [
		{
			folder: TEXT,
			folders_searched: TEXTS,
			folder_limit_reached: TRUE,
			shared_folders_skipped: NUMBER,
			folders_failed: FAILED,
			folders_not_scanned: TEXTS,
			folders_by_uid: TEXTS,
			total_matches: NUMBER,
			scanned: NUMBER,
			scan_limit_reached: TRUE,
			structure_unavailable: NUMBER,
			duplicates_skipped: NUMBER,
			messages: list({ ...FOUND, ...TEXT_FIELDS }, ...ALWAYS),
			...HIDDEN,
			...COMPACT,
		},
	],
	get_thread: [
		{
			folder: TEXT,
			uid: NUMBER,
			method: { type: "string", enum: ["headers", "gmail_thread_id"] },
			folders_searched: TEXTS,
			folders_failed: FAILED,
			total: NUMBER,
			truncated: TRUE,
			links_not_followed: TRUE,
			text_budget_reached: TRUE,
			messages: list(
				{
					...FOUND,
					message_id: TEXT,
					in_reply_to: TEXT,
					authentication: {
						anyOf: [TEXT, { type: "object", properties: { server: TEXT, spf: TEXT, dkim: TEXT, dmarc: TEXT } }],
					},
					reply_to_domain_differs: TRUE,
					unsubscribe_domain_differs: TRUE,
					spam: {
						type: "object",
						properties: {
							is_spam: { type: "boolean" },
							score: { type: "number" },
							threshold: { type: "number" },
							scl: { type: "number" },
						},
					},
					...TEXT_FIELDS,
				},
				...ALWAYS,
				"authentication",
			),
		},
		"folder",
		"uid",
		"method",
		"folders_searched",
		"total",
		"messages",
	],
	list_drafts: [{ folder: TEXT, total_matches: NUMBER, messages: list(LISTED, ...ALWAYS) }, "folder"],
};

/** A schema of RESULTS as JSON Schema writes it: no `required` when nothing is. */
const object = (properties: Fields, required: string[]): Schema & { properties: Fields } => ({
	type: "object",
	properties,
	...(required.length ? { required } : {}),
});

describe("the structured results (B59)", () => {
	let imap: MockImapServer;
	let base: string;
	let dir: string;
	before(async () => {
		({ base, dir } = attachmentRoot());
		imap = await startImap("plain");
	});
	after(async () => {
		await new Promise<void>((resolve) => imap.close(resolve));
		rmSync(base, { recursive: true, force: true });
	});

	/** The outputSchemas in the tool list, by tool. */
	const outputs = (env: NodeJS.ProcessEnv): Record<string, unknown> =>
		Object.fromEntries(
			toolDefinitions(loadConfig(env))
				.filter((t) => t.outputSchema)
				.map((t) => [t.name, t.outputSchema]),
		);
	const without = (properties: Fields, keys: Fields): Fields =>
		Object.fromEntries(Object.entries(properties).filter(([key]) => !Object.hasOwn(keys, key)));

	it("have the schemas written out here, on these four tools only", () => {
		const one = Object.fromEntries(
			Object.entries(RESULTS).map(([name, [properties, ...required]]) => [name, object(properties, required)]),
		);
		assert.deepEqual(outputs(everything(dir)), one);
		// new_only exists only with IMAP_STATE_DIR.
		const { list_emails: listing, ...others } = one as typeof one & { list_emails: { properties: Fields } };
		assert.deepEqual(outputs(envFor(1)), {
			...others,
			list_emails: object(without(listing.properties, NEW_ONLY), []),
		});
	});

	it("with several accounts, have account, and accounts where a call can read several", () => {
		const across = (properties: Fields): Schema =>
			object(
				{
					account: TEXT,
					...properties,
					accounts: list({ account: TEXT, ...properties, error: TEXT, not_read: TEXT }, "account"),
					accounts_failed: TEXTS,
					result_limit_reached: TRUE,
				},
				[],
			);
		const own = ([properties, ...required]: FieldsAndRequired): Schema =>
			object({ account: TEXT, ...properties }, ["account", ...required]);
		assert.deepEqual(outputs(numbered(["work", "home"], dir)), {
			list_emails: across(RESULTS.list_emails[0]),
			search_emails: across(RESULTS.search_emails[0]),
			get_thread: own(RESULTS.get_thread),
			list_drafts: own(RESULTS.list_drafts),
		});
	});

	it("are the text's data, beside the text; an error and every other tool have none", async (t) => {
		const { port } = imap.address();
		const login = { USER: "testuser", PASSWORD: "testpass", TLS: "false", REQUIRE_TLS: "false" };
		const account = (n: number, settings: Record<string, string>): Record<string, string> =>
			Object.fromEntries(Object.entries({ ...login, ...settings }).map(([key, v]) => [`IMAP_${n}_${key}`, v]));
		const several = {
			...account(1, { NAME: "work", HOST: "127.0.0.1", PORT: String(port) }),
			// Nothing listens on port 1.
			...account(2, { NAME: "down", HOST: "127.0.0.1", PORT: "1" }),
		};
		type Call = [name: string, args: ToolArgs];
		const listings = ["list_emails", "search_emails"];
		const shared: Call[] = [
			...listings.flatMap((name): Call[] => [
				[name, { limit: 2 }],
				[name, { limit: 2, format: "compact" }],
				[name, { limit: 2, include_text: true }],
				[name, { limit: 2, format: "compact", include_text: true }],
			]),
			["search_emails", { all_folders: true, limit: 2 }],
			["list_drafts", {}],
			["get_thread", { uid: 1, include_text: true }],
		];
		const across = listings.map((name): Call => [name, { account: "all", limit: 2 }]);
		const setups: [env: Record<string, string>, calls: Call[]][] = [
			[envFor(port), [...shared, ...across]],
			[several, [...shared.map(([name, args]): Call => [name, { ...args, account: "work" }]), ...across]],
		];
		for (const [env, calls] of setups) {
			// Not through call(), which checks this too: this test must fail on its own.
			const client = await connectMcp(env);
			t.after(() => client.close());
			const run = (name: string, args: ToolArgs): ReturnType<typeof client.callTool> =>
				client.callTool({ name, arguments: args });
			for (const [name, args] of calls) {
				const { structuredContent, isError, ...result } = await run(name, args);
				const content = result.content as TextContent[];
				const what = `${name} ${JSON.stringify(args)}`;
				assert.equal(isError, undefined, what);
				assert.equal(content.length, 1, what);
				assert.ok(structuredContent, what);
				assert.equal(content[0]?.text, JSON.stringify(structuredContent, null, 2), what);
			}
			const only = env === several ? { account: "work" } : {};
			for (const [name, args] of [
				["list_emails", { limit: 0 }],
				["search_emails", { folder: "Nope" }],
				["get_thread", { uid: 999 }],
				["list_drafts", { limit: 0 }],
			] as const) {
				const { isError, structuredContent } = await run(name, { ...args, ...only });
				assert.deepEqual([isError, structuredContent], [true, undefined], name);
			}
			for (const [name, args] of [
				["list_folders", {}],
				["get_email", { uid: 1 }],
			] as const) {
				const { isError, structuredContent } = await run(name, { ...args, ...only });
				assert.deepEqual([isError, structuredContent], [undefined, undefined], name);
			}
		}
	});
});
