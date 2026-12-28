// B93: MatchScan alone, the messages a listing checks itself: what is paid from which budget, when, and what the result
// says of it. What the listings do with it, over a mail server, is in read.test.ts and answered.test.ts.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { FetchMessageObject } from "imapflow";
import { MatchScan } from "../src/lib/matchScan.ts";

const HOME = "me@home.example";
const NONE: ReadonlySet<string> = new Set();
const OTHERS: ReadonlySet<string> = new Set([HOME]);
const REFUSED = new Error("refused");

/** The UIDs `from` to `to`. */
const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/**
 * A client that answers each FETCH from `row`, or refuses it.
 *
 * @param options `row`: what a UID's row has, or null when it is gone (default: a stranger's message without an
 *   attachment); `refused`: the UID set of the FETCH that fails.
 * @return The client for a scan's methods, and `fetches`, the UID sets asked for so far.
 */
function mailbox({
	row = () => ({}),
	refused,
}: { row?: (uid: number) => Partial<FetchMessageObject> | null; refused?: string } = {}): {
	client: Parameters<MatchScan["scanMatches"]>[0];
	fetches: string[];
} {
	const fetches: string[] = [];
	const fetchAll = (uidSet: string): Promise<FetchMessageObject[]> => {
		fetches.push(uidSet);
		if (uidSet === refused) return Promise.reject(REFUSED);
		const uids = uidSet.split(",").flatMap((part) => {
			const [from, to] = part.split(":").map(Number) as [number, number?];
			return range(from, to ?? from);
		});
		const rows = uids.flatMap((uid) => {
			const own = row(uid);
			const envelope = { from: [{ address: "ann@example.net" }] };
			return own ? [{ uid, envelope, bodyStructure: { type: "text/plain" }, ...own }] : [];
		});
		return Promise.resolve(rows as unknown as FetchMessageObject[]);
	};
	return { client: { fetchAll } as Parameters<MatchScan["scanMatches"]>[0], fetches };
}

describe("MatchScan (B93)", () => {
	it("a total is checked from a budget of its own, 1,000 messages a FETCH; a scan pays from the call's, 100 a FETCH", async () => {
		const scan = new MatchScan(undefined, OTHERS, 1500);
		const { client, fetches } = mailbox({
			row: (uid) => (uid === 7 ? { envelope: { from: [{ address: HOME }] } } : {}),
		});
		assert.deepEqual(
			await scan.checkEveryMatch(client, range(1, 1100)),
			range(1, 1100).filter((uid) => uid !== 7),
		);
		assert.deepEqual(fetches.splice(0), ["1:1000", "1001:1100"]);
		assert.deepEqual([scan.covers(1500), scan.covers(1501)], [true, false], "the scan's budget is whole");
		assert.deepEqual(scan.matchCounts(1099), { total_matches: 1099 });
		// 400 checks are left for a total.
		assert.equal(await scan.checkEveryMatch(client, range(1, 401)), undefined);
		assert.deepEqual(fetches, [], "too many: none is fetched");
		assert.deepEqual(await scan.scanMatches(client, range(10, 410), 150), range(10, 159));
		assert.deepEqual(fetches, ["10:109", "110:209"]);
		assert.deepEqual([scan.covers(1300), scan.covers(1301)], [true, false]);
		assert.deepEqual(scan.matchCounts(9), { scanned: 1300 });
	});

	it("a total is never known again after a folder with too many matches, nor with has_attachment", async () => {
		const { client, fetches } = mailbox();
		const scan = new MatchScan(undefined, OTHERS, 3);
		assert.equal(await scan.checkEveryMatch(client, range(1, 4)), undefined);
		assert.equal(await scan.checkEveryMatch(client, [1]), undefined);
		assert.deepEqual(scan.matchCounts(1), { scanned: 0 });
		const both = new MatchScan(true, OTHERS, 3);
		assert.equal(await both.checkEveryMatch(client, []), undefined);
		assert.deepEqual(both.matchCounts(0), { scanned: 0 });
		assert.deepEqual(fetches, []);
	});

	it("a FETCH that fails is paid for; a scan counts the batches before it, a total's check nothing", async () => {
		const scan = new MatchScan(undefined, OTHERS, 1300);
		const total = mailbox({ refused: "1001:1200" });
		await assert.rejects(scan.checkEveryMatch(total.client, range(1, 1200)), REFUSED);
		assert.deepEqual(scan.matchCounts(5), { total_matches: 5 }, "of the folders that could be checked");
		assert.equal(await scan.checkEveryMatch(total.client, range(1, 101)), undefined, "100 are left for a total");
		assert.deepEqual(scan.matchCounts(5), { scanned: 0 });
		const { client } = mailbox({ refused: "101:200" });
		await assert.rejects(scan.scanMatches(client, range(1, 300), 300), REFUSED);
		assert.deepEqual(scan.matchCounts(5), { scanned: 100 });
		assert.deepEqual([scan.covers(1100), scan.covers(1101)], [true, false]);
	});

	it("dates are taken only while they leave limit checks, and else nothing is", () => {
		const scan = new MatchScan(true, NONE, 10);
		assert.equal(scan.takeDates(9, 2), false);
		assert.ok(scan.covers(10));
		assert.equal(scan.takeDates(8, 2), true);
		assert.deepEqual([scan.covers(2), scan.covers(3)], [true, false]);
	});

	it("a spent budget stops the next folder only when the total isn't known, and only then the result says so", async () => {
		const { client } = mailbox();
		const known = new MatchScan(undefined, OTHERS, 0);
		assert.equal(known.stopIfSpent(), false);
		assert.deepEqual(known.matchCounts(0), { total_matches: 0 });
		assert.equal(await known.checkEveryMatch(client, [1]), undefined);
		assert.deepEqual(known.matchCounts(1), { scanned: 0 }, "not stopped yet");
		assert.equal(known.stopIfSpent(), true);
		assert.deepEqual(known.matchCounts(1), { scanned: 0, scan_limit_reached: true });
		const scan = new MatchScan(false, NONE, 2);
		assert.equal(scan.stopIfSpent(), false);
		assert.deepEqual(await scan.scanMatches(client, [5, 4], 2), [5, 4]);
		assert.deepEqual(scan.matchCounts(9), { scanned: 2 }, "spent, but it stopped nothing");
		assert.deepEqual(await scan.scanMatches(client, [3], 1), []);
		assert.deepEqual(scan.matchCounts(9), { scanned: 2, scan_limit_reached: true });
	});

	it("automated mail is left out and counted, before anything else is asked of a message (B98)", async () => {
		const newsletter = { headers: Buffer.from("List-Id: <news.example>\r\n\r\n") };
		const file = { bodyStructure: { type: "application/pdf" } } as Partial<FetchMessageObject>;
		// 1: automated, from the other account and without a structure; 2: the other account's; 3: automated; 4: a file.
		const rows: Partial<FetchMessageObject>[] = [
			{ ...newsletter, envelope: { from: [{ address: HOME }] }, bodyStructure: undefined },
			{ envelope: { from: [{ address: HOME }] } },
			{ ...newsletter, ...file },
			file,
		];
		const { client } = mailbox({ row: (uid) => rows[uid - 1] ?? {} });
		const all = new MatchScan(undefined, OTHERS, 10, true);
		assert.deepEqual(await all.checkEveryMatch(client, range(1, 5)), [4, 5]);
		assert.deepEqual(all.matchCounts(2), { total_matches: 2, automated_hidden: 2 });
		const files = new MatchScan(true, OTHERS, 10, true);
		assert.deepEqual(await files.scanMatches(client, range(1, 5), 5), [4]);
		assert.deepEqual(files.matchCounts(9), { scanned: 5, automated_hidden: 2 });
	});

	it("a total's check that fails counts no automated mail", async () => {
		const scan = new MatchScan(undefined, NONE, 1100, true);
		const { client } = mailbox({
			row: () => ({ headers: Buffer.from("Precedence: bulk\r\n\r\n") }),
			refused: "1001:1100",
		});
		await assert.rejects(scan.checkEveryMatch(client, range(1, 1100)), REFUSED);
		assert.deepEqual(scan.matchCounts(0), { total_matches: 0, automated_hidden: 0 });
	});

	it("passedTo is the last UID checked, only when the budget stopped a scan that hides automated mail (B98)", async () => {
		const { client } = mailbox();
		const scan = new MatchScan(undefined, NONE, 3, true);
		assert.deepEqual(await scan.scanMatches(client, [4, 6, 8, 9], 3), [4, 6, 8]);
		assert.equal(scan.passedTo(), undefined, "limit was found");
		const stopped = new MatchScan(undefined, NONE, 3, true);
		assert.deepEqual(await stopped.scanMatches(client, [4, 6, 8, 9], 4), [4, 6, 8]);
		assert.equal(stopped.passedTo(), 8);
		const other = new MatchScan(undefined, OTHERS, 3);
		await other.scanMatches(client, [4, 6, 8, 9], 4);
		assert.equal(other.passedTo(), undefined);
	});

	it("a message that is gone isn't counted; one without a structure is, and as neither answer", async () => {
		const { client } = mailbox({ row: (uid) => (uid === 1 ? null : uid === 2 ? { bodyStructure: undefined } : {}) });
		for (const [want, found] of [
			[false, [3]],
			[true, []],
		] as const) {
			const scan = new MatchScan(want, NONE, 10);
			assert.deepEqual(await scan.scanMatches(client, [3, 2, 1], 5), found);
			assert.deepEqual(scan.matchCounts(3), { scanned: 2, structure_unavailable: 1 });
			assert.deepEqual([scan.covers(7), scan.covers(8)], [true, false], "the one that is gone is paid for");
		}
	});
});
