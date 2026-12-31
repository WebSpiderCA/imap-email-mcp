// get_thread: by message IDs, References and subject, and by X-GM-THRID in Gmail's All Mail; its bounds.
// End-to-end: the MCP server runs in-process against a mock IMAP server (hoodiecrow-imap)
// and a capturing SMTP server (smtp-server). Two IMAP layouts are covered:
//   gmail - "/" separator, [Gmail]/... special-use folders, UIDPLUS and MOVE
//   plain - "." separator, INBOX.Drafts/Sent/Trash, no SPECIAL-USE, UIDPLUS or MOVE
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { replyableId } from "../src/lib/messageIds.ts";
import type { ToolArgs } from "../src/types/index.ts";
import type {
	CommandHandler,
	ImapItem,
	MockConnection,
	MockFolder,
	MockImapServer,
	MockMessage,
	MockPlugin,
	MockStorage,
} from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor, type ListedTool, type Reply, sendEnv } from "./support/mcp.ts";
import {
	type CapturingSmtp,
	hoodiecrow,
	inspect,
	type LayoutFolder,
	type LayoutName,
	LAYOUTS,
	type LayoutStorage,
	MUTATING_COMMANDS,
	recordCommands,
	refuse,
	startSmtp,
} from "./support/mocks.ts";

/** get_thread's result, and a message of it. */
type Thread = Reply<"get_thread">;
type ThreadMessage = Thread["messages"][number];

/** What a message (threadMsg) has besides the usual; `extra` are more header lines. */
type MessageOptions = { subject?: string; from?: string; extra?: string; body?: string };

/** withThreadServer's mailbox and plugins. */
type ThreadMailbox = { inbox?: MockMessage[]; sent?: MockMessage[]; plugins?: (string | MockPlugin)[] };

const threadDay = (d: number, h = 12): Date => new Date(Date.UTC(2026, 3, d, h));

const threadMsg = (
	id: string,
	{ subject = "plan", from = "alice@example.com", extra = "", body = `text of ${id}` }: MessageOptions = {},
): string =>
	`From: ${from}\r\nTo: me@example.com\r\nSubject: ${subject}\r\nMessage-ID: <${id}@example.com>\r\n${extra}\r\n${body}\r\n`;

const T_C = threadMsg("t-c", {
	subject: "Re: plan",
	extra: "In-Reply-To: <t-b@example.com>\r\nReferences: <t-a@example.com>\r\n <t-b@example.com>\r\n",
});

function threadStorage(layout: LayoutName): MockStorage {
	const storage = LAYOUTS[layout].storage();
	const L = LAYOUTS[layout];
	storage.INBOX = {
		messages: [
			{ raw: threadMsg("t-a"), internaldate: threadDay(1) },
			{ raw: T_C, internaldate: threadDay(3) },
			{ raw: threadMsg("t-x", { subject: "other" }), internaldate: threadDay(4) },
			{
				raw:
					'From: mallory@example.com\r\nSubject: Re: other\r\nMessage-ID: <q"uote@example.com>\r\n' +
					"References: <t-x@example.com> <bro\r\n ken@example.com> <back\\slash@example.com>\r\n\r\nodd ids\r\n",
				internaldate: threadDay(5),
			},
			{
				raw: threadMsg("s-r1", { subject: "Re: sent", extra: "In-Reply-To: <s-root@example.com>\r\n" }),
				internaldate: threadDay(8),
			},
			{
				raw: threadMsg("s-r2", {
					subject: "Re: sent",
					extra: "In-Reply-To: <s-r1@example.com>\r\nReferences: <s-root@example.com> <s-r1@example.com>\r\n",
				}),
				internaldate: threadDay(9),
			},
		],
	};
	const sent = [
		{
			raw: threadMsg("t-b", {
				subject: "Re: plan",
				from: "me@example.com",
				extra: "In-Reply-To: <t-a@example.com>\r\nReferences: <t-a@example.com>\r\n",
			}),
			flags: ["\\Seen"],
			internaldate: threadDay(2),
		},
		{ raw: T_C, internaldate: threadDay(3, 13) },
		{
			raw: threadMsg("s-root", { subject: "sent", from: "me@example.com" }),
			flags: ["\\Seen"],
			internaldate: threadDay(7),
		},
	];
	const archive: MockMessage[] = [
		{
			raw: threadMsg("t-d", { subject: "Re: plan", extra: "In-Reply-To: <t-a@example.com>\r\n" }),
			internaldate: threadDay(6),
		},
	];
	for (let i = 0; i < 60; i++) {
		const extra = i ? `In-Reply-To: <big-${i - 1}@example.com>\r\nReferences: <big-0@example.com>\r\n` : "";
		archive.push({
			raw: threadMsg(`big-${i}`, { subject: "big", extra }),
			internaldate: new Date(Date.UTC(2026, 4, 1, 0, i)),
		});
	}
	for (let i = 0; i < 7; i++) {
		const extra = i ? `In-Reply-To: <chain-${i - 1}@example.com>\r\n` : "";
		archive.push({
			raw: threadMsg(`chain-${i}`, { subject: "chain", extra }),
			internaldate: new Date(Date.UTC(2026, 5, 1, i)),
		});
	}
	const wide = Array.from({ length: 600 }, (_, i) => `<w-${i}@example.com>`).join("\r\n ");
	archive.push(
		{ raw: threadMsg("w-root", { subject: "wide" }), internaldate: threadDay(20) },
		{
			raw: threadMsg("w-reply", {
				subject: "Re: wide",
				extra: `References: ${wide}\r\n <w-root@example.com>\r\nIn-Reply-To: <w-root@example.com>\r\n`,
			}),
			internaldate: threadDay(21),
		},
		{ raw: "From: bob@example.com\r\nSubject: bare\r\n\r\nno ids\r\n", internaldate: threadDay(22) },
	);
	const set = (path: string, messages: MockMessage[]): void => {
		const [root, ...rest]: [string, ...string[]] =
			layout === "gmail" ? ["", ...path.split("/")] : ["INBOX.", path.slice("INBOX.".length)];
		let node: MockFolder | undefined = storage[root];
		for (const name of rest) node = node?.folders?.[name];
		(node as MockFolder).messages = messages;
	};
	set(L.sent, sent);
	set(L.archive, archive);
	return storage;
}

for (const layout of Object.keys(LAYOUTS) as LayoutName[]) {
	const L = LAYOUTS[layout];
	describe(`${layout} layout: get_thread by Message-ID, In-Reply-To and References (B15, D22, D30)`, () => {
		let imap: MockImapServer;
		let port: number;
		let smtp: CapturingSmtp;
		let mcp: Client;
		const commands: string[] = [];
		const searches: string[] = [];
		before(async () => {
			imap = hoodiecrow({
				storage: threadStorage(layout),
				plugins: [
					...L.plugins,
					recordCommands(["SELECT", ...MUTATING_COMMANDS], commands),
					recordCommands(["UID SEARCH", "SEARCH"], searches),
				],
			});
			await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
			port = imap.address().port;
			smtp = await startSmtp();
			mcp = await connectMcp(envFor(port, sendEnv(smtp)));
		});
		after(async () => {
			await mcp.close();
			await new Promise<void>((resolve) => smtp.server.close(resolve));
			await new Promise<void>((resolve) => imap.close(resolve));
		});
		const thread = async (args: ToolArgs): Promise<Thread> => {
			const res = await call(mcp, "get_thread", args);
			assert.ok(!res.error, res.error);
			return res;
		};
		const ids = (res: Thread): string[] => res.messages.map((m) => `${m.message_id} ${m.folder}`);

		it("is a read-only tool taking uid, folder, previews, and include_text with trim (B26)", async () => {
			const tool = (await mcp.listTools()).tools.find((t) => t.name === "get_thread") as ListedTool;
			assert.ok(tool, "get_thread is listed");
			assert.deepEqual(tool.annotations, { readOnlyHint: true });
			assert.deepEqual(Object.keys(tool.inputSchema.properties), ["uid", "folder", "previews", "include_text", "trim"]);
			assert.deepEqual(tool.inputSchema.required, ["uid"]);
			assert.match(tool.description, /only the message's folder, Sent and INBOX are searched/);
			assert.match((await call(mcp, "get_thread", { uid: "1:*" })).error, /uid/);
			assert.equal((await call(mcp, "get_thread", { uid: 999 })).error, 'Error: No message with UID 999 in "INBOX"');
		});

		it("finds a reply chain over INBOX and Sent from its first message and from its last, oldest first", async () => {
			const fromA = await thread({ uid: 1 });
			assert.equal(fromA.method, "headers");
			assert.deepEqual(fromA.folders_searched, ["INBOX", L.sent]);
			assert.equal(fromA.total, 3);
			assert.equal(fromA.truncated, undefined);
			assert.equal(fromA.links_not_followed, undefined);
			assert.deepEqual(ids(fromA), [
				`<t-a@example.com> INBOX`,
				`<t-b@example.com> ${L.sent}`,
				`<t-c@example.com> INBOX`,
			]);
			const [a, b, c] = fromA.messages as [ThreadMessage, ThreadMessage, ThreadMessage];
			assert.deepEqual(
				{
					uid: a.uid,
					subject: a.subject,
					from: a.from,
					seen: a.seen,
					flagged: a.flagged,
					has_attachments: a.has_attachments,
					preview: a.preview,
				},
				{
					uid: 1,
					subject: "plan",
					from: "alice@example.com",
					seen: false,
					flagged: false,
					has_attachments: false,
					preview: "text of t-a",
				},
			);
			assert.equal(a.in_reply_to, undefined);
			assert.equal(b.in_reply_to, "<t-a@example.com>");
			assert.equal(b.seen, true);
			assert.equal(c.uid, 2);
			const fromC = await thread({ uid: 2, previews: false });
			assert.deepEqual(ids(fromC), ids(fromA));
			assert.ok(
				fromC.messages.every((m) => !("preview" in m)),
				"previews: false leaves them out",
			);
		});

		it("lists a message in both folders once, the copy that arrived first, from whichever folder it starts (R2.2, SE1)", async () => {
			// C is in INBOX (arrived 12:00) and Sent (13:00), the same message: INBOX's copy from either folder, no flag.
			const fromB = await thread({ uid: 1, folder: L.sent });
			assert.deepEqual(fromB.folders_searched, [L.sent, "INBOX"]);
			assert.equal(fromB.total, 3);
			assert.deepEqual(ids(fromB), [
				`<t-a@example.com> INBOX`,
				`<t-b@example.com> ${L.sent}`,
				`<t-c@example.com> INBOX`,
			]);
			assert.ok(
				fromB.messages.every((m) => !("duplicate_message_id" in m)),
				"identical copies are not flagged",
			);
			assert.deepEqual(ids(await thread({ uid: 2, folder: L.sent })), ids(fromB), "from Sent's own copy of C too");
		});

		it("started from a sent message, finds its replies in INBOX (D30)", async () => {
			const res = await thread({ uid: 3, folder: L.sent });
			assert.equal(res.method, "headers");
			assert.deepEqual(res.folders_searched, [L.sent, "INBOX"]);
			assert.deepEqual(ids(res), [
				`<s-root@example.com> ${L.sent}`,
				`<s-r1@example.com> INBOX`,
				`<s-r2@example.com> INBOX`,
			]);
			assert.deepEqual(ids(await thread({ uid: 6 })), ids(res), "the same from the last reply");
		});

		it("does not search other folders: a reply to A in Archive is not found (D22)", async () => {
			const res = await thread({ uid: 1 });
			assert.ok(!ids(res).some((x) => x.startsWith("<t-d@")), "Archive is not searched");
			const fromD = await thread({ uid: 1, folder: L.archive });
			assert.deepEqual(fromD.folders_searched, [L.archive, L.sent, "INBOX"]);
			// From Archive: Archive, Sent and INBOX (D30); C is listed once, INBOX's copy, which arrived first (R2.2, SE1).
			assert.deepEqual(ids(fromD), [
				`<t-a@example.com> INBOX`,
				`<t-b@example.com> ${L.sent}`,
				`<t-c@example.com> INBOX`,
				`<t-d@example.com> ${L.archive}`,
			]);
		});

		it("follows at most 500 of the start message's IDs, its own Message-ID and In-Reply-To first", async () => {
			searches.length = 0;
			const res = await thread({ uid: 70, folder: L.archive, previews: false });
			assert.deepEqual(ids(res), [`<w-root@example.com> ${L.archive}`, `<w-reply@example.com> ${L.archive}`]);
			assert.equal(res.links_not_followed, true, "the IDs past 500 are said to be left");
			// One round: 500 IDs, ten to a search, in each of the three folders (B17: and one SUBJECT search in each).
			assert.equal(searches.filter((s) => / HEADER /.test(s)).length, 50 * 3);
			assert.equal(searches.filter((s) => / SUBJECT /.test(s)).length, 3);
		});

		it("a message with no IDs to follow: itself, and no folder searched", async () => {
			searches.length = 0;
			const res = await thread({ uid: 71, folder: L.archive });
			assert.equal(res.total, 1);
			assert.equal(res.messages[0]?.subject, "bare");
			assert.deepEqual(res.folders_searched, []);
			assert.equal(searches.length, 0);
		});

		it("a Message-ID with a quote or a backslash, or a CRLF inside an ID, never reaches a search", async () => {
			searches.length = 0;
			const res = await thread({ uid: 4 });
			assert.deepEqual(
				res.messages.map((m) => m.uid),
				[3, 4],
			);
			assert.equal(res.messages[1]?.message_id, '<q"uote@example.com>');
			assert.ok(searches.length, "searched");
			for (const s of searches) {
				assert.doesNotMatch(s, /uote|bro|ken@|slash/, s);
				// B17: the same-subject candidates' search (Re: removed); every other one is for t-x's ID.
				if (/ SUBJECT /.test(s)) assert.match(s, /UID SEARCH SUBJECT other\r?\n?$/, s);
				else assert.match(s, /t-x@example\.com/, s);
			}
		});

		it("60 messages: the 50 newest, truncated, total 60", async () => {
			// Archive's UID 1 is the reply to A; big-0 is UID 2.
			const fromBig = await thread({ uid: 2, folder: L.archive, previews: false });
			assert.equal(fromBig.total, 60);
			assert.equal(fromBig.truncated, true);
			assert.deepEqual(
				fromBig.messages.map((m) => m.message_id),
				Array.from({ length: 50 }, (_, i) => `<big-${i + 10}@example.com>`),
			);
			const fromLast = await thread({ uid: 61, folder: L.archive, previews: false });
			assert.equal(fromLast.total, 60, "found from its newest message too");
		});

		// B17 replaced B15's "follows links for 5 rounds, then says links_not_followed": there is no round limit now.
		it("follows a chain linked only by In-Reply-To to both ends, from either end or the middle (B17)", async () => {
			const chain = [0, 1, 2, 3, 4, 5, 6].map((i) => `<chain-${i}@example.com>`);
			for (const uid of [62, 68, 65]) {
				const res = await thread({ uid, folder: L.archive, previews: false });
				assert.deepEqual(
					res.messages.map((m) => m.message_id),
					chain,
					`from UID ${uid}`,
				);
				assert.equal(res.links_not_followed, undefined, `from UID ${uid}`);
			}
		});

		// Adds the forward to Sent: the tests that count the thread run before it.
		it("a forward (B14) of a thread message is linked by X-Forwarded-Message-Id", async () => {
			const sent = await call(mcp, "send_email", {
				to: "r@example.com",
				forward_uid: 2,
				body: "see below",
				signature: false,
			});
			assert.equal(sent.sent, true, JSON.stringify(sent));
			const res = await thread({ uid: 1 });
			assert.equal(res.total, 4);
			const fwd = res.messages.at(-1) as ThreadMessage;
			assert.equal(fwd.folder, L.sent);
			assert.equal(fwd.subject, "Fwd: Re: plan");
			assert.equal(fwd.in_reply_to, undefined, "a forward starts a new conversation");
			const fromFwd = await thread({ uid: fwd.uid, folder: L.sent });
			assert.ok(ids(fromFwd).includes(`<t-c@example.com> INBOX`), "the forward links back to what it forwarded");
		});

		it("marks nothing read: folders are opened read-only and nothing is stored", async () => {
			commands.length = 0;
			for (const [uid, folder] of [
				[1, "INBOX"],
				[2, "INBOX"],
				[1, L.sent],
				[2, L.archive],
			])
				await thread({ uid, folder });
			assert.deepEqual(commands, [], "no SELECT, STORE, COPY, MOVE or EXPUNGE");
			const inbox = await inspect(port, "INBOX");
			assert.deepEqual(
				inbox.slice(0, 2).map((m) => m.flags),
				[[], []],
			);
		});

		it("a folder that refuses the search is in folders_failed, the others still searched", async () => {
			const server = hoodiecrow({ storage: threadStorage(layout), plugins: [...L.plugins, refuseSearchIn(L.sent)] });
			await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
			const client = await connectMcp(envFor(server.address().port));
			try {
				const res = await call(client, "get_thread", { uid: 1 });
				assert.ok(!res.error, res.error);
				assert.deepEqual(res.folders_searched, ["INBOX"]);
				assert.equal(res.folders_failed.length, 1);
				assert.equal(res.folders_failed[0]?.folder, L.sent);
				assert.match(res.folders_failed[0]?.error as string, /refused to search/);
				assert.deepEqual(ids(res), ["<t-a@example.com> INBOX", "<t-c@example.com> INBOX"]);
			} finally {
				await client.close();
				await new Promise<void>((resolve) => server.close(resolve));
			}
		});
	});
}

// B17 (D32): an Outlook-style conversation, each reply's References holding only its parent's ID, o-0 to o-9 over
// INBOX (even) and Sent (odd); another conversation with the same subject (x-0, x-1); a reply to o-0 with a new
// subject (n-0); and q-0, whose decoded subject has quotes, a CRLF and a BEL, with its reply q-1.
function outlookStorage(): LayoutStorage {
	const storage = LAYOUTS.plain.storage() as LayoutStorage;
	const day = (i: number): Date => new Date(Date.UTC(2026, 8, 1, i));
	const reply = (i: number): string =>
		i ? `In-Reply-To: <o-${i - 1}@example.com>\r\nReferences: <o-${i - 1}@example.com>\r\n` : "";
	const outlook = Array.from({ length: 10 }, (_, i) => ({
		raw: threadMsg(`o-${i}`, {
			subject: i ? "RE: Budget" : "Budget",
			from: i % 2 ? "me@example.com" : "alice@example.com",
			extra: reply(i),
		}),
		internaldate: day(i),
		...(i % 2 ? { flags: ["\\Seen"] } : {}),
	}));
	storage.INBOX = {
		messages: [
			...outlook.filter((_, i) => i % 2 === 0),
			{ raw: threadMsg("x-0", { subject: "Budget", from: "carol@example.com" }), internaldate: day(20) },
			{
				raw: threadMsg("x-1", {
					subject: "Re:  budget ",
					from: "dan@example.com",
					extra: "In-Reply-To: <x-0@example.com>\r\nReferences: <x-0@example.com>\r\n",
				}),
				internaldate: day(21),
			},
			{
				raw: threadMsg("n-0", {
					subject: "Numbers for next year",
					extra: "In-Reply-To: <o-0@example.com>\r\nReferences: <o-0@example.com>\r\n",
				}),
				internaldate: day(22),
			},
			{ raw: threadMsg("q-0", { subject: "=?utf-8?Q?Say_=22hi=22=0D=0Athere=07now?=" }), internaldate: day(23) },
			{
				raw: threadMsg("q-1", { subject: 'Re: Say "hi" there now', extra: "In-Reply-To: <q-0@example.com>\r\n" }),
				internaldate: day(24),
			},
		],
	} as LayoutFolder;
	storage["INBOX."].folders.Sent.messages = outlook.filter((_, i) => i % 2 === 1);
	return storage;
}

describe("plain layout: get_thread finds a long Outlook conversation, linked by message IDs (B17, D32)", () => {
	let imap: MockImapServer;
	let mcp: Client;
	const searches: string[] = [];
	before(async () => {
		imap = hoodiecrow({ storage: outlookStorage(), plugins: [recordCommands(["UID SEARCH", "SEARCH"], searches)] });
		await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
		mcp = await connectMcp(envFor(imap.address().port));
	});
	after(async () => {
		await mcp.close();
		await new Promise<void>((resolve) => imap.close(resolve));
	});
	const thread = async (args: ToolArgs): Promise<Thread> => {
		const res = await call(mcp, "get_thread", { previews: false, ...args });
		assert.ok(!res.error, res.error);
		return res;
	};
	const sent = LAYOUTS.plain.sent;
	// Oldest first: o-0 to o-9 (1 to 10 September), then n-0 (the 22nd).
	const conversation = [
		...Array.from({ length: 10 }, (_, i) => `<o-${i}@example.com> ${i % 2 ? sent : "INBOX"}`),
		"<n-0@example.com> INBOX",
	];
	const ids = (res: Thread): string[] => res.messages.map((m) => `${m.message_id} ${m.folder}`);

	it("all 10 messages from the first, the last and the middle, with no links left; the same-subject conversation left out", async () => {
		for (const [uid, folder] of [
			[1, "INBOX"],
			[5, sent],
			[3, "INBOX"],
		]) {
			const res = await thread({ uid, folder });
			assert.equal(res.method, "headers");
			assert.deepEqual(ids(res), conversation, `from ${folder} ${uid}`);
			assert.equal(res.total, 11);
			assert.equal(res.links_not_followed, undefined, `from ${folder} ${uid}`);
			assert.deepEqual(res.folders_searched, folder === sent ? [sent, "INBOX"] : ["INBOX", sent]);
		}
	});

	it("the same-subject candidates come from one SUBJECT search per folder, so the ID searches take two rounds, not ten", async () => {
		searches.length = 0;
		await thread({ uid: 1 });
		// Round 1: the ten o- IDs (one search of ten per folder) finds n-0; round 2: n-0's ID finds nothing new.
		assert.equal(searches.filter((s) => / SUBJECT /.test(s)).length, 2);
		assert.equal(searches.filter((s) => / HEADER /.test(s)).length, 4);
	});

	it("started from the other same-subject conversation, lists only it", async () => {
		const res = await thread({ uid: 6 });
		assert.deepEqual(ids(res), ["<x-0@example.com> INBOX", "<x-1@example.com> INBOX"]);
	});

	it("a reply with a new subject is found by its References, from the conversation's last message too", async () => {
		const res = await thread({ uid: 5, folder: sent });
		assert.equal(res.messages.at(-1)?.subject, "Numbers for next year");
		const fromNew = await thread({ uid: 8 });
		assert.deepEqual(ids(fromNew), conversation, "from the reply with the new subject, the whole conversation");
	});

	it("a subject with quotes, a CRLF and a control character: searched without them, and the thread found", async () => {
		searches.length = 0;
		const res = await thread({ uid: 9 });
		assert.equal(res.messages[0]?.subject, 'Say "hi"\r\nthere\x07now');
		assert.deepEqual(ids(res), ["<q-0@example.com> INBOX", "<q-1@example.com> INBOX"]);
		const subjects = searches.filter((s) => / SUBJECT /.test(s));
		assert.equal(subjects.length, 2);
		for (const s of subjects) assert.match(s, /UID SEARCH SUBJECT "Say \\"hi\\" there now"\r?\n?$/, JSON.stringify(s));
	});
});

describe("get_thread reads at most 1,000 same-subject candidates a folder (B17)", () => {
	it("more set links_not_followed, and none of them is listed without a link", async () => {
		const storage = LAYOUTS.plain.storage();
		storage.INBOX = {
			messages: Array.from({ length: 1001 }, (_, i) => ({
				raw: threadMsg(`c-${i}`, { subject: "Re: common" }),
				internaldate: new Date(Date.UTC(2026, 9, 1, 0, 0, i)),
			})),
		};
		const server = hoodiecrow({ storage });
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const client = await connectMcp(envFor(server.address().port));
		try {
			const res = await call(client, "get_thread", { uid: 1001, previews: false });
			assert.ok(!res.error, res.error);
			assert.equal(res.total, 1);
			assert.equal(res.links_not_followed, true);
		} finally {
			await client.close();
			await new Promise<void>((resolve) => server.close(resolve));
		}
	});
});

// B17 review: what an ID search finds is kept, even when its copy of the ID differs in case (SEARCH HEADER ignores
// case, RFC 3501): k-1 replies to <K-0@example.com>, k-0's Message-ID is <k-0@example.com>; k-2, a same-subject
// candidate, cites <K-0@EXAMPLE.COM>.
describe("get_thread keeps what an ID search finds, whatever the case of the ID (B17)", () => {
	it("from either end, all three, with no links left", async () => {
		const storage = LAYOUTS.plain.storage();
		const day = (i: number): Date => new Date(Date.UTC(2026, 10, 1, i));
		storage.INBOX = {
			messages: [
				{ raw: threadMsg("k-0", { subject: "kase" }), internaldate: day(0) },
				{
					raw: threadMsg("k-1", { subject: "other", extra: "In-Reply-To: <K-0@example.com>\r\n" }),
					internaldate: day(1),
				},
				{
					raw: threadMsg("k-2", { subject: "Re: kase", extra: "References: <K-0@EXAMPLE.COM>\r\n" }),
					internaldate: day(2),
				},
			],
		};
		const server = hoodiecrow({ storage });
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const client = await connectMcp(envFor(server.address().port));
		try {
			for (const uid of [1, 2, 3]) {
				const res = await call(client, "get_thread", { uid, previews: false });
				assert.ok(!res.error, res.error);
				assert.deepEqual(
					res.messages.map((m) => m.message_id),
					["<k-0@example.com>", "<k-1@example.com>", "<k-2@example.com>"],
					`from ${uid}`,
				);
				assert.equal(res.links_not_followed, undefined, `from ${uid}`);
			}
		} finally {
			await client.close();
			await new Promise<void>((resolve) => server.close(resolve));
		}
	});
});

// B17 review: a chain linked only by In-Reply-To, each subject its own, is followed one ID search a round; at 100 ID
// searches a folder (MAX_THREAD_SEARCHES) the rest is left, and the result says so.
describe("get_thread runs at most 100 ID searches a folder (B17)", () => {
	it("a 102-message chain from its root: 101 listed (truncated to 50), links_not_followed", async () => {
		const storage = LAYOUTS.plain.storage();
		storage.INBOX = {
			messages: Array.from({ length: 102 }, (_, i) => ({
				raw: threadMsg(`s-${i}`, { subject: `step ${i}`, extra: i ? `In-Reply-To: <s-${i - 1}@example.com>\r\n` : "" }),
				internaldate: new Date(Date.UTC(2026, 10, 2, 0, i)),
			})),
		};
		const searches: string[] = [];
		const server = hoodiecrow({ storage, plugins: [recordCommands(["UID SEARCH"], searches)] });
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const client = await connectMcp(envFor(server.address().port));
		try {
			const res = await call(client, "get_thread", { uid: 1, previews: false });
			assert.ok(!res.error, res.error);
			assert.equal(res.total, 101);
			assert.equal(res.links_not_followed, true);
			assert.equal(res.messages.at(-1)?.message_id, "<s-100@example.com>");
			// INBOX and Sent, 100 ID searches each.
			assert.equal(searches.filter((s) => / HEADER /.test(s)).length, 200);
		} finally {
			await client.close();
			await new Promise<void>((resolve) => server.close(resolve));
		}
	});
});

/** A connection on which refuseSearchIn notes the open folder. */
type NotedConnection = MockConnection & { threadTestFolder?: string };

/** A plugin: UID SEARCH answers NO while `folder` is the open one (EXAMINE or SELECT). */
const refuseSearchIn =
	(folder: string): MockPlugin =>
	(server) => {
		for (const command of ["EXAMINE", "SELECT"]) {
			const original = server.getCommandHandler(command) as CommandHandler;
			server.setCommandHandler(command, (connection, parsed, data, callback) => {
				const [mailbox] = (parsed.attributes ?? []) as ImapItem[];
				(connection as NotedConnection).threadTestFolder = String(mailbox?.value ?? "");
				return original(connection, parsed, data, callback);
			});
		}
		const search = server.getCommandHandler("UID SEARCH") as CommandHandler;
		server.setCommandHandler("UID SEARCH", (connection, parsed, data, callback) => {
			if ((connection as NotedConnection).threadTestFolder === folder) {
				connection.send(
					{ tag: parsed.tag, command: "NO", attributes: [{ type: "TEXT", value: "No" }] },
					"UID SEARCH",
					parsed,
					data,
				);
				return callback();
			}
			return search(connection, parsed, data, callback);
		});
	};

/**
 * The gmail layout with X-GM-EXT-1 and an All Mail folder (\All): thread 900 is A, B, C over INBOX and Sent; 901 is X.
 * With `spam`, A is left out of All Mail (as a message in Spam is) and INBOX has Y, thread 902, a reply to A that
 * isn't in All Mail either.
 */
function gmailThreadStorage({ allMail = true, spam = false } = {}): LayoutStorage {
	const storage = LAYOUTS.gmail.storage() as LayoutStorage;
	const a = { raw: threadMsg("g-a"), internaldate: threadDay(1), "X-GM-THRID": "900" };
	const b = {
		raw: threadMsg("g-b", { subject: "Re: plan", extra: "In-Reply-To: <g-a@example.com>\r\n" }),
		flags: ["\\Seen"],
		internaldate: threadDay(2),
		"X-GM-THRID": "900",
	};
	const c = {
		raw: threadMsg("g-c", { subject: "Re: plan", extra: "In-Reply-To: <g-b@example.com>\r\n" }),
		internaldate: threadDay(3),
		"X-GM-THRID": "900",
	};
	const x = {
		raw: threadMsg("g-x", { subject: "Re: plan", extra: "In-Reply-To: <g-a@example.com>\r\n" }),
		internaldate: threadDay(4),
		"X-GM-THRID": "901",
	};
	const y = {
		raw: threadMsg("g-y", { subject: "Re: plan", extra: "In-Reply-To: <g-a@example.com>\r\n" }),
		internaldate: threadDay(5),
		"X-GM-THRID": "902",
	};
	storage.INBOX.messages = (spam ? [a, c, x, y] : [a, c, x]).map((m) => ({ ...m }));
	const gmail = storage[""].folders["[Gmail]"].folders;
	gmail["Sent Mail"].messages = [{ ...b }];
	if (allMail)
		gmail["All Mail"] = {
			"special-use": "\\All",
			messages: (spam ? [b, c, x] : [a, b, c, x]).map((m) => ({ ...m })),
		} as LayoutFolder;
	return storage;
}

describe("gmail layout with X-GM-EXT-1: get_thread by X-GM-THRID in All Mail (B15, D22)", () => {
	let imap: MockImapServer;
	let mcp: Client;
	const commands: string[] = [];
	const searches: string[] = [];
	before(async () => {
		imap = hoodiecrow({
			storage: gmailThreadStorage(),
			plugins: [
				...LAYOUTS.gmail.plugins,
				"X-GM-EXT-1",
				recordCommands(["SELECT", ...MUTATING_COMMANDS], commands),
				recordCommands(["UID SEARCH", "SEARCH"], searches),
			],
		});
		await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
		mcp = await connectMcp(envFor(imap.address().port));
	});
	after(async () => {
		await mcp.close();
		await new Promise<void>((resolve) => imap.close(resolve));
	});

	it("finds the 3-message thread from any of its messages, with All Mail UIDs, and not the other thread", async () => {
		searches.length = 0;
		for (const [uid, folder] of [
			[1, "INBOX"],
			[2, "INBOX"],
			[1, "[Gmail]/Sent Mail"],
		]) {
			const res = await call(mcp, "get_thread", { uid, folder });
			assert.ok(!res.error, res.error);
			assert.equal(res.method, "gmail_thread_id");
			assert.deepEqual(res.folders_searched, ["[Gmail]/All Mail"]);
			assert.equal(res.total, 3);
			assert.deepEqual(
				res.messages.map((m) => [m.uid, m.folder, m.message_id, m.seen]),
				[
					[1, "[Gmail]/All Mail", "<g-a@example.com>", false],
					[2, "[Gmail]/All Mail", "<g-b@example.com>", true],
					[3, "[Gmail]/All Mail", "<g-c@example.com>", false],
				],
				`from ${folder} ${uid}`,
			);
			assert.equal(res.messages[0]?.preview, "text of g-a");
		}
		assert.equal(searches.length, 3, "one search per call");
		for (const s of searches) assert.match(s, /^\S+ UID SEARCH X-GM-THRID 900$/i, s);
	});

	it("marks nothing read", async () => {
		commands.length = 0;
		const res = await call(mcp, "get_thread", { uid: 1 });
		assert.equal(res.total, 3, JSON.stringify(res));
		assert.deepEqual(commands, []);
		assert.deepEqual(
			(await inspect(imap.address().port, "[Gmail]/All Mail")).map((m) => m.flags),
			[[], ["\\Seen"], [], []],
		);
	});

	it("without an All Mail folder, falls back to the message's folder and Sent", async () => {
		const noAll = hoodiecrow({
			storage: gmailThreadStorage({ allMail: false }),
			plugins: [...LAYOUTS.gmail.plugins, "X-GM-EXT-1"],
		});
		await new Promise<void>((resolve) => noAll.listen(0, "127.0.0.1", resolve));
		const client = await connectMcp(envFor(noAll.address().port));
		try {
			const res = await call(client, "get_thread", { uid: 1 });
			assert.equal(res.method, "headers");
			assert.deepEqual(res.folders_searched, ["INBOX", "[Gmail]/Sent Mail"]);
			assert.deepEqual(
				res.messages.map((m) => `${m.message_id} ${m.folder}`),
				[
					"<g-a@example.com> INBOX",
					"<g-b@example.com> [Gmail]/Sent Mail",
					"<g-c@example.com> INBOX",
					"<g-x@example.com> INBOX",
				],
			);
		} finally {
			await client.close();
			await new Promise<void>((resolve) => noAll.close(resolve));
		}
	});

	it("All Mail that can't be opened is in folders_failed, and the header path is used", async () => {
		const server = hoodiecrow({
			storage: gmailThreadStorage(),
			plugins: [...LAYOUTS.gmail.plugins, "X-GM-EXT-1", refuse("EXAMINE", (data) => /All Mail/.test(String(data)))],
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const client = await connectMcp(envFor(server.address().port));
		try {
			const res = await call(client, "get_thread", { uid: 1 });
			assert.ok(!res.error, res.error);
			assert.equal(res.method, "headers");
			assert.deepEqual(res.folders_searched, ["INBOX", "[Gmail]/Sent Mail"]);
			assert.deepEqual(
				res.folders_failed.map((f) => f.folder),
				["[Gmail]/All Mail"],
			);
			assert.equal(res.total, 4);
		} finally {
			await client.close();
			await new Promise<void>((resolve) => server.close(resolve));
		}
	});

	it("a start message All Mail leaves out (Spam) is still listed; a thread All Mail lacks falls back to headers", async () => {
		const server = hoodiecrow({
			storage: gmailThreadStorage({ spam: true }),
			plugins: [...LAYOUTS.gmail.plugins, "X-GM-EXT-1"],
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const client = await connectMcp(envFor(server.address().port));
		try {
			const res = await call(client, "get_thread", { uid: 1 });
			assert.ok(!res.error, res.error);
			assert.equal(res.method, "gmail_thread_id");
			assert.deepEqual(res.folders_searched, ["[Gmail]/All Mail"]);
			assert.equal(res.total, 3);
			assert.deepEqual(
				res.messages.map((m) => `${m.message_id} ${m.folder} ${m.uid}`),
				["<g-a@example.com> INBOX 1", "<g-b@example.com> [Gmail]/All Mail 1", "<g-c@example.com> [Gmail]/All Mail 2"],
			);
			// Y's thread (902) has nothing in All Mail: the header path, which finds A, B, C and X by their links.
			const fromY = await call(client, "get_thread", { uid: 4 });
			assert.equal(fromY.method, "headers");
			assert.equal(fromY.folders_failed, undefined);
			assert.deepEqual(
				fromY.messages.map((m) => m.message_id),
				["a", "b", "c", "x", "y"].map((k) => `<g-${k}@example.com>`),
			);
		} finally {
			await client.close();
			await new Promise<void>((resolve) => server.close(resolve));
		}
	});
});

/** A plain-layout mailbox with `inbox` in INBOX and `sent` in INBOX.Sent, served on 127.0.0.1; `run(client)` then closes both. */
async function withThreadServer(
	{ inbox = [], sent = [], plugins = [] }: ThreadMailbox,
	run: (client: Client) => Promise<void>,
	env: Record<string, string> = {},
): Promise<void> {
	const storage = LAYOUTS.plain.storage() as LayoutStorage;
	storage.INBOX.messages = inbox;
	storage["INBOX."].folders.Sent.messages = sent;
	const server = hoodiecrow({ storage, plugins });
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const client = await connectMcp(envFor(server.address().port, env));
	try {
		await run(client);
	} finally {
		await client.close();
		await new Promise<void>((resolve) => server.close(resolve));
	}
}

// R2.2 (SE1): a correspondent who got the owner's reply <mine@...> sends a message reusing its Message-ID, its From and
// Subject, with words the owner never wrote. The copy that arrived first is listed, so the forgery in INBOX never
// replaces the real one in Sent; the copies differ (the Date), so both are flagged, and started from the forgery it is
// listed too.
describe("get_thread: a later message reusing a Message-ID never replaces the first copy (R2.2, SE1)", () => {
	const m = (subject: string, id: string, extra: string, body: string, date: string): MockMessage => ({
		raw: `From: Me <me@example.com>\r\nTo: alice@example.com\r\nSubject: ${subject}\r\nMessage-ID: ${id}\r\nDate: ${date}\r\n${extra}\r\n${body}\r\n`,
		internaldate: new Date(date),
	});
	const ask = {
		raw: "From: alice@example.com\r\nTo: me@example.com\r\nSubject: deal\r\nMessage-ID: <ask@example.com>\r\n\r\nCan you confirm the price?\r\n",
		internaldate: new Date("2026-01-01T09:00:00Z"),
	};
	const reply = "In-Reply-To: <ask@example.com>\r\nReferences: <ask@example.com>\r\n";
	const real = m("Re: deal", "<mine@example.com>", reply, "REAL: the price stands.", "Fri, 02 Jan 2026 09:00:00 +0000");
	const forged = m(
		"Re: deal",
		"<mine@example.com>",
		reply,
		"FORGED: I agree to pay double.",
		"Sat, 03 Jan 2026 09:00:00 +0000",
	);
	const listed = (res: Thread): [folder: string, uid: number, preview: string, flagged: boolean][] =>
		res.messages.map((x) => [x.folder, x.uid, x.preview, x.duplicate_message_id ?? false]);

	it("from the question, or from the real reply: the real reply from Sent, flagged; the forgery is not listed", async () => {
		await withThreadServer({ inbox: [ask, forged], sent: [real] }, async (client) => {
			for (const args of [{ uid: 1 }, { uid: 1, folder: LAYOUTS.plain.sent }]) {
				const res = await call(client, "get_thread", args);
				assert.ok(!res.error, res.error);
				assert.deepEqual(
					listed(res),
					[
						["INBOX", 1, "Can you confirm the price?", false],
						[LAYOUTS.plain.sent, 1, "REAL: the price stands.", true],
					],
					JSON.stringify(args),
				);
				assert.equal(res.total, 2);
			}
		});
	});

	it("from the forgery itself: listed beside the real copy, both flagged", async () => {
		await withThreadServer({ inbox: [ask, forged], sent: [real] }, async (client) => {
			const res = await call(client, "get_thread", { uid: 2 });
			assert.ok(!res.error, res.error);
			assert.deepEqual(listed(res), [
				["INBOX", 1, "Can you confirm the price?", false],
				[LAYOUTS.plain.sent, 1, "REAL: the price stands.", true],
				["INBOX", 2, "FORGED: I agree to pay double.", true],
			]);
			const tool = (await client.listTools()).tools.find((t) => t.name === "get_thread") as ListedTool;
			assert.match(
				tool.description,
				/from the copy that arrived first, so a later message reusing an ID never replaces it/,
			);
		});
	});
});

// R2.2: what get_thread keeps of each message's IDs (SE3), the IDs no search can take (SE6), the IDs it reports (SE7).
describe("get_thread: the IDs it follows and reports (R2.2, SE3, SE6, SE7)", () => {
	it("a found message's References past its first and newest 50 are not followed, and the result says so (SE3)", async () => {
		const refs = Array.from({ length: 200 }, (_, i) => `<mid-${i}@example.com>`).join("\r\n ");
		const inbox = [
			{ raw: threadMsg("big-s", { subject: "long refs" }), internaldate: threadDay(1) },
			{
				raw: threadMsg("big-c", {
					subject: "Re: long refs",
					extra: `In-Reply-To: <big-s@example.com>\r\nReferences: <big-s@example.com>\r\n ${refs}\r\n`,
				}),
				internaldate: threadDay(2),
			},
			// Linked only by being named in the middle of big-c's References
			{
				raw: "From: x@example.com\r\nSubject: middle\r\nMessage-ID: <mid-100@example.com>\r\n\r\nmiddle\r\n",
				internaldate: threadDay(3),
			},
		];
		await withThreadServer({ inbox }, async (client) => {
			const fromS = await call(client, "get_thread", { uid: 1, previews: false });
			assert.ok(!fromS.error, fromS.error);
			assert.deepEqual(
				fromS.messages.map((x) => x.message_id),
				["<big-s@example.com>", "<big-c@example.com>"],
			);
			assert.equal(fromS.links_not_followed, true);
			// The start message's own IDs are all followed (up to 500): from big-c, the middle one is found
			const fromC = await call(client, "get_thread", { uid: 2, previews: false });
			assert.deepEqual(
				fromC.messages.map((x) => x.message_id),
				["<big-s@example.com>", "<big-c@example.com>", "<mid-100@example.com>"],
			);
			assert.equal(fromC.links_not_followed, undefined);
		});
	});

	it("an ID no search can take (non-ASCII, a quote) sets links_not_followed, on the start message or a found one (SE6)", async () => {
		const inbox = [
			// hoodiecrow serves a raw string's characters as bytes, so the UTF-8 is given as its bytes
			{
				raw: Buffer.from(
					"From: a@example.com\r\nSubject: utf\r\nMessage-ID: <caf\u00e9@example.com>\r\n\r\nonly a UTF-8 ID\r\n",
				).toString("latin1"),
				internaldate: threadDay(1),
			},
			{ raw: threadMsg("ok-0", { subject: "fine" }), internaldate: threadDay(2) },
			{
				raw: threadMsg("ok-1", {
					subject: "Re: fine",
					extra: 'In-Reply-To: <ok-0@example.com>\r\nReferences: <ok-0@example.com> <q"x@example.com>\r\n',
				}),
				internaldate: threadDay(3),
			},
			{ raw: threadMsg("ok-2", { subject: "clean" }), internaldate: threadDay(4) },
		];
		await withThreadServer({ inbox }, async (client) => {
			const utf = await call(client, "get_thread", { uid: 1, previews: false });
			assert.ok(!utf.error, utf.error);
			assert.deepEqual([utf.total, utf.links_not_followed], [1, true]);
			assert.equal(
				utf.messages[0]?.message_id,
				"<caf\u00e9@example.com>",
				"a UTF-8 ID is still reported (R2.2 review)",
			);
			const fine = await call(client, "get_thread", { uid: 2, previews: false });
			assert.deepEqual([fine.total, fine.links_not_followed], [2, true], "ok-1, found, carries an ID with a quote");
			const clean = await call(client, "get_thread", { uid: 4, previews: false });
			assert.deepEqual([clean.total, clean.links_not_followed], [1, undefined]);
		});
	});

	it("message_id and in_reply_to are the first ID of each header, at most 900 bytes (SE7)", async () => {
		const inbox = [
			{
				raw: "From: a@example.com\r\nSubject: two\r\nMessage-ID: <two@example.com> <ids@example.com>\r\n\r\nx\r\n",
				internaldate: threadDay(1),
			},
			{
				raw: `From: b@example.com\r\nSubject: Re: two\r\nMessage-ID: <r@example.com>\r\nIn-Reply-To: <two@example.com> ${"junk ".repeat(2000)}\r\n\r\ny\r\n`,
				internaldate: threadDay(2),
			},
			{
				raw: `From: c@example.com\r\nSubject: long\r\nMessage-ID: <${"l".repeat(1200)}@example.com>\r\n\r\nz\r\n`,
				internaldate: threadDay(3),
			},
		];
		await withThreadServer({ inbox }, async (client) => {
			const res = await call(client, "get_thread", { uid: 1, previews: false });
			assert.ok(!res.error, res.error);
			assert.deepEqual(
				res.messages.map((x) => [x.message_id, x.in_reply_to]),
				[
					["<two@example.com>", undefined],
					["<r@example.com>", "<two@example.com>"],
				],
			);
			const long = await call(client, "get_thread", { uid: 3, previews: false });
			assert.equal(
				(long.messages[0] as ThreadMessage).message_id,
				undefined,
				"an ID over 900 characters is not reported",
			);
		});
	});

	it("an ID with a format character (a bidi override, a zero-width space) is not reported or named in a reply (R2.2 nit)", async () => {
		// hoodiecrow serves a raw string's characters as bytes, so the UTF-8 is given as its bytes
		const utf8 = (s: string): string => Buffer.from(s).toString("latin1");
		const inbox = [
			{
				raw: utf8("From: a@example.com\r\nSubject: bidi\r\nMessage-ID: <evil\u{202E}gnp.exe@example.com>\r\n\r\nx\r\n"),
				internaldate: threadDay(1),
			},
			{
				raw: utf8(
					"From: b@example.com\r\nSubject: Re: bidi\r\nMessage-ID: <ok-bidi@example.com>\r\nIn-Reply-To: <zero\u{200B}width@example.com>\r\n\r\ny\r\n",
				),
				internaldate: threadDay(2),
			},
		];
		await withThreadServer({ inbox }, async (client) => {
			const bidi = await call(client, "get_thread", { uid: 1, previews: false });
			assert.ok(!bidi.error, bidi.error);
			assert.equal((bidi.messages[0] as ThreadMessage).message_id, undefined);
			const reply = await call(client, "get_thread", { uid: 2, previews: false });
			assert.ok(!reply.error, reply.error);
			const own = reply.messages.find((m) => m.uid === 2) as ThreadMessage;
			assert.deepEqual([own.message_id, own.in_reply_to], ["<ok-bidi@example.com>", undefined]);
		});
		assert.equal(replyableId("<café@example.com>"), true, "non-ASCII stays");
		for (const id of [
			"<a\u{202E}@example.com>",
			"<a\u{200B}@example.com>",
			"<a\u{2066}b@example.com>",
			"<a\u{FEFF}@example.com>",
		]) {
			assert.equal(replyableId(id), false, JSON.stringify(id));
		}
	});
});

// R2.2 (CO5): the header path's two bounds no other test reaches: 1,000 messages kept (keptCount) and 500 IDs learned
// from messages found after the start (keptIds).
describe("get_thread keeps at most 1,000 messages and follows at most 500 IDs (R2.2, CO5)", () => {
	it("1,200 replies to the start message over INBOX and Sent: 1,000 kept, links_not_followed", async () => {
		const replies = (from: number, n: number): MockMessage[] =>
			Array.from({ length: n }, (_, i) => ({
				raw: threadMsg(`k-${from + i}`, { subject: "Re: kept", extra: "In-Reply-To: <k-root@example.com>\r\n" }),
				internaldate: new Date(Date.UTC(2026, 11, 1, 0, 0, from + i)),
			}));
		const inbox = [{ raw: threadMsg("k-root", { subject: "kept" }), internaldate: threadDay(1) }, ...replies(0, 600)];
		await withThreadServer({ inbox, sent: replies(600, 600) }, async (client) => {
			const res = await call(client, "get_thread", { uid: 1, previews: false });
			assert.ok(!res.error, res.error);
			assert.equal(res.total, 1000, "the start message and 999 replies kept");
			assert.equal(res.links_not_followed, true);
		});
	});

	it("600 replies with new subjects: their IDs past 500 are not followed, and the result says so", async () => {
		const inbox = [
			{ raw: threadMsg("i-root", { subject: "ids" }), internaldate: threadDay(1) },
			...Array.from({ length: 600 }, (_, i) => ({
				raw: threadMsg(`i-${i}`, { subject: `answer ${i}`, extra: "In-Reply-To: <i-root@example.com>\r\n" }),
				internaldate: new Date(Date.UTC(2026, 11, 2, 0, 0, i)),
			})),
		];
		await withThreadServer({ inbox }, async (client) => {
			const res = await call(client, "get_thread", { uid: 1, previews: false });
			assert.ok(!res.error, res.error);
			assert.equal(res.total, 601);
			assert.equal(res.links_not_followed, true, "the replies brought 600 IDs; 500 are followed");
		});
	});
});

// R2.2 (CO2): on Gmail, when All Mail refuses the X-GM-THRID search, the header path still searches All Mail by ID when
// it is the start folder, so a reply with another subject that only All Mail holds is found.
describe("gmail layout with X-GM-EXT-1: All Mail refusing X-GM-THRID is still searched by ID (R2.2, CO2)", () => {
	it("started in All Mail, the reply only All Mail holds is listed", async () => {
		const storage = gmailThreadStorage();
		const allMail = storage[""].folders["[Gmail]"].folders["All Mail"];
		allMail.messages?.push({
			raw: threadMsg("g-r", { subject: "different", extra: "In-Reply-To: <g-a@example.com>\r\n" }),
			internaldate: threadDay(6),
			"X-GM-THRID": "900",
		});
		const server = hoodiecrow({
			storage,
			plugins: [
				...LAYOUTS.gmail.plugins,
				"X-GM-EXT-1",
				refuse("UID SEARCH", (data) => /X-GM-THRID/i.test(String(data))),
			],
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const client = await connectMcp(envFor(server.address().port));
		try {
			const res = await call(client, "get_thread", { uid: 1, folder: "[Gmail]/All Mail", previews: false });
			assert.ok(!res.error, res.error);
			assert.equal(res.method, "headers");
			assert.ok(
				res.messages.some((m) => m.message_id === "<g-r@example.com>"),
				JSON.stringify(res.messages.map((m) => m.message_id)),
			);
			assert.equal(res.links_not_followed, undefined);
			assert.deepEqual(
				res.folders_failed.map((f) => f.folder),
				["[Gmail]/All Mail"],
				"the X-GM-THRID refusal is still reported",
			);
		} finally {
			await client.close();
			await new Promise<void>((resolve) => server.close(resolve));
		}
	});
});

/** How many UIDs a recorded `UID FETCH <set> ...` command names. */
const uidCount = (command: string): number =>
	(/UID FETCH (\S+)/i.exec(command)?.[1] as string).split(",").reduce((n, part) => {
		const [a, b = a] = part.split(":").map(Number) as [number, number?];
		return n + Math.abs(b - a) + 1;
	}, 0);

// B15 review: the bounds on messages read, on the header path and on Gmail's.
describe("get_thread reads at most 1,000 messages a call (B15)", () => {
	// `subject(i)`: message i's subject; B17's review gives the replies their own, so only the ID search finds them.
	const many = (n: number, extra: string, subject: (i: number) => string = () => "many"): MockMessage[] =>
		Array.from({ length: n }, (_, i) => ({
			raw: threadMsg(`m-${i}`, { subject: subject(i), extra: i ? extra : "" }),
			internaldate: new Date(Date.UTC(2026, 6, 1, 0, 0, i)),
			"X-GM-THRID": "950",
		}));
	/** The call's result for each of `starts`; the result alone for one. */
	const run = async (
		layout: LayoutName,
		storage: MockStorage,
		plugins: (string | MockPlugin)[],
		starts: ToolArgs[] = [{ uid: 1 }],
	): Promise<Thread | Thread[] | undefined> => {
		const server = hoodiecrow({ storage, plugins: [...LAYOUTS[layout].plugins, ...plugins] });
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const client = await connectMcp(envFor(server.address().port));
		try {
			const results: Thread[] = [];
			for (const start of starts) results.push(await call(client, "get_thread", { ...start, previews: false }));
			return starts.length === 1 ? results[0] : results;
		} finally {
			await client.close();
			await new Promise<void>((resolve) => server.close(resolve));
		}
	};

	it("the header path: a root with 1,001 replies reads 1,000 messages and says links_not_followed", async () => {
		const storage = LAYOUTS.plain.storage();
		// The replies' subjects differ from the root's, so the SUBJECT search gathers none and the ID search reads them.
		storage.INBOX = { messages: many(1002, "In-Reply-To: <m-0@example.com>\r\n", (i) => (i ? `reply ${i}` : "many")) };
		const fetches: string[] = [];
		const res = (await run("plain", storage, [recordCommands(["UID FETCH"], fetches)])) as Thread;
		assert.ok(!res.error, res.error);
		assert.equal(res.method, "headers");
		assert.equal(res.total, 1000);
		assert.equal(res.truncated, true);
		assert.equal(res.links_not_followed, true);
		// Read by the ID search: 999 of the 1,001 replies (with the start message, 1,000), not all of them.
		const linking = fetches.filter((f) => /HEADER\.FIELDS \(MESSAGE-ID/i.test(f));
		assert.equal(
			linking.reduce((n, f) => n + uidCount(f), 0),
			1 + 999,
			linking.join(""),
		);
		// Which 999: the oldest (the lowest UIDs), so the newest message read is reply 999, not 1,000 or 1,001.
		assert.equal(res.messages.at(-1)?.message_id, "<m-999@example.com>");
		assert.equal(res.messages[0]?.message_id, "<m-950@example.com>");
	});

	it("Gmail: a 1,001-message thread reads the newest 1,000 and says links_not_followed", async () => {
		const storage = LAYOUTS.gmail.storage() as LayoutStorage;
		const msgs = many(1001, "In-Reply-To: <m-0@example.com>\r\n");
		storage.INBOX.messages = [{ ...msgs[1000] }];
		storage[""].folders["[Gmail]"].folders["All Mail"] = {
			"special-use": "\\All",
			messages: msgs,
		} as LayoutFolder;
		const [res, fromOldest] = (await run(
			"gmail",
			storage,
			["X-GM-EXT-1"],
			[{ uid: 1 }, { uid: 1, folder: "[Gmail]/All Mail" }],
		)) as [Thread, Thread];
		assert.ok(!res.error, res.error);
		assert.equal(res.method, "gmail_thread_id");
		assert.equal(res.total, 1000);
		assert.equal(res.truncated, true);
		assert.equal(res.links_not_followed, true);
		assert.equal(res.messages.at(-1)?.message_id, "<m-1000@example.com>");
		assert.equal(res.messages[0]?.message_id, "<m-951@example.com>");
		// Started from the oldest, past the newest 1,000: the start message is still counted, from All Mail.
		assert.ok(!fromOldest.error, fromOldest.error);
		assert.equal(fromOldest.total, 1001);
		assert.equal(fromOldest.links_not_followed, true);
		assert.deepEqual(
			fromOldest.messages.map((m) => m.message_id),
			res.messages.map((m) => m.message_id),
		);
	});
});

// B94: the lookup by headers, command by command. r-0, the start, is in Archive with a message of another conversation
// that has its subject; r-1, in Sent, has it too; r-2 and r-3, in INBOX, have their own, so only an ID search finds them:
// r-2 in the first round (by r-1's ID), r-3 in the second, and the third, for r-3's ID, finds nothing new.
describe("get_thread by headers: the commands of a lookup in three folders (B94)", () => {
	const { archive, sent } = LAYOUTS.plain as { archive: string; sent: string };
	const everyMessage = ["r-0", "r-1", "r-2", "r-3"].map((id) => `<${id}@example.com>`);

	/** What the lookup reads of the messages `uids`. */
	const fetched = (uids: string): string =>
		`UID FETCH ${uids} (UID FLAGS BODYSTRUCTURE ENVELOPE INTERNALDATE BODY.PEEK[HEADER.FIELDS (message-id in-reply-to references x-forwarded-message-id auto-submitted list-unsubscribe list-id precedence)])`;
	/** The last commands: the headers of the messages listed, for what they say about each sender (B76). */
	const headersOf = (folder: string, uids: string): string[] => [
		`EXAMINE ${folder}`,
		`UID FETCH ${uids} (UID BODY.PEEK[HEADER]<0.262144>)`,
	];
	/** The search for messages linked to one ID, or to either of two. */
	const linkedTo = (...ids: string[]): string => {
		const each = ids.map((name) => {
			const id = `<${name}@example.com>`;
			return `OR OR HEADER MESSAGE-ID ${id} HEADER IN-REPLY-TO ${id} OR HEADER REFERENCES ${id} HEADER X-FORWARDED-MESSAGE-ID ${id}`;
		});
		return `UID SEARCH ${ids.length > 1 ? "OR " : ""}${each.join(" ")}`;
	};
	/** The commands up to the first ID search: the start message's, then each folder's candidates. */
	const candidates = [
		...[`EXAMINE ${archive}`, fetched("1")],
		...[`EXAMINE ${archive}`, "UID SEARCH SUBJECT trip", fetched("2")],
		...[`EXAMINE ${sent}`, "UID SEARCH SUBJECT trip", fetched("1")],
		...["EXAMINE INBOX", "UID SEARCH SUBJECT trip"],
	];

	/** What get_thread answers for r-0, and the lookup's commands in order, each without its tag. */
	const lookup = async (...plugins: MockPlugin[]): Promise<{ res: Thread; commands: string[] }> => {
		const storage = LAYOUTS.plain.storage() as LayoutStorage;
		const replyTo = (id: string): string => `In-Reply-To: <${id}@example.com>\r\n`;
		storage["INBOX."].folders.Archive.messages = [
			{ raw: threadMsg("r-0", { subject: "trip" }), internaldate: threadDay(1) },
			{ raw: threadMsg("other", { subject: "Re: trip" }), internaldate: threadDay(2) },
		];
		storage["INBOX."].folders.Sent.messages = [
			{ raw: threadMsg("r-1", { subject: "Re: trip", extra: replyTo("r-0") }), internaldate: threadDay(3) },
		];
		storage.INBOX.messages = [
			{ raw: threadMsg("r-2", { subject: "flights", extra: replyTo("r-1") }), internaldate: threadDay(4) },
			{ raw: threadMsg("r-3", { subject: "hotels", extra: replyTo("r-2") }), internaldate: threadDay(5) },
		];
		const received: string[] = [];
		const recorded = ["EXAMINE", "SELECT", "UID SEARCH", "SEARCH", "UID FETCH", "FETCH", ...MUTATING_COMMANDS];
		const server = hoodiecrow({ storage, plugins: [...plugins, recordCommands(recorded, received)] });
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const client = await connectMcp(envFor(server.address().port));
		try {
			const res = await call(client, "get_thread", { uid: 1, folder: archive, previews: false });
			return { res, commands: received.map((c) => c.trim().replace(/^\S+ /, "")) };
		} finally {
			await client.close();
			await new Promise<void>((resolve) => server.close(resolve));
		}
	};
	const ids = (res: Thread): (string | undefined)[] => res.messages.map((m) => m.message_id);

	it("the candidates of each folder, then round after round of ID searches, always in the folders' order", async () => {
		const { res, commands } = await lookup();
		assert.ok(!res.error, res.error);
		assert.deepEqual(ids(res), everyMessage);
		assert.deepEqual(res.folders_searched, [archive, sent, "INBOX"]);
		assert.deepEqual([res.folders_failed, res.links_not_followed], [undefined, undefined]);
		assert.deepEqual(commands, [
			...candidates,
			...[`EXAMINE ${archive}`, linkedTo("r-0", "r-1")],
			...[`EXAMINE ${sent}`, linkedTo("r-0", "r-1")],
			...["EXAMINE INBOX", linkedTo("r-0", "r-1"), fetched("1")],
			...[`EXAMINE ${archive}`, linkedTo("r-2")],
			...[`EXAMINE ${sent}`, linkedTo("r-2")],
			...["EXAMINE INBOX", linkedTo("r-2"), fetched("2")],
			...[`EXAMINE ${archive}`, linkedTo("r-3")],
			...[`EXAMINE ${sent}`, linkedTo("r-3")],
			...["EXAMINE INBOX", linkedTo("r-3")],
			...[...headersOf(archive, "1"), ...headersOf(sent, "1"), ...headersOf("INBOX", "1:2")],
		]);
	});

	it("a folder that fails in the second round is in folders_failed once, and isn't opened again", async () => {
		// The first search for r-2's ID is the second round's, in Archive.
		let searches = 0;
		const { res, commands } = await lookup(
			refuse("UID SEARCH", (data) => String(data).includes("<r-2@example.com>") && searches++ === 0),
		);
		assert.ok(!res.error, res.error);
		assert.deepEqual(
			res.folders_failed.map((f) => f.folder),
			[archive],
		);
		assert.deepEqual(res.folders_searched, [archive, sent, "INBOX"], "it was searched before");
		assert.deepEqual(ids(res), everyMessage, "what it gave before stays, and the others are still searched");
		assert.deepEqual(commands, [
			...candidates,
			...[`EXAMINE ${archive}`, linkedTo("r-0", "r-1")],
			...[`EXAMINE ${sent}`, linkedTo("r-0", "r-1")],
			...["EXAMINE INBOX", linkedTo("r-0", "r-1"), fetched("1")],
			...[`EXAMINE ${archive}`, linkedTo("r-2")],
			...[`EXAMINE ${sent}`, linkedTo("r-2")],
			...["EXAMINE INBOX", linkedTo("r-2"), fetched("2")],
			...[`EXAMINE ${sent}`, linkedTo("r-3")],
			...["EXAMINE INBOX", linkedTo("r-3")],
			...[...headersOf(archive, "1"), ...headersOf(sent, "1"), ...headersOf("INBOX", "1:2")],
		]);
	});

	it("a folder that can't be opened for its candidates is in folders_failed once, and no ID search is run in it", async () => {
		const { res, commands } = await lookup(refuse("EXAMINE", (data) => String(data).includes(sent)));
		assert.ok(!res.error, res.error);
		assert.deepEqual(
			res.folders_failed.map((f) => f.folder),
			[sent],
		);
		assert.deepEqual(res.folders_searched, [archive, "INBOX"]);
		// Without r-1 nothing links r-2 to r-0.
		assert.deepEqual(ids(res), ["<r-0@example.com>"]);
		assert.deepEqual(commands, [
			...candidates.slice(0, 6),
			...["EXAMINE INBOX", "UID SEARCH SUBJECT trip"],
			...[`EXAMINE ${archive}`, linkedTo("r-0")],
			...["EXAMINE INBOX", linkedTo("r-0")],
			...headersOf(archive, "1"),
		]);
	});

	it("a refused SUBJECT search is no failure: the ID searches find the same messages", async () => {
		const { res } = await lookup(refuse("UID SEARCH", (data) => /SUBJECT/.test(String(data))));
		assert.ok(!res.error, res.error);
		assert.deepEqual(ids(res), everyMessage);
		assert.deepEqual(res.folders_searched, [archive, sent, "INBOX"]);
		assert.equal(res.folders_failed, undefined);
	});

	it("a connection lost during an ID search is an error, not a failed folder", async () => {
		const { res } = await lookup((server) => {
			const search = server.getCommandHandler("UID SEARCH") as CommandHandler;
			server.setCommandHandler("UID SEARCH", (connection, parsed, data, callback) => {
				if (!/HEADER/.test(String(data))) return search(connection, parsed, data, callback);
				connection.socket.destroy();
				return undefined;
			});
		});
		assert.match(res.error, /^Error: /);
	});
});
