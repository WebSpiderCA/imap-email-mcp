// The tools' input schemas (B59): the JSON Schema a client sees, made from the zod definitions, and that its bounds are
// the ones the validators keep.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { loadConfig } from "../src/lib/config.ts";
import { toolDefinitions } from "../src/lib/server.ts";
import { call, connectMcp, envFor } from "./support/mcp.js";
import { attachmentRoot, startImap } from "./support/mocks.js";

/** Every switch that adds a tool or an argument, for one account. `dir` is any absolute path: nothing reads it here. */
const everything = (dir) => ({
	...envFor(1),
	ALLOW_SEND: "true",
	ALLOW_PERMANENT_DELETE: "true",
	ATTACHMENT_DIR: dir,
	IMAP_STATE_DIR: dir,
});

/** Accounts 1 to n of a numbered setup, by name, the first with every per-account switch on. */
const numbered = (names, dir) =>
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
const from = (minimum) => ({ type: "integer", minimum });
const between = (minimum, maximum) => ({ type: "integer", minimum, maximum });
const LIMIT = between(1, 100);
const WINDOW = { max_chars: between(100, 100000), offset: from(0), html_offset: from(0) };
const UIDS = { type: "array", items: from(1), minItems: 1, maxItems: 200 };
const ATTACHMENTS = { type: "array", items: { type: "string", minLength: 1, maxLength: 255 }, maxItems: 10 };
const LISTING = { unanswered: FLAG, include_ignored: FLAG, hide_automated: FLAG, format: FORMAT };
const MESSAGE = { to: TEXT, subject: TEXT, body: TEXT, html: TEXT, cc: TEXT, bcc: TEXT, signature: FLAG };
const NEW_MESSAGE = {
	...MESSAGE,
	reply_to_uid: from(1),
	reply_to_folder: TEXT,
	reply_all: FLAG,
	quote_original: FLAG,
	reply_to_latest: FLAG,
	forward_uid: from(1),
	forward_folder: TEXT,
	include_attachments: FLAG,
	attachments: ATTACHMENTS,
};

/** Every tool's arguments without their descriptions, and those it requires: 2.3.0's, written out. */
const SCHEMAS = {
	list_folders: [{}],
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
	get_email: [{ uid: from(1), folder: TEXT, include_html: FLAG, trim: FLAG, ...WINDOW }, "uid"],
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
			limit: LIMIT,
			previews: FLAG,
			...LISTING,
		},
	],
	get_thread: [{ uid: from(1), folder: TEXT, previews: FLAG, include_text: FLAG, trim: FLAG }, "uid"],
	list_drafts: [{ limit: LIMIT, previews: FLAG }],
	get_draft: [{ uid: from(1), ...WINDOW }, "uid"],
	create_draft: [NEW_MESSAGE],
	update_draft: [{ uid: from(1), ...MESSAGE, attachments: ATTACHMENTS }, "uid"],
	move_email: [{ uid: from(1), uids: UIDS, source_folder: TEXT, target_folder: TEXT }, "target_folder"],
	mark_email: [{ uid: from(1), uids: UIDS, folder: TEXT, seen: FLAG, flagged: FLAG }],
	delete_email: [{ uid: from(1), uids: UIDS, folder: TEXT, permanent: FLAG }],
	list_attachments: [{}],
	download_attachment: [{ uid: from(1), folder: TEXT, index: between(0, 100000) }, "uid"],
	send_email: [NEW_MESSAGE],
	send_draft: [{ uid: from(1) }, "uid"],
};

const MESSAGE_UID = "Message UID (a single number from list_emails or search_emails)";
const FOLDER = "Folder path as shown by list_folders (default: INBOX)";
/** What each tool's uid and folders are said to be. Most share a text, so one that needs its own could lose it unseen. */
const TARGETS = {
	list_emails: { folder: FOLDER },
	get_email: { uid: MESSAGE_UID, folder: FOLDER },
	search_emails: { folder: "Folder to search (default: INBOX; ignored with all_folders)" },
	get_thread: { uid: MESSAGE_UID, folder: FOLDER },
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
	download_attachment: { uid: MESSAGE_UID, folder: FOLDER },
	send_email: {
		reply_to_folder: "Folder holding the message being replied to (default: INBOX)",
		forward_folder: "Only with forward_uid: the folder holding the message to forward (default: INBOX)",
	},
	send_draft: { uid: "UID of the draft to send (from list_drafts)" },
};

/** The listed schemas in SCHEMAS' form, each property's description (checked to be there) taken out. */
function described(tools) {
	return Object.fromEntries(
		tools.map(({ name, inputSchema: { type, properties, required = [], ...rest } }) => {
			assert.equal(type, "object", name);
			assert.deepEqual(rest, {}, `${name}: nothing but type, properties and required`);
			const bare = Object.entries(properties).map(([key, { description, ...prop }]) => {
				assert.ok(typeof description === "string" && description.length > 5, `${name}.${key} has a description`);
				return [key, prop];
			});
			return [name, [Object.fromEntries(bare), ...required]];
		}),
	);
}

describe("the tools' input schemas (B59)", () => {
	let base;
	let dir;
	before(() => {
		({ base, dir } = attachmentRoot());
	});
	after(() => rmSync(base, { recursive: true, force: true }));

	it("are the ones written out here: no key, bound or required argument that zod adds or leaves out", () => {
		assert.deepEqual(described(toolDefinitions(loadConfig(everything(dir)))), SCHEMAS);
	});

	it("say which message and folder each tool means", () => {
		const got = toolDefinitions(loadConfig(everything(dir))).map(({ name, inputSchema: { properties } }) => [
			name,
			Object.fromEntries(
				Object.entries(properties)
					.filter(([key]) => key === "uid" || key.endsWith("folder"))
					.map(([key, { description }]) => [key, description]),
			),
		]);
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
		const reads = ["list_folders", "list_emails", "search_emails"];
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
	let imap;
	let mcp;
	let base;
	let dir;
	let tools;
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
		({ tools } = await mcp.listTools());
	});
	after(async () => {
		await mcp.close();
		await new Promise((resolve) => imap.close(resolve));
		rmSync(base, { recursive: true, force: true });
	});

	/** What a call needs besides the argument tested. A UID's own tools get it from the test. */
	const NEEDED = {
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
	async function refused(tool, key, value) {
		const { error = "" } = await call(mcp, tool, { ...NEEDED[tool], [key]: value });
		return new RegExp(`^Error: ${key}(\\[\\d+\\])? (\\(.*\\) )?(must|takes|is not)`, "s").test(error);
	}
	const takes = async (tool, key, value, shown = value) =>
		assert.equal(await refused(tool, key, value), false, `${tool} takes ${key}: ${shown}`);
	const refuses = async (tool, key, value, shown = value) =>
		assert.equal(await refused(tool, key, value), true, `${tool} refuses ${key}: ${shown}`);
	/** Every listed argument whose schema `test` picks, as [tool, argument, schema]. */
	const args = (test) =>
		tools.flatMap((t) =>
			Object.entries(t.inputSchema.properties)
				.filter(([, prop]) => test(prop))
				.map(([key, prop]) => [t.name, key, prop]),
		);

	/** The largest UID IMAP has, and the largest offset: the validators' own, which no schema has ever stated. */
	const UNSTATED = {
		uid: 4294967295,
		reply_to_uid: 4294967295,
		forward_uid: 4294967295,
		offset: 1e9,
		html_offset: 1e9,
	};

	it("for every whole number", async () => {
		const numbers = args((p) => p.type === "integer");
		assert.equal(numbers.length, 23);
		for (const [tool, key, { minimum, maximum }] of numbers) {
			await takes(tool, key, minimum);
			await refuses(tool, key, minimum - 1);
			await refuses(tool, key, "x");
			assert.equal(maximum === undefined, key in UNSTATED, `${tool}.${key}'s maximum`);
			const most = maximum ?? UNSTATED[key];
			await takes(tool, key, most);
			// A limit over the maximum is cut to it, not refused.
			if (key === "limit") await takes(tool, key, most + 1);
			else await refuses(tool, key, most + 1);
		}
	});

	it("for every fixed set of values", async () => {
		const sets = args((p) => p.enum);
		assert.deepEqual(
			sets.map(([tool, key]) => `${tool}.${key}`),
			["list_emails.format", "search_emails.format"],
		);
		for (const [tool, key, prop] of sets) {
			for (const value of prop.enum) await takes(tool, key, value);
			for (const value of ["", "JSON", "csv", 1]) await refuses(tool, key, value);
		}
	});

	it("for every switch: neither text nor a number", async () => {
		// These say something only next to another argument, which each refuses to do without.
		const WITH = { reply_all: { reply_to_uid: 1 }, include_attachments: { forward_uid: 1 } };
		// These count as not given when they are neither true nor false.
		const NOT_REFUSED = ["mark_email.seen", "mark_email.flagged", "delete_email.permanent"];
		const switches = args((p) => p.type === "boolean");
		assert.equal(switches.length, 35);
		for (const [tool, key] of switches) {
			if (NOT_REFUSED.includes(`${tool}.${key}`)) continue;
			for (const value of ["true", 1]) {
				const { error = "" } = await call(mcp, tool, { ...NEEDED[tool], uid: 1, ...WITH[key], [key]: value });
				assert.equal(error, `Error: ${key} must be true or false`, `${tool} ${key}: ${JSON.stringify(value)}`);
			}
		}
	});

	it("for every list's length and entries, and every text's length", async () => {
		const lists = args((p) => p.type === "array");
		assert.equal(lists.length, 6);
		for (const [tool, key, { items, minItems = 0, maxItems }] of lists) {
			const entry = (i) => (items.type === "integer" ? items.minimum + i : `missing-${i}.txt`);
			const list = (n) => Array.from({ length: n }, (_, i) => entry(i));
			await takes(tool, key, list(minItems), `${minItems} entries`);
			if (minItems > 0) await refuses(tool, key, list(minItems - 1), `${minItems - 1} entries`);
			await takes(tool, key, list(maxItems), `${maxItems} entries`);
			await refuses(tool, key, list(maxItems + 1), `${maxItems + 1} entries`);
			if (items.type === "integer") await refuses(tool, key, [items.minimum - 1]);
			else {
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
