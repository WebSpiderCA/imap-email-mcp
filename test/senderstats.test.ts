// B78: sender_stats counts who sent the most emails, from the envelopes alone.
import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { accountsOf, loadConfig } from "../src/lib/config.ts";
import type { AccountConfig } from "../src/types/index.ts";
import { countSenders } from "../src/lib/senderStats.ts";
import { withImap } from "../src/lib/imapClient.ts";
import type { MockFolder, MockMessage, MockPlugin } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor } from "./support/mcp.ts";
import { answer, hoodiecrow, recordCommands, refuse } from "./support/mocks.ts";

let nextId = 0;

/** A message from this From line that arrived on this day of June 2026, with its own Message-ID unless one is given. */
const mail = (from: string, day: number, id = `m${nextId++}@example.com`): MockMessage => ({
	raw: `${from ? `From: ${from}\r\n` : ""}Subject: s\r\nMessage-ID: <${id}>\r\nDate: Mon, 01 Jun 2026 08:00:00 +0000\r\n\r\nx`,
	internaldate: `${String(day).padStart(2, "0")}-Jun-2026 09:00:00 +0000`,
});

/** Starts a mock with these folders beside INBOX, each with its messages, and gives its port. */
async function started(
	t: TestContext,
	folders: Record<string, MockMessage[]>,
	plugins: MockPlugin[] = [],
): Promise<number> {
	const { INBOX = [], ...others } = folders;
	const beside: Record<string, MockFolder> = Object.fromEntries(
		Object.entries(others).map(([name, messages]) => [name, { messages }]),
	);
	const server = hoodiecrow({
		storage: { INBOX: { messages: INBOX }, "": { separator: "/", folders: beside } },
		plugins,
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => new Promise<void>((resolve) => server.close(resolve)));
	return server.address().port;
}

/** Connects a client to such a mock. */
async function connected(
	t: TestContext,
	folders: Record<string, MockMessage[]>,
	plugins: MockPlugin[] = [],
): Promise<Client> {
	const mcp = await connectMcp(envFor(await started(t, folders, plugins)));
	t.after(() => mcp.close());
	return mcp;
}

/** A result's senders, each as "sender messages". */
const countsOf = (result: { senders: { sender: string; messages: number }[] }): string[] =>
	result.senders.map((s) => `${s.sender} ${s.messages}`);

const INBOX = [
	mail("Shop <News@Shop.example>", 2),
	mail("Shop again <news@shop.example>", 9),
	mail("info@shop.example", 4),
	mail("ann@example.com", 8),
	mail("bob@example.com", 7),
	mail('"x@y.example" <"a@b"@odd.example>', 1),
];

describe("sender_stats (B78)", () => {
	it("counts by address, in one letter case, the most first and then the newest", async (t) => {
		const sent: string[] = [];
		const mcp = await connected(t, { INBOX }, [recordCommands(["SELECT", "UID FETCH", "UID STORE"], sent)]);
		const stats = await call(mcp, "sender_stats", {});
		assert.deepEqual(
			[stats.error, stats.folder, stats.group_by, stats.total_matches, stats.scan_limit_reached],
			[undefined, "INBOX", "address", 6, undefined],
		);
		assert.deepEqual(countsOf(stats).slice(0, 4), [
			"news@shop.example 2",
			"ann@example.com 1",
			"bob@example.com 1",
			"info@shop.example 1",
		]);
		assert.match(stats.senders[0]?.newest ?? "", /^2026-06-09T/);
		assert.ok(sent.length > 0 && sent.every((c) => c.includes("UID FETCH") && !c.includes("BODY")), sent.join("\n"));
	});

	it("counts by domain", async (t) => {
		const mcp = await connected(t, { INBOX });
		assert.deepEqual(countsOf(await call(mcp, "sender_stats", { group_by: "domain" })), [
			"shop.example 3",
			"example.com 2",
			"odd.example 1",
		]);
	});

	it("only the days asked for", async (t) => {
		const mcp = await connected(t, { INBOX });
		const stats = await call(mcp, "sender_stats", { since_date: "2026-06-07", before_date: "2026-06-09" });
		assert.deepEqual(countsOf(stats), ["ann@example.com 1", "bob@example.com 1"]);
	});

	it("all folders: an email in two of them counts once, Trash and Junk don't, and a failed one is named", async (t) => {
		const folders = {
			INBOX: [mail("ann@example.com", 1, "same@x")],
			All: [
				mail("ann@example.com", 1, "same@x"),
				mail("ann@example.com", 2, "other@x"),
				mail("bob@example.com", 2, "same@x"),
			],
			Trash: [mail("gone@example.com", 1)],
			Junk: [mail("spam@example.com", 1)],
			Closed: [mail("closed@example.com", 1)],
		};
		const mcp = await connected(t, folders, [refuse("EXAMINE", (data) => data.includes("Closed"))]);
		const stats = await call(mcp, "sender_stats", { all_folders: true });
		assert.deepEqual(countsOf(stats), ["ann@example.com 2", "bob@example.com 1"]);
		assert.deepEqual(
			[stats.folder, stats.folders_searched, stats.duplicates_skipped, stats.total_matches],
			[undefined, ["INBOX", "All"], 1, 4],
		);
		assert.deepEqual(
			stats.folders_failed?.map((f) => f.folder),
			["Closed"],
		);
	});

	it("an email without a sender, and more senders than are listed, are counted apart", async (t) => {
		const many = Array.from({ length: 53 }, (_, i) => mail(`a${i}@example.com`, 3));
		const mcp = await connected(t, { INBOX: [...many, mail("", 3), mail("undisclosed-recipients:;", 3)] });
		const stats = await call(mcp, "sender_stats", {});
		assert.deepEqual([stats.senders.length, stats.senders_not_listed, stats.no_sender], [50, 3, 2]);
	});

	it("counts at most so many, the newest, and says so", async (t) => {
		const port = await started(t, { INBOX, Work: [mail("w@example.com", 1)], Zoo: [mail("z@example.com", 1)] });
		const config = { ...(accountsOf(loadConfig(envFor(port)))[0] as AccountConfig) };
		const read = (limit: number, folder?: string): ReturnType<typeof countSenders> =>
			withImap(config, (client) =>
				countSenders(client, { ...config, senderScanLimit: limit }, { all: true }, { folder, group: "address" }),
			);
		const one = await read(2, "INBOX");
		assert.deepEqual([one.scanned, one.scan_limit_reached, one.total_matches], [2, true, undefined]);
		assert.deepEqual(countsOf(one).sort(), ['"a@b"@odd.example 1', "bob@example.com 1"]);
		const all = await read(7);
		assert.deepEqual([all.scanned, all.folders_searched, all.folders_not_scanned], [7, ["INBOX", "Work"], ["Zoo"]]);
		assert.equal(all.scan_limit_reached, true);
		assert.deepEqual([(await read(8)).total_matches, (await read(6, "INBOX")).total_matches], [8, 6]);
	});

	it("takes the first address in From, also in a group, and a name alone is no sender", async (t) => {
		const mcp = await connected(t, {
			INBOX: [mail("Team: ann@example.com, bob@example.com;", 1), mail("Bob", 2), mail("Nobody:;", 3)],
		});
		for (const [group_by, sender] of [
			["address", "ann@example.com 1"],
			["domain", "example.com 1"],
		] as const) {
			const stats = await call(mcp, "sender_stats", { group_by });
			assert.deepEqual([countsOf(stats), stats.no_sender, stats.total_matches], [[sender], 2, 3]);
		}
	});

	it("a folder that fails doesn't use up what may be counted in the others", async (t) => {
		const three = [mail("w@example.com", 1), mail("w@example.com", 1), mail("w@example.com", 1)];
		const folders = { INBOX: [mail("a@example.com", 1)], Work: three, Zoo: [mail("z@example.com", 1)] };
		const port = await started(t, folders, [refuse("UID FETCH", (data) => data.includes(" 1:3 "))]);
		const config = { ...(accountsOf(loadConfig(envFor(port)))[0] as AccountConfig), senderScanLimit: 4 };
		const stats = await withImap(config, (client) =>
			countSenders(client, config, { all: true }, { folder: undefined, group: "address" }),
		);
		assert.deepEqual([stats.folders_searched, stats.total_matches], [["INBOX", "Zoo"], 2]);
		assert.deepEqual([stats.scan_limit_reached, stats.folders_not_scanned], [undefined, undefined]);
	});

	it("emails that are gone before they are read aren't counted, and neither is a folder without an answer", async (t) => {
		const gone = { INBOX: [mail("ann@example.com", 1), mail("bob@example.com", 2)] };
		const some = await connected(t, gone, [answer("UID SEARCH", ["* SEARCH 1 2 7 8"])]);
		const counted = await call(some, "sender_stats");
		assert.deepEqual([counted.total_matches, countsOf(counted)], [2, ["bob@example.com 1", "ann@example.com 1"]]);
		const silent = await connected(t, gone, [answer("UID SEARCH", [])]);
		assert.match((await call(silent, "sender_stats")).error, /SEARCH answer could not be read in full/);
	});

	it("says that it counted a part, when the server searched only a part", async (t) => {
		const mcp = await connected(t, { INBOX: [mail("ann@example.com", 1), mail("bob@example.com", 2)] }, [
			answer("UID SEARCH", ["* SEARCH 2"], "OK [MESSAGELIMIT 1 2] done"),
		]);
		const { total_matches: total, scanned, scan_limit_reached: isCut } = await call(mcp, "sender_stats");
		assert.deepEqual([total, scanned, isCut], [undefined, 1, true]);
	});

	it("newest is when an email arrived, the latest of its copies, and never the date that its sender wrote", async (t) => {
		const early = { ...mail("old@example.com", 1), internaldate: "01-Jan-1970 00:00:00 +0000" };
		const before = { ...mail("older@example.com", 1), internaldate: "31-Dec-1969 23:59:59 +0000" };
		const mcp = await connected(t, {
			INBOX: [mail("ann@example.com", 1, "copy@example.com"), mail("bob@example.com", 2), early, before],
			Archive: [mail("ann@example.com", 3, "copy@example.com")],
		});
		const all = await call(mcp, "sender_stats", { all_folders: true });
		assert.equal(all.duplicates_skipped, 1);
		assert.deepEqual(
			all.senders.map(({ sender, messages, newest }) => [sender, messages, newest]),
			[
				["ann@example.com", 1, "2026-06-03T09:00:00.000Z"],
				["bob@example.com", 1, "2026-06-02T09:00:00.000Z"],
				["old@example.com", 1, "1970-01-01T00:00:00.000Z"],
				["older@example.com", 1, "1969-12-31T23:59:59.000Z"],
			],
		);
		const undated = await connected(t, { INBOX: [mail("ann@example.com", 1)] }, [
			answer("UID FETCH", [
				'* 1 FETCH (UID 1 ENVELOPE ("Mon, 01 Jun 2026 08:00:00 +0000" "s" ((NIL NIL "ann" "example.com")) NIL NIL NIL NIL NIL NIL "<m@example.com>"))',
			]),
		]);
		assert.deepEqual((await call(undated, "sender_stats")).senders, [{ sender: "ann@example.com", messages: 1 }]);
	});

	it("a domain in brackets is kept whole, also with an @ in it", async (t) => {
		const envelope = (n: number, host: string): string =>
			`* ${n} FETCH (UID ${n} INTERNALDATE "0${n}-Jun-2026 09:00:00 +0000" ENVELOPE (NIL "s" ((NIL NIL "user" "${host}")) NIL NIL NIL NIL NIL NIL "<m${n}@example.com>"))`;
		const mcp = await connected(t, { INBOX: [mail("a@b.example", 1), mail("a@b.example", 2)] }, [
			answer("UID FETCH", [envelope(1, "[tag:a@b]"), envelope(2, "[tag:c@b]")]),
		]);
		assert.deepEqual(countsOf(await call(mcp, "sender_stats", { group_by: "domain" })), ["[tag:c@b] 1", "[tag:a@b] 1"]);
	});

	it("a folder that fails halfway counts for nothing", async (t) => {
		const plugins = [refuse("UID FETCH", (data) => data.includes("ENVELOPE") && data.includes(" 1:3 "))];
		const three = [mail("w@example.com", 1), mail("w@example.com", 1), mail("w@example.com", 1)];
		const mcp = await connected(t, { INBOX: [mail("ann@example.com", 1)], Work: three }, plugins);
		const stats = await call(mcp, "sender_stats", { all_folders: true });
		assert.deepEqual([countsOf(stats), stats.total_matches], [["ann@example.com 1"], 1]);
		assert.equal(stats.folders_failed?.[0]?.folder, "Work");
	});

	it("refuses a bad argument before any connection", async () => {
		const mcp = await connectMcp(envFor(1));
		try {
			for (const [args, message] of [
				[{ group_by: "name" }, /^Error: group_by must be "address" or "domain"/],
				[{ since_date: "yesterday" }, /^Error: since_date/],
				[{ all_folders: "yes" }, /^Error: all_folders/],
			] as const)
				assert.match((await call(mcp, "sender_stats", args)).error, message);
		} finally {
			await mcp.close();
		}
	});
});
