// B94: HeaderThread alone, the lookup of a conversation by its headers: where each bound lies and what is told of it, and
// which messages count for which. What get_thread makes of it, over a mail server, is in thread.test.ts.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { FetchMessageObject, SearchObject } from "imapflow";
import { HeaderThread, type SearchClient } from "../src/lib/headerThread.ts";

/** A message of the mailbox: its Message-ID's name, the names of the IDs it refers to, and its subject. */
type Message = { id?: string; refs?: string[]; subject?: string };

/** What a lookup sent, in order: each open, SUBJECT search, ID search (the names of its IDs) and FETCH. */
type Sent = { open?: string; subject?: string; ids?: string[]; fetch?: string };

const REFUSED = new Error("refused");
const LOST = new Error("lost");

/** `count` messages, each made from its number. */
const many = (count: number, message: (i: number) => Message): Message[] =>
	Array.from({ length: count }, (_, i) => message(i));

/** `name` as a message ID: one no search can take is given whole. */
const idOf = (name: string): string => (name.startsWith("<") ? name : `<${name}@example.com>`);

/** Message `uid` as a FETCH gives it. */
const rowOf = ({ id, refs = [], subject = "" }: Message, uid: number): FetchMessageObject =>
	({
		uid,
		envelope: { subject, ...(id ? { messageId: idOf(id) } : {}) },
		headers: Buffer.from(
			`${id ? `Message-ID: ${idOf(id)}\r\n` : ""}${refs.length ? `References: ${refs.map(idOf).join("\r\n ")}\r\n` : ""}`,
		),
	}) as unknown as FetchMessageObject;

/**
 * Look up the conversation of the first folder's first message, on a client that holds the mailbox itself.
 *
 * @param mailbox Each folder's messages, in the order the folders are searched; a message's UID is its place, from 1.
 * @param options `refuse`: whether a command fails; `lose`: whether it loses the connection.
 * @return `run`, the lookup's promise; `sent`, what it has sent so far.
 */
function lookup(
	mailbox: Record<string, Message[]>,
	{
		refuse = () => false,
		lose = () => false,
	}: { refuse?: (command: Sent, folder: string) => boolean; lose?: (command: Sent, folder: string) => boolean } = {},
): { run: ReturnType<HeaderThread["run"]>; sent: Sent[] } {
	const sent: Sent[] = [];
	let open = "";
	const state = { usable: true };
	const send = async (command: Sent): Promise<void> => {
		sent.push(command);
		if (lose(command, open)) state.usable = false;
		if (!state.usable) throw LOST;
		if (refuse(command, open)) throw REFUSED;
	};
	const messages = (): Message[] => mailbox[open] ?? [];
	const client = {
		get usable() {
			return state.usable;
		},
		mailboxOpen: async (folder: string) => {
			open = folder;
			await send({ open: folder });
		},
		search: async ({ subject, or }: SearchObject): Promise<number[]> => {
			const named = [...new Set((or ?? []).flatMap((c) => Object.values(c.header ?? {}).map(String)))];
			await send(subject === undefined ? { ids: named } : { subject });
			return messages().flatMap((m, i) => {
				const own = [...(m.id ? [m.id] : []), ...(m.refs ?? [])].map(idOf);
				const found = subject === undefined ? own.some((id) => named.includes(id)) : m.subject?.includes(subject);
				return found ? [i + 1] : [];
			});
		},
		fetchAll: async (set: string): Promise<FetchMessageObject[]> => {
			await send({ fetch: set });
			return set.split(",").flatMap((part) => {
				const [from, to = from] = part.split(":").map(Number) as [number, number?];
				return messages()
					.slice(from - 1, to)
					.map((m, i) => rowOf(m, from + i));
			});
		},
	} as unknown as SearchClient;
	const folders = Object.keys(mailbox) as [string, ...string[]];
	const start = rowOf((mailbox[folders[0]] as [Message])[0], 1);
	return { run: new HeaderThread(client, folders, start).run(), sent };
}

/** How many messages the FETCHes of `sent` asked for. */
const fetched = (sent: readonly Sent[]): number =>
	sent
		.flatMap((c) => c.fetch?.split(",") ?? [])
		.map((part) => part.split(":").map(Number) as [number, number?])
		.reduce((sum, [from, to = from]) => sum + to - from + 1, 0);

const START: Message = { id: "start", subject: "trip" };
/** A reply without an ID of its own, so that no bound but the one on messages is met. */
const reply = (): Message => ({ refs: ["start"], subject: "other" });

describe("HeaderThread (B94)", () => {
	it("the ID searches read 1,000 messages of all folders together, the start message counted; one more is told", async () => {
		for (const [inSent, incomplete] of [
			[399, false],
			[400, true],
		] as const) {
			const { run, sent } = lookup({ INBOX: [START, ...many(600, reply)], Sent: many(inSent, reply) });
			const res = await run;
			assert.equal(res.incomplete, incomplete, `${inSent} in Sent`);
			assert.equal(fetched(sent), 999);
			assert.deepEqual([res.found.get("INBOX")?.size, res.found.get("Sent")?.size], [601, 399]);
			assert.equal(res.found.get("Sent")?.has(400), false, "the newest is the one left out");
		}
	});

	it("the same-subject candidates don't count as read by the ID searches", async () => {
		const stranger = (i: number): Message => ({ id: `x-${i}`, subject: "trip" });
		const res = await lookup({ INBOX: [START, ...many(900, stranger)], Sent: many(999, reply) }).run;
		assert.deepEqual([res.found.get("INBOX")?.size, res.found.get("Sent")?.size], [1, 999]);
		assert.equal(res.incomplete, false);
	});

	it("1,000 messages are kept, the start message counted; one more is told", async () => {
		// Same-subject candidates, so that no ID search reads any.
		const candidate = (): Message => ({ refs: ["start"], subject: "Re: trip" });
		for (const [count, incomplete] of [
			[500, false],
			[501, true],
		] as const) {
			const res = await lookup({ INBOX: [START, ...many(499, candidate)], Sent: many(count, candidate) }).run;
			assert.deepEqual([res.found.get("INBOX")?.size, res.found.get("Sent")?.size], [500, 500]);
			assert.equal(res.incomplete, incomplete, `${count} in Sent`);
		}
	});

	it("500 IDs are searched for, whichever message brought them; one more is told", async () => {
		for (const [count, incomplete] of [
			[499, false],
			[500, true],
		] as const) {
			const { run, sent } = lookup({ INBOX: [START, ...many(count, (i) => ({ id: `r-${i}`, refs: ["start"] }))] });
			assert.equal((await run).incomplete, incomplete, `${count} replies`);
			assert.equal(new Set(sent.flatMap((c) => c.ids ?? [])).size, 500);
		}
	});

	it("the newest 1,000 messages a SUBJECT search finds are read; more are told", async () => {
		// The start message is one of those found: it isn't read again.
		for (const [count, first, incomplete] of [
			[999, 2, false],
			[1000, 2, true],
			[1001, 3, true],
		] as const) {
			const { run, sent } = lookup({ INBOX: [START, ...many(count, () => ({ subject: "trip" }))] });
			assert.equal((await run).incomplete, incomplete, `${count} candidates`);
			const [read] = sent.filter((c) => c.fetch);
			assert.equal(read?.fetch, `${first}:${first + 99}`);
			assert.equal(fetched(sent), count + 2 - first);
		}
	});

	it("a candidate that is never kept doesn't make the lookup incomplete, whatever its IDs", async () => {
		const odd = ['<q"x@example.com>', ...many(60, (i) => ({ id: `y-${i}` })).map((m) => String(m.id))];
		const stranger: Message = { id: "x", refs: odd, subject: "trip" };
		assert.equal((await lookup({ INBOX: [START, stranger] }).run).incomplete, false);
		const linked: Message = { ...stranger, refs: ["start", ...odd] };
		assert.equal((await lookup({ INBOX: [START, linked] }).run).incomplete, true);
	});

	it("an ID no search can take never reaches one, from the start message or from another", async () => {
		const bad = [
			'<q"uote@example.com>',
			"<back\\slash@example.com>",
			"<caf\u00e9@example.com>",
			`<${"l".repeat(899)}>`,
		];
		const { run, sent } = lookup({
			INBOX: [
				{ ...START, refs: bad },
				{ id: "r", refs: ["start", ...bad], subject: "other" },
			],
		});
		assert.equal((await run).incomplete, true);
		assert.deepEqual(
			sent.flatMap((c) => c.ids ?? []),
			[idOf("start"), idOf("r")],
		);
	});

	it("a message whose subject only contains the start message's is no candidate: an ID search reads it again", async () => {
		const { run, sent } = lookup({ INBOX: [START, { id: "r", refs: ["start"], subject: "trip plan" }] });
		assert.equal((await run).found.get("INBOX")?.size, 2);
		assert.deepEqual(sent, [
			...[{ open: "INBOX" }, { subject: "trip" }, { fetch: "2" }],
			...[{ open: "INBOX" }, { ids: [idOf("start")] }, { fetch: "2" }],
			...[{ open: "INBOX" }, { ids: [idOf("r")] }],
		]);
	});

	it("a SUBJECT search sends the first 200 characters, and never half of one", async () => {
		const { run, sent } = lookup({ INBOX: [{ ...START, subject: `Re: ${"\u{1F600}".repeat(201)}` }] });
		await run;
		assert.deepEqual(sent[1], { subject: "\u{1F600}".repeat(200) });
	});

	it("a folder whose SUBJECT search ran counts as searched, though its ID search is refused", async () => {
		const res = await lookup(
			{ INBOX: [START], Sent: [] },
			{ refuse: (command, folder) => folder === "Sent" && command.ids !== undefined },
		).run;
		assert.deepEqual([...res.searched], ["INBOX", "Sent"]);
		assert.deepEqual(res.failed, [{ folder: "Sent", error: "refused" }]);
	});

	it("a connection lost at any command ends the lookup there, with that error", async () => {
		const mailbox = { INBOX: [START, { id: "c", subject: "trip" }, reply()], Sent: [] };
		const { run, sent: all } = lookup(mailbox);
		await run;
		assert.equal(all.length, 10);
		for (let last = 0; last < all.length; last++) {
			let count = 0;
			const { run: lost, sent } = lookup(mailbox, { lose: () => count++ === last });
			await assert.rejects(lost, LOST, `command ${last}`);
			assert.equal(sent.length, last + 1, `nothing is sent after command ${last}`);
		}
	});
});
