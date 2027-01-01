// B77: get_email by message_id. An email is found wherever it was moved, and one that reuses its ID never takes its place.
import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { CommandHandler, MockFolder, MockMessage, MockPlugin } from "./support/hoodiecrow.ts";
import { writtenId } from "../src/lib/message.ts";
import { withoutComments } from "../src/lib/messageIds.ts";
import { call, connectMcp, envFor } from "./support/mcp.ts";
import { answer, hoodiecrow, recordCommands, refuse } from "./support/mocks.ts";

/** A message with this ID that arrived on this day of June 2026. */
const mail = (id: string, day: number, subject = "plan"): MockMessage => ({
	raw: `From: Ann <ann@example.com>\r\nSubject: ${subject}\r\nMessage-ID: ${id}\r\nDate: Mon, 01 Jun 2026 08:00:00 +0000\r\n\r\ntext of day ${day}`,
	internaldate: `${String(day).padStart(2, "0")}-Jun-2026 09:00:00 +0000`,
});

/** Connects a client to a mock with these folders beside INBOX, each with its messages. */
async function connected(
	t: TestContext,
	folders: Record<string, MockMessage[]>,
	plugins: MockPlugin[] = [],
	env: Record<string, string> = {},
): Promise<Client> {
	const { INBOX = [], ...others } = folders;
	const beside: Record<string, MockFolder> = Object.fromEntries(
		Object.entries(others).map(([name, messages]) => [name, { messages }]),
	);
	const server = hoodiecrow({
		storage: { INBOX: { messages: INBOX }, "": { separator: "/", folders: beside } },
		plugins,
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const mcp = await connectMcp({ ...envFor(server.address().port), ...env });
	t.after(async () => {
		await mcp.close();
		await new Promise<void>((resolve) => server.close(resolve));
	});
	return mcp;
}

const ID = "<a.1@example.com>";

describe("get_email by message_id (B77)", () => {
	it("finds the email in any folder, with its folder and UID, and marks nothing read", async (t) => {
		const sent: string[] = [];
		const folders = { INBOX: [mail("<x@example.com>", 1)], Projects: [mail("<y@example.com>", 2), mail(ID, 3)] };
		const mcp = await connected(t, folders, [recordCommands(["SELECT", "UID STORE", "UID SEARCH"], sent)]);
		for (const message_id of [ID, "a.1@example.com", ` ${ID} `]) {
			const email = await call(mcp, "get_email", { message_id });
			assert.deepEqual([email.error, email.folder, email.uid], [undefined, "Projects", 2]);
			assert.match(email.text, /text of day 3/);
			assert.ok(!("also_in" in email) && !("duplicate_message_id" in email) && !("folders_failed" in email));
		}
		assert.ok(sent.length > 0 && sent.every((command) => command.includes("UID SEARCH")), sent.join("\n"));
	});

	it("of several, the one that arrived first is read, and the others are named", async (t) => {
		const mcp = await connected(t, { INBOX: [mail(ID, 5)], Archive: [mail(ID, 9), mail(ID, 2)] });
		const email = await call(mcp, "get_email", { message_id: ID });
		assert.deepEqual([email.folder, email.uid, email.duplicate_message_id], ["Archive", 2, undefined]);
		assert.deepEqual(email.also_in, [
			{ folder: "INBOX", uid: 1 },
			{ folder: "Archive", uid: 1 },
		]);
	});

	it("an email that reuses the ID later doesn't take its place, and the result says that there is one", async (t) => {
		const mcp = await connected(t, { INBOX: [mail(ID, 9, "new bank account")], Archive: [mail(ID, 2)] });
		const email = await call(mcp, "get_email", { message_id: ID });
		assert.deepEqual([email.folder, email.subject, email.duplicate_message_id], ["Archive", "plan", true]);
		assert.deepEqual(email.also_in, [{ folder: "INBOX", uid: 1 }]);
	});

	it("those that arrived together: INBOX's is read", async (t) => {
		const mcp = await connected(t, { "All Mail": [mail(ID, 2)], INBOX: [mail(ID, 2)] });
		assert.equal((await call(mcp, "get_email", { message_id: ID })).folder, "INBOX");
	});

	it("emails with a similar ID, or a part of it, neither hide the right one nor count as copies", async (t) => {
		/** Sixty emails whose ID contains the one asked for, or has another letter case. */
		const similar = (): MockMessage[] =>
			Array.from({ length: 60 }, (_, i) => mail(i % 2 ? "<A.1@example.com>" : "<xa.1@example.com>", 1));
		const mcp = await connected(t, { INBOX: [...similar(), mail(ID, 2), ...similar()] });
		const email = await call(mcp, "get_email", { message_id: ID });
		assert.deepEqual([email.uid, email.also_in, email.also_in_not_listed], [61, undefined, undefined]);
	});

	it("more emails with a similar ID than are checked: the result and the error say so", async (t) => {
		/** One more than is checked in a folder. */
		const similar = (): MockMessage[] => Array.from({ length: 1001 }, () => mail("<xa.1@example.com>", 1));
		const mcp = await connected(t, { INBOX: [mail(ID, 2), ...similar()], Work: similar() });
		const email = await call(mcp, "get_email", { message_id: ID });
		assert.deepEqual([email.uid, email.matches_not_checked, email.also_in], [1, 3, undefined]);
		const { error } = await call(mcp, "get_email", { message_id: "<.1@example.com>" });
		assert.match(error, /\(INBOX, Work\)\. 3 emails with a similar ID weren't checked\./);
	});

	it("finds an email by the ID that get_email and get_thread give for it, whatever else its header has", async (t) => {
		const headers = [
			"<c@example.com> (a comment)",
			"no-brackets@example.com",
			"<two@example.com> <three@example.com>",
			"no-brackets-either@example.com (a comment)",
			`<${"a".repeat(950)}@example.com> <after-a-long-one@example.com>`,
			"a(b)@example.com",
			"c(d)@example.com (a comment)",
			"=?UTF-8?Q?e(f)?=@example.com",
			"(a comment) g(h)@example.com",
			"some words i(j)@example.com",
			"(a comment) no-at-sign",
			"k@example.com, and more",
		];
		const mcp = await connected(t, { INBOX: headers.map((id) => mail(id, 1)) });
		for (const uid of headers.map((_, i) => i + 1)) {
			const { message_id = "" } = await call(mcp, "get_email", { uid });
			assert.match(message_id, /^<[^<> ]+>$/);
			assert.equal((await call(mcp, "get_email", { message_id })).uid, uid, message_id);
			const listed = (await call(mcp, "get_thread", { uid })).messages[0]?.message_id;
			if (listed !== undefined) assert.equal(listed, message_id);
		}
	});

	it("very many with the ID: the list ends, and says how many more there are", async (t) => {
		const mcp = await connected(t, { INBOX: Array.from({ length: 60 }, () => mail(ID, 2)) });
		const email = await call(mcp, "get_email", { message_id: ID });
		assert.deepEqual([email.uid, email.also_in?.length, email.also_in_not_listed], [1, 20, 39]);
	});

	it("only the whole ID counts, in its own letter case", async (t) => {
		const mcp = await connected(t, { INBOX: [mail("<A.1@example.com>", 1), mail("<b><a.1@example.com>", 2)] });
		const { error } = await call(mcp, "get_email", { message_id: ID });
		assert.match(error, /^Error: No message with Message-ID <a\.1@example\.com> in the 1 folders searched \(INBOX\)\./);
	});

	it("Trash and Junk aren't searched, and the error says so", async (t) => {
		const mcp = await connected(t, { Trash: [mail(ID, 1)], Junk: [mail(ID, 1)], Work: [] });
		const { error } = await call(mcp, "get_email", { message_id: ID });
		assert.match(error, /2 folders searched \(INBOX, Work\)\. Trash, Junk and shared folders aren't searched/);
	});

	it("a folder that can't be searched is named, with the email and in the error", async (t) => {
		const mcp = await connected(t, { INBOX: [mail(ID, 3)], Closed: [] }, [
			refuse("EXAMINE", (data) => data.includes("Closed")),
		]);
		const email = await call(mcp, "get_email", { message_id: ID });
		assert.deepEqual([email.folder, email.folders_failed?.map((f) => f.folder)], ["INBOX", ["Closed"]]);
		const { error } = await call(mcp, "get_email", { message_id: "<none@example.com>" });
		assert.match(
			error,
			/1 folders searched \(INBOX\)\. Not searched, or not as a whole: Closed \(of Closed: Could not open .* refused.*\)\. /,
		);
	});

	it("a folder of which the server searched only a part is named, also when the email was found", async (t) => {
		let folder = "";
		const mcp = await connected(t, { INBOX: [mail(ID, 3)], Huge: [mail(ID, 1)] }, [
			answer("UID SEARCH", ["* SEARCH"], "OK [MESSAGELIMIT 1000 5] done", () => folder.includes("Huge")),
			(server) => {
				const examine = server.getCommandHandler("EXAMINE") as CommandHandler;
				server.setCommandHandler("EXAMINE", (connection, parsed, data, callback) => {
					folder = String(data);
					return examine(connection, parsed, data, callback);
				});
			},
		]);
		const email = await call(mcp, "get_email", { message_id: ID });
		assert.deepEqual([email.folder, email.also_in], ["INBOX", undefined]);
		assert.deepEqual(email.folders_failed, [
			{
				folder: "Huge",
				error: "the mail server searched only a part of this folder, its newest emails (MESSAGELIMIT)",
			},
		]);
		const { error } = await call(mcp, "get_email", { message_id: "<none@example.com>" });
		assert.match(
			error,
			/2 folders searched \(INBOX, Huge\)\. Not searched, or not as a whole: Huge \(of Huge: .*MESSAGELIMIT/,
		);
	});

	it("an ID that looks like an encoded word is given as it is written, and is found by that", async (t) => {
		const odd = "<=?UTF-8?Q?project?=@example.com>";
		const mcp = await connected(t, { INBOX: [mail(`${odd}\r\nIn-Reply-To: ${odd}`, 3)] });
		const email = await call(mcp, "get_email", { uid: 1 });
		assert.deepEqual([email.message_id, email.in_reply_to], [odd, odd]);
		assert.equal((await call(mcp, "get_email", { message_id: email.message_id })).uid, 1);
	});

	it("IDs are read as they are written: without comments and other words, and with angle brackets", () => {
		const word = "=?UTF-8?Q?a(b)?=@x.com";
		for (const [text, replyTo, references] of [
			[word, `<${word}>`, `<${word}>`],
			["a(b)@x.com", "<a(b)@x.com>", "<a(b)@x.com>"],
			["a@x.com(a (nested) comment by b@x.com)", "<a@x.com>", "<a@x.com>"],
			["=?UTF-8?Q?a=40x.com?=", "<=?UTF-8?Q?a=40x.com?=>", "<=?UTF-8?Q?a=40x.com?=>"],
			["=?UTF-8?B?YUB4LmNvbQ==?=", "<=?UTF-8?B?YUB4LmNvbQ==?=>", "<=?UTF-8?B?YUB4LmNvbQ==?=>"],
			["=?UTF-8?Q?Your_email?= of (last) Monday", "=?UTF-8?Q?Your_email?= of   Monday", undefined],
			["(a comment) hello world", "hello world", undefined],
			["(never closed", "(never closed", undefined],
			["<a@x.com> (never closed by b@x.com", "<a@x.com> (never closed by b@x.com", "<a@x.com>"],
			["(c) <a(b)@x.com>, b@x.com, c@x.com", "<a(b)@x.com>, b@x.com, c@x.com", "<a(b)@x.com> <b@x.com> <c@x.com>"],
			// An address beside an ID isn't one: older programs write such a phrase.
			["Your email (ann@x.com) to bob@x.com <a@x.com>", "Your email   to bob@x.com <a@x.com>", "<bob@x.com> <a@x.com>"],
			["plain@x.com", "parsed", "parsed"],
		] as const) {
			/** What writtenId gives for the header with this text. */
			const read = (key: string): string | undefined =>
				writtenId({ headerLines: [{ key, line: `${key}: ${text}` }] }, key, "parsed");
			assert.equal(read("in-reply-to"), replyTo, text);
			const given = read("references");
			assert.equal(given, references ?? replyTo, text);
			if (!references) assert.doesNotMatch(given ?? "", /<.*>/, "no ID is made up");
		}
	});

	it("a header of a million odd characters is read at once", () => {
		const start = performance.now();
		for (const part of ["<", "(", "a(b)", "a(", "a@", "=?", "(b)", "\\(", "a(b)@"]) {
			const text = `(c) ${part.repeat(1_000_000 / part.length)}`;
			withoutComments(text);
			writtenId({ headerLines: [{ key: "references", line: `references: ${text}` }] }, "references", undefined);
		}
		assert.ok(performance.now() - start < 10_000, `${performance.now() - start} ms`);
	});

	it("many folders that fail: the error says how many it doesn't name", async (t) => {
		const closed = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`Closed${i + 10}`, []]));
		const mcp = await connected(t, { INBOX: [], ...closed }, [refuse("EXAMINE", (data) => data.includes("Closed"))]);
		assert.match(
			(await call(mcp, "get_email", { message_id: ID })).error,
			/not as a whole: Closed10, .*, Closed29 and 5 more \(of Closed10: /,
		);
	});

	it("is refused with uid or folder, and when it isn't one ID, before any connection", async () => {
		const mcp = await connectMcp(envFor(1));
		try {
			for (const args of [{ uid: 1 }, { folder: "INBOX" }, { uid: 1, folder: "INBOX" }])
				assert.match(
					(await call(mcp, "get_email", { message_id: ID, ...args })).error,
					/^Error: Give message_id alone/,
				);
			for (const message_id of [
				"",
				"<a@b> <c@d>",
				'<a"b@c>',
				"<a\\b@c>",
				"<a\r\nb@c>",
				"<é@x>",
				"<a@b",
				`<${"a".repeat(900)}>`,
			])
				assert.match((await call(mcp, "get_email", { message_id })).error, /^Error: message_id must be one Message-ID/);
			assert.match((await call(mcp, "get_email", {})).error, /^Error: uid must be a single positive integer/);
		} finally {
			await mcp.close();
		}
	});
});
