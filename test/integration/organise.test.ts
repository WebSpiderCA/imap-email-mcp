// Moving, marking and deleting on two real Dovecots (B63): one with UIDPLUS and MOVE, one that lists neither. On both,
// a message another client flagged \Deleted must survive everything done to the others.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { call } from "../support/mcp.ts";
import { accountEnv, connect, contents, mail, reset, seed, type SeedMessage } from "./servers.ts";
import type { InspectedMessage } from "../support/mocks.ts";

/** INBOX before each test. `pending` is the message flagged \Deleted that was never expunged. */
const INBOX: SeedMessage[] = [
	{ raw: mail({ id: "one", subject: "One" }) },
	{ raw: mail({ id: "pending", subject: "Pending" }), flags: ["\\Deleted"] },
	{ raw: mail({ id: "two", subject: "Two" }), flags: ["\\Seen"] },
	{ raw: mail({ id: "three", subject: "Three" }) },
];

/** What delete and move say of the original without UIDPLUS. */
const FLAGGED = /^flagged \\Deleted in the source folder, not removed/;

for (const server of ["full", "basic"] as const) {
	const full = server === "full";
	const path = (name: string): string => (full ? name : `INBOX.${name}`);

	describe(`organising mail on the ${server} Dovecot`, () => {
		let mcp: Client;
		let one: number;
		let pending: number;
		let two: number;
		let three: number;

		/** A folder as [subject, flags] in UID order. */
		const state = async (folder: string): Promise<(string | undefined)[][]> =>
			(await contents("alice", folder, server)).map((m) => [m.parsed.subject, m.flags.join(" ")]);
		/** INBOX's expected state: `gone`'s messages removed (full) or left there flagged \Deleted (basic). */
		const inboxWithout = (...gone: string[]): string[][] => {
			const before: [string, string][] = [
				["One", ""],
				["Pending", "\\Deleted"],
				["Two", "\\Seen"],
				["Three", ""],
			];
			return before.flatMap(([subject, flags]) => {
				if (!gone.includes(subject)) return [[subject, flags]];
				return full ? [] : [[subject, `\\Deleted ${flags}`.trim()]];
			});
		};
		const checkOriginal = (message: unknown): void =>
			full ? assert.equal(message, "removed") : assert.match(message as string, FLAGGED);

		before(async () => {
			mcp = await connect(accountEnv("alice", { server }));
		});
		after(() => mcp?.close());
		beforeEach(async () => {
			await reset("alice", server);
			[one, pending, two, three] = (await seed("alice", INBOX, server)) as [number, number, number, number];
		});
		afterEach(async () => {
			const survivor = (await contents("alice", "INBOX", server)).find((m) => m.uid === pending);
			assert.deepEqual(survivor?.flags, ["\\Deleted"], "the message flagged \\Deleted before is still there");
		});

		it("move_email moves one message and leaves the rest", async () => {
			const res = await call(mcp, "move_email", { uid: two, target_folder: path("Archive") });
			assert.equal(res.moved, true, JSON.stringify(res));
			checkOriginal(res.source_message);
			assert.deepEqual(await state("INBOX"), inboxWithout("Two"));
			const [moved, ...more] = (await contents("alice", "Archive", server)) as [
				InspectedMessage,
				...InspectedMessage[],
			];
			assert.deepEqual(more, []);
			assert.equal(moved.uid, res.new_uid);
			assert.equal(moved.parsed.messageId, "<two@example.net>");
			assert.ok(moved.flags.includes("\\Seen"), "it keeps its flags");
		});

		it("move_email moves a list, and names what isn't there", async () => {
			const missing = three + 1000;
			const res = await call(mcp, "move_email", { uids: [one, missing, three], target_folder: path("Archive") });
			assert.deepEqual(res.moved, [one, three], JSON.stringify(res));
			assert.deepEqual(res.not_found, [missing]);
			for (const uid of [one, three]) checkOriginal((res.source_message as Record<number, string>)[uid]);
			assert.deepEqual(await state("INBOX"), inboxWithout("One", "Three"));
			const archive = await contents("alice", "Archive", server);
			assert.deepEqual(
				archive.map((m) => m.parsed.subject),
				["One", "Three"],
			);
			assert.deepEqual(
				Object.values(res.new_uids as Record<number, number>),
				archive.map((m) => m.uid),
			);
		});

		it("move_email refuses the same folder under another spelling", async () => {
			const args = { uid: one, source_folder: "INBOX", target_folder: full ? "inbox" : "Inbox" };
			assert.match((await call(mcp, "move_email", args)).error, /same folder/);
			if (!full) {
				const spelled = { uid: one, source_folder: "Archive", target_folder: "INBOX.Archive" };
				assert.match((await call(mcp, "move_email", spelled)).error, /same folder/);
			}
			assert.deepEqual(await state("INBOX"), inboxWithout());
		});

		it("mark_email sets and clears the flags of one message and of a list", async () => {
			const res = await call(mcp, "mark_email", { uid: two, seen: false, flagged: true });
			assert.deepEqual(
				res.flags!.filter((flag) => flag !== "\\Recent"),
				["\\Flagged"],
			);
			const many = await call(mcp, "mark_email", { uids: [one, three], seen: true });
			assert.deepEqual(many.updated, [one, three], JSON.stringify(many));
			assert.deepEqual(await state("INBOX"), [
				["One", "\\Seen"],
				["Pending", "\\Deleted"],
				["Two", "\\Flagged"],
				["Three", "\\Seen"],
			]);
		});

		it("mark_email adds and removes keywords, the listings find them in any letter case, and list_folders lists them", async () => {
			const res = await call(mcp, "mark_email", { uid: one, add_keywords: ["$todo", "Project-X"] });
			assert.deepEqual([res.error, res.keywords_as], [undefined, "imap_keywords"]);
			assert.deepEqual(res.flags!.filter((flag) => flag !== "\\Recent").sort(), ["$todo", "Project-X"]);
			const many = await call(mcp, "mark_email", {
				uids: [one, two],
				add_keywords: ["$later"],
				remove_keywords: ["$TODO"],
			});
			assert.deepEqual([many.updated, many.not_updated], [[one, two], undefined], JSON.stringify(many));
			/** The UIDs that a search with these filters lists. */
			const found = async (args: { keywords?: string[]; without_keywords?: string[] }): Promise<number[]> =>
				(await call(mcp, "search_emails", args)).messages.map(({ uid }) => uid).sort((a, b) => a - b);
			assert.deepEqual(await found({ keywords: ["$LATER"] }), [one, two]);
			assert.deepEqual(await found({ keywords: ["project-x", "$todo"] }), [one]);
			assert.deepEqual(await found({ without_keywords: ["$later"] }), [pending, three]);
			const listed = await call(mcp, "list_folders", { keywords: true });
			const { keywords = [] } = listed.find((folder) => folder.path === "INBOX") ?? {};
			for (const word of ["$later", "Project-X"]) assert.ok(keywords.includes(word), keywords.join());
			assert.deepEqual(await contents("alice", "INBOX", server).then((all) => all.length), INBOX.length);
		});

		it("create_folder makes a folder inside another that mail can be moved to, once", async () => {
			const separator = full ? "/" : ".";
			const short = ["Projects", "Büro 2026"].join(separator);
			const made = await call(mcp, "create_folder", { path: short });
			assert.deepEqual(made, { path: path(short), created: true, separator });
			const again = await call(mcp, "create_folder", { path: path(short).toLowerCase() });
			assert.deepEqual(again, { path: path(short), created: false, already_existed: true, separator });
			const inner = await call(mcp, "create_folder", { path: `${path("Projects").toLowerCase()}${separator}In` });
			assert.deepEqual(inner, { path: path(`Projects${separator}In`), created: true, separator });
			assert.equal((await call(mcp, "move_email", { uid: one, target_folder: made.path })).moved, true);
			assert.match((await call(mcp, "create_folder", { path: `Trash${separator}x` })).error, /is inside Trash/);
		});

		it("copy_email copies one message and a list, and leaves INBOX as it was", async () => {
			const target = path("Archive");
			const res = await call(mcp, "copy_email", { uid: two, target_folder: target });
			assert.deepEqual([res.copied, res.copied_as], [true, "separate_email"], JSON.stringify(res));
			const many = await call(mcp, "copy_email", { uids: [one, three], target_folder: target });
			assert.deepEqual([many.copied, many.failed], [[one, three], undefined], JSON.stringify(many));
			assert.deepEqual(await state("INBOX"), inboxWithout());
			const copies = await contents("alice", "Archive", server);
			assert.deepEqual(
				copies.map((m) => m.parsed.subject),
				["Two", "One", "Three"],
			);
			assert.deepEqual(
				[res.new_uid, ...Object.values(many.new_uids as Record<number, number>)],
				copies.map((m) => m.uid),
			);
			assert.match((await call(mcp, "copy_email", { uid: one, target_folder: path("Trash") })).error, /is Trash/);
		});

		it("delete_email moves one message and a list to Trash", async () => {
			const res = await call(mcp, "delete_email", { uid: one });
			assert.equal(res.deleted, true, JSON.stringify(res));
			assert.equal(res.moved_to, path("Trash"));
			checkOriginal(res.source_message);
			const many = await call(mcp, "delete_email", { uids: [two, three] });
			assert.deepEqual(many.moved, [two, three], JSON.stringify(many));
			assert.equal(many.deleted_to, path("Trash"));
			assert.deepEqual(await state("INBOX"), inboxWithout("One", "Two", "Three"));
			assert.deepEqual(
				(await contents("alice", "Trash", server)).map((m) => m.parsed.subject),
				["One", "Two", "Three"],
			);
		});

		it(`delete_email permanent: true ${full ? "expunges that one message only" : "is refused"}`, async () => {
			const res = await call(mcp, "delete_email", { uid: one, permanent: true });
			if (full) assert.deepEqual(res, { deleted: true, permanent: true, uid: one, folder: "INBOX" });
			else assert.match(res.error, /lacks UIDPLUS/);
			assert.deepEqual(await state("INBOX"), full ? inboxWithout("One") : inboxWithout());
			assert.deepEqual(await state("Trash"), [], "there is no copy in Trash");
		});
	});
}
