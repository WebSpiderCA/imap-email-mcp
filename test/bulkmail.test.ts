// B84: the mark on newsletters and automated mail, and the unsubscribe address, all from headers that the sender wrote.
import { simpleParser } from "mailparser";
import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { isAutomated } from "../src/lib/automated.ts";
import { bulkMail, type BulkMail } from "../src/lib/senderChecks.ts";
import type { MockMessage } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor } from "./support/mcp.ts";
import { hoodiecrow, recordCommands } from "./support/mocks.ts";

/** What get_email says of a message with these header lines. */
const bulkOf = async (...lines: string[]): Promise<BulkMail> =>
	bulkMail(await simpleParser([...lines, "From: a@example.com", "", "x"].join("\r\n")));

/** A message with this subject and these further header lines. */
const mail = (subject: string, ...lines: string[]): MockMessage => ({
	raw: [
		`From: ${subject}@example.com`,
		`Subject: ${subject}`,
		`Message-ID: <${subject}@example.com>`,
		...lines,
		"",
		"x",
	].join("\r\n"),
});

const INBOX = [
	mail("plain"),
	mail("unsubscribe", "List-Unsubscribe: <mailto:u@example.com>"),
	mail("list", "List-Id: News <news.example.com>"),
	// The next email of the same list, with the same subject: only the List-Id could link it.
	{ raw: String(mail("other", "List-Id: News <news.example.com>").raw).replace("Subject: other", "Subject: Re: list") },
	mail("robot", "Auto-Submitted: auto-generated"),
	mail("person", "Auto-Submitted: no"),
	mail("answer", "In-Reply-To: <list@example.com>", "References: <list@example.com>", "Precedence: bulk"),
];
const KINDS = [undefined, "newsletter", "newsletter", "newsletter", "automated", undefined, "automated"];

/** Connects a client to a mock with INBOX, and records the commands. */
async function connected(t: TestContext): Promise<{ mcp: Client; commands: string[] }> {
	const commands: string[] = [];
	const server = hoodiecrow({
		storage: { INBOX: { messages: INBOX } },
		plugins: [recordCommands(["UID FETCH", "FETCH"], commands)],
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const mcp = await connectMcp(envFor(server.address().port));
	t.after(async () => {
		await mcp.close();
		await new Promise<void>((resolve) => server.close(resolve));
	});
	return { mcp, commands };
}

/** What a listing gives, as far as these tests read it. */
type Listed = { messages: { uid: number; subject: string; bulk?: string }[] };

describe("bulk mail (B84)", () => {
	it("is told by its headers, and a newsletter's come first", async () => {
		const cases: [string[], string | undefined][] = [
			[[], undefined],
			[["List-Unsubscribe: <https://example.com/u>"], "newsletter"],
			[["List-Id: <news.example.com>", "Auto-Submitted: auto-generated"], "newsletter"],
			[["Precedence: List"], "newsletter"],
			[["Precedence: Bulk"], "automated"],
			[["Precedence: junk"], "automated"],
			[["Precedence: first-class"], undefined],
			[["Auto-Submitted: auto-replied; owner-email=x"], "automated"],
			[["Auto-Submitted: auto-notified"], "automated"],
			[["Auto-Submitted: No"], undefined],
			[["Auto-Submitted: no (a person); x=y"], undefined],
			[["Auto-Submitted: (a person) (x) no"], undefined],
			[["Auto-Submitted: (no) auto-replied"], "automated"],
			[["Auto-Submitted: none"], "automated"],
			[["X-List-Id: <news.example.com>", "Subject: List-Id: x"], undefined],
		];
		for (const [lines, kind] of cases) {
			assert.equal((await bulkOf(...lines)).bulk, kind, lines.join());
			// Whatever is marked is hidden by hide_automated too.
			if (kind) assert.equal(isAutomated({ headers: Buffer.from(lines.join("\r\n")) }), true, lines.join());
		}
	});

	it("gives the first https and the first mailto address, and nothing that isn't one", async () => {
		const both =
			"List-Unsubscribe: <mailto:u@example.com?subject=stop>, <https://example.com/1>,\r\n <https://example.com/2>";
		const post = "List-Unsubscribe-Post: List-Unsubscribe=One-Click";
		const given = { https: "https://example.com/1", mailto: "mailto:u@example.com?subject=stop" };
		assert.deepEqual((await bulkOf(both)).unsubscribe, given);
		assert.deepEqual((await bulkOf(both, post)).unsubscribe, { ...given, one_click: true });
		assert.deepEqual((await bulkOf("List-Unsubscribe: <mailto:u@example.com>", post)).unsubscribe, {
			mailto: "mailto:u@example.com",
		});
		for (const address of [
			"http://example.com/u",
			"javascript:alert(1)",
			"file:///etc/passwd",
			"https://example.com/\u202e",
			`https://example.com/${"x".repeat(2000)}`,
		])
			assert.equal((await bulkOf(`List-Unsubscribe: <${address}>`)).unsubscribe, undefined, address.slice(0, 40));
		assert.equal((await bulkOf("List-Unsubscribe: https://example.com/bare")).unsubscribe, undefined);
		assert.equal(
			(await bulkOf("List-Unsubscribe: <https://example.com/\r\n folded>")).unsubscribe?.https,
			"https://example.com/folded",
		);
	});

	it("is marked in the lists with no further command, and in a compact list by a letter", async (t) => {
		const { mcp, commands } = await connected(t);
		const list: Listed = await call(mcp, "list_emails", { previews: false });
		const kinds = new Map(list.messages.map((m) => [m.subject, m.bulk]));
		assert.deepEqual([...kinds.values()].reverse(), KINDS);
		assert.equal(Object.hasOwn(list.messages.at(-1) ?? {}, "bulk"), false, "absent for ordinary mail");
		assert.equal(commands.filter((c) => /FETCH/i.test(c)).length, 1);
		const search: Listed = await call(mcp, "search_emails", { subject: "robot", all_folders: true });
		assert.equal(search.messages[0]?.bulk, "automated");
		const { lines, columns } = await call(mcp, "list_emails", { format: "compact", previews: false });
		const letters = lines.map((line: string) => line.split("\t")[columns.indexOf("flags")]?.match(/[NM]/)?.[0]);
		assert.deepEqual(letters.reverse(), [undefined, "N", "N", "N", "M", undefined, "M"]);
	});

	it("is marked in a conversation, where a List-Id is no link to the list's other emails", async (t) => {
		const { mcp } = await connected(t);
		for (const uid of [3, 7]) {
			const thread: Listed & { links_not_followed?: true } = await call(mcp, "get_thread", { uid });
			assert.deepEqual(
				thread.messages.map((m) => [m.uid, m.bulk]),
				[
					[3, "newsletter"],
					[7, "automated"],
				],
			);
			assert.equal(thread.links_not_followed, undefined);
		}
	});

	it("is said by get_email with the unsubscribe address, and nothing is marked as read", async (t) => {
		const { mcp } = await connected(t);
		const newsletter = await call(mcp, "get_email", { uid: 2 });
		assert.deepEqual([newsletter.bulk, newsletter.unsubscribe], ["newsletter", { mailto: "mailto:u@example.com" }]);
		const plain = await call(mcp, "get_email", { uid: 1 });
		assert.deepEqual(["bulk" in plain, "unsubscribe" in plain], [false, false]);
		assert.equal((await call(mcp, "list_emails", { unseen_only: true })).total_matches, INBOX.length);
	});
});
