// Emails that are gone, and folders that are made anew, between two commands of one call (B118, B126, B139): what is listed and
// counted then. Each call is made once whole before, so that only what happened in between makes the difference.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { loadConfig } from "../src/lib/config.ts";
import { RebuiltError } from "../src/lib/errors.ts";
import { openFolder } from "../src/lib/folderCommands.ts";
import { withImap } from "../src/lib/imapClient.ts";
import { ownId } from "../src/lib/messageIds.ts";
import { markAnswered } from "../src/lib/send.ts";
import { countSenders } from "../src/lib/senderStats.ts";
import { checkSmtp } from "../src/lib/smtpClient.ts";
import type { AccountConfig } from "../src/types/index.ts";
import type { CommandHandler, MockFolder, MockImapServer, MockMessage, MockPlugin } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor, sendEnv } from "./support/mcp.ts";
import { answer, appendRaw, hoodiecrow, recordCommands } from "./support/mocks.ts";

/** An email from this address that arrived on this day of June 2026; `type` and `body` are its content. */
const mail = (from: string, day: number, id = `${from}-${day}`, type = "text/plain", body = "x"): MockMessage => ({
	raw: `From: ${from}@example.com\r\nSubject: plan\r\nMessage-ID: <${id}@example.com>\r\nDate: Mon, 01 Jun 2026 08:00:00 +0000\r\nContent-Type: ${type}\r\n\r\n${body}`,
	internaldate: `${String(day).padStart(2, "0")}-Jun-2026 09:00:00 +0000`,
});

/**
 * Makes a plugin that does something to the mailbox just before the server answers a command for the nth time.
 *
 * @param command The command.
 * @param nth Which time, from 1.
 * @param act What is done.
 * @return The plugin.
 */
const before =
	(command: string, nth: number, act: (server: MockImapServer) => void): MockPlugin =>
	(server) => {
		const original = server.getCommandHandler(command) as CommandHandler;
		let count = 0;
		server.setCommandHandler(command, (...args) => {
			if (++count === nth) act(server);
			return original(...args);
		});
	};

/** Takes an email out of a folder. */
const take =
	(folder: string, uid: number) =>
	(server: MockImapServer): void => {
		const box = server.getMailbox(folder);
		assert.ok(
			box.messages.some((m) => m.uid === uid),
			"there is one to take",
		);
		box.messages = box.messages.filter((m) => m.uid !== uid);
	};

/** Makes a folder anew: its emails are numbered the other way round. */
const rebuild = (folder: string) => (server: MockImapServer) => {
	const box = server.getMailbox(folder);
	const uids = box.messages.map((m) => m.uid);
	box.messages.reverse().forEach((m, i) => (m.uid = uids[i] as number));
	box.uidvalidity = Number(box.uidvalidity) + 1000;
};

/** Starts a mock with these folders, and gives its port. */
async function started(
	t: TestContext,
	{ INBOX = [], ...others }: Record<string, MockMessage[]>,
	plugins: (MockPlugin | string)[] = [],
): Promise<number> {
	const folders: Record<string, MockFolder> = Object.fromEntries(
		Object.entries(others).map(([name, messages]) => [name, { messages }]),
	);
	const server = hoodiecrow({
		// A copy of each, since the plugins change them.
		storage: structuredClone({ INBOX: { messages: INBOX }, "": { separator: "/", folders } }),
		plugins,
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => new Promise<void>((resolve) => server.close(resolve)));
	return server.address().port;
}

/** Connects a client to such a mock. */
async function connected(...given: Parameters<typeof started>): Promise<Client> {
	const mcp = await connectMcp(envFor(await started(...given)));
	given[0].after(() => mcp.close());
	return mcp;
}

/** Where each listed email is, as "folder uid". */
const placesOf = (messages: { folder?: string; uid: number }[]): string[] =>
	messages.map(({ folder = "INBOX", uid }) => `${folder} ${uid}`);

describe("an email that is gone, or a folder made anew, during a call", () => {
	it("get_thread doesn't list or count an email that is gone before its preview", async (t) => {
		const answer = mail("bob", 2);
		answer.raw = `In-Reply-To: <ann-1@example.com>\r\n${answer.raw}`;
		const INBOX = [mail("ann", 1), answer];
		const read = (mcp: Client): Promise<string[]> =>
			call(mcp, "get_thread", { uid: 1 }).then((r) => [String(r.total), ...placesOf(r.messages)]);
		assert.deepEqual(await read(await connected(t, { INBOX })), ["2", "INBOX 1", "INBOX 2"]);
		let examined = 0;
		await read(await connected(t, { INBOX }, [countOf("EXAMINE", () => examined++)]));
		const gone = await connected(t, { INBOX }, [before("EXAMINE", examined, take("INBOX", 2))]);
		assert.deepEqual(await read(gone), ["1", "INBOX 1"]);
	});

	it("an email without a text is looked for too", async (t) => {
		const INBOX = [mail("ann", 1), mail("bob", 2, "file", "application/pdf", "JVBERg==")];
		const whole = await call(await connected(t, { INBOX }), "list_emails");
		assert.deepEqual([whole.total_matches, placesOf(whole.messages)], [2, ["INBOX 2", "INBOX 1"]]);
		const mcp = await connected(t, { INBOX }, [before("UID FETCH", 2, take("INBOX", 2))]);
		const listed = await call(mcp, "list_emails");
		assert.deepEqual([listed.total_matches, placesOf(listed.messages)], [1, ["INBOX 1"]]);
	});

	for (const tool of ["search_emails", "get_thread"] as const) {
		it(`${tool}: a copy in another folder stands in for an email that is gone from its own`, async (t) => {
			const folders = { INBOX: [mail("ann", 1, "same")], Archive: [mail("ann", 2, "same")] };
			const read = async (mcp: Client): Promise<string[]> => {
				const args = tool === "get_thread" ? { uid: 1 } : { text: "plan", all_folders: true };
				const { messages, ...rest } = await call(mcp, tool, args);
				return [`${rest.total_matches ?? rest.total} ${rest.duplicates_skipped}`, ...placesOf(messages)];
			};
			// get_thread looks in INBOX and Sent alone here.
			const given = tool === "get_thread" ? { INBOX: folders.INBOX, Sent: folders.Archive } : folders;
			const other = tool === "get_thread" ? "Sent" : "Archive";
			let examined = 0;
			const whole = await connected(t, given, [countOf("EXAMINE", () => examined++)]);
			const [counts, ...listed] = await read(whole);
			assert.deepEqual([counts, listed], [tool === "get_thread" ? "1 undefined" : "2 1", ["INBOX 1"]]);
			const taken = await connected(t, given, [before("EXAMINE", examined, take("INBOX", 1))]);
			assert.deepEqual(await read(taken), ["1 undefined", `${other} 1`]);
			const both = await connected(t, given, [
				before("EXAMINE", examined, (server) => {
					take("INBOX", 1)(server);
					take(other, 1)(server);
				}),
			]);
			assert.deepEqual(await read(both), ["0 undefined"]);
		});
	}

	it("get_thread: a copy stands in for the email that was asked for, also when another email has its Message-ID", async (t) => {
		const other = mail("bob", 2, "same");
		other.raw = String(other.raw).replace("plan", "other");
		const later = { ...other, internaldate: "03-Jun-2026 09:00:00 +0000" };
		for (const INBOX of [
			[mail("ann", 1, "same"), later],
			[mail("ann", 1, "same"), { ...other, internaldate: "01-Jun-2026 10:00:00 +0000" }],
		]) {
			const folders = { INBOX, Sent: [other] };
			const read = async (mcp: Client): Promise<string[]> => {
				const { total, messages } = await call(mcp, "get_thread", { folder: "Sent", uid: 1 });
				assert.ok(messages.every((m) => m.duplicate_message_id));
				return [String(total), ...placesOf(messages)];
			};
			let examined = 0;
			const whole = await connected(t, folders, [countOf("EXAMINE", () => examined++)]);
			assert.deepEqual(await read(whole), ["2", "INBOX 1", "Sent 1"]);
			// Before the first of the folders is opened for the previews.
			const gone = await connected(t, folders, [before("EXAMINE", examined - 1, take("Sent", 1))]);
			assert.deepEqual(await read(gone), ["2", "INBOX 1", "INBOX 2"]);
		}
	});

	it("sender_stats: an email that is gone takes nothing from the limit", async (t) => {
		const folders = { INBOX: [mail("ann", 1), mail("bob", 2), mail("cid", 3)], Archive: [mail("dan", 4)] };
		const count = async (limit: number, folder?: string): Promise<unknown[]> => {
			const port = await started(t, folders, [before("UID FETCH", 1, take("INBOX", 3))]);
			const config = { ...(loadConfig(envFor(port)) as AccountConfig), senderScanLimit: limit };
			const r = await withImap(config, (client) =>
				countSenders(client, config, { all: true }, { folder, group: "address" }),
			);
			return [
				r.total_matches,
				r.scanned,
				r.folders_not_scanned,
				r.senders
					.map(({ sender }) => sender[0])
					.sort()
					.join(""),
			];
		};
		assert.deepEqual(await count(3), [3, undefined, undefined, "abd"]);
		assert.deepEqual(await count(2, "INBOX"), [2, undefined, undefined, "ab"]);
		assert.deepEqual(await count(2), [undefined, 2, ["Archive"], "ab"]);
		assert.deepEqual(await count(1, "INBOX"), [undefined, 1, undefined, "b"]);
	});

	for (const [tool, args] of [
		["get_thread", { uid: 1, previews: false }],
		["get_thread", { uid: 1 }],
		["list_emails", { include_text: true }],
	] as const) {
		it(`${tool} with ${JSON.stringify(args)} fails when a folder is made anew meanwhile`, async (t) => {
			const INBOX = [mail("ann", 1), mail("bob", 2)];
			let examined = 0;
			const whole = await call(await connected(t, { INBOX }, [countOf("EXAMINE", () => examined++)]), tool, args);
			assert.equal(whole.error, undefined);
			const mcp = await connected(t, { INBOX }, [before("EXAMINE", examined, rebuild("INBOX"))]);
			assert.match(
				(await call(mcp, tool, args)).error,
				/The folder "INBOX" was rebuilt on the mail server during this call: call again/,
			);
		});
	}

	it("check_account leaves no SMTP connection open when the server doesn't answer QUIT", async (t) => {
		let isOpen = false;
		const server = createServer((socket) => {
			isOpen = true;
			socket.on("error", () => {}).on("close", () => (isOpen = false));
			socket.write("220 hello ESMTP\r\n");
			socket.on("data", (data) => {
				if (/^EHLO/.test(String(data))) socket.write("250 AUTH PLAIN\r\n");
				if (/^AUTH/.test(String(data))) socket.write("235 welcome\r\n");
			});
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
		const { port } = server.address() as AddressInfo;
		const config = loadConfig({ ...envFor(1), ...sendEnv({ port }) }) as AccountConfig;
		assert.deepEqual(await checkSmtp(config, 60_000), { encryption: "none", isLoggedIn: true });
		for (let i = 0; i < 40 && isOpen; i++) await new Promise((resolve) => setTimeout(resolve, 25));
		assert.equal(isOpen, false);
	});
});

/** What a server says when it asks to wait, for no more than a moment. */
const WAIT = "BAD Request is throttled. Suggested Backoff Time: 1 milliseconds";

/** What a server says that did only a part of what was asked (RFC 9738). */
const PART = "OK [MESSAGELIMIT 1 2] done";

describe("a server that gives only a part, or something else (B118, B126, B139)", () => {
	it("a folder that has a UIDVALIDITY only at one opening isn't taken for the same", async () => {
		for (const [first, second, isSame] of [
			[1n, 1n, true],
			[undefined, undefined, true],
			[1n, undefined, false],
			[undefined, 1n, false],
			[1n, 2n, false],
		] as const) {
			const given = [first, second];
			const client = {
				mailboxOpen: () => Promise.resolve({ path: "INBOX", uidValidity: given.shift() }),
			} as unknown as Parameters<typeof openFolder>[0];
			await openFolder(client, "INBOX");
			if (isSame) await openFolder(client, "inbox");
			else await assert.rejects(openFolder(client, "inbox"), RebuiltError);
			const target = { folder: "INBOX", uid: 1, uidValidity: first };
			const reply = {
				mailboxOpen: () => Promise.resolve({ path: "INBOX", uidValidity: second }),
				search: () => Promise.resolve([1]),
				fetchAll: () => Promise.resolve([{ uid: 1, flags: new Set(["\\Answered"]) }]),
				messageFlagsAdd: () => Promise.resolve(true),
			} as unknown as Parameters<typeof markAnswered>[0];
			assert.match(await markAnswered(reply, target), isSame ? /^set$/ : /^failed: the UIDVALIDITY of "INBOX" changed/);
		}
	});

	it("update_draft gives no UID when Drafts is made anew after the new version was saved", async (t) => {
		const Drafts = [{ ...mail("me", 1), flags: ["\\Draft"] }];
		const mcp = await connected(t, { Drafts }, ["UIDPLUS", before("SELECT", 1, rebuild("Drafts"))]);
		const res = await call(mcp, "update_draft", { uid: 1, body: "new" });
		assert.deepEqual([res.updated, res.partial, res.new_uid], [true, true, null], res.error);
		assert.match(res.old_draft, /changed, so UID 1 may now be another message .*list_drafts has its UID/);
		const same = await connected(t, { Drafts }, ["UIDPLUS"]);
		assert.equal((await call(same, "update_draft", { uid: 1, body: "new" })).new_uid, 2);
	});

	it("a folder that is made anew while the conversation is looked up fails the call, and no reply is saved", async (t) => {
		const folders = { INBOX: [mail("ann", 1), mail("bob", 2)], Sent: [mail("ann", 1)], Drafts: [] };
		const thread = await connected(t, folders, [before("EXAMINE", 2, rebuild("INBOX"))]);
		assert.match(
			(await call(thread, "get_thread", { uid: 1 })).error,
			/was rebuilt on the mail server during this call/,
		);
		let count = 0;
		const args = { reply_to_uid: 1, body: "x", reply_to_latest: true };
		const whole = await connected(t, folders, [countOf("EXAMINE", () => count++)]);
		assert.equal((await call(whole, "create_draft", args)).created, true);
		assert.ok(count > 2);
		for (let nth = 2; nth <= count; nth++) {
			const appended: string[] = [];
			let rebuilt = "";
			const again = before("EXAMINE", nth, (server) => {
				rebuild("INBOX")(server);
				rebuilt = "yes";
			});
			const mcp = await connected(t, folders, [again, recordCommands(["APPEND"], appended)]);
			const res = await call(mcp, "create_draft", args);
			assert.equal(rebuilt, "yes");
			if (nth === count) {
				// Only Sent is opened after it: INBOX was made anew too late to matter.
				assert.deepEqual([res.created, res.reply_to_latest], [true, "checked"], res.error);
				continue;
			}
			assert.match(res.error, /was rebuilt on the mail server during this call/);
			assert.deepEqual(appended, []);
		}
	});

	it("a search or a reading of only a part is an error, and marks nothing as checked", async (t) => {
		const INBOX = [mail("ann", 1), mail("bob", 2)];
		const part = await connected(t, { INBOX }, [answer("UID SEARCH", ["* SEARCH 2"], PART)]);
		for (const tool of ["list_emails", "search_emails"] as const)
			assert.match((await call(part, tool, { text: "plan" })).error, /searched only a part of "INBOX"/, tool);
		const rows = ["* 2 FETCH (UID 2 FLAGS ())"];
		const given = await connected(t, { INBOX }, [answer("UID FETCH", rows, PART)]);
		for (const tool of ["list_emails", "sender_stats"] as const)
			assert.match((await call(given, tool)).error, /gave only a part of the emails/, tool);
		const dir = mkdtempSync(join(tmpdir(), "gone-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		let isPart = false;
		const port = await started(t, { INBOX }, [
			answer("UID SEARCH", ["* SEARCH 2"], "OK [MESSAGELIMIT 1] done", () => isPart),
		]);
		const mcp = await connectMcp(envFor(port, { IMAP_STATE_DIR: dir }));
		t.after(() => mcp.close());
		assert.equal((await call(mcp, "list_emails", { new_only: true, mark_checked: true })).marked_checked_uid, 2);
		await appendRaw(port, "INBOX", "Subject: third\r\n\r\nx", []);
		isPart = true;
		assert.match((await call(mcp, "list_emails", { new_only: true, mark_checked: true })).error, /only a part/);
		isPart = false;
		assert.deepEqual(placesOf((await call(mcp, "list_emails", { new_only: true })).messages), ["INBOX 3"]);
	});

	it("the rest is asked for from a server that gives a part at a time", async (t) => {
		const INBOX = [mail("ann", 1), mail("bob", 2), mail("cat", 3)];
		for (const [command, lines] of [
			["UID SEARCH", ["* SEARCH 3"]],
			["UID FETCH", ["* 3 FETCH (UID 3 FLAGS ())"]],
		] as const) {
			let count = 0;
			const sent: string[] = [];
			const mcp = await connected(t, { INBOX }, [
				answer(command, [...lines], "OK [MESSAGELIMIT 1 3] done", () => ++count === 1),
				recordCommands([command], sent),
			]);
			const res = await call(mcp, "list_emails", { previews: false });
			assert.deepEqual([res.total_matches, placesOf(res.messages)], [3, ["INBOX 3", "INBOX 2", "INBOX 1"]], res.error);
			assert.match(String(sent[1]), /1:2/);
		}
	});

	it("the rest of the emails named is asked for too", async (t) => {
		let count = 0;
		const mcp = await connected(t, { INBOX: [mail("ann", 1), mail("bob", 2), mail("cat", 3)], Archive: [] }, [
			"UIDPLUS",
			"MOVE",
			answer("UID SEARCH", ["* SEARCH 3"], "OK [MESSAGELIMIT 1 3] done", () => ++count === 1),
		]);
		const res = await call(mcp, "move_email", { uids: [1, 3], target_folder: "Archive" });
		assert.deepEqual(res.moved, [1, 3], res.error);
		assert.deepEqual(placesOf((await call(mcp, "list_emails")).messages), ["INBOX 2"]);
	});

	it("an email gone between its date and the second search by date isn't counted", async (t) => {
		const folders = { INBOX: [mail("ann", 1), mail("bob", 2)] };
		const mcp = await connected(t, folders, [before("UID SEARCH", 2, take("INBOX", 2))]);
		const res = await call(mcp, "search_emails", { text: "plan", all_folders: true, limit: 1 });
		assert.deepEqual([res.total_matches, placesOf(res.messages)], [1, ["INBOX 1"]], res.error);
	});

	it("an email found gone while the order by arrival is made isn't counted", async (t) => {
		const folders = { INBOX: [mail("ann", 1), mail("bob", 2)], Archive: [mail("cat", 3)] };
		const mcp = await connected(t, folders, [before("UID FETCH", 1, take("INBOX", 2))]);
		const res = await call(mcp, "search_emails", { text: "plan", all_folders: true, limit: 1 });
		assert.deepEqual([res.total_matches, placesOf(res.messages)], [2, ["Archive 1"]], res.error);
	});

	it("get_email says that the server gave no source, not that the email isn't there", async (t) => {
		const INBOX = [mail("ann", 1)];
		const mcp = await connected(t, { INBOX }, [answer("UID FETCH", ["* 1 FETCH (UID 1 FLAGS ())"], "OK done")]);
		assert.match((await call(mcp, "get_email", { uid: 1 })).error, /The server gave no source for UID 1 in "INBOX"/);
	});

	it("get_thread: on Gmail the email asked for stands in for its copy in All Mail", async (t) => {
		const inThread = (one: MockMessage): MockMessage => ({ ...one, "X-GM-THRID": "900" });
		const box = [inThread(mail("ann", 1, "same")), inThread(mail("bob", 2))];
		let examined = 0;
		const start = async (plugins: MockPlugin[]): Promise<Client> => {
			const imap = hoodiecrow({
				storage: {
					INBOX: { messages: structuredClone(box.slice(0, 1)) },
					"": { separator: "/", folders: { All: { "special-use": "\\All", messages: structuredClone(box) } } },
				},
				plugins: ["SPECIAL-USE", "X-GM-EXT-1", ...plugins],
			});
			await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
			const mcp = await connectMcp(envFor(imap.address().port));
			t.after(() => Promise.all([mcp.close(), new Promise<void>((resolve) => imap.close(() => resolve()))]));
			return mcp;
		};
		const whole = await call(await start([countOf("EXAMINE", () => examined++)]), "get_thread", { uid: 1 });
		assert.deepEqual([whole.method, placesOf(whole.messages)], ["gmail_thread_id", ["All 1", "All 2"]], whole.error);
		const gone = await call(await start([before("EXAMINE", examined, take("All", 1))]), "get_thread", { uid: 1 });
		assert.deepEqual(placesOf(gone.messages), ["INBOX 1", "All 2"], gone.error);
	});

	it("a server that asks to wait instead of sorting isn't asked to search, and the result says so", async (t) => {
		const asked: string[] = [];
		const mcp = await connected(t, { INBOX: [mail("ann", 1)], Archive: [mail("bob", 2)] }, [
			"SORT",
			answer("UID SORT", [], WAIT),
			recordCommands(["UID SEARCH"], asked),
		]);
		const res = await call(mcp, "search_emails", { text: "plan", all_folders: true });
		assert.match(JSON.stringify(res.folders_failed ?? res.error), /wait|throttled/i);
		assert.deepEqual(asked, []);
	});

	it("a changed flag of an email that is gone isn't taken for its preview", async (t) => {
		const INBOX = [mail("ann", 1), mail("bob", 2)];
		const flag = (server: MockImapServer): void => {
			const original = server.getCommandHandler("UID FETCH") as CommandHandler;
			let count = 0;
			server.setCommandHandler("UID FETCH", (connection, ...rest) => {
				if (++count === 2) {
					take("INBOX", 2)(server);
					connection.socket.write("* 2 FETCH (UID 2 FLAGS (\\Seen))\r\n");
				}
				return original(connection, ...rest);
			});
		};
		const res = await call(await connected(t, { INBOX }, [flag]), "list_emails");
		assert.deepEqual([res.total_matches, placesOf(res.messages)], [1, ["INBOX 1"]]);
	});

	it("get_thread: a copy that stands in comes at its own place in time", async (t) => {
		const answerOf = (from: string, day: number): MockMessage => {
			const one = mail(from, day);
			one.raw = `In-Reply-To: <same@example.com>\r\n${String(one.raw)}`;
			return one;
		};
		const folders = { INBOX: [mail("ann", 1, "same"), answerOf("bob", 2)], Sent: [mail("ann", 3, "same")] };
		let examined = 0;
		const read = async (mcp: Client): Promise<string[]> =>
			placesOf((await call(mcp, "get_thread", { uid: 2 })).messages);
		const whole = await connected(t, folders, [countOf("EXAMINE", () => examined++)]);
		assert.deepEqual(await read(whole), ["INBOX 1", "INBOX 2"]);
		const gone = await connected(t, folders, [before("EXAMINE", examined, take("INBOX", 1))]);
		assert.deepEqual(await read(gone), ["INBOX 2", "Sent 1"]);
	});

	it("get_email gives the ID that isn't in a comment, and finds the email by it", async (t) => {
		const headers: [string, string][] = [
			["(see <note@example.com>) <a1@example.com>", "<a1@example.com>"],
			["(outer (inner) <note@example.com>)\r\n <a2@example.com>", "<a2@example.com>"],
			["a3@example.com (see <note@example.com>)", "<a3@example.com>"],
			["<a4@example.com> (see <note@example.com>)", "<a4@example.com>"],
			["(see <note@example.com>) <=?UTF-8?Q?a5?=@example.com>", "<=?UTF-8?Q?a5?=@example.com>"],
			["<a(6)@example.com>", "<a(6)@example.com>"],
			["a7@example.com", "<a7@example.com>"],
		];
		const INBOX = headers.map(([header]) => ({ raw: `Message-ID: ${header}\r\nSubject: plan\r\n\r\nx` }));
		const mcp = await connected(t, { INBOX });
		for (const [i, [header, id]] of headers.entries()) {
			const read = await call(mcp, "get_email", { uid: i + 1 });
			assert.equal(read.message_id, id, header);
			const found = await call(mcp, "get_email", { message_id: id });
			assert.deepEqual([found.uid, found.message_id], [i + 1, id], `${header}: ${found.error}`);
		}
		assert.match((await call(mcp, "get_email", { message_id: "<note@example.com>" })).error, /^Error: No message with/);
	});

	it("an email's own ID isn't taken from a comment", () => {
		for (const [header, id] of [
			["(see <note@example.com>) <a@example.com>", "<a@example.com>"],
			["<a(b)@example.com> (x)", "<a(b)@example.com>"],
			["(a \\) <b@c>) <a@example.com>", "<a@example.com>"],
			["a@example.com (note)", "<a@example.com>"],
			["(outer (inner) <b@c>) <a@example.com>", "<a@example.com>"],
			["(<b@c> (x) <d (e) f>) <a@example.com> (y (z))", "<a@example.com>"],
			["<a@example.com> (never closed", "<a@example.com>"],
			["(only)", undefined],
		] as const)
			assert.equal(ownId(header), id, header);
	});
});

/** Makes a plugin that calls `tell` each time that the server gets a command. */
function countOf(command: string, tell: () => void): MockPlugin {
	return (server) => {
		const original = server.getCommandHandler(command) as CommandHandler;
		server.setCommandHandler(command, (...args) => {
			tell();
			return original(...args);
		});
	};
}
