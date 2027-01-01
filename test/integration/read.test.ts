// The read tools against a real Dovecot (B63): folders, listing, every search criterion, all_folders, threads and
// new_only. The dates are in the messages' INTERNALDATE, noon UTC, so no time zone moves one to another day.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolArgs } from "../../src/types/index.ts";
import { call, type Reply } from "../support/mcp.ts";
import {
	accountEnv,
	asUser,
	PUBLIC_ROOT,
	connect,
	contents,
	type DovecotName,
	fromOf,
	mail,
	reset,
	seed,
	type SeedMessage,
} from "./servers.ts";

/** Noon UTC on a day of 2026, given as MM-DD. */
const on = (day: string): Date => new Date(`2026-${day}T12:00:00Z`);

/** A listing's subjects, in its order. */
const subjects = (listing: Pick<Reply<"search_emails">, "messages">): string[] => {
	assert.ok(listing.messages, `a listing, not ${JSON.stringify(listing)}`);
	return listing.messages.map((m) => m.subject);
};

const FIGURES = mail({
	id: "figures",
	subject: "Quarterly figures",
	headers: ['Content-Type: multipart/mixed; boundary="BB"'],
	body: [
		"--BB",
		"Content-Type: text/plain; charset=utf-8",
		"",
		"The budget is attached.",
		"--BB",
		'Content-Type: application/pdf; name="figures.pdf"',
		'Content-Disposition: attachment; filename="figures.pdf"',
		"Content-Transfer-Encoding: base64",
		"",
		Buffer.from("%PDF-1.4 figures").toString("base64"),
		"--BB--",
	].join("\r\n"),
});

const LOGO = mail({
	id: "logo",
	subject: 'He said "lunch"',
	headers: ["X-Project: zebra", 'Content-Type: multipart/related; boundary="BB"'],
	body: [
		"--BB",
		"Content-Type: text/html; charset=utf-8",
		"",
		'<p>See the logo</p><img src="cid:logo@example.net">',
		"--BB",
		"Content-Type: image/png",
		"Content-ID: <logo@example.net>",
		"Content-Disposition: inline",
		"Content-Transfer-Encoding: base64",
		"",
		Buffer.from("not really a PNG").toString("base64"),
		"--BB--",
	].join("\r\n"),
});

/** The mailbox most of these tests read, in UID order within each folder. */
const MAILBOX: SeedMessage[] = [
	{ raw: FIGURES, date: on("03-01") },
	{
		raw: mail({
			id: "menu",
			subject: "=?utf-8?Q?Caf=C3=A9_menu?=",
			from: "Priya Nair <priya@example.org>",
			to: "team@example.com",
			body: "The unicorn special",
		}),
		date: on("03-05"),
		flags: ["\\Seen"],
	},
	{ raw: LOGO, date: on("03-10"), flags: ["\\Flagged"] },
	{
		raw: mail({
			id: "digest",
			subject: "Weekly digest",
			from: "news@lists.example.org",
			headers: ["List-Id: <news.lists.example.org>"],
		}),
		date: on("03-12"),
	},
	{
		raw: mail({ id: "note", subject: "Note to Sam", from: fromOf("alice"), to: "sam@example.net" }),
		date: on("03-13"),
		flags: ["\\Seen"],
	},
	{
		folder: "Projects",
		raw: mail({ id: "plan", subject: "Project plan", headers: ["X-Shelf: projects"] }),
		date: on("03-07"),
		flags: ["\\Answered"],
	},
	{ folder: "Projects", raw: FIGURES, date: on("03-08") },
	// Moved in last, so its UID is the highest here, but it is the oldest mail.
	{
		folder: "Projects",
		raw: mail({ id: "old", subject: "Old letter", headers: ["X-Shelf: projects"] }),
		date: on("01-01"),
	},
	{ folder: "Trash", raw: mail({ id: "binned", subject: "Figures, binned" }), date: on("03-02") },
	{ folder: "Junk", raw: mail({ id: "spam", subject: "Figures, cheap" }), date: on("03-03") },
];

const [figures, menu, logo, digest, note] = [
	"Quarterly figures",
	"Café menu",
	'He said "lunch"',
	"Weekly digest",
	"Note to Sam",
] as const;

/** A search's arguments, and the subjects it finds, in order. */
const SEARCHES: [ToolArgs, string[]][] = [
	[{ subject: "figures" }, [figures]],
	[{ subject: "café" }, [menu]],
	[{ subject: 'said "lunch"' }, [logo]],
	[{ from: "priya" }, [menu]],
	[{ to: "team@example.com" }, [menu]],
	[{ body: "unicorn" }, [menu]],
	[{ body: "zebra" }, []], // in a header only
	[{ text: "zebra" }, [logo]],
	[{ since_date: "2026-03-10" }, [note, digest, logo]],
	[{ before_date: "2026-03-05" }, [figures]],
	[{ since_date: "2026-03-05", before_date: "2026-03-12" }, [logo, menu]],
	[{ unseen_only: true }, [digest, logo, figures]],
	[{ flagged: true }, [logo]],
	[{ flagged: false }, [note, digest, menu, figures]],
	[{ has_attachment: true }, [figures]],
	[{ has_attachment: false }, [note, digest, logo, menu]],
	[{ unanswered: true }, [digest, logo, menu, figures]],
	[{ hide_automated: true }, [note, logo, menu, figures]],
	[{ from: "sam@", subject: "figures", unseen_only: true }, [figures]],
	[{ subject: "no such subject" }, []],
];

describe("reading a Dovecot mailbox", () => {
	let mcp: Client;
	let uids: number[];

	before(async () => {
		await reset("alice");
		await asUser("alice", "full", (client) => client.mailboxCreate("Projects"));
		uids = await seed("alice", MAILBOX);
		mcp = await connect(accountEnv("alice"));
	});
	after(() => mcp?.close());

	it("the two Dovecots list the capabilities these tests are about", async () => {
		const names = ["UIDPLUS", "MOVE", "SPECIAL-USE", "SORT", "IMAP4rev2"];
		const listed = (server: DovecotName): Promise<string[]> =>
			asUser("alice", server, async (client) => names.filter((name) => client.capabilities.has(name)));
		assert.deepEqual(await listed("full"), ["UIDPLUS", "MOVE", "SPECIAL-USE", "SORT"]);
		assert.deepEqual(await listed("basic"), ["SORT"]);
	});

	it("list_folders gives every folder and its special use", async () => {
		const folders = (await call(mcp, "list_folders")).filter((f) => !f.owner);
		assert.deepEqual(
			Object.fromEntries(folders.map((f) => [f.path, f.special_use])),
			Object.fromEntries([
				["INBOX", "\\Inbox"],
				["Archive", "\\Archive"],
				["Drafts", "\\Drafts"],
				["Junk", "\\Junk"],
				["Projects", undefined],
				["Sent", "\\Sent"],
				["Trash", "\\Trash"],
			]),
		);
		assert.ok(folders.every((f) => f.selectable));
	});

	it("list_folders with counts gives each folder's messages and unread ones, on both Dovecots (B75)", async () => {
		const folders = (await call(mcp, "list_folders", { counts: true })).filter((f) => !f.owner);
		assert.deepEqual(Object.fromEntries(folders.map((f) => [f.path, [f.messages, f.unseen, f.counts_error]])), {
			INBOX: [5, 3, undefined],
			Archive: [0, 0, undefined],
			Drafts: [0, 0, undefined],
			Junk: [1, 1, undefined],
			Projects: [3, 3, undefined],
			Sent: [0, 0, undefined],
			Trash: [1, 1, undefined],
		});
		const basic = await connect(accountEnv("alice", { server: "basic" }));
		try {
			const listed = await call(basic, "list_folders", { counts: true });
			assert.ok(listed.length > 0);
			for (const f of listed) assert.ok(!f.selectable || (f.messages >= 0 && f.unseen >= 0), JSON.stringify(f));
		} finally {
			await basic.close();
		}
	});

	it("a public folder beside a prefixed account is listed, read and moved to and from, on a real Dovecot (B109)", async () => {
		await reset("alice", "basic");
		const [uid] = await seed("alice", [{ raw: mail({ id: "public", subject: "For the team" }) }], "basic");
		const basic = await connect(accountEnv("alice", { server: "basic" }));
		try {
			const folders = await call(basic, "list_folders", { counts: true });
			const team = folders.find((f) => f.path === "Shared.Team");
			assert.deepEqual([team?.owner, team?.selectable, team?.counts_error], ["shared", true, undefined]);
			assert.ok(
				folders.every((f) => /^(?:INBOX$|INBOX\.|Shared)/.test(f.path) && Boolean(f.owner) === /^Shared/.test(f.path)),
			);
			const there = await call(basic, "move_email", { uid, target_folder: "Shared.Team" });
			assert.equal(there.to, "Shared.Team", JSON.stringify(there));
			const listed = await call(basic, "list_emails", { folder: "Shared.Team" });
			assert.deepEqual(subjects(listed), ["For the team"]);
			const without = await call(basic, "search_emails", { subject: "For the team", all_folders: true });
			assert.ok(!without.folders_searched.includes("Shared.Team"));
			const asked = await call(basic, "search_emails", {
				subject: "For the team",
				all_folders: true,
				shared_folders: true,
			});
			assert.ok(asked.folders_searched.includes("Shared.Team"));
			const gone = await call(basic, "delete_email", { uid: listed.messages[0]?.uid, folder: "Shared.Team" });
			assert.equal(gone.moved_to, "INBOX.Trash", JSON.stringify(gone));
		} finally {
			await basic.close();
		}
	});

	it("public folders under a name with an accent are never taken for the account's own, on a real Dovecot (B115)", async () => {
		// Another account, so that the emails of this file's others stay as they are.
		await reset("bob");
		const [uid] = await seed("bob", [{ raw: mail({ id: "accent", subject: "For Trash" }) }]);
		const bob = await connect(accountEnv("bob"));
		try {
			const folders = await call(bob, "list_folders", { counts: true });
			const theirs = folders.filter((f) => f.owner && f.selectable);
			assert.deepEqual(
				theirs.map((f) => [f.path, f.owner, f.special_use, f.messages]),
				["Drafts", "Sent", "Trash"].map((name) => [`${PUBLIC_ROOT}/${name}`, "shared", undefined, 0]),
			);
			const draft = await call(bob, "create_draft", { to: "ann@example.com", subject: "mine", body: "x" });
			assert.equal(draft.folder, "Drafts", JSON.stringify(draft));
			const gone = await call(bob, "delete_email", { uid });
			assert.equal(gone.moved_to, "Trash", JSON.stringify(gone));
			const after = await call(bob, "list_folders", { counts: true });
			assert.deepEqual(
				after.filter((f) => f.owner && f.selectable).map((f) => f.messages),
				[0, 0, 0],
			);
			assert.deepEqual(subjects(await call(bob, "list_emails", { folder: `${PUBLIC_ROOT}/Trash` })), []);
		} finally {
			await bob.close();
		}
	});

	it("list_emails lists the newest first, with previews, flags and attachments", async () => {
		const listed = await call(mcp, "list_emails", { limit: 3 });
		assert.equal(listed.total_matches, 5);
		assert.deepEqual(subjects(listed), [note, digest, logo]);
		const all = await call(mcp, "list_emails");
		assert.deepEqual(
			all.messages.map((m) => [m.uid, m.seen, m.flagged, m.has_attachments, m.preview.trim()]),
			[
				[uids[4], true, false, false, "Hello"],
				[uids[3], false, false, false, "Hello"],
				[uids[2], false, true, false, "See the logo"],
				[uids[1], true, false, false, "The unicorn special"],
				[uids[0], false, false, true, "The budget is attached."],
			],
		);
	});

	it("get_email reads a message and its attachment list, and marks nothing read", async () => {
		const email = await call(mcp, "get_email", { uid: uids[0] });
		assert.equal(email.text.trim(), "The budget is attached.");
		assert.equal(email.message_id, "<figures@example.net>");
		assert.deepEqual(email.attachments, [
			{ index: 0, filename: "figures.pdf", content_type: "application/pdf", size: 16, disposition: "attachment" },
		]);
		const embedded = await call(mcp, "get_email", { uid: uids[2], include_html: true });
		assert.match(embedded.html, /See the logo/);
		assert.equal(embedded.attachments[0]?.embedded, true);
		assert.deepEqual(
			(await contents("alice", "INBOX")).map((m) => m.flags),
			[[], ["\\Seen"], ["\\Flagged"], [], ["\\Seen"]],
			"the flags are as they were delivered",
		);
	});

	for (const [args, expected] of SEARCHES) {
		it(`search_emails ${JSON.stringify(args)}`, async () => {
			const found = await call(mcp, "search_emails", args);
			assert.deepEqual(subjects(found), expected);
			if (args.has_attachment === undefined) assert.equal(found.total_matches, expected.length);
			else assert.equal(found.scanned, 5);
			assert.equal(found.automated_hidden, args.hide_automated ? 1 : undefined);
		});
	}

	it("unanswered leaves out a message flagged \\Answered", async () => {
		const found = await call(mcp, "search_emails", { folder: "Projects", unanswered: true });
		assert.deepEqual(subjects(found).sort(), ["Old letter", figures]);
		assert.equal(found.total_matches, 2);
	});

	it("unanswered leaves out mail from another account's address, which the search doesn't name (B67)", async () => {
		const accounts = [accountEnv("alice"), { ...accountEnv("bob"), EMAIL_FROM: "Priya Nair <Priya@Example.ORG>" }];
		const numbered = accounts.flatMap((settings, i) => [
			[`IMAP_${i + 1}_NAME`, `n${i + 1}`],
			...Object.entries(settings).map(([key, value]) => [`IMAP_${i + 1}_${key.replace(/^IMAP_/, "")}`, value]),
		]);
		const several = await connect(Object.fromEntries(numbered));
		try {
			const found = await call(several, "list_emails", { account: "n1", unanswered: true });
			assert.deepEqual(subjects(found), [digest, logo, figures]);
			assert.equal(found.total_matches, 3);
			const all = await call(several, "search_emails", {
				account: "n1",
				unanswered: true,
				all_folders: true,
				limit: 2,
			});
			assert.ok(all.messages.length === 2 && all.messages.every((m) => !/priya@/i.test(m.from)), JSON.stringify(all));
		} finally {
			await several.close();
		}
	});

	it("IGNORE_SENDERS hides a sender, and include_ignored shows it", async () => {
		const ignoring = await connect(accountEnv("alice", { IGNORE_SENDERS: "@lists.example.org" }));
		try {
			const hidden = await call(ignoring, "search_emails", { since_date: "2026-03-10" });
			assert.deepEqual(subjects(hidden), [note, logo]);
			assert.equal(hidden.ignored_hidden, 1);
			const shown = await call(ignoring, "search_emails", { since_date: "2026-03-10", include_ignored: true });
			assert.deepEqual(subjects(shown), [note, digest, logo]);
		} finally {
			await ignoring.close();
		}
	});

	it("all_folders merges the folders by received date, without Trash and Junk", async () => {
		const found = await call(mcp, "search_emails", { all_folders: true, limit: 5 });
		assert.deepEqual([...found.folders_searched].sort(), ["Archive", "Drafts", "INBOX", "Projects", "Sent"]);
		// The figures stand where their newer copy, in Projects, puts them (B113).
		assert.deepEqual(subjects(found), [note, digest, logo, figures, "Project plan"]);
		assert.equal(found.messages[3]?.folder, "INBOX");
		assert.equal(found.messages[4]?.folder, "Projects");
		assert.equal(found.folders_failed, undefined);
		assert.equal(found.folders_by_uid, undefined);
	});

	it("all_folders lists a message in two folders once", async () => {
		const found = await call(mcp, "search_emails", { all_folders: true, subject: "figures" });
		assert.deepEqual(subjects(found), [figures]);
		assert.equal(found.messages[0]?.folder, "INBOX", "the copy that arrived first");
		assert.equal(found.duplicates_skipped, 1);
		assert.equal(found.total_matches, 2);
	});

	it("all_folders takes each folder's newest by received date, not by UID", async () => {
		const found = await call(mcp, "search_emails", { all_folders: true, text: "projects", limit: 1 });
		assert.deepEqual(subjects(found), ["Project plan"]);
		assert.equal(found.total_matches, 2);
	});

	it("all_folders searches for text outside ASCII and with quotes", async () => {
		assert.deepEqual(subjects(await call(mcp, "search_emails", { all_folders: true, subject: "café" })), [menu]);
		assert.deepEqual(subjects(await call(mcp, "search_emails", { all_folders: true, subject: '"lunch"' })), [logo]);
	});
});

describe("a conversation on Dovecot", () => {
	let mcp: Client;
	let uids: number[];

	before(async () => {
		await reset("alice");
		uids = await seed("alice", [
			{ raw: mail({ id: "visit", subject: "Site visit", body: "When suits you?" }), date: on("04-01") },
			{ raw: mail({ id: "other", subject: "Site visit", from: "Lee <lee@example.org>" }), date: on("04-02") },
			{
				folder: "Sent",
				raw: mail({
					id: "visit-reply",
					subject: "Re: Site visit",
					from: fromOf("alice"),
					to: "sam@example.net",
					headers: ["In-Reply-To: <visit@example.net>", "References: <visit@example.net>"],
					body: "Tuesday.\r\n\r\nOn 1 April 2026, Sam wrote:\r\n> When suits you?",
				}),
				date: on("04-03"),
				flags: ["\\Seen"],
			},
			{
				raw: mail({
					id: "visit-answer",
					subject: "Re: Site visit",
					headers: [
						"In-Reply-To: <visit-reply@example.net>",
						"References: <visit@example.net> <visit-reply@example.net>",
					],
					body: "See you then.",
				}),
				date: on("04-04"),
			},
		]);
		mcp = await connect(accountEnv("alice"));
	});
	after(() => mcp?.close());

	it("get_thread finds the messages in INBOX and Sent, oldest first, and no stranger's", async () => {
		for (const start of [uids[0], uids[3]]) {
			const thread = await call(mcp, "get_thread", { uid: start });
			assert.equal(thread.method, "headers");
			assert.deepEqual([...thread.folders_searched].sort(), ["INBOX", "Sent"]);
			assert.equal(thread.folders_failed, undefined);
			assert.equal(thread.links_not_followed, undefined);
			assert.deepEqual(
				thread.messages.map((m) => [m.folder, m.message_id]),
				[
					["INBOX", "<visit@example.net>"],
					["Sent", "<visit-reply@example.net>"],
					["INBOX", "<visit-answer@example.net>"],
				],
			);
		}
	});

	it("include_text gives each message's text, trimmed", async () => {
		const thread = await call(mcp, "get_thread", { uid: uids[3], include_text: true });
		assert.deepEqual(
			thread.messages.map((m) => m.text.trim()),
			["When suits you?", "Tuesday.", "See you then."],
		);
		assert.deepEqual(
			(await contents("alice", "INBOX")).map((m) => m.flags),
			[[], [], []],
			"nothing was marked read",
		);
	});
});

describe("new_only on Dovecot", () => {
	let base: string;
	let mcp: Client;
	const letter = (n: number, folder?: string): SeedMessage => ({
		folder,
		raw: mail({ id: `letter${n}`, subject: `Letter ${n}` }),
	});
	const news = (args: ToolArgs = {}): Promise<Reply<"list_emails">> =>
		call(mcp, "list_emails", { new_only: true, ...args });

	before(async () => {
		await reset("alice");
		base = mkdtempSync(join(tmpdir(), "imap-mcp-b63-"));
		mcp = await connect(accountEnv("alice", { IMAP_STATE_DIR: join(base, "state") }));
	});
	after(async () => {
		await mcp?.close();
		rmSync(base, { recursive: true, force: true });
	});

	it("lists only what arrived since the last mark, across calls", async () => {
		const [, second] = await seed("alice", [letter(1), letter(2)]);
		const first = await news({ mark_checked: true });
		assert.equal(first.first_check, true);
		assert.equal(first.marked_checked_uid, second);
		assert.deepEqual(subjects(await news()), []);

		const [third, fourth] = await seed("alice", [letter(3), letter(4)]);
		const page = await news({ limit: 1, mark_checked: true });
		assert.equal(page.stored_uid, second);
		assert.deepEqual(subjects(page), ["Letter 3"]);
		assert.equal(page.more_new, true);
		assert.equal(page.marked_checked_uid, third);
		const rest = await news({ mark_checked: true });
		assert.deepEqual(subjects(rest), ["Letter 4"]);
		assert.equal(rest.marked_checked_uid, fourth);
		assert.deepEqual(subjects(await news()), []);
		assert.ok(
			(await contents("alice", "INBOX")).every((m) => !m.flags.length),
			"the mark is not kept on the server",
		);
	});

	it("a folder made again under the same name (another UIDVALIDITY) is not taken for the old one", async () => {
		const remake = (first: boolean): Promise<string> =>
			asUser("alice", "full", async (client) => {
				if (!first) await client.mailboxDelete("Letters");
				await client.mailboxCreate("Letters");
				return String((await client.mailboxOpen("Letters")).uidValidity);
			});
		const before = await remake(true);
		await seed("alice", [letter(5, "Letters")]);
		assert.equal((await news({ folder: "Letters", mark_checked: true })).first_check, true);
		assert.notEqual(await remake(false), before, "Dovecot gave the new folder another UIDVALIDITY");
		await seed("alice", [letter(6, "Letters")]);
		const listed = await news({ folder: "Letters" });
		assert.equal(listed.uidvalidity_changed, true);
		assert.deepEqual(subjects(listed), ["Letter 6"]);
	});
});
