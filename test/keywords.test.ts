// B79: keywords of one's own on an email, and on Gmail its labels.
import { rmSync } from "node:fs";
import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { CommandHandler, MockFolder, MockMessage, MockPlugin } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor } from "./support/mcp.ts";
import { attachmentRoot, hoodiecrow, recordCommands, refuse } from "./support/mocks.ts";

/** A message with this subject, and what else the mock keeps of it. */
const mail = (subject: string, more: Partial<MockMessage> = {}): MockMessage => ({
	raw: `From: ann@example.com\r\nSubject: ${subject}\r\nMessage-ID: <${subject}@example.com>\r\n\r\nx`,
	...more,
});

/** Connects a client to a mock with this INBOX and these folders beside it. */
async function connected(
	t: TestContext,
	inbox: MockFolder,
	plugins: (string | MockPlugin)[] = [],
	folders: Record<string, MockFolder> = {},
	env: Record<string, string> = {},
): Promise<Client> {
	const server = hoodiecrow({ storage: { INBOX: inbox, "": { separator: "/", folders } }, plugins });
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const mcp = await connectMcp(envFor(server.address().port, env));
	t.after(async () => {
		await mcp.close();
		await new Promise<void>((resolve) => server.close(resolve));
	});
	return mcp;
}

/** A listing's subjects. */
const subjects = (listing: { messages: { subject?: string }[] }): (string | undefined)[] =>
	listing.messages.map(({ subject }) => subject);

const MARKED = [
	mail("plain"),
	mail("todo", { flags: ["\\Seen", "$todo"] }),
	mail("both", { flags: ["$todo", "$later"] }),
	mail("later", { flags: ["$later"] }),
];

/** Answers OK when $x is added, and does nothing. */
const forgets: MockPlugin = (server) => {
	const store = server.getCommandHandler("UID STORE") as CommandHandler;
	server.setCommandHandler("UID STORE", (connection, parsed, data, callback) => {
		if (!data.includes("$x")) return store(connection, parsed, data, callback);
		const attributes = [{ type: "TEXT", value: "STORE completed" }];
		connection.send({ tag: parsed.tag, command: "OK", attributes }, "UID STORE", parsed, data);
		return callback();
	});
};

describe("keywords (B79)", () => {
	it("are added and removed next to the flags, for one email and for many, and nothing else changes", async (t) => {
		const mcp = await connected(t, { messages: MARKED });
		const one = await call(mcp, "mark_email", {
			uid: 2,
			seen: false,
			add_keywords: ["$later"],
			remove_keywords: ["$todo"],
		});
		assert.deepEqual(
			[one.error, one.flags, one.keywords_added, one.keywords_removed, one.keywords_as, one.labels],
			[undefined, ["$later"], ["$later"], ["$todo"], "imap_keywords", undefined],
		);
		const many = await call(mcp, "mark_email", { uids: [1, 3, 9], add_keywords: ["$new", "$NEW"] });
		assert.deepEqual(
			[many.updated, many.not_found, many.not_updated, many.keywords_added, many.keywords_removed, many.flags_added],
			[[1, 3], [9], undefined, ["$new"], undefined, []],
		);
		const { messages } = await call(mcp, "list_emails", {});
		assert.deepEqual(messages.map(({ flags }) => flags).reverse(), [
			["$new"],
			["$later"],
			["$todo", "$later", "$new"],
			["$later"],
		]);
	});

	it("are searched for: any of these, none of those, next to every other filter", async (t) => {
		const mcp = await connected(t, { messages: MARKED });
		for (const tool of ["list_emails", "search_emails"] as const) {
			for (const [args, found] of [
				[{ keywords: ["$todo"] }, ["both", "todo"]],
				[{ keywords: ["$todo", "$later"] }, ["later", "both", "todo"]],
				[{ without_keywords: ["$todo"] }, ["later", "plain"]],
				[{ without_keywords: ["$todo", "$later"] }, ["plain"]],
				[{ keywords: ["$todo"], without_keywords: ["$later"] }, ["todo"]],
				[{ keywords: ["$todo"], unseen_only: true }, ["both"]],
				[{ keywords: ["$none"] }, []],
				[{ keywords: ["$todo"], unanswered: true, hide_automated: true }, ["both", "todo"]],
				[{ without_keywords: ["$todo"], unanswered: true, hide_automated: true }, ["later", "plain"]],
			] as const) {
				const listing = await call(mcp, tool, args);
				assert.deepEqual(
					[listing.error, subjects(listing), listing.keywords_as],
					[undefined, found, "imap_keywords"],
					`${tool} ${JSON.stringify(args)}`,
				);
			}
			assert.equal((await call(mcp, tool, {})).keywords_as, undefined);
		}
		const all = await call(mcp, "search_emails", { all_folders: true, keywords: ["$todo"] });
		assert.deepEqual([subjects(all), all.keywords_as], [["both", "todo"], "imap_keywords"]);
	});

	it("the owner's own mail stays out with unanswered and without_keywords", async (t) => {
		const own = { raw: "From: me@example.com\r\nSubject: mine\r\n\r\nx" };
		const mcp = await connected(t, { messages: [...MARKED, own] }, [], {}, { EMAIL_FROM: "me@example.com" });
		const listing = await call(mcp, "list_emails", { unanswered: true, without_keywords: ["$todo"] });
		assert.deepEqual(subjects(listing), ["later", "plain"]);
	});

	it("a keyword that the folder doesn't keep is refused before anything changes; one it lists is taken as it lists it", async (t) => {
		const sent: string[] = [];
		const inbox = {
			messages: [mail("a")],
			permanentFlags: ["\\Seen", "\\Flagged", "$Todo"],
			allowPermanentFlags: false,
		};
		const mcp = await connected(t, inbox, [recordCommands(["UID STORE"], sent)]);
		const refused = await call(mcp, "mark_email", { uid: 1, seen: true, add_keywords: ["$other"] });
		assert.equal(refused.error, 'Error: "INBOX" doesn\'t keep "$other": the mail server takes only "$Todo" there');
		assert.deepEqual(sent, []);
		assert.deepEqual((await call(mcp, "mark_email", { uid: 1, add_keywords: ["$todo"] })).flags, ["$Todo"]);
		const none = await connected(t, { ...inbox, permanentFlags: ["\\Seen"] });
		assert.match(
			(await call(none, "mark_email", { uids: [1], add_keywords: ["$x"] })).error,
			/takes no keywords there$/,
		);
	});

	it("a keyword that the server takes but doesn't keep is an error, or in not_updated", async (t) => {
		const mcp = await connected(t, { messages: [mail("a"), mail("b", { flags: ["$x"] })] }, [forgets]);
		assert.equal(
			(await call(mcp, "mark_email", { uid: 1, seen: true, add_keywords: ["$x"] })).error,
			'Error: UID 1 in "INBOX": the server answered OK but didn\'t make the change of "$x". seen and flagged were changed',
		);
		const many = await call(mcp, "mark_email", { uids: [1, 2], add_keywords: ["$x"] });
		assert.deepEqual(
			[many.updated, many.not_updated, many.reason],
			[[2], [1], 'the server answered OK but didn\'t make the change of "$x"'],
		);
	});

	it("a refused change is in not_updated, with the server's words", async (t) => {
		const mcp = await connected(t, { messages: [mail("a")] }, [
			refuse("UID STORE", (data) => data.includes("$x"), "no keywords today"),
		]);
		const one = await call(mcp, "mark_email", { uid: 1, seen: true, add_keywords: ["$x"] });
		assert.deepEqual([one.flags, one.not_updated, one.keywords_added], [["\\Seen"], [1], undefined]);
		assert.match(one.reason ?? "", /no keywords today/);
		const other = await call(mcp, "mark_email", { uid: 1, add_keywords: ["$y"], remove_keywords: ["$x"] });
		assert.deepEqual([other.keywords_added, other.keywords_removed, other.not_updated], [["$y"], undefined, [1]]);
	});

	it("a keyword that isn't kept is an error also when another change is refused", async (t) => {
		const mcp = await connected(t, { messages: [mail("a")] }, [
			forgets,
			refuse("UID STORE", (data) => data.includes("\\Seen"), "no seen today"),
		]);
		assert.equal(
			(await call(mcp, "mark_email", { uid: 1, seen: true, add_keywords: ["$x"] })).error,
			'Error: UID 1 in "INBOX": the server answered OK but didn\'t make the change of "$x". Another change was not made either: ' +
				'the server refused (the server said "no seen today")',
		);
	});

	it("the counts of hidden mail are of the emails with the keyword", async (t) => {
		const spam = (subject: string, flags: string[]): MockMessage => ({
			raw: `From: spam@example.com\r\nList-Id: <l.example.com>\r\nSubject: ${subject}\r\n\r\nx`,
			flags,
		});
		const messages = [...MARKED, spam("s1", []), spam("s2", ["$todo"]), spam("s3", ["$later"])];
		const mcp = await connected(t, { messages }, [], {}, { IGNORE_SENDERS: "spam@example.com" });
		for (const [args, hidden] of [
			[{ keywords: ["$todo"] }, 1],
			[{ keywords: ["$todo", "$later"] }, 2],
			[{ keywords: ["$todo", "$later"], without_keywords: ["$todo"] }, 1],
			[{ without_keywords: ["$todo"] }, 2],
			[{}, 3],
		] as const) {
			for (const [tool, more] of [
				["list_emails", { hide_automated: true }],
				["search_emails", { hide_automated: true, all_folders: true }],
			] as const) {
				const listing = await call(mcp, tool, { ...args, ...more });
				assert.deepEqual([listing.ignored_hidden, listing.automated_hidden], [hidden, hidden], JSON.stringify(args));
			}
		}
	});

	it("list_folders asks for no more folders once the server asks to wait, also in the LIST before it opens one", async (t) => {
		const examined: string[] = [];
		const waits: MockPlugin = (server) => {
			const examine = server.getCommandHandler("EXAMINE") as CommandHandler;
			server.setCommandHandler("EXAMINE", (connection, parsed, data, callback) => {
				examined.push(data);
				if (!data.includes("Work")) return examine(connection, parsed, data, callback);
				connection.socket.write(`${parsed.tag} BAD Request is throttled. Suggested Backoff Time: 1 milliseconds\r\n`);
				return callback();
			});
		};
		const mcp = await connected(t, { messages: [] }, [waits], { Work: {}, Zoo: {} });
		const folders = await call(mcp, "list_folders", { keywords: true });
		const errors = Object.fromEntries(folders.map((folder) => [folder.path, folder.keywords_error]));
		for (const path of ["Work", "Zoo"]) assert.match(errors[path] ?? "", /asks to wait .*try again in a few minutes/);
		assert.ok(!examined.some((data) => data.includes("Zoo")));
	});

	it("bad words are refused before any connection, and spaces once it is known that this isn't Gmail", async (t) => {
		const offline = await connectMcp(envFor(1));
		t.after(() => offline.close());
		for (const [args, message] of [
			[{}, /^Error: Give seen, flagged, add_keywords or remove_keywords$/],
			[{ add_keywords: "x" }, /^Error: add_keywords must be a list/],
			[{ add_keywords: [] }, /^Error: add_keywords must have 1 to 20 entries \(got 0\)/],
			[{ add_keywords: Array(21).fill("x") }, /^Error: add_keywords must have 1 to 20 entries \(got 21\)/],
			[{ add_keywords: ["a", ""] }, /^Error: add_keywords\[1\] must be a keyword/],
			[{ remove_keywords: [1] }, /^Error: remove_keywords\[0\] must be a keyword/],
			[{ add_keywords: ["\\Deleted"] }, /^Error: add_keywords\[0\] is a system flag/],
			[{ add_keywords: ['a"b'] }, /^Error: add_keywords\[0\] must have no quotes/],
			[{ add_keywords: ["a\r\nb"] }, /^Error: add_keywords\[0\] must have no quotes/],
			[{ add_keywords: ["$a"], remove_keywords: ["$A"] }, /^Error: add_keywords and remove_keywords both have "\$a"/],
		] as const)
			assert.match((await call(offline, "mark_email", { uid: 1, ...args })).error, message);
		assert.match(
			(await call(offline, "list_emails", { keywords: ["\\Seen"] })).error,
			/^Error: keywords\[0\] is a system flag/,
		);
		const mcp = await connected(t, { messages: [mail("a")] });
		for (const word of ["my todo", "a(b", "a*", "50%", "a]", "{a", "café"]) {
			assert.match((await call(mcp, "mark_email", { uid: 1, add_keywords: [word] })).error, /can't be a keyword/, word);
			assert.match((await call(mcp, "search_emails", { without_keywords: [word] })).error, /can't be a keyword/, word);
		}
	});

	it("new_only takes them, and mark_checked doesn't: it would pass over the mail left out", async (t) => {
		const { base, dir } = attachmentRoot();
		t.after(() => rmSync(base, { recursive: true, force: true }));
		const mcp = await connected(t, { messages: MARKED }, [], {}, { IMAP_STATE_DIR: dir });
		const listing = await call(mcp, "list_emails", { new_only: true, keywords: ["$todo"] });
		assert.deepEqual([subjects(listing), listing.keywords_as], [["both", "todo"], "imap_keywords"]);
		const both = { new_only: true, mark_checked: true, keywords: ["$todo"], without_keywords: ["$x"] };
		assert.match(
			(await call(mcp, "list_emails", both)).error,
			/^Error: mark_checked can't be used with keywords, without_keywords/,
		);
	});

	it("list_folders lists each folder's, and says why it can't", async (t) => {
		const folders = { Work: { messages: MARKED }, Closed: {}, Parent: { flags: ["\\Noselect"] } };
		const mcp = await connected(t, { messages: [] }, [refuse("EXAMINE", (data) => data.includes("Closed"))], folders);
		const listed = await call(mcp, "list_folders", { keywords: true });
		const of = (path: string): (typeof listed)[number] | undefined => listed.find((folder) => folder.path === path);
		assert.deepEqual([of("INBOX")?.keywords, of("Work")?.keywords?.sort()], [[], ["$later", "$todo"]]);
		assert.match(of("Closed")?.keywords_error ?? "", /^Could not open the folder "Closed"/);
		assert.deepEqual([of("Parent")?.keywords, of("Parent")?.keywords_error], [undefined, undefined]);
		assert.ok((await call(mcp, "list_folders", {})).every((folder) => folder.keywords === undefined));
	});
});

describe("keywords on Gmail are its labels (B79)", () => {
	const GMAIL = "X-GM-EXT-1";
	const labelled = (): MockFolder => ({
		messages: [
			mail("plain"),
			mail("work", { "X-GM-LABELS": ["Work"] }),
			mail("both", { "X-GM-LABELS": ["Work", "To do"] }),
			mail("do", { "X-GM-LABELS": ["To do"] }),
		],
	});

	it("are added and removed, also with spaces and letters outside ASCII", async (t) => {
		const mcp = await connected(t, labelled(), [GMAIL]);
		const one = await call(mcp, "mark_email", {
			uid: 2,
			add_keywords: ["À faire", "To do"],
			remove_keywords: ["Work"],
		});
		assert.deepEqual([one.error, one.keywords_as, one.flags], [undefined, "gmail_labels", []]);
		assert.deepEqual(one.labels?.sort(), ["To do", "\\Inbox", "À faire"].sort());
		const many = await call(mcp, "mark_email", { uids: [1, 4], flagged: true, add_keywords: ["Work"] });
		assert.deepEqual([many.updated, many.not_updated, many.keywords_as], [[1, 4], undefined, "gmail_labels"]);
	});

	it("are searched for", async (t) => {
		const mcp = await connected(t, labelled(), [GMAIL]);
		for (const [args, found] of [
			[{ keywords: ["Work"] }, ["both", "work"]],
			[{ keywords: ["Work", "To do"] }, ["do", "both", "work"]],
			[{ without_keywords: ["Work"] }, ["do", "plain"]],
			[{ keywords: ["To do"], without_keywords: ["Work"], unanswered: true }, ["do"]],
		] as const) {
			const listing = await call(mcp, "search_emails", args);
			assert.deepEqual([subjects(listing), listing.keywords_as], [found, "gmail_labels"], JSON.stringify(args));
		}
	});

	it("a name can't become another search", async (t) => {
		const sent: string[] = [];
		const mcp = await connected(t, labelled(), [GMAIL, recordCommands(["UID SEARCH"], sent)]);
		await call(mcp, "list_emails", { keywords: ["x} OR in:anywhere {"] });
		assert.ok(
			sent.some((c) => c.includes('label:\\"x} OR in:anywhere {\\"')),
			sent.join("\n"),
		);
	});

	it("Gmail's own folders and the open folder's label are moves, so they are refused before anything changes", async (t) => {
		const sent: string[] = [];
		const folders = { Work: { messages: [mail("a")] } };
		const mcp = await connected(t, labelled(), [GMAIL, recordCommands(["UID STORE"], sent)], folders);
		for (const word of ["INBOX", "inbox", "[Gmail]/Trash", "[Google Mail]/Spam"])
			for (const key of ["add_keywords", "remove_keywords"])
				assert.match(
					(await call(mcp, "mark_email", { uid: 1, [key]: [word] })).error,
					/one of Gmail's own folders\. move_email (moves|takes) .*Nothing was changed$/,
				);
		const own = { uid: 1, folder: "Work", remove_keywords: ["work"] };
		assert.match((await call(mcp, "mark_email", own)).error, /"Work" is the folder that the email is in/);
		assert.deepEqual(sent, []);
	});

	it("list_folders opens no folder for them", async (t) => {
		const sent: string[] = [];
		const mcp = await connected(t, labelled(), [GMAIL, recordCommands(["EXAMINE", "SELECT"], sent)]);
		assert.ok((await call(mcp, "list_folders", { keywords: true })).every((folder) => folder.keywords === undefined));
		assert.deepEqual(sent, []);
	});
});
