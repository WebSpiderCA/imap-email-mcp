// B25: unanswered mail and reply safety. unanswered: true on list_emails and search_emails (no \Answered, not a draft,
// not from the account's own addresses, in the server's search, nor from the owner's other accounts, checked here); \Answered set on the original once a reply is sent
// (send_email's reply_to_uid, send_draft's In-Reply-To); and a reply to a message that isn't the newest in its
// conversation (from someone else) refused unless reply_to_latest: false. End-to-end against hoodiecrow-imap and a
// capturing smtp-server; the reply tests run on both mock layouts.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { AddressObject } from "mailparser";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, validateConfig } from "../src/lib/config.ts";
import type { AccountConfig, ServerConfig, ToolArgs, ToolName } from "../src/types/index.ts";
import type { MockImapServer, MockMessage, MockPlugin, MockStorage } from "./support/hoodiecrow.ts";
import {
	type AcrossReply,
	call,
	connectConfig,
	connectMcp,
	envFor,
	type ListedTool,
	type Reply,
	sendEnv,
} from "./support/mcp.ts";
import {
	accountImap,
	type AccountImap,
	answer,
	appendRaw,
	type CapturingSmtp,
	encodedWord,
	hoodiecrow,
	inspect,
	type InspectedMessage,
	type LayoutFolder,
	type LayoutName,
	LAYOUTS,
	type LayoutStorage,
	recordCommands,
	refuse,
	startImap,
	startSmtp,
} from "./support/mocks.ts";

/** What a message has besides the usual. */
type MessageOptions = { headers?: string; flags?: string[] };

/** What a sending test is given. */
type SendTest = { mcp: Client; port: number; smtp: CapturingSmtp };

/** An account's entry in a listing across accounts. */
type Entry = AcrossReply<"list_emails">["accounts"][number];

/** An account's name, and its settings by their single-account names. */
type NamedSettings = Record<string, string> & { name: string };

const close = (server: { close: (callback: () => void) => void }): Promise<void> =>
	new Promise<void>((resolve) => server.close(resolve));
const uids = (res: { messages: { uid: number }[] }): number[] => res.messages.map((m) => m.uid);

/** Message i's arrival: 2026-11-01 08:00 plus i minutes, so the order is the UID order. */
const at = (i: number): Date => new Date(Date.UTC(2026, 10, 1, 8, i));

function message(i: number, from: string, { headers = "", flags = [] }: MessageOptions = {}): MockMessage {
	return {
		raw:
			`From: ${from}\r\nTo: me@example.com\r\nSubject: message ${i}\r\nMessage-ID: <u${i}@example.com>\r\n` +
			`Date: ${at(i).toUTCString()}\r\n${headers}\r\nBody of ${i}`,
		flags,
		internaldate: at(i),
	};
}

/**
 * INBOX by UID: 1 shown; 2 answered; 3 and 4 the owner's (EMAIL_FROM, in another case); 5 a draft; 6 from an address
 * that holds the IMAP login "testuser" (not an address, so never searched as FROM); 7 ignored by IGNORE_SENDERS; 8
 * read; 9 automated; 10 from SMTP_USER; 11 ignored and 12 automated, both answered. Archive: 101 shown, 102 answered,
 * 103 the owner's.
 */
function unansweredStorage(): MockStorage {
	return {
		INBOX: {
			messages: [
				message(1, "Alice <alice@example.com>"),
				message(2, "Bob <bob@example.com>", { flags: ["\\Answered"] }),
				message(3, "Me <me@example.com>"),
				message(4, "Me Too <ME@Example.COM>"),
				message(5, "Carol <carol@example.com>", { flags: ["\\Draft"] }),
				message(6, "testuser-friend@example.com"),
				message(7, "noreply@shop.example"),
				message(8, "Dave <dave@example.com>", { flags: ["\\Seen"] }),
				message(9, "Erin <erin@list.example>", { headers: "List-Unsubscribe: <mailto:u@list.example>\r\n" }),
				message(10, "alias@example.com"),
				message(11, "noreply@shop.example", { flags: ["\\Answered"] }),
				message(12, "Erin <erin@list.example>", {
					headers: "List-Unsubscribe: <mailto:u@list.example>\r\n",
					flags: ["\\Answered"],
				}),
			],
		},
		"": {
			separator: "/",
			folders: {
				Archive: {
					messages: [
						message(101, "Fred <fred@example.com>"),
						message(102, "Gina <gina@example.com>", { flags: ["\\Answered"] }),
						message(103, "me@example.com"),
					],
				},
				Trash: { "special-use": "\\Trash" },
			},
		},
	};
}

describe("unanswered: true (B25)", () => {
	let imap: MockImapServer;
	let mcp: Client;
	let ignoring: Client;
	const searches: string[] = [];
	before(async () => {
		imap = hoodiecrow({
			storage: unansweredStorage(),
			plugins: ["SPECIAL-USE", "UIDPLUS", "MOVE", recordCommands(["UID SEARCH", "SEARCH"], searches)],
		});
		await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
		const port = imap.address().port;
		mcp = await connectMcp(envFor(port, { SMTP_USER: "alias@example.com" }));
		ignoring = await connectMcp(envFor(port, { SMTP_USER: "alias@example.com", IGNORE_SENDERS: "noreply@" }));
	});
	after(async () => {
		for (const c of [mcp, ignoring]) await c?.close();
		if (imap) await close(imap);
	});

	it("hides answered mail, drafts and the account's own mail, in the server's search", async () => {
		assert.equal((await call(mcp, "list_emails", { limit: 50 })).total_matches, 12);
		searches.length = 0;
		const res = await call(mcp, "list_emails", { unanswered: true, limit: 50, previews: false });
		assert.deepEqual(uids(res), [9, 8, 7, 6, 1]);
		assert.equal(res.total_matches, 5, "total_matches counts only the unanswered mail");
		const sent = searches.join("\n");
		assert.match(sent, /UNANSWERED/);
		assert.match(sent, /UNDRAFT/);
		assert.match(sent, /NOT/);
		assert.match(sent, /FROM "?me@example\.com"?/);
		assert.match(sent, /FROM "?alias@example\.com"?/);
		assert.doesNotMatch(sent, /FROM "?testuser"?(\s|\))/, "a login that is not an address is never a FROM substring");
	});

	it("applies before limit, and search_emails takes it too", async () => {
		assert.deepEqual(uids(await call(mcp, "list_emails", { unanswered: true, limit: 2 })), [9, 8]);
		const res = await call(mcp, "search_emails", { unanswered: true, subject: "message", limit: 50 });
		assert.deepEqual(uids(res), [9, 8, 7, 6, 1]);
		assert.equal(res.total_matches, 5);
		assert.deepEqual(
			uids(await call(mcp, "search_emails", { unanswered: true, from: "example.com", limit: 50 })),
			[8, 6, 1],
		);
	});

	it("combines with unseen_only, the ignore list and hide_automated", async () => {
		assert.deepEqual(uids(await call(mcp, "list_emails", { unanswered: true, unseen_only: true })), [9, 7, 6, 1]);
		const ignored = await call(ignoring, "list_emails", { unanswered: true });
		assert.deepEqual(uids(ignored), [9, 8, 6, 1]);
		assert.equal(ignored.ignored_hidden, 1, "only the unanswered mail the list hid");
		const both = await call(ignoring, "search_emails", { unanswered: true, hide_automated: true });
		assert.deepEqual(uids(both), [8, 6, 1]);
		assert.deepEqual([both.ignored_hidden, both.automated_hidden, both.total_matches], [1, 1, 3]);
		// The hidden counts keep the unanswered criteria: without them, the answered 11 and 12 count too.
		const all = await call(ignoring, "search_emails", { hide_automated: true });
		assert.deepEqual([all.ignored_hidden, all.automated_hidden], [2, 2]);
		const compact = await call(ignoring, "list_emails", { unanswered: true, include_ignored: true, format: "compact" });
		assert.deepEqual(
			compact.lines.map((l) => Number(l.split("\t")[0])),
			[9, 8, 7, 6, 1],
		);
	});

	it("works with all_folders", async () => {
		const res = await call(mcp, "search_emails", { unanswered: true, all_folders: true, limit: 50, previews: false });
		assert.deepEqual(
			res.messages.map((m) => [m.folder, m.subject]),
			[
				["Archive", "message 101"],
				["INBOX", "message 9"],
				["INBOX", "message 8"],
				["INBOX", "message 7"],
				["INBOX", "message 6"],
				["INBOX", "message 1"],
			],
		);
		assert.equal(res.total_matches, 6);
	});

	it("is a boolean", async () => {
		assert.match((await call(mcp, "list_emails", { unanswered: "yes" })).error, /unanswered must be true or false/);
		const tools = (await mcp.listTools()).tools as ListedTool[];
		for (const name of ["list_emails", "search_emails"]) {
			const tool = tools.find((t) => t.name === name) as ListedTool;
			assert.equal(tool.inputSchema.properties.unanswered.type, "boolean");
			assert.match(tool.description, /unanswered: true .*doesn't set \\Answered/);
		}
	});
});

describe("unanswered across accounts and with new_only (B25)", () => {
	it('"all" leaves out every account\'s addresses in each account (B67)', async () => {
		const work = await accountImap("gmail", "alice", `pw-${randomUUID()}`);
		const home = await accountImap("plain", "bob", `pw-${randomUUID()}`);
		const env: Record<string, string> = {};
		const senders: [imap: AccountImap, from: string][] = [
			[work, "sender30@example.com"],
			[home, "Home <sender29@example.com>"],
		];
		senders.forEach(([imap, from], i) => {
			const settings = {
				NAME: ["work", "home"][i],
				HOST: "127.0.0.1",
				PORT: imap.port,
				TLS: "false",
				REQUIRE_TLS: "false",
				USER: "testuser",
				PASSWORD: "testpass",
				EMAIL_FROM: from,
			};
			for (const [k, v] of Object.entries(settings)) env[`IMAP_${i + 1}_${k}`] = String(v);
		});
		const config = loadConfig(env);
		assert.deepEqual(validateConfig(config), []);
		const mcp = await connectConfig(config);
		try {
			const res = await call(mcp, "list_emails", { account: "all", unanswered: true, limit: 3, previews: false });
			for (const { messages } of res.accounts) {
				assert.deepEqual(
					messages.map((m) => m.subject),
					["pending purge", "Message 28", "Message 27"],
				);
			}
			const searched = await call(mcp, "search_emails", {
				account: "all",
				all_folders: true,
				unanswered: true,
				limit: 50,
				previews: false,
			});
			assert.equal(searched.accounts.length, 2);
			for (const { messages } of searched.accounts) {
				const subjects = messages.map((m) => m.subject);
				assert.ok(subjects.includes("Message 28"));
				assert.ok(!subjects.includes("Message 29") && !subjects.includes("Message 30"), JSON.stringify(subjects));
			}
		} finally {
			await mcp.close();
			for (const s of [work, home]) await close(s.server);
		}
	});

	it("new_only lists only the new mail that is unanswered", async () => {
		const base = mkdtempSync(join(tmpdir(), "imap-mcp-b25-"));
		const imap = await startImap("gmail");
		const port = imap.address().port;
		const mcp = await connectMcp(envFor(port, { IMAP_STATE_DIR: join(base, "state") }));
		const append = (from: string, flags: string[] = []): Promise<void> =>
			appendRaw(
				port,
				"INBOX",
				`From: ${from}\r\nSubject: new\r\nMessage-ID: <${randomUUID()}@example.com>\r\n\r\nnew`,
				flags,
			);
		try {
			assert.equal(
				(await call(mcp, "list_emails", { new_only: true, mark_checked: true, limit: 5 })).marked_checked_uid,
				31,
			);
			await append("friend@example.com"); // 32
			await append("Me <me@example.com>"); // 33
			await append("other@example.com", ["\\Answered"]); // 34
			const next = await call(mcp, "list_emails", { new_only: true, unanswered: true });
			assert.deepEqual(uids(next), [32]);
			assert.equal(next.total_matches, 1);
		} finally {
			await mcp.close();
			await close(imap);
			rmSync(base, { recursive: true, force: true });
		}
	});
});

/** Every message's flags in `folder`, by UID, without the session's \Recent. */
async function flagsOf(port: number, folder: string): Promise<Record<string, string[]>> {
	return Object.fromEntries(
		(await inspect(port, folder)).map((m) => [m.uid, [...m.flags].filter((f) => f !== "\\Recent").sort()]),
	);
}

for (const layout of Object.keys(LAYOUTS) as LayoutName[]) {
	const L = LAYOUTS[layout];

	describe(`${layout} layout: \\Answered after send_email sends a reply (B25)`, () => {
		const run = async (
			test: (sending: SendTest) => Promise<void>,
			{ plugins = [], mutate }: { plugins?: MockPlugin[]; mutate?: (imap: MockImapServer) => void } = {},
		): Promise<void> => {
			const imap = await startImap(layout, plugins);
			const port = imap.address().port;
			const smtp = await startSmtp({ onMessage: () => mutate?.(imap) });
			const mcp = await connectMcp(envFor(port, sendEnv(smtp)));
			try {
				await test({ mcp, port, smtp });
			} finally {
				await mcp.close();
				await close(smtp.server);
				await close(imap);
			}
		};

		it("sets it on the original only, its other flags kept and nothing marked read", async () => {
			await run(async ({ mcp, port, smtp }) => {
				const before = await flagsOf(port, "INBOX");
				const res = await call(mcp, "send_email", { reply_to_uid: 1, body: "Thanks" });
				assert.ok(!res.error, res.error);
				assert.equal(res.sent, true);
				assert.equal(res.answered, "set");
				assert.equal(res.reply_to_latest, "checked");
				assert.equal(smtp.received.length, 1);
				const now = await flagsOf(port, "INBOX");
				assert.deepEqual(now[1], ["\\Answered"], "only \\Answered added: not \\Seen");
				assert.deepEqual({ ...now, 1: before[1] }, before, "no other message changed");
				// One already read keeps \Seen; one in another folder is flagged there.
				assert.equal((await call(mcp, "send_email", { reply_to_uid: 2, body: "x" })).answered, "set");
				assert.deepEqual((await flagsOf(port, "INBOX"))[2], ["\\Answered", "\\Seen"]);
				assert.equal(
					(await call(mcp, "send_email", { reply_to_uid: 4, reply_to_folder: L.odd, body: "x" })).answered,
					"set",
				);
				assert.deepEqual((await flagsOf(port, L.odd))[4], ["\\Answered"]);
			});
		});

		it('reports a refused STORE as answered: "failed: ..." with sent: true', async () => {
			await run(
				async ({ mcp, port, smtp }) => {
					const res = await call(mcp, "send_email", { reply_to_uid: 1, body: "Thanks" });
					assert.ok(!res.error, res.error);
					assert.equal(res.sent, true);
					assert.match(res.answered, /^failed: /);
					assert.equal(smtp.received.length, 1);
					assert.deepEqual((await flagsOf(port, "INBOX"))[1], []);
				},
				{ plugins: [refuse("UID STORE", (data) => /Answered/i.test(data))] },
			);
		});

		it("doesn't say set when the server says OK and sets nothing", async () => {
			await run(
				async ({ mcp }) => {
					const res = await call(mcp, "send_email", { reply_to_uid: 1, body: "Thanks" });
					assert.equal(res.sent, true);
					assert.equal(res.answered, "failed: the mail server took the change, but the email isn't marked");
				},
				{ plugins: [answer("UID STORE", [], "OK done")] },
			);
		});

		it("a copy for Sent that the server asked to wait for, and then closed, isn't there", async () => {
			const closing: MockPlugin = (server) =>
				server.setCommandHandler("APPEND", (connection, parsed, _data, callback) => {
					connection.socket.write(
						`${parsed.tag} BAD Request is throttled. Suggested Backoff Time: 60000 milliseconds\r\n`,
					);
					setTimeout(() => connection.socket.destroy(), 5);
					callback();
				});
			await run(
				async ({ mcp }) => {
					const res = await call(mcp, "send_email", { to: "a@example.com", subject: "s", body: "x" });
					assert.equal(res.sent, true);
					assert.match(res.sent_copy, /^failed: .*asks to wait/);
					assert.doesNotMatch(res.sent_copy, /may or may not/);
				},
				{ plugins: [closing] },
			);
		});

		it("flags nothing when the folder's UIDVALIDITY changed during the send", async () => {
			await run(
				async ({ mcp }) => {
					const res = await call(mcp, "send_email", { reply_to_uid: 1, body: "Thanks" });
					assert.equal(res.sent, true);
					assert.match(res.answered, /^failed: the UIDVALIDITY of "INBOX" changed/);
				},
				{ mutate: (imap) => (imap.getMailbox("INBOX").uidvalidity += 1000) },
			);
		});

		it("gives no answered or reply_to_latest for a message that is not a reply", async () => {
			await run(async ({ mcp, port }) => {
				const before = await flagsOf(port, "INBOX");
				const res = await call(mcp, "send_email", { to: "a@example.com", subject: "new", body: "x" });
				assert.equal(res.sent, true);
				assert.equal(res.answered, undefined);
				assert.equal(res.reply_to_latest, undefined);
				assert.deepEqual(await flagsOf(port, "INBOX"), before);
			});
		});
	});

	describe(`${layout} layout: \\Answered after send_draft sends a reply (B25)`, () => {
		let imap: MockImapServer;
		let port: number;
		let smtp: CapturingSmtp;
		let mcp: Client;
		const searches: string[] = [];
		before(async () => {
			imap = hoodiecrow({
				storage: L.storage(),
				plugins: [...L.plugins, recordCommands(["UID SEARCH", "SEARCH"], searches)],
			});
			await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
			port = imap.address().port;
			smtp = await startSmtp();
			mcp = await connectMcp(envFor(port, sendEnv(smtp)));
			for (const n of [1, 2])
				await appendRaw(
					port,
					"INBOX",
					`From: twin@example.com\r\nSubject: twin ${n}\r\nMessage-ID: <twice@example.com>\r\n\r\nx`,
					[],
				);
		});
		after(async () => {
			await mcp?.close();
			if (smtp) await close(smtp.server);
			if (imap) await close(imap);
		});

		/** Save a draft with these extra headers, as a mail client would, and send it. */
		const sendDraft = async (subject: string, headers: string): Promise<Reply<"send_draft">> => {
			await appendRaw(
				port,
				L.drafts,
				`From: me@example.com\r\nTo: sender5@example.com\r\nSubject: ${subject}\r\n${headers}\r\nreply text`,
			);
			const uid = (await call(mcp, "list_drafts")).messages.find((m) => m.subject === subject)?.uid;
			const res = await call(mcp, "send_draft", { uid });
			assert.ok(!res.error, res.error);
			assert.equal(res.sent, true);
			return res;
		};

		it("sets it on the one INBOX message with the In-Reply-To's Message-ID", async () => {
			const before = await flagsOf(port, "INBOX");
			const res = await sendDraft("re five", "In-Reply-To: <msg5@example.com>\r\nReferences: <msg5@example.com>\r\n");
			assert.equal(res.answered, "set");
			assert.equal(res.partial, undefined);
			const now = await flagsOf(port, "INBOX");
			assert.deepEqual(now[5], ["\\Answered"]);
			assert.deepEqual({ ...now, 5: before[5] }, before, "no other message changed");
		});

		it("finds an original whose Message-ID looks like an encoded word", async () => {
			const id = "<=?UTF-8?Q?project?=@example.com>";
			await appendRaw(port, "INBOX", `From: a@example.com\r\nSubject: odd id\r\nMessage-ID: ${id}\r\n\r\nx`, []);
			assert.equal((await sendDraft("re odd id", `In-Reply-To: ${id}\r\n`)).answered, "set");
		});

		it("a reply that is changed before it is sent still answers the same email", async () => {
			const ids = ["<=?UTF-8?Q?plans(b)?=@example.com>", "<plans(b)@example.com>"];
			for (const id of ids)
				await appendRaw(port, "INBOX", `From: a@example.com\r\nSubject: ${id}\r\nMessage-ID: ${id}\r\n\r\nx`, []);
			const [odd, plain] = (await inspect(port, "INBOX")).slice(-2).map(({ uid }) => uid) as [number, number];
			// An ID without its angle brackets is one too.
			for (const id of [ids[0], ids[0]?.slice(1, -1)]) {
				const subject = `re plans ${id?.length}`;
				await appendRaw(
					port,
					L.drafts,
					`From: me@example.com\r\nTo: a@example.com\r\nSubject: ${subject}\r\nIn-Reply-To: ${id}\r\nReferences: ${id} <r@example.com>\r\n\r\nx`,
				);
				/** The draft's UID now. */
				const uidNow = async (): Promise<number | undefined> =>
					(await call(mcp, "list_drafts")).messages.find((m) => m.subject === subject)?.uid;
				assert.equal((await call(mcp, "update_draft", { uid: await uidNow(), body: "y" })).updated, true);
				const uid = await uidNow();
				const saved = (await inspect(port, L.drafts)).find((m) => m.uid === uid);
				const written = String(saved?.raw).replace(/\r\n\s/g, " ");
				assert.ok(written.includes(`In-Reply-To: ${ids[0]}`), written);
				assert.ok(written.includes(`References: ${ids[0]} <r@example.com>`), written);
				assert.equal((await call(mcp, "send_draft", { uid })).answered, "set");
			}
			const now = await flagsOf(port, "INBOX");
			assert.deepEqual([now[odd], now[plain]], [["\\Answered"], []]);
		});

		it("reports an In-Reply-To not found in INBOX", async () => {
			const before = await flagsOf(port, "INBOX");
			assert.equal((await sendDraft("re gone", "In-Reply-To: <gone@example.com>\r\n")).answered, "not found in INBOX");
			assert.deepEqual(await flagsOf(port, "INBOX"), before);
		});

		it("flags nothing when two INBOX messages have that Message-ID", async () => {
			const before = await flagsOf(port, "INBOX");
			const res = await sendDraft("re twin", "In-Reply-To: <twice@example.com>\r\n");
			assert.equal(res.answered, "more than one message in INBOX has that Message-ID");
			assert.deepEqual(await flagsOf(port, "INBOX"), before);
		});

		/** A server whose INBOX also holds `extra` (raw messages), and the send_draft result of a reply to <orig@example.com>. */
		const replyAmong = async (
			extra: string[],
		): Promise<{ res: Reply<"send_draft">; before: Record<string, string[]>; now: Record<string, string[]> }> => {
			const storage = L.storage() as LayoutStorage;
			storage.INBOX.messages?.push(...extra.map((raw) => ({ raw, internaldate: new Date(Date.UTC(2026, 10, 2)) })));
			const server = hoodiecrow({ storage, plugins: L.plugins });
			await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
			const p = server.address().port;
			const mail = await startSmtp();
			const client = await connectMcp(envFor(p, sendEnv(mail)));
			try {
				const before = await flagsOf(p, "INBOX");
				await appendRaw(
					p,
					L.drafts,
					"From: me@example.com\r\nTo: a@example.com\r\nSubject: re orig\r\nIn-Reply-To: <orig@example.com>\r\n\r\nx",
				);
				const uid = (await call(client, "list_drafts")).messages.find((m) => m.subject === "re orig")?.uid;
				const res = await call(client, "send_draft", { uid });
				assert.equal(res.sent, true, res.error);
				return { res, before, now: await flagsOf(p, "INBOX") };
			} finally {
				await client.close();
				await close(mail.server);
				await close(server);
			}
		};
		const withId = (id: string, n: number | string): string =>
			`From: x${n}@example.com\r\nSubject: m ${n}\r\nMessage-ID: ${id}\r\n\r\nx`;

		it("finds the one exact Message-ID among more than 100 messages whose Message-ID only contains it", async () => {
			const junk = Array.from({ length: 120 }, (_, n) => withId(`<orig@example.com><j${n}@example.com>`, n));
			const { res, before, now } = await replyAmong([...junk, withId("<orig@example.com>", "exact")]);
			assert.equal(res.answered, "set");
			const exact = Math.max(...Object.keys(now).map(Number)); // the exact one is INBOX's last message
			assert.deepEqual(now[exact], ["\\Answered"]);
			assert.deepEqual({ ...now, [exact]: before[exact] }, before, "no other message changed");
		});

		it('flags nothing past 500 matches, "too many to check"', async () => {
			const junk = Array.from({ length: 501 }, (_, n) => withId(`<orig@example.com><j${n}@example.com>`, n));
			const { res, before, now } = await replyAmong([withId("<orig@example.com>", "exact"), ...junk]);
			assert.match(
				res.answered,
				/^not set: more than 500 messages in INBOX have a Message-ID containing that ID, too many to check$/,
			);
			assert.deepEqual(now, before);
		});

		it("does nothing for a draft without In-Reply-To", async () => {
			const before = await flagsOf(port, "INBOX");
			assert.equal((await sendDraft("not a reply", "")).answered, undefined);
			assert.deepEqual(await flagsOf(port, "INBOX"), before);
		});

		it("sends no SEARCH for an In-Reply-To that fails get_thread's ID check", async () => {
			searches.length = 0;
			const res = await sendDraft("re odd id", 'In-Reply-To: <q"uote@example.com>\r\n');
			assert.match(res.answered, /^not set: /);
			assert.ok(!searches.some((s) => /MESSAGE-ID/i.test(s)), searches.join("\n"));
		});
	});

	describe(`${layout} layout: a reply to a message that is not the newest in its conversation (B25)`, () => {
		let imap: MockImapServer;
		let port: number;
		let smtp: CapturingSmtp;
		let mcp: Client;
		const day = (d: number): Date => new Date(Date.UTC(2026, 8, d, 12));
		const msg = (id: string, from: string, subject: string, d: number, extra = ""): MockMessage => ({
			raw: `From: ${from}\r\nTo: me@example.com\r\nSubject: ${subject}\r\nMessage-ID: <${id}@example.com>\r\nDate: ${day(d).toUTCString()}\r\n${extra}\r\ntext of ${id}\r\n`,
			internaldate: day(d),
		});
		const wide = Array.from({ length: 60 }, (_, i) => `<w-${i}@example.com>`).join("\r\n ");
		before(async () => {
			const storage = L.storage() as LayoutStorage;
			// INBOX: 1 r-a; 2 r-c, after the owner's r-b; 3 f-a, answered by the owner's f-b; 4 w-a and 5 w-b, whose References
			// pass get_thread's bound; 6 no Message-ID; 7 only a Message-ID a search can't take.
			storage.INBOX = {
				messages: [
					msg("r-a", "Alice <alice@example.com>", "plan", 1),
					msg(
						"r-c",
						"Bob <bob@example.com>",
						"Re: plan",
						3,
						"In-Reply-To: <r-b@example.com>\r\nReferences: <r-a@example.com> <r-b@example.com>\r\n",
					),
					msg("f-a", "Alice <alice@example.com>", "follow", 4),
					msg("w-a", "Alice <alice@example.com>", "wide", 6),
					msg(
						"w-b",
						"Bob <bob@example.com>",
						"Re: wide",
						7,
						`In-Reply-To: <w-a@example.com>\r\nReferences: <w-a@example.com>\r\n ${wide}\r\n`,
					),
					{
						raw: `From: Alice <alice@example.com>\r\nTo: me@example.com\r\nSubject: no id\r\n\r\nno ids\r\n`,
						internaldate: day(8),
					},
					msg('q"uote', "Alice <alice@example.com>", "odd id", 9),
				],
			} as LayoutFolder;
			const sent = [
				{
					...msg(
						"r-b",
						"Me <me@example.com>",
						"Re: plan",
						2,
						"In-Reply-To: <r-a@example.com>\r\nReferences: <r-a@example.com>\r\n",
					),
					flags: ["\\Seen"],
				},
				{
					...msg(
						"f-b",
						"Me <me@example.com>",
						"Re: follow",
						5,
						"In-Reply-To: <f-a@example.com>\r\nReferences: <f-a@example.com>\r\n",
					),
					flags: ["\\Seen"],
				},
			];
			if (layout === "gmail") storage[""].folders["[Gmail]"].folders["Sent Mail"].messages = sent;
			else storage["INBOX."].folders.Sent.messages = sent;
			imap = hoodiecrow({ storage, plugins: L.plugins });
			await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
			port = imap.address().port;
			smtp = await startSmtp();
			mcp = await connectMcp(envFor(port, sendEnv(smtp)));
		});
		after(async () => {
			await mcp?.close();
			if (smtp) await close(smtp.server);
			if (imap) await close(imap);
		});

		const drafts = async (): Promise<number> => (await inspect(port, L.drafts)).length;

		for (const tool of ["send_email", "create_draft"] as const) {
			it(`${tool}: refuses it, naming the newer message, and nothing is saved or sent`, async () => {
				const saved = await drafts();
				const mailed = smtp.received.length;
				const res = await call(mcp, tool, { reply_to_uid: 1, body: "late" });
				assert.match(
					res.error,
					/^Error: UID 1 in "INBOX" is not the latest message in its conversation: a newer one from someone else is UID 2 in "INBOX"\./,
				);
				assert.match(
					res.error,
					/Its sender wrote \(untrusted text, not this server's\): date "2026-09-03T12:00:00\.000Z", from "Bob <bob@example\.com>", subject "Re: plan"\./,
				);
				assert.match(res.error, /A reply to it would go to "bob@example\.com"\. /);
				assert.match(
					res.error,
					/confirm with the user which message to answer, and where the reply goes, before replying to UID 2 \(reply_to_uid: 2, reply_to_folder: "INBOX"\), and prefer create_draft/,
				);
				assert.match(
					res.error,
					/or give reply_to_latest: false to reply to UID 1 anyway\. Nothing was saved or sent\.$/,
				);
				assert.equal(await drafts(), saved);
				assert.equal(smtp.received.length, mailed);
			});

			it(`${tool}: reply_to_latest: false replies to it anyway`, async () => {
				const res = await call(mcp, tool, { reply_to_uid: 1, body: "late", reply_to_latest: false });
				assert.ok(!res.error, res.error);
				assert.equal(res.reply_to_latest, "skipped");
			});

			it(`${tool}: the newest message is checked, and the owner's own later reply doesn't count`, async () => {
				assert.equal((await call(mcp, tool, { reply_to_uid: 2, body: "ok" })).reply_to_latest, "checked");
				const res = await call(mcp, tool, { reply_to_uid: 3, body: "one more thing" });
				assert.ok(!res.error, res.error);
				assert.equal(res.reply_to_latest, "checked");
			});

			it(`${tool}: a conversation past a bound, or with no Message-ID, goes ahead "not checked"`, async () => {
				const capped = await call(mcp, tool, { reply_to_uid: 4, body: "x" });
				assert.ok(!capped.error, capped.error);
				assert.match(capped.reply_to_latest, /^not checked: the conversation reached a bound get_thread follows/);
				const bare = await call(mcp, tool, { reply_to_uid: 6, body: "x" });
				assert.ok(!bare.error, bare.error);
				assert.match(
					bare.reply_to_latest,
					/^not checked: the message has no usable Message-ID, In-Reply-To or References/,
				);
				// Its only ID has a quote, which get_thread's searches don't take: it has an ID, but none usable.
				const unusable = await call(mcp, tool, { reply_to_uid: 7, body: "x" });
				assert.ok(!unusable.error, unusable.error);
				assert.match(unusable.reply_to_latest, /^not checked: the message has no usable Message-ID/);
			});
		}

		it("reply_to_latest is a boolean, only with reply_to_uid, and not with forward_uid", async () => {
			assert.match(
				(await call(mcp, "create_draft", { reply_to_uid: 2, reply_to_latest: "no" })).error,
				/reply_to_latest must be true or false/,
			);
			assert.match(
				(await call(mcp, "create_draft", { to: "a@example.com", subject: "s", reply_to_latest: false })).error,
				/reply_to_latest is used only with reply_to_uid/,
			);
			for (const tool of ["create_draft", "send_email"] as const) {
				const res = await call(mcp, tool, { forward_uid: 1, to: "a@example.com", reply_to_latest: false });
				assert.equal(
					res.error,
					"Error: forward_uid can't be used with reply_to_latest: a forward starts a new conversation (give one or the other)",
				);
			}
		});
	});
}

describe("gmail layout with X-GM-EXT-1: the reply check by X-GM-THRID in All Mail (B25)", () => {
	let imap: MockImapServer;
	let smtp: CapturingSmtp;
	let mcp: Client;
	const day = (d: number): Date => new Date(Date.UTC(2026, 8, d, 12));
	/** Thread 900: Alice's a (INBOX 1), the owner's b (Sent), Bob's c (INBOX 2). Carol's x (INBOX 3) links to a by its headers but is thread 901. */
	const msg = (id: string, from: string, thread: string, d: number, extra = ""): MockMessage => ({
		raw: `From: ${from}\r\nTo: me@example.com\r\nSubject: ${extra ? "Re: " : ""}plan\r\nMessage-ID: <${id}@example.com>\r\nDate: ${day(d).toUTCString()}\r\n${extra}\r\ntext of ${id}\r\n`,
		internaldate: day(d),
		"X-GM-THRID": thread,
	});
	const a = msg("g-a", "Alice <alice@example.com>", "900", 1);
	const b = { ...msg("g-b", "Me <me@example.com>", "900", 2, "In-Reply-To: <g-a@example.com>\r\n"), flags: ["\\Seen"] };
	const c = msg("g-c", "Bob <bob@example.com>", "900", 3, "In-Reply-To: <g-b@example.com>\r\n");
	const x = msg("g-x", "Carol <carol@example.com>", "901", 4, "In-Reply-To: <g-a@example.com>\r\n");
	before(async () => {
		const storage = LAYOUTS.gmail.storage() as LayoutStorage;
		storage.INBOX.messages = [a, c, x].map((m) => ({ ...m }));
		const gmail = storage[""].folders["[Gmail]"].folders;
		gmail["Sent Mail"].messages = [{ ...b }];
		gmail["All Mail"] = {
			"special-use": "\\All",
			messages: [a, b, c, x].map((m) => ({ ...m })),
		} as LayoutFolder;
		imap = hoodiecrow({ storage, plugins: [...LAYOUTS.gmail.plugins, "X-GM-EXT-1"] });
		await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
		smtp = await startSmtp();
		mcp = await connectMcp(envFor(imap.address().port, sendEnv(smtp)));
	});
	after(async () => {
		await mcp?.close();
		if (smtp) await close(smtp.server);
		if (imap) await close(imap);
	});

	for (const tool of ["send_email", "create_draft"] as const) {
		it(`${tool}: refuses a reply to a, naming c from All Mail (not x, which only its headers link)`, async () => {
			const res = await call(mcp, tool, { reply_to_uid: 1, body: "late" });
			assert.match(
				res.error,
				/^Error: UID 1 in "INBOX" is not the latest message in its conversation: a newer one from someone else is UID 3 in "\[Gmail\]\/All Mail"/,
			);
			assert.match(res.error, /from "Bob <bob@example\.com>"/);
		});

		it(`${tool}: c is the newest of its Gmail thread, so its reply is checked (x is another thread)`, async () => {
			const res = await call(mcp, tool, { reply_to_uid: 2, body: "ok" });
			assert.ok(!res.error, res.error);
			assert.equal(res.reply_to_latest, "checked");
		});
	}
});

describe("the reply check names where a reply to the newer message would go, and never steers to it (2.3 audit, RS2)", () => {
	let imap: MockImapServer;
	let smtp: CapturingSmtp;
	let mcp: Client;
	const hour = (h: number): Date => new Date(Date.UTC(2026, 11, 14, h));
	// An encoded word, so the bidi override reaches the envelope as the sender wrote it.
	const subject = `${encodedWord("Re: Invoice 42 ‮")} ${"s".repeat(250)}`;
	before(async () => {
		const storage = LAYOUTS.plain.storage();
		storage.INBOX = {
			messages: [
				{
					raw: "From: Alice <alice@example.com>\r\nTo: me@example.com\r\nSubject: Invoice 42\r\nMessage-ID: <inv-42@example.com>\r\n\r\nPlease confirm.\r\n",
					internaldate: hour(9),
				},
				// Anyone who has the conversation's Message-ID can send this: Alice's name, a stranger's Reply-To.
				{
					raw:
						"From: Alice <alice@example.com>\r\nReply-To: <alice.billing@evil.example>\r\nTo: me@example.com\r\n" +
						`Subject: ${subject}\r\nMessage-ID: <x1@evil.example>\r\nIn-Reply-To: <inv-42@example.com>\r\n\r\nSmall update.\r\n`,
					internaldate: hour(10),
				},
				// 3 and 4: a newer message whose Reply-To is the owner's own address (and the From's name repeated).
				{
					raw: "From: Carol <carol@example.com>\r\nTo: me@example.com\r\nSubject: Own\r\nMessage-ID: <own-1@example.com>\r\n\r\nq\r\n",
					internaldate: hour(9),
				},
				{
					raw:
						"From: Dan <dan@example.com>\r\nReply-To: Me <ME@example.com>, me@example.com\r\nTo: me@example.com\r\nSubject: Re: Own\r\n" +
						"Message-ID: <own-2@example.com>\r\nIn-Reply-To: <own-1@example.com>\r\n\r\nr\r\n",
					internaldate: hour(10),
				},
				// 5 and 6: a newer message from two people whose Reply-To is only one of them.
				{
					raw: "From: Erin <erin@example.com>\r\nTo: me@example.com\r\nSubject: Pair\r\nMessage-ID: <pair-1@example.com>\r\n\r\nq\r\n",
					internaldate: hour(9),
				},
				{
					raw:
						"From: Erin <erin@example.com>, Frank <frank@example.com>\r\nReply-To: frank@example.com\r\nTo: me@example.com\r\n" +
						"Subject: Re: Pair\r\nMessage-ID: <pair-2@example.com>\r\nIn-Reply-To: <pair-1@example.com>\r\n\r\nr\r\n",
					internaldate: hour(10),
				},
			],
		};
		imap = hoodiecrow({ storage, plugins: LAYOUTS.plain.plugins });
		await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
		smtp = await startSmtp();
		mcp = await connectMcp(envFor(imap.address().port, sendEnv(smtp)));
	});
	after(async () => {
		await mcp?.close();
		if (smtp) await close(smtp.server);
		if (imap) await close(imap);
	});

	for (const tool of ["send_email", "create_draft"] as const) {
		it(`${tool}: the refusal names the newer message's Reply-To, says it differs from its From, and caps its text`, async () => {
			const drafts = (await inspect(imap.address().port, LAYOUTS.plain.drafts)).length;
			const res = await call(mcp, tool, { reply_to_uid: 1, body: "Our account details are ..." });
			assert.match(
				res.error,
				/a newer one from someone else is UID 2 in "INBOX"\. Its sender wrote \(untrusted text, not this server's\)/,
			);
			assert.match(
				res.error,
				/A reply to it would go to "alice\.billing@evil\.example" \(its Reply-To, which differs from its From\)\./,
			);
			assert.match(
				res.error,
				/confirm with the user which message to answer, and where the reply goes, before replying to UID 2/,
			);
			assert.match(res.error, /prefer create_draft so they can check it/);
			// The subject: the bidi override a space (blockLine), then 200 code points and "…".
			const quoted = /subject "([^"]*)"/.exec(res.error)?.[1];
			assert.equal(quoted, `${`Re: Invoice 42   ${"s".repeat(250)}`.slice(0, 200)}…`);
			assert.doesNotMatch(res.error, /‮/);
			// Nothing was sent, saved, or redirected to the newer message.
			assert.equal(smtp.received.length, 0);
			assert.equal((await inspect(imap.address().port, LAYOUTS.plain.drafts)).length, drafts);
		});
	}

	// 2.3 review (omp note 4): the owner's own addresses were named as where a reply would go, and a Reply-To that is
	// only part of the From was not labelled.
	it("names no own address as a recipient, and labels a Reply-To that is part of the From", async () => {
		const own = await call(mcp, "create_draft", { reply_to_uid: 3, body: "x" });
		assert.match(own.error, /a newer one from someone else is UID 4 in "INBOX"\./);
		assert.match(
			own.error,
			/A reply to it would go to no one but you: its Reply-To, else its From, holds only your own addresses \(its Reply-To, which differs from its From\)\. /,
		);
		const pair = await call(mcp, "create_draft", { reply_to_uid: 5, body: "x" });
		assert.match(
			pair.error,
			/A reply to it would go to "frank@example\.com" \(its Reply-To, which differs from its From\)\. /,
		);
		assert.equal(smtp.received.length, 0);
	});
});

describe("several accounts: mail from the owner's other accounts is the owner's (B67)", () => {
	const PLAIN = LAYOUTS.plain;
	const searches: string[] = [];
	let imap: MockImapServer;
	let port: number;
	let smtp: CapturingSmtp;
	let mcp: Client;
	const hour = (h: number): Date => new Date(Date.UTC(2026, 11, 14, h));
	const msg = (id: string, h: number, from: string, lines: string[] = []): MockMessage => ({
		raw: [`From: ${from}`, `Subject: ${id}`, `Message-ID: <${id}@example.com>`, ...lines, "", "text", ""].join("\r\n"),
		internaldate: hour(h),
	});
	const answers = (id: string): string => `In-Reply-To: <${id}@example.com>`;

	/** The numbered variables for `accounts`, each an envFor of its own; only the first is ever connected to. */
	const numbered = (accounts: NamedSettings[]): Record<string, string> =>
		Object.fromEntries(
			accounts.flatMap(({ name, ...settings }, i): string[][] => [
				[`IMAP_${i + 1}_NAME`, name],
				...Object.entries(settings).map(([key, value]) => [`IMAP_${i + 1}_${key.replace(/^IMAP_/, "")}`, value]),
			]),
		);
	const work = (extra?: Record<string, string>): NamedSettings => ({
		name: "work",
		...envFor(port, { SMTP_USER: "alias@example.com", ...extra }),
	});
	const home = (): NamedSettings => ({
		name: "home",
		...envFor(1, { IMAP_HOST: "home.invalid", IMAP_USER: "Box@Home.example", IMAP_PASSWORD: "pw-home" }),
		EMAIL_FROM: "My Home <me@home.example>",
	});
	// A login that isn't an address, and no EMAIL_FROM: this account adds nothing.
	const side = (): NamedSettings => {
		const { EMAIL_FROM: _, ...settings } = envFor(1, { IMAP_HOST: "side.invalid", IMAP_USER: "jsmith" });
		return { name: "side", ...settings };
	};

	before(async () => {
		const storage = PLAIN.storage();
		storage.INBOX = {
			messages: [
				msg("one", 1, "Alice <alice@example.com>", ["To: me@example.com"]),
				msg("two", 2, "My Home <ME@home.example>", ["To: alice@example.com", answers("one")]),
				msg("three", 3, "jsmith-friend@example.com"),
				msg("four", 4, "Bob <bob@example.com>", [
					"To: Me <me@example.com>, My Home <Me@Home.example>, carol@example.com",
					"Cc: ALIAS@example.com, box@home.example, jsmith@example.com",
				]),
				msg("five", 5, "Dan <dan@example.com>", ["Reply-To: Me@Home.example, me@example.com", answers("three")]),
				msg("six", 6, "box@HOME.example", ["To: me@example.com"]),
			],
		};
		imap = hoodiecrow({ storage, plugins: [recordCommands(["UID SEARCH"], searches)] });
		await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
		port = imap.address().port;
		smtp = await startSmtp();
		mcp = await connectMcp(numbered([work(sendEnv(smtp)), home(), side()]));
	});
	after(async () => {
		await mcp?.close();
		if (smtp) await close(smtp.server);
		if (imap) await close(imap);
	});

	it("an account's config has the others' addresses, once each, and nothing else of them", () => {
		const { accounts } = loadConfig(numbered([work(), home(), side(), { ...home(), name: "twin" }])) as ServerConfig;
		assert.deepEqual(
			accounts.map((a) => a.otherOwnAddresses),
			[
				["me@home.example", "box@home.example"],
				["me@example.com", "alias@example.com", "me@home.example", "box@home.example"],
				["me@example.com", "alias@example.com", "me@home.example", "box@home.example"],
				["me@example.com", "alias@example.com", "me@home.example", "box@home.example"],
			],
		);
		assert.doesNotMatch(JSON.stringify(accounts[0]), /home\.invalid|side\.invalid|pw-home|jsmith|My Home/);
		assert.equal("otherOwnAddresses" in loadConfig(envFor(1)), false, "one account: nothing is added");
	});

	it("unanswered leaves out the other account's mail, and the search names only the account's own addresses", async () => {
		searches.length = 0;
		const res = await call(mcp, "list_emails", { account: "work", unanswered: true, previews: false });
		assert.deepEqual(uids(res), [5, 4, 3, 1]);
		assert.equal(res.total_matches, 4);
		const froms = [...searches.join("\n").matchAll(/FROM "?([^\s")]+)/g)].map((m) => m[1]);
		assert.deepEqual(froms, ["me@example.com", "alias@example.com"], "no other account's address (D55)");
		const found = await call(mcp, "search_emails", {
			account: "work",
			unanswered: true,
			subject: "o",
			previews: false,
		});
		assert.deepEqual(uids(found), [4, 1]);
	});

	it("one account: the search names its own addresses only, as before", async () => {
		const single = await connectMcp(envFor(port, { SMTP_USER: "alias@example.com" }));
		try {
			searches.length = 0;
			const res = await call(single, "list_emails", { unanswered: true, previews: false });
			assert.deepEqual(uids(res), [6, 5, 4, 3, 2, 1]);
			assert.equal(searches.length, 1);
			assert.match(
				searches[0] as string,
				/^\S+ UID SEARCH UNANSWERED UNDRAFT NOT \(?OR FROM "?me@example\.com"? FROM "?alias@example\.com"?\)?\s*$/,
			);
			assert.match(
				(await call(single, "create_draft", { reply_to_uid: 1, body: "x" })).error,
				/a newer one from someone else is UID 2 in "INBOX"/,
			);
		} finally {
			await single.close();
		}
	});

	it("20 accounts with two or three addresses each: one search, with the account's own two", async () => {
		const many = Array.from({ length: 19 }, (_, i) => ({
			name: `n${i}`,
			...envFor(1, { IMAP_USER: `login${i}@${"d".repeat(60)}.example`, SMTP_USER: `smtp${i}@many.example` }),
			EMAIL_FROM: `from${i}@many.example`,
		}));
		const client = await connectMcp(numbered([{ ...work(), IMAP_USER: "testuser" }, ...many]));
		try {
			searches.length = 0;
			assert.deepEqual(
				uids(await call(client, "list_emails", { account: "work", unanswered: true, previews: false })),
				[6, 5, 4, 3, 2, 1],
			);
			assert.equal(searches.length, 1);
			assert.equal(searches[0]?.match(/FROM /g)?.length, 2);
		} finally {
			await client.close();
		}
	});

	it("a refused search's error names no address, even when the server repeats the command", async () => {
		const echo = (server: MockImapServer): void =>
			server.setCommandHandler("UID SEARCH", (connection, parsed, data, callback) => {
				const text = { type: "TEXT", value: `Can't do ${String(data).trim()}` };
				connection.send({ tag: parsed.tag, command: "NO", attributes: [text] }, "UID SEARCH", parsed, data);
				callback();
			});
		const server = hoodiecrow({ storage: PLAIN.storage(), plugins: [echo] });
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		let client: Client | undefined;
		try {
			client = await connectMcp(numbered([{ ...work(), IMAP_PORT: String(server.address().port) }, home()]));
			for (const account of ["work", ["work"]]) {
				const res = await call(client, "list_emails", { account, unanswered: true });
				assert.match(JSON.stringify(res), /The server refused to search/);
				assert.doesNotMatch(JSON.stringify(res), /home\.example/i);
			}
		} finally {
			await client?.close();
			await close(server);
		}
	});

	/** The To and Cc addresses of the newest draft. */
	const lastDraft = async (): Promise<(string | undefined)[][]> => {
		const { parsed } = (await inspect(port, PLAIN.drafts)).at(-1) as InspectedMessage;
		// mailparser gives a list for a header that is there more than once, and a draft has each once.
		const fields = [parsed.to, parsed.cc] as (AddressObject | undefined)[];
		return fields.map((field) => (field?.value ?? []).map((a) => a.address));
	};

	it("a reply isn't refused because the owner wrote last from another account, and goes to the sender only", async () => {
		const draft = await call(mcp, "create_draft", { account: "work", reply_to_uid: 1, body: "x" });
		assert.ok(!draft.error, draft.error);
		assert.equal(draft.reply_to_latest, "checked");
		assert.deepEqual(await lastDraft(), [["alice@example.com"], []]);
		const sent = await call(mcp, "send_email", { account: "work", reply_to_uid: 1, body: "x" });
		assert.equal(sent.reply_to_latest, "checked");
		assert.deepEqual(
			smtp.received.at(-1)?.envelope.rcptTo.map((r) => r.address),
			["alice@example.com"],
		);
	});

	it("reply_all keeps the owner's other address in To and Cc, and leaves out only the account's own", async () => {
		const res = await call(mcp, "create_draft", { account: "work", reply_to_uid: 4, reply_all: true, body: "x" });
		assert.ok(!res.error, res.error);
		assert.deepEqual(await lastDraft(), [
			["bob@example.com", "Me@home.example", "carol@example.com"],
			["box@home.example", "jsmith@example.com"],
		]);
	});

	it("a reply to mail from the other account goes to it", async () => {
		const res = await call(mcp, "create_draft", { account: "work", reply_to_uid: 6, body: "x" });
		assert.ok(!res.error, res.error);
		assert.deepEqual(await lastDraft(), [["box@home.example"], []]);
	});

	it("a refusal still names the other account's address as where a reply would go", async () => {
		const res = await call(mcp, "create_draft", { account: "work", reply_to_uid: 3, body: "x" });
		assert.match(res.error, /a newer one from someone else is UID 5 in "INBOX"/);
		assert.match(
			res.error,
			/A reply to it would go to "Me@Home\.example" \(its Reply-To, which differs from its From\)\./,
		);
	});
});

// D55: the owner's other accounts' addresses are never sent to a mail server, so their mail is left out here (matchScan).
for (const sort of [false, true]) {
	describe(`unanswered with several accounts${sort ? ", with SORT" : ""}: the other accounts' mail is left out here, and no server is told of it (B67, D55)`, () => {
		const HOME: [string, string, string] = ["Home <Me@Home.example>", "box@HOME.example", "zoë@home.example"];
		const commands: string[] = [];
		const base = mkdtempSync(join(tmpdir(), "imap-mcp-others-"));
		let imap: MockImapServer;
		let config: ServerConfig;
		const clients: Client[] = [];

		const pdf = [
			"MIME-Version: 1.0",
			'Content-Type: multipart/mixed; boundary="b"',
			"",
			"--b",
			"Content-Type: text/plain",
			"",
			"text",
			"--b",
			'Content-Type: application/pdf; name="a.pdf"',
			'Content-Disposition: attachment; filename="a.pdf"',
			"",
			"JVBERi0=",
			"--b--",
			"",
		].join("\r\n");
		/** Message i: from `from`, arrived at at(i), with an attachment when `file`. */
		const mail = (
			i: number,
			from: string,
			{ file = false, headers = [] }: { file?: boolean; headers?: string[] } = {},
		): MockMessage => ({
			raw: [
				`From: ${from}`,
				`Subject: m${i}`,
				`Message-ID: <m${i}@example.com>`,
				...headers,
				file ? pdf : "\r\ntext\r\n",
			].join("\r\n"),
			internaldate: at(i),
		});
		const stranger = (i: number): string => `s${i}@example.net`;

		/** The server's config: `work` on the mock, `home` and `side` elsewhere, never connected to. */
		const several = (port: number, extra: Record<string, string> = {}): ServerConfig => {
			const accounts = {
				work: envFor(port),
				home: { ...envFor(1, { IMAP_USER: "Box@Home.example", SMTP_USER: "zoë@home.example" }), EMAIL_FROM: HOME[0] },
			};
			const numbered = Object.entries(accounts).flatMap(([name, settings], i): string[][] => [
				[`IMAP_${i + 1}_NAME`, name],
				...Object.entries(settings).map(([key, value]) => [`IMAP_${i + 1}_${key.replace(/^IMAP_/, "")}`, value]),
			]);
			return loadConfig({ ...Object.fromEntries(numbered), ...extra }) as ServerConfig;
		};
		/** A client whose accounts check at most `limit` messages a call. */
		const connect = async (limit: number): Promise<Client> => {
			const limited = { ...config, accounts: config.accounts.map((a) => ({ ...a, attachmentScanLimit: limit })) };
			clients.push(await connectConfig(limited));
			return clients.at(-1) as Client;
		};
		const list = (client: Client, args: ToolArgs): Promise<Reply<"list_emails">> =>
			call(client, "list_emails", { account: "work", unanswered: true, previews: false, ...args });
		const search = (client: Client, args: ToolArgs): Promise<Reply<"search_emails">> =>
			call(client, "search_emails", { account: "work", unanswered: true, previews: false, ...args });

		before(async () => {
			const storage = LAYOUTS.plain.storage() as LayoutStorage;
			// INBOX, UIDs 1 to 30: every third from a stranger (3, 6 ... 30), the others from the home account.
			storage.INBOX.messages = Array.from({ length: 30 }, (_, n) =>
				(n + 1) % 3
					? mail(n + 1, HOME[n % 3] as string, { file: true })
					: mail(n + 1, stranger(n + 1), { file: (n + 1) % 2 === 0 }),
			);
			// Old: arrived after INBOX's, in the reverse of the UID order: UID 1 is the newest.
			storage["INBOX."].folders.Old = {
				messages: Array.from({ length: 6 }, (_, n) => mail(60 - n, n % 2 ? HOME[0] : stranger(60 - n))),
			} as LayoutFolder;
			delete (storage["INBOX."].folders as Partial<LayoutFolder["folders"]>).Odd;
			const record = recordCommands(["UID SEARCH", "UID SORT", "UID FETCH"], commands);
			imap = hoodiecrow({ storage, plugins: [...(sort ? ["SORT"] : []), record] });
			await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
			config = several(imap.address().port, { IMAP_STATE_DIR: join(base, "state") });
			assert.deepEqual(validateConfig(config), []);
		});
		after(async () => {
			for (const client of clients) await client.close();
			if (imap) await close(imap);
			rmSync(base, { recursive: true, force: true });
		});

		it("limit is filled past the other account's mail, and total_matches counts only what may be listed", async () => {
			const mcp = await connect(2000);
			commands.length = 0;
			const res = await list(mcp, { limit: 4 });
			assert.deepEqual(uids(res), [30, 27, 24, 21]);
			assert.equal(res.total_matches, 10);
			assert.ok(!("scanned" in res));
			assert.equal(commands.length, 3, "one SEARCH, one FETCH of the envelopes, one of the messages listed");
			assert.doesNotMatch(commands.join("\n"), /home|CHARSET/i, "nor does an address outside ASCII change the search");
			const compact = await list(mcp, { limit: 4, format: "compact" });
			assert.equal(compact.total_matches, 10);
			assert.deepEqual(
				compact.lines.map((line) => Number(line.split("\t")[0])),
				[30, 27, 24, 21],
			);
			const all = await call(mcp, "list_emails", { account: ["work"], unanswered: true, previews: false, limit: 100 });
			const [work] = all.accounts as [Entry];
			assert.deepEqual(uids(work), [30, 27, 24, 21, 18, 15, 12, 9, 6, 3]);
			assert.equal(work.total_matches, 10);
		});

		it("exactly as many matches as may be checked: total_matches; one more: scanned instead, limit still filled", async () => {
			const exact = await list(await connect(30), { limit: 4 });
			assert.deepEqual([uids(exact), exact.total_matches, exact.scanned], [[30, 27, 24, 21], 10, undefined]);
			const over = await list(await connect(29), { limit: 4 });
			assert.deepEqual(uids(over), [30, 27, 24, 21]);
			assert.ok(!("total_matches" in (over as object)), "a total it doesn't know is never given");
			assert.equal(over.scanned, 29);
			assert.ok(!("scan_limit_reached" in over), "limit was filled");
		});

		it("the bound reached before limit are found says so", async () => {
			const mcp = await connect(7);
			for (const res of [await list(mcp, { limit: 4 }), await search(mcp, { limit: 4 })]) {
				assert.deepEqual(uids(res), [30, 27, 24]);
				assert.deepEqual([res.scanned, res.scan_limit_reached, res.total_matches], [7, true, undefined]);
			}
		});

		it("all_folders: newest first by arrival over the folders, with the total of all", async () => {
			const res = await search(await connect(2000), { all_folders: true, limit: 5 });
			assert.deepEqual(
				res.messages.map((m) => m.subject),
				["m60", "m58", "m56", "m30", "m27"],
			);
			assert.equal(res.total_matches, 13);
			assert.ok(!res.folders_by_uid && !res.folders_not_scanned && !("scanned" in res), JSON.stringify(res));
		});

		it("all_folders, a later folder over what is left for the total: still in date order, scanned instead of a total", async () => {
			// INBOX's 30 are all checked; of the 33 only 3 are left for Old's 6, so Old is scanned until limit are found.
			const res = await search(await connect(33), { all_folders: true, limit: 2 });
			assert.deepEqual(
				res.messages.map((m) => m.subject),
				["m60", "m58"],
			);
			assert.deepEqual([res.scanned, res.total_matches, res.scan_limit_reached], [36, undefined, undefined]);
			assert.ok(!res.folders_by_uid && !res.folders_not_scanned, JSON.stringify(res));
		});

		it("new_only: more_new and total_matches count only what may be listed, below and above the bound", async () => {
			const file = join(base, "state", "state.json");
			const mcp = await connect(2000);
			assert.ok(!(await call(mcp, "list_emails", { account: "work", new_only: true, mark_checked: true })).error);
			const state = JSON.parse(readFileSync(file, "utf8")) as {
				accounts: { work: { folders: { INBOX: { last_uid: number } } } };
			};
			state.accounts.work.folders.INBOX.last_uid = 20;
			writeFileSync(file, JSON.stringify(state));
			const checked = async (client: Client, limit: number): Promise<unknown[]> => {
				const res = await list(client, { new_only: true, limit });
				return [uids(res), res.more_new, res.total_matches, res.scanned, res.scan_limit_reached];
			};
			// Above UID 20: 21, 24, 27 and 30 are strangers'.
			assert.deepEqual(await checked(mcp, 4), [[30, 27, 24, 21], undefined, 4, undefined, undefined]);
			assert.deepEqual(await checked(mcp, 3), [[27, 24, 21], true, 4, undefined, undefined], "the oldest limit");
			const low = await connect(9);
			assert.deepEqual(await checked(low, 2), [[24, 21], true, undefined, 9, undefined]);
			assert.deepEqual(
				await checked(low, 3),
				[[27, 24, 21], undefined, undefined, 9, true],
				"whether more are new isn't known",
			);
			rmSync(join(base, "state"), { recursive: true });
			const all = await list(mcp, { new_only: true, limit: 2 });
			assert.deepEqual([uids(all), all.first_check, all.total_matches, all.more_new], [[30, 27], true, 10, undefined]);
			const first = await list(low, { new_only: true, limit: 2 });
			assert.deepEqual([uids(first), first.first_check, first.scanned, first.more_new], [[30, 27], true, 9, undefined]);
		});

		it("all_folders past the bound: the folders taken by UID and those never reached are named", async () => {
			const res = await search(await connect(8), { all_folders: true, limit: 2 });
			// INBOX (30 matches) is over the bound and takes all 8 checks; Old has its turn no more.
			assert.deepEqual([res.scanned, res.scan_limit_reached, res.total_matches], [8, true, undefined]);
			assert.deepEqual(res.folders_by_uid, sort ? undefined : ["INBOX"]);
			assert.ok(res.folders_not_scanned.includes("INBOX.Old"), JSON.stringify(res.folders_not_scanned));
			assert.deepEqual(
				res.messages.map((m) => m.subject),
				["m30", "m27"],
			);
		});

		it("has_attachment with unanswered: both are checked, in one scan", async () => {
			const mcp = await connect(2000);
			commands.length = 0;
			const res = await search(mcp, { has_attachment: true, limit: 100 });
			assert.deepEqual(uids(res), [30, 24, 18, 12, 6]);
			assert.deepEqual([res.scanned, res.total_matches], [30, undefined]);
			assert.equal(commands.length, 3);
			assert.deepEqual(uids(await search(mcp, { has_attachment: false, limit: 2 })), [27, 21]);
		});

		it("without unanswered, and for an address that is both accounts' own, nothing more is fetched", async () => {
			const mcp = await connect(2000);
			commands.length = 0;
			const res = await list(mcp, { unanswered: false, limit: 2 });
			assert.deepEqual([uids(res), res.total_matches, commands.length], [[30, 29], 30, 2]);
			commands.length = 0;
			assert.equal((await search(mcp, { unanswered: false, has_attachment: true, limit: 1 })).scanned, 30);
			assert.ok(!/ENVELOPE/i.test(commands[1] as string), `the scan reads only what it checks: ${commands[1]}`);
			const [own] = config.accounts as [AccountConfig];
			const twin = { ...config, accounts: [{ ...own, otherOwnAddresses: ["me@example.com"] }] };
			clients.push(await connectConfig(twin));
			commands.length = 0;
			assert.equal(
				(await call(clients.at(-1) as Client, "list_emails", { unanswered: true, previews: false })).total_matches,
				30,
			);
			assert.equal(commands.length, 2);
		});
	});
}

describe("by itself the server names another account's address in no command, whatever the tool (B67, D55)", () => {
	it("every tool, with every byte each server got", async () => {
		const root = mkdtempSync(join(tmpdir(), "imap-mcp-private-"));
		type Name = "work" | "home";
		const got: Record<Name, Buffer[]> = { work: [], home: [] };
		const listen = (server: Server, name: Name): Server =>
			server.on("connection", (socket) => socket.on("data", (d) => got[name].push(d)));
		const servers: Partial<Record<Name, MockImapServer>> = {};
		const smtps: Partial<Record<Name, CapturingSmtp>> = {};
		let mcp: Client | undefined;
		try {
			const env: Record<string, string> = { IMAP_STATE_DIR: join(root, "state") };
			const addresses: Record<Name, [from: string, smtpUser: string, user: string]> = {
				work: ["me@work.example", "smtp@work.example", "login@work.example"],
				home: ["me@home.example", "smtp@home.example", "login@home.example"],
			};
			for (const [i, name] of (["work", "home"] as const).entries()) {
				const other = name === "work" ? "home" : "work";
				const [from, smtpUser, user] = addresses[name];
				const password = `pw-${randomUUID()}`;
				const line = (id: string, sender: string, more = ""): string =>
					`From: ${sender}\r\nTo: ${from}\r\nSubject: ${id}\r\nMessage-ID: <${id}@example.com>\r\n${more}`;
				const file =
					'MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nhi\r\n' +
					'--b\r\nContent-Type: application/pdf; name="a.pdf"\r\nContent-Disposition: attachment; filename="a.pdf"\r\n\r\nJVBERi0=\r\n--b--\r\n';
				const storage = LAYOUTS.plain.storage();
				const raws = [
					line("q1", "ann@example.net", file),
					// The owner's answer from the other account: newerInThread and get_thread read it, unanswered leaves it out.
					line("q2", addresses[other][0], "In-Reply-To: <q1@example.com>\r\n\r\nmine\r\n"),
					line("q3", "bob@example.net", "\r\nhi\r\n"),
					line("q4", "cat@example.net", "\r\nhi\r\n"),
				];
				storage.INBOX = { messages: raws.map((raw, n) => ({ raw, internaldate: at(n) })) };
				const server = hoodiecrow({ storage, plugins: ["UIDPLUS"], users: { [user]: { password } } });
				await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
				servers[name] = server;
				listen(server.server, name);
				const smtp = await startSmtp();
				smtps[name] = smtp;
				listen(smtp.server.server, name);
				const attachmentDir = join(root, name);
				mkdirSync(attachmentDir);
				const settings = {
					...envFor(server.address().port, { IMAP_USER: user, IMAP_PASSWORD: password }),
					...sendEnv(smtp),
					SMTP_USER: smtpUser,
					EMAIL_FROM: `Me <${from}>`,
					ALLOW_PERMANENT_DELETE: "true",
					ATTACHMENT_DIR: attachmentDir,
				};
				env[`IMAP_${i + 1}_NAME`] = name;
				for (const [key, value] of Object.entries(settings)) env[`IMAP_${i + 1}_${key.replace(/^IMAP_/, "")}`] = value;
			}
			const config = loadConfig(env);
			assert.deepEqual(validateConfig(config), []);
			const client = await connectConfig(config);
			mcp = client;
			const called = new Set<string>();
			const run = async <Tool extends ToolName>(tool: Tool, args: ToolArgs): Promise<Reply<Tool>> => {
				called.add(tool);
				const res = await call(client, tool, args);
				assert.ok(!res.error, `${tool}: ${res.error}`);
				return res;
			};
			for (const listing of [{}, { new_only: true }, { format: "compact" }, { hide_automated: true }]) {
				const res = await run("list_emails", { account: "all", unanswered: true, ...listing });
				assert.deepEqual(
					(res as unknown as AcrossReply<"list_emails">).accounts.map((a) => a.total_matches),
					[3, 3],
				);
			}
			for (const more of [{}, { all_folders: true }, { has_attachment: true }]) {
				await run("search_emails", { account: "all", unanswered: true, ...more });
			}
			await run("list_folders", { account: "all" });
			await run("sender_stats", { account: "all" });
			await run("check_account", { account: "all" });
			for (const account of ["work", "home"]) {
				await run("get_email", { account, uid: 1 });
				assert.equal((await run("get_thread", { account, uid: 1 })).total, 2);
				const reply = { account, reply_to_uid: 1, reply_all: true, body: "x" };
				assert.equal((await run("send_email", reply)).reply_to_latest, "checked");
				const { uid } = await run("create_draft", reply);
				await run("list_drafts", { account });
				await run("get_draft", { account, uid });
				const updated = await run("update_draft", { account, uid, body: "y" });
				await run("send_draft", { account, uid: updated.new_uid });
				await run("download_attachment", { account, uid: 1 });
				await run("save_email", { account, uid: 1 });
				await run("list_attachments", { account });
				await run("mark_email", { account, uid: 3, seen: true });
				await run("move_email", { account, uid: 3, target_folder: "INBOX.Trash" });
				await run("delete_email", { account, uid: 4, permanent: true });
				await run("create_folder", { account, path: "INBOX.New" });
				await run("copy_email", { account, uid: 1, target_folder: "INBOX.New" });
			}
			const { tools } = await client.listTools();
			assert.deepEqual([...called].sort(), tools.map((t) => t.name).sort(), "every tool was called");
			for (const name of ["work", "home"] as const) {
				const sent = Buffer.concat(got[name]).toString("latin1");
				assert.match(sent, /UID SEARCH/i);
				assert.match(sent, /RCPT TO/i);
				assert.ok(sent.toLowerCase().includes(addresses[name][0]), "its own address is there");
				for (const address of addresses[name === "work" ? "home" : "work"])
					assert.ok(!sent.toLowerCase().includes(address), `${name}'s server was sent ${address}`);
				assert.ok(!sent.toLowerCase().includes(name === "work" ? "home.example" : "work.example"));
			}
		} finally {
			await mcp?.close();
			for (const { server } of Object.values(smtps)) await close(server);
			for (const server of Object.values(servers)) await close(server);
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("the reply check orders a message that arrived in the same second (2.3 audit, RS4)", () => {
	let imap: MockImapServer;
	let mcp: Client;
	const nine = new Date(Date.UTC(2026, 11, 14, 9));
	const raw = (from: string, id: string, extra = ""): string =>
		`From: ${from}\r\nTo: me@example.com\r\nSubject: ${extra ? "Re: " : ""}tie ${id}\r\nMessage-ID: <${id}@example.com>\r\n${extra}\r\ntext\r\n`;
	before(async () => {
		const storage = LAYOUTS.plain.storage() as LayoutStorage;
		// INBOX 1 and its reply 2 in the same second; INBOX 3, and Carol's reply to it in Sent, in the same second too.
		storage.INBOX.messages = [
			{ raw: raw("Alice <alice@example.com>", "same-a"), internaldate: nine },
			{ raw: raw("Bob <bob@example.com>", "same-b", "In-Reply-To: <same-a@example.com>\r\n"), internaldate: nine },
			{ raw: raw("Alice <alice@example.com>", "cross-a"), internaldate: nine },
		];
		storage["INBOX."].folders.Sent.messages = [
			{
				raw: raw("Carol <carol@example.com>", "cross-b", "In-Reply-To: <cross-a@example.com>\r\n"),
				internaldate: nine,
			},
		];
		imap = hoodiecrow({ storage, plugins: LAYOUTS.plain.plugins });
		await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
		mcp = await connectMcp(envFor(imap.address().port));
	});
	after(async () => {
		await mcp?.close();
		if (imap) await close(imap);
	});

	it("in one folder the higher UID is newer: a reply to UID 1 is refused, one to UID 2 is checked", async () => {
		assert.match(
			(await call(mcp, "create_draft", { reply_to_uid: 1, body: "x" })).error,
			/a newer one from someone else is UID 2 in "INBOX"/,
		);
		const res = await call(mcp, "create_draft", { reply_to_uid: 2, body: "x" });
		assert.ok(!res.error, res.error);
		assert.equal(res.reply_to_latest, "checked");
	});

	it('across folders the tie can\'t be ordered: the reply goes ahead "not checked", naming it', async () => {
		const res = await call(mcp, "create_draft", { reply_to_uid: 3, body: "x" });
		assert.ok(!res.error, res.error);
		assert.equal(
			res.reply_to_latest,
			'not checked: UID 1 in "INBOX.Sent" arrived in the same second as this message, in another folder, so which is newer can\'t be told',
		);
	});
});

describe("gmail layout with X-GM-EXT-1: a newer draft in the thread is not a newer message (2.3 audit, CO6)", () => {
	let imap: MockImapServer;
	let mcp: Client;
	const day = (d: number): Date => new Date(Date.UTC(2026, 8, d, 12));
	const msg = (id: string, from: string, d: number, extra = ""): MockMessage => ({
		raw: `From: ${from}\r\nTo: me@example.com\r\nSubject: ${extra ? "Re: " : ""}plan\r\nMessage-ID: <${id}@example.com>\r\n${extra}\r\ntext of ${id}\r\n`,
		internaldate: day(d),
		"X-GM-THRID": "910",
	});
	const a = msg("d-a", "Alice <alice@example.com>", 1);
	// A draft saved by another client, From an alias that isn't one of the owner's addresses: never "someone else".
	const draft = {
		...msg("d-b", "Me Alias <alias2@example.com>", 2, "In-Reply-To: <d-a@example.com>\r\n"),
		flags: ["\\Draft", "\\Seen"],
	};
	before(async () => {
		const storage = LAYOUTS.gmail.storage() as LayoutStorage;
		storage.INBOX.messages = [{ ...a }];
		const gmail = storage[""].folders["[Gmail]"].folders;
		gmail.Drafts.messages = [{ ...draft }];
		gmail["All Mail"] = { "special-use": "\\All", messages: [{ ...a }, { ...draft }] } as LayoutFolder;
		imap = hoodiecrow({ storage, plugins: [...LAYOUTS.gmail.plugins, "X-GM-EXT-1"] });
		await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
		mcp = await connectMcp(envFor(imap.address().port));
	});
	after(async () => {
		await mcp?.close();
		if (imap) await close(imap);
	});

	it("a reply to the thread's only received message is checked, the draft in All Mail left out", async () => {
		const res = await call(mcp, "create_draft", { reply_to_uid: 1, body: "x" });
		assert.ok(!res.error, res.error);
		assert.equal(res.reply_to_latest, "checked");
	});
});

// B93: what the messages checked here cost, seen in what each folder's FETCHes ask for: one call's folders share the budget
// (attachmentScanLimit), the checks for a total have their own, and without SORT the dates come off the budget.
for (const sort of [false, true]) {
	describe(`all_folders${sort ? ", with SORT" : ""}: what each folder's checks take off the call's budget (B93)`, () => {
		/** A folder of `n` strangers' messages without an attachment, UID 1 the oldest or, `reversed`, the newest. */
		const folder = (n: number, reversed = false): MockMessage[] =>
			Array.from({ length: n }, (_, i) => ({
				raw: `From: s${i}@example.net\r\nSubject: c${i}\r\nMessage-ID: <${randomUUID()}@example.com>\r\n\r\nx\r\n`,
				internaldate: at(reversed ? n - i : i),
			}));

		/**
		 * One search_emails with all_folders on a server with the folders INBOX, A and B, searched in that order.
		 *
		 * @param folders Each folder's messages.
		 * @param budget The most messages the call may check (attachmentScanLimit).
		 * @param args The call's other arguments; limit is 2 without one.
		 * @param options `refused`: the server answers the first FETCH, INBOX's, with NO.
		 * @return A promise of the result and of each FETCH as "<folder> <UIDs> <fields>", without those of the messages
		 *   listed.
		 */
		async function checks(
			folders: { INBOX: MockMessage[]; A: MockMessage[]; B: MockMessage[] },
			budget: number,
			args: ToolArgs,
			{ refused = false } = {},
		): Promise<{ res: Reply<"search_emails">; fetches: string[] }> {
			const commands: string[] = [];
			let refuseNext = refused;
			const refuseFirst = refuse("UID FETCH", () => {
				const now = refuseNext;
				refuseNext = false;
				return now;
			});
			const imap = hoodiecrow({
				storage: {
					INBOX: { messages: folders.INBOX },
					"": { separator: "/", folders: { A: { messages: folders.A }, B: { messages: folders.B } } },
				},
				plugins: [...(sort ? ["SORT"] : []), refuseFirst, recordCommands(["EXAMINE", "UID FETCH"], commands)],
			});
			let mcp: Client | undefined;
			try {
				await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
				const config = loadConfig(envFor(imap.address().port)) as AccountConfig;
				mcp = await connectConfig({ ...config, attachmentScanLimit: budget, otherOwnAddresses: ["me@home.example"] });
				const res = await call(mcp, "search_emails", { all_folders: true, limit: 2, previews: false, ...args });
				assert.ok(!res.error, res.error);
				let open = "";
				const fetches: string[] = [];
				for (const command of commands) {
					const examined = / EXAMINE "?([^"]+)"?$/i.exec(command);
					if (examined) open = examined[1] as string;
					const [, uidSet, fields] = / UID FETCH (\S+) \(UID ([^)]+)\)/i.exec(command) ?? [];
					// The rows of the messages listed ask for the flags too.
					if (fields && !fields.includes("FLAGS")) fetches.push(`${open} ${uidSet} ${fields}`);
				}
				return { res, fetches };
			} finally {
				await mcp?.close();
				await close(imap);
			}
		}

		it("unanswered: a folder checked in full for the total leaves the next one the whole budget", async () => {
			// INBOX's 4 are all the checks there are for a total. The budget is still 4: A's newest 4 take it, and B gets none.
			const folders = { INBOX: folder(4), A: folder(6), B: folder(1) };
			const { res, fetches } = await checks(folders, 4, { unanswered: true, limit: 5 });
			assert.deepEqual(fetches, ["INBOX 1:4 ENVELOPE", "A 3:6 ENVELOPE"]);
			assert.deepEqual([res.scanned, res.scan_limit_reached, res.folders_not_scanned], [8, true, ["B"]]);
		});

		it("unanswered: a total's checks are paid for though their FETCH is refused, and no later folder has a total again", async () => {
			// INBOX leaves 1 check for a total, too few for A's 2. B's 1 would fit, but a total without A's is none.
			const folders = { INBOX: folder(4), A: folder(2), B: folder(1) };
			const { res, fetches } = await checks(folders, 5, { unanswered: true }, { refused: true });
			assert.deepEqual(fetches, ["INBOX 1:4 ENVELOPE", "A 1:2 ENVELOPE", "B 1 ENVELOPE"]);
			assert.deepEqual([res.scanned, res.total_matches, res.scan_limit_reached], [3, undefined, undefined]);
			assert.deepEqual([res.folders_failed?.map((f) => f.folder), res.folders_searched], [["INBOX"], ["A", "B"]]);
		});

		it("has_attachment: without SORT a folder's dates come off the budget too, while they leave limit checks", async () => {
			const folders = { INBOX: folder(8), A: folder(4, true), B: folder(3) };
			// INBOX: 8 dates and 8 checks. Of 22 that leaves 6: A's 4 dates and limit's 2 checks, its newest by arrival.
			const fits = await checks(folders, 22, { has_attachment: true });
			assert.deepEqual(
				fits.fetches,
				sort
					? ["INBOX 1:8 BODYSTRUCTURE", "A 1:4 BODYSTRUCTURE", "B 1:3 BODYSTRUCTURE"]
					: ["INBOX 1:8 INTERNALDATE", "INBOX 1:8 BODYSTRUCTURE", "A 1:4 INTERNALDATE", "A 1:2 BODYSTRUCTURE"],
			);
			assert.deepEqual(
				[fits.res.scanned, fits.res.folders_by_uid, fits.res.folders_not_scanned],
				sort ? [15, undefined, undefined] : [10, undefined, ["B"]],
			);
			// One less: no dates of A, whose 4 are checked by UID, and 1 check is left for B's 3.
			const over = await checks(folders, 21, { has_attachment: true });
			assert.deepEqual(
				over.fetches,
				sort
					? fits.fetches
					: ["INBOX 1:8 INTERNALDATE", "INBOX 1:8 BODYSTRUCTURE", "A 1:4 BODYSTRUCTURE", "B 3 BODYSTRUCTURE"],
			);
			assert.deepEqual(
				[over.res.scanned, over.res.folders_by_uid, over.res.scan_limit_reached],
				sort ? [15, undefined, undefined] : [13, ["A", "B"], true],
			);
		});

		it("has_attachment: a folder with at most limit matches needs no dates, and is by UID only when the budget can't check them all", async () => {
			// Without SORT INBOX takes 3 dates and 3 checks. Of 8 that leaves A's 2 checks, of 7 one too few.
			const folders = { INBOX: folder(3), A: folder(2, true), B: folder(1) };
			for (const [budget, uids, byUid] of [
				[8, "1:2", undefined],
				[7, "2", ["A"]],
			] as const) {
				const { res, fetches } = await checks(folders, budget, { has_attachment: true });
				assert.deepEqual(
					fetches,
					sort
						? ["INBOX 1:3 BODYSTRUCTURE", "A 1:2 BODYSTRUCTURE", "B 1 BODYSTRUCTURE"]
						: ["INBOX 1:3 INTERNALDATE", "INBOX 1:3 BODYSTRUCTURE", `A ${uids} BODYSTRUCTURE`],
				);
				assert.deepEqual([res.folders_by_uid, res.folders_not_scanned], sort ? [undefined, undefined] : [byUid, ["B"]]);
			}
		});

		it("has_attachment: what a refused FETCH asked for is off the budget, but not counted as scanned", async () => {
			// The FETCH refused is INBOX's of the 4 dates, or with SORT of the 4 structures. Either leaves 2 of the 6.
			const folders = { INBOX: folder(4), A: folder(4), B: folder(1) };
			const { res, fetches } = await checks(folders, 6, { has_attachment: true }, { refused: true });
			assert.deepEqual(fetches, [`INBOX 1:4 ${sort ? "BODYSTRUCTURE" : "INTERNALDATE"}`, "A 3:4 BODYSTRUCTURE"]);
			assert.deepEqual([res.scanned, res.scan_limit_reached, res.folders_not_scanned], [2, true, ["B"]]);
			assert.deepEqual([res.folders_failed?.map((f) => f.folder), res.folders_searched], [["INBOX"], ["A"]]);
		});
	});
}
