// B24: automated senders and the compact list. An account's IGNORE_SENDERS (From substrings) and hide_automated (the
// usual automated headers) leave mail out of list_emails and search_emails on the server, before limit, and the
// result counts what each hid; format: "compact" gives one tab-separated line per message. Each describe has its own
// mock IMAP server.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isAutomated } from "../src/lib/automated.ts";
import { compactList } from "../src/lib/compact.ts";
import { loadConfig, MAX_IGNORE_SENDERS, validateConfig } from "../src/lib/config.ts";
import type { AccountConfig, ServerConfig, ToolArgs } from "../src/types/index.ts";
import type { MockImapServer, MockMessage, MockPlugin, MockStorage } from "./support/hoodiecrow.ts";
import {
	type AcrossReply,
	call,
	connectConfig,
	connectMcp,
	envFor,
	type ListedTool,
	type Reply,
} from "./support/mcp.ts";
import {
	accountImap,
	type AccountImap,
	appendRaw,
	encodedWord,
	hoodiecrow,
	mime,
	recordCommands,
	refuse,
	startImap,
} from "./support/mocks.ts";

/** Message i's arrival: 2026-12-01 08:00 plus i minutes, so the order is the UID order. */
const at = (i: number): Date => new Date(Date.UTC(2026, 11, 1, 8, i));

/** A row as compactList takes it. */
type CompactRow = Parameters<typeof compactList>[0][number];

/** What a message has besides the usual. */
type MessageOptions = { headers?: string; flags?: string[]; body?: string; id?: string };

function message(
	i: number,
	from: string,
	subject: string,
	{ headers = "", flags = [], body = `Body of ${i}`, id = `m${i}@example.com` }: MessageOptions = {},
): MockMessage {
	return {
		raw:
			`From: ${from}\r\nTo: me@example.com\r\nSubject: ${subject}\r\nMessage-ID: <${id}>\r\nDate: ${at(i).toUTCString()}\r\n` +
			`${headers}\r\n${body}`,
		flags,
		internaldate: at(i),
	};
}

/**
 * INBOX by UID. The ignore list IGNORE hides 2 (a prefix), 3 (@domain), 13 (an exact address) and 15 (a prefix);
 * hide_automated hides 5 to 10 (one header each) and 15 (List-Unsubscribe too, so both rules hide it). 11's Precedence
 * is neither bulk, list nor junk.
 */
const inboxMessages = (): MockMessage[] => [
	message(1, "Alice <alice@example.com>", "hello"),
	message(2, "noreply@shop.example", "your order"),
	message(3, "News <news@news.example.com>", "weekly"),
	message(4, "bob@example.com.au", "gday"),
	message(5, "x@auto.example", "out of office", { headers: "Auto-Submitted: auto-replied\r\n" }),
	message(6, "y@list.example", "list post", { headers: "List-Unsubscribe: <mailto:u@list.example>\r\n" }),
	message(7, "z@bulk.example", "bulk", { headers: "Precedence: bulk\r\n" }),
	message(8, "w@lists.example", "list id", { headers: "List-Id: <lists.example>\r\n" }),
	message(9, "j@junk.example", "junk", { headers: "Precedence: junk\r\n" }),
	message(10, "l@list.example", "precedence list", { headers: "Precedence: list\r\n" }),
	message(11, "f@first.example", "first class", { headers: "Precedence: first-class\r\n" }),
	message(12, "Carol <carol@example.com>", "lunch"),
	message(13, "alerts@bank.example", "alert"),
	message(14, "Dave <dave@example.com>", "meeting"),
	message(15, "noreply@other.example", "receipt", { headers: "List-Unsubscribe: <mailto:u@other.example>\r\n" }),
	message(16, "Erin <erin@example.com>", "plans"),
];

const IGNORE = "noreply@, @news.example.com,alerts@bank.example";

function storage(): MockStorage {
	return {
		INBOX: { messages: inboxMessages() },
		"": {
			separator: "/",
			folders: {
				Archive: {
					messages: [
						message(101, "noreply@shop.example", "archived order"),
						message(102, "Fred <fred@example.com>", "archived note"),
					],
				},
				Trash: { "special-use": "\\Trash" },
			},
		},
	};
}

async function startServer(store: MockStorage, plugins: (string | MockPlugin)[] = []): Promise<MockImapServer> {
	const server = hoodiecrow({ storage: store, plugins: ["SPECIAL-USE", "UIDPLUS", "MOVE", ...plugins] });
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return server;
}

/** The Unicode line and paragraph separators, built from their code points so this file holds neither. */
const LS = String.fromCodePoint(0x2028);
const PS = String.fromCodePoint(0x2029);

const uids = (res: { messages: { uid: number }[] }): number[] => res.messages.map((m) => m.uid);
const close = (server: { close: (callback: () => void) => void }): Promise<void> =>
	new Promise<void>((resolve) => server.close(resolve));

/**
 * Numbered variables for accounts work and home, one [mock, IGNORE_SENDERS] each, on accountImap's mocks. Each logs in
 * as testuser, which every such mock accepts.
 */
function numberedEnv(list: [imap: AccountImap, ignore?: string][]): Record<string, string> {
	const env: Record<string, string> = {};
	list.forEach(([imap, ignore], i) => {
		const settings: Record<string, string | number | undefined> = {
			NAME: ["work", "home"][i],
			HOST: "127.0.0.1",
			PORT: imap.port,
			TLS: "false",
			REQUIRE_TLS: "false",
			USER: "testuser",
			PASSWORD: "testpass",
		};
		if (ignore) settings.IGNORE_SENDERS = ignore;
		for (const [k, v] of Object.entries(settings)) env[`IMAP_${i + 1}_${k}`] = String(v);
	});
	return env;
}

describe("the ignore list and hide_automated (B24)", () => {
	let imap: MockImapServer;
	let sorted: MockImapServer;
	let withList: Client;
	let noList: Client;
	let autoDefault: Client;
	let sortList: Client;

	before(async () => {
		imap = await startServer(storage());
		sorted = await startServer(storage(), ["SORT"]);
		withList = await connectMcp(envFor(imap.address().port, { IGNORE_SENDERS: IGNORE }));
		noList = await connectMcp(envFor(imap.address().port));
		autoDefault = await connectMcp(envFor(imap.address().port, { IGNORE_SENDERS: IGNORE, HIDE_AUTOMATED: "true" }));
		sortList = await connectMcp(envFor(sorted.address().port, { IGNORE_SENDERS: IGNORE }));
	});
	after(async () => {
		for (const c of [withList, noList, autoDefault, sortList]) await c?.close();
		for (const s of [imap, sorted]) if (s) await close(s);
	});

	it("an exact address, an @domain and a prefix each hide their mail, and ignored_hidden counts it", async () => {
		const res = await call(withList, "list_emails", { limit: 50 });
		assert.deepEqual(uids(res), [16, 14, 12, 11, 10, 9, 8, 7, 6, 5, 4, 1]);
		assert.equal(res.ignored_hidden, 4);
		assert.equal(res.total_matches, 12, "total_matches counts only what is shown");
		assert.equal(res.automated_hidden, undefined);
	});

	it("include_ignored: true shows them again, with no count", async () => {
		const res = await call(withList, "list_emails", { limit: 50, include_ignored: true });
		assert.deepEqual(uids(res), [16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
		assert.equal(res.ignored_hidden, undefined);
		assert.equal(res.total_matches, 16);
	});

	it("an account without a list has no count", async () => {
		const res = await call(noList, "list_emails", { limit: 50 });
		assert.equal(res.messages.length, 16);
		assert.equal("ignored_hidden" in res, false);
		assert.equal("automated_hidden" in res, false);
	});

	it("limit counts only the mail shown: 2 ignored among the 5 newest leaves the 3 newest not ignored", async () => {
		const res = await call(withList, "list_emails", { limit: 3 });
		assert.deepEqual(uids(res), [16, 14, 12]);
		assert.equal(res.ignored_hidden, 4);
	});

	it("a substring rule: @example.com also hides @example.com.au", async () => {
		const imap2 = await startServer(storage());
		const mcp = await connectMcp(envFor(imap2.address().port, { IGNORE_SENDERS: "@example.com" }));
		try {
			const res = await call(mcp, "list_emails", { limit: 50 });
			assert.ok(!uids(res).includes(4), "bob@example.com.au is hidden");
			assert.ok(!uids(res).includes(1) && !uids(res).includes(16));
			assert.equal(res.ignored_hidden, 5, "Alice, bob, Carol, Dave and Erin; not news@news.example.com");
		} finally {
			await mcp.close();
			await close(imap2);
		}
	});

	it("search_emails hides them too, with its criteria", async () => {
		const res = await call(withList, "search_emails", { from: "noreply" });
		assert.deepEqual(res.messages, []);
		assert.equal(res.total_matches, 0);
		assert.equal(res.ignored_hidden, 2);
		const shown = await call(withList, "search_emails", { from: "noreply", include_ignored: true });
		assert.deepEqual(uids(shown), [15, 2]);
	});

	for (const [label, client] of [
		["without SORT", () => withList],
		["with SORT", () => sortList],
	] as const) {
		it(`all_folders sums ignored_hidden over the folders searched (${label})`, async () => {
			const res = await call(client(), "search_emails", { all_folders: true, limit: 50 });
			assert.deepEqual(res.folders_searched, ["INBOX", "Archive"]);
			assert.equal(res.ignored_hidden, 5);
			assert.equal(res.total_matches, 13);
			assert.ok(
				!res.messages.some((m) => /noreply|news\.example|alerts@/.test(m.from)),
				JSON.stringify(res.messages.map((m) => m.from)),
			);
			assert.deepEqual(
				res.messages.slice(0, 2).map((m) => [m.folder, m.uid]),
				[
					["Archive", 2],
					["INBOX", 16],
				],
			);
			const limited = await call(client(), "search_emails", { all_folders: true, limit: 2 });
			assert.deepEqual(
				limited.messages.map((m) => [m.folder, m.uid]),
				[
					["Archive", 2],
					["INBOX", 16],
				],
			);
		});
	}

	it("hide_automated hides each header's message, counted in automated_hidden; a message both rules hide counts in both", async () => {
		const res = await call(withList, "list_emails", { limit: 50, hide_automated: true });
		assert.deepEqual(uids(res), [16, 14, 12, 11, 4, 1]);
		assert.equal(res.ignored_hidden, 4);
		assert.equal(res.automated_hidden, 7);
		assert.equal(res.total_matches, 6);
		const alone = await call(noList, "list_emails", { limit: 50, hide_automated: true });
		assert.deepEqual(uids(alone), [16, 14, 13, 12, 11, 4, 3, 2, 1]);
		assert.equal(alone.automated_hidden, 7);
		assert.equal("ignored_hidden" in alone, false);
	});

	it("HIDE_AUTOMATED=true is the account's default, and hide_automated: false overrides it", async () => {
		const res = await call(autoDefault, "list_emails", { limit: 50 });
		assert.deepEqual(uids(res), [16, 14, 12, 11, 4, 1]);
		assert.equal(res.automated_hidden, 7);
		const off = await call(autoDefault, "list_emails", { limit: 50, hide_automated: false });
		assert.deepEqual(uids(off), [16, 14, 12, 11, 10, 9, 8, 7, 6, 5, 4, 1]);
		assert.equal("automated_hidden" in off, false);
		assert.equal(off.ignored_hidden, 4);
		const search = await call(autoDefault, "search_emails", { all_folders: true, limit: 50 });
		assert.equal(search.automated_hidden, 7);
		assert.equal(search.ignored_hidden, 5);
	});

	it("the arguments are checked: include_ignored and hide_automated booleans, format json or compact", async () => {
		assert.match(
			(await call(withList, "list_emails", { include_ignored: "yes" })).error,
			/include_ignored must be true or false/,
		);
		assert.match(
			(await call(withList, "search_emails", { hide_automated: 1 })).error,
			/hide_automated must be true or false/,
		);
		assert.match((await call(withList, "list_emails", { format: "csv" })).error, /format must be "json" or "compact"/);
		const tools = (await withList.listTools()).tools as ListedTool[];
		for (const name of ["list_emails", "search_emails"]) {
			const { description, inputSchema } = tools.find((t) => t.name === name) as ListedTool;
			const props = inputSchema.properties;
			assert.equal(props.include_ignored.type, "boolean", name);
			assert.equal(props.hide_automated.type, "boolean", name);
			assert.deepEqual(props.format.enum, ["json", "compact"], name);
			assert.match(description, /ignored_hidden.*automated_hidden.*format: "compact"/, name);
		}
	});
});

describe("a server that refuses HEADER searches (B24)", () => {
	it("hide_automated fails the folder as a failed search does, never shows it unfiltered", async () => {
		const imap = await startServer(storage(), [refuse("UID SEARCH", (data) => /HEADER/i.test(String(data)))]);
		const mcp = await connectMcp(envFor(imap.address().port));
		try {
			assert.match((await call(mcp, "list_emails", { hide_automated: true })).error, /refused to search "INBOX"/);
			const all = await call(mcp, "search_emails", { all_folders: true, hide_automated: true });
			assert.deepEqual(all.folders_searched, []);
			assert.deepEqual(
				all.folders_failed.map((f) => f.folder),
				["INBOX", "Archive"],
			);
			assert.deepEqual(all.messages, []);
			assert.equal((await call(mcp, "list_emails", {})).messages.length, 16, "without it the folder is listed");
		} finally {
			await mcp.close();
			await close(imap);
		}
	});
});

// Gmail answers HEADER List-Id "" with NO, and takes most of a minute for the other headers in a large mailbox, so on a
// server with X-GM-EXT-1 the headers of the matches are read here instead. Without it these calls fail, as they do in
// the describe above.
describe("hide_automated on Gmail, which can't search by header (B98)", () => {
	const commands: string[] = [];
	const clients: Client[] = [];
	let base: string;
	let imap: MockImapServer;
	/** A client on the Gmail mock whose calls check at most `limit` messages. */
	const connect = async (limit: number, settings: Record<string, string> = {}): Promise<Client> => {
		const config = loadConfig(envFor(imap.address().port, settings)) as AccountConfig;
		clients.push(await connectConfig({ ...config, attachmentScanLimit: limit }));
		return clients.at(-1) as Client;
	};

	before(async () => {
		base = mkdtempSync(join(tmpdir(), "imap-mcp-b98-"));
		imap = await startServer(storage(), [
			"X-GM-EXT-1",
			recordCommands(["UID SEARCH", "UID FETCH"], commands),
			refuse("UID SEARCH", (data) => /HEADER/i.test(String(data))),
		]);
	});
	after(async () => {
		for (const client of clients) await client.close();
		if (imap) await close(imap);
		rmSync(base, { recursive: true, force: true });
	});

	it("hides and counts the same messages as a search does, and no header is searched for", async () => {
		const mcp = await connect(2000);
		commands.length = 0;
		const res = await call(mcp, "list_emails", { limit: 50, hide_automated: true });
		assert.deepEqual(uids(res), [16, 14, 13, 12, 11, 4, 3, 2, 1]);
		assert.deepEqual([res.automated_hidden, res.total_matches, "scanned" in res], [7, 9, false]);
		assert.doesNotMatch(commands.filter((c) => /SEARCH/i.test(c)).join("\n"), /HEADER/i);
		assert.match(commands.join("\n"), /BODY\.PEEK\[HEADER\.FIELDS/i, "read without marking anything read");
		const search = await call(mcp, "search_emails", {
			from: "example",
			all_folders: true,
			limit: 50,
			hide_automated: true,
		});
		assert.ok(!search.folders_failed, JSON.stringify(search.folders_failed));
		assert.deepEqual([search.automated_hidden, search.total_matches], [7, 11]);
	});

	it("without it nothing more is fetched, and the result has no count", async () => {
		const mcp = await connect(2000);
		commands.length = 0;
		const res = await call(mcp, "list_emails", { limit: 50 });
		assert.deepEqual([res.messages.length, res.total_matches, "automated_hidden" in res], [16, 16, false]);
		assert.doesNotMatch(commands.join("\n"), /SEARCH.*HEADER/i);
		assert.equal(commands.filter((c) => /HEADER/i.test(c)).length, 1, "the listing's own, for bulk (B84)");
	});

	it("HIDE_AUTOMATED is the default here too, false overrides it, and the ignore list is still the server's search", async () => {
		const mcp = await connect(2000, { HIDE_AUTOMATED: "true", IGNORE_SENDERS: IGNORE });
		const res = await call(mcp, "list_emails", { limit: 50 });
		assert.deepEqual(uids(res), [16, 14, 12, 11, 4, 1]);
		assert.deepEqual([res.ignored_hidden, res.total_matches], [4, 6]);
		assert.equal(res.automated_hidden, 6, "15 is hidden by the ignore list already");
		const off = await call(mcp, "list_emails", { limit: 50, hide_automated: false });
		assert.deepEqual([off.total_matches, "automated_hidden" in off], [12, false]);
	});

	it("more matches than are checked in a call: limit is filled from the newest, with scanned instead of a total", async () => {
		const mcp = await connect(9);
		const res = await call(mcp, "list_emails", { limit: 4, hide_automated: true });
		assert.deepEqual(uids(res), [16, 14, 13, 12]);
		assert.deepEqual([res.scanned, res.automated_hidden, "total_matches" in res], [9, 4, false]);
		assert.equal(res.scan_limit_reached, undefined, "limit was found");
		const more = await call(mcp, "list_emails", { limit: 6, hide_automated: true });
		assert.deepEqual([uids(more), more.scan_limit_reached], [[16, 14, 13, 12, 11], true]);
	});

	it("new_only passes automated mail that fills a whole check, so the mark is never stuck", async () => {
		const mcp = await connect(3, { IMAP_STATE_DIR: join(base, "state") });
		const file = join(base, "state", "state.json");
		const check = async (limit: number): Promise<unknown[]> => {
			const res = await call(mcp, "list_emails", { new_only: true, mark_checked: true, limit, hide_automated: true });
			return [uids(res), res.automated_hidden, res.more_new, res.scan_limit_reached, res.marked_checked_uid];
		};
		assert.equal((await check(1)).at(-1), 16, "a first check marks the folder's newest");
		const state = JSON.parse(readFileSync(file, "utf8")) as {
			accounts: Record<string, { folders: { INBOX: { last_uid: number } } }>;
		};
		for (const account of Object.values(state.accounts)) account.folders.INBOX.last_uid = 4;
		writeFileSync(file, JSON.stringify(state));
		// 5 to 10 are automated, 11 to 14 aren't, 15 is.
		assert.deepEqual(await check(5), [[], 3, true, true, 7]);
		assert.deepEqual(await check(5), [[], 3, true, true, 10]);
		assert.deepEqual(
			await check(2),
			[[12, 11], 0, true, undefined, 12],
			"limit was found: marked as far as it was listed",
		);
		assert.deepEqual(await check(5), [[14, 13], 1, true, true, 15]);
		assert.deepEqual(await check(5), [[16], 0, undefined, undefined, 16]);
		assert.deepEqual(await check(5), [[], 0, undefined, undefined, 16]);
	});
});

describe("isAutomated: the search's rules on fetched headers (B98)", () => {
	const judge = (headers: string | undefined): boolean =>
		isAutomated({ headers: headers === undefined ? undefined : Buffer.from(headers) } as Parameters<
			typeof isAutomated
		>[0]);

	it("a marking header counts whatever it says, and in any case; Precedence only by its value", () => {
		for (const headers of [
			"Auto-Submitted: no\r\n\r\n",
			"LIST-ID:\r\n\r\n",
			"list-unsubscribe:\r\n <mailto:u@list.example>\r\n\r\n",
			"Precedence: Bulk\r\n\r\n",
			"Precedence:\r\n\tlist\r\n\r\n",
			"Precedence: first-class\r\nPrecedence: junk\r\n\r\n",
		])
			assert.equal(judge(headers), true, JSON.stringify(headers));
	});

	it("anything else doesn't, a folded line that only looks like a header included; nor does a message without headers", () => {
		for (const headers of [
			undefined,
			"",
			"\r\n",
			"Precedence: first-class\r\n\r\n",
			"Precedence:\r\n\r\n",
			"Precedence: first-class\r\n Auto-Submitted: x\r\n\r\n",
			"X-List-Id: <x>\r\n\r\n",
		])
			assert.equal(judge(headers), false, JSON.stringify(headers));
	});
});

describe("IGNORE_SENDERS and HIDE_AUTOMATED at startup (B24)", () => {
	const base = { IMAP_HOST: "imap.example.com", IMAP_USER: "me@example.com", IMAP_PASSWORD: "p" };
	const problems = (extra: Record<string, string>): string[] => validateConfig(loadConfig({ ...base, ...extra }));

	it("a list of up to 50 entries, each trimmed, is accepted", () => {
		const list = Array.from({ length: MAX_IGNORE_SENDERS }, (_, i) => `sender${i}@example.com`);
		assert.deepEqual(problems({ IGNORE_SENDERS: list.join(" , ") }), []);
		assert.deepEqual((loadConfig({ ...base, IGNORE_SENDERS: list.join(" , ") }) as AccountConfig).ignoreSenders, list);
		assert.equal(
			(loadConfig({ ...base, IGNORE_SENDERS: "  " }) as AccountConfig).ignoreSenders,
			null,
			"blank is no list",
		);
	});

	it("51 entries, an entry with a space, an empty entry, a quote or a control character stop the server, by position", () => {
		const many = Array.from({ length: 51 }, (_, i) => `s${i}@example.com`).join(",");
		assert.deepEqual(problems({ IGNORE_SENDERS: many }), ["IGNORE_SENDERS has 51 entries; the most is 50"]);
		assert.deepEqual(problems({ IGNORE_SENDERS: "a@example.com,secret part@example.com" }), [
			"IGNORE_SENDERS entry 2 holds a space",
		]);
		assert.deepEqual(problems({ IGNORE_SENDERS: "a@example.com,,b@example.com" }), [
			"IGNORE_SENDERS entry 2 is empty (two commas together, or one at the start or end)",
		]);
		assert.deepEqual(problems({ IGNORE_SENDERS: "a@example.com," }), [
			"IGNORE_SENDERS entry 2 is empty (two commas together, or one at the start or end)",
		]);
		assert.deepEqual(problems({ IGNORE_SENDERS: '"x"@example.com' }), ["IGNORE_SENDERS entry 1 holds a quote"]);
		assert.deepEqual(problems({ IGNORE_SENDERS: `a\u0007b,c${LS}d` }), [
			"IGNORE_SENDERS entry 1 holds a control character or a line break",
			"IGNORE_SENDERS entry 2 holds a control character or a line break",
		]);
		assert.deepEqual(problems({ IGNORE_SENDERS: "x".repeat(255) }), ["IGNORE_SENDERS entry 1 is over 254 characters"]);
		for (const p of problems({ IGNORE_SENDERS: "a@example.com,secret part@example.com" }))
			assert.ok(!p.includes("secret"), "never the text");
	});

	// 2.3 audit, ST7: imapflow sends "\Seen" as a bare flag atom, the server answers BAD to FROM \Seen, and every listing
	// of the account failed. A backslash further in is sent quoted, so it stays allowed.
	it("an entry starting with a backslash stops the server, by position", () => {
		assert.deepEqual(problems({ IGNORE_SENDERS: "a@example.com,\\Seen,\\" }), [
			"IGNORE_SENDERS entry 2 starts with a backslash",
			"IGNORE_SENDERS entry 3 starts with a backslash",
		]);
		assert.deepEqual(problems({ IGNORE_SENDERS: "a\\b@example.com" }), []);
	});

	it("HIDE_AUTOMATED is true or false", () => {
		assert.equal((loadConfig({ ...base, HIDE_AUTOMATED: " TRUE " }) as AccountConfig).hideAutomated, true);
		assert.equal((loadConfig(base) as AccountConfig).hideAutomated, false);
		assert.deepEqual(problems({ HIDE_AUTOMATED: "yes" }), ['HIDE_AUTOMATED must be true or false (got "yes")']);
	});

	it("per account: a numbered variable is named by its own name, and the file takes a string and a boolean", () => {
		const numbered = {
			IMAP_1_NAME: "work",
			IMAP_1_HOST: "h",
			IMAP_1_USER: "u",
			IMAP_1_PASSWORD: "p",
			IMAP_1_IGNORE_SENDERS: "noreply@",
			IMAP_2_NAME: "home",
			IMAP_2_HOST: "h",
			IMAP_2_USER: "u",
			IMAP_2_PASSWORD: "p",
			IMAP_2_IGNORE_SENDERS: "a b",
			IMAP_2_HIDE_AUTOMATED: "true",
		};
		assert.deepEqual(validateConfig(loadConfig(numbered)), [
			'account "home" (IMAP_2_*): IMAP_2_IGNORE_SENDERS entry 1 holds a space',
		]);
		const ok = loadConfig({ ...numbered, IMAP_2_IGNORE_SENDERS: "@news.example" }) as ServerConfig;
		assert.deepEqual(
			ok.accounts.map((a) => [a.name, a.ignoreSenders, a.hideAutomated]),
			[
				["work", ["noreply@"], false],
				["home", ["@news.example"], true],
			],
		);
		const dir = mkdtempSync(join(tmpdir(), "imap-mcp-b24-"));
		try {
			const file = join(dir, "accounts.json");
			writeFileSync(
				file,
				JSON.stringify({
					accounts: {
						work: {
							IMAP_HOST: "h",
							IMAP_USER: "u",
							IMAP_PASSWORD_CREDENTIAL: "c",
							IGNORE_SENDERS: "noreply@,@x.example",
							HIDE_AUTOMATED: true,
						},
					},
				}),
			);
			const config = loadConfig({ IMAP_ACCOUNTS_FILE: file }) as ServerConfig;
			assert.deepEqual(validateConfig(config), []);
			assert.deepEqual(
				[config.accounts[0]?.ignoreSenders, config.accounts[0]?.hideAutomated],
				[["noreply@", "@x.example"], true],
			);
			writeFileSync(
				file,
				JSON.stringify({
					accounts: {
						work: { IMAP_HOST: "h", IMAP_USER: "u", IMAP_PASSWORD_CREDENTIAL: "c", IGNORE_SENDERS: ["noreply@"] },
					},
				}),
			);
			assert.match(
				validateConfig(loadConfig({ IMAP_ACCOUNTS_FILE: file })).join("\n"),
				/IGNORE_SENDERS must be a string \(got array\)/,
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

/** An account's entry in a listing across accounts. */
type Entry = AcrossReply<"list_emails">["accounts"][number];

describe("the ignore list across accounts and with new_only (B24)", () => {
	it('"all" applies each account\'s own list', async () => {
		const work = await accountImap("gmail", "alice", `pw-${randomUUID()}`);
		const home = await accountImap("plain", "bob", `pw-${randomUUID()}`);
		const config = loadConfig({
			...numberedEnv([
				[work, "sender30@"],
				[home, "sender29@,sender28@"],
			]),
		});
		assert.deepEqual(validateConfig(config), []);
		const mcp = await connectConfig(config);
		try {
			const res = await call(mcp, "list_emails", { account: "all", limit: 3, previews: false });
			const [w, h] = res.accounts as [Entry, Entry];
			assert.deepEqual([w.account, h.account], ["work", "home"]);
			assert.deepEqual(
				w.messages.map((m) => m.subject),
				["pending purge", "Message 29", "Message 28"],
			);
			assert.equal(w.ignored_hidden, 1);
			assert.deepEqual(
				h.messages.map((m) => m.subject),
				["pending purge", "Message 30", "Message 27"],
			);
			assert.equal(h.ignored_hidden, 2);
			const searched = await call(mcp, "search_emails", {
				account: "all",
				all_folders: true,
				limit: 50,
				previews: false,
			});
			assert.deepEqual(
				searched.accounts.map((a) => a.ignored_hidden),
				[1, 2],
			);
			const subjects = searched.accounts.map((a) => a.messages.map((m) => m.subject)) as [string[], string[]];
			assert.ok(!subjects[0].includes("Message 30") && subjects[0].includes("Message 29"), JSON.stringify(subjects[0]));
			assert.ok(
				subjects[1].includes("Message 30") &&
					!subjects[1].includes("Message 29") &&
					!subjects[1].includes("Message 28"),
				JSON.stringify(subjects[1]),
			);
		} finally {
			await mcp.close();
			for (const s of [work, home]) await close(s.server);
		}
	});

	it("new_only lists only the new mail not ignored; the mark moves to the highest listed", async () => {
		const base = mkdtempSync(join(tmpdir(), "imap-mcp-b24-"));
		const imap = await startImap("gmail");
		const port = imap.address().port;
		const mcp = await connectMcp(envFor(port, { IMAP_STATE_DIR: join(base, "state"), IGNORE_SENDERS: "noreply@" }));
		const append = (from: string, subject: string): Promise<void> =>
			appendRaw(
				port,
				"INBOX",
				`From: ${from}\r\nSubject: ${subject}\r\nMessage-ID: <${randomUUID()}@example.com>\r\n\r\nnew`,
				[],
			);
		try {
			const first = await call(mcp, "list_emails", { new_only: true, mark_checked: true, limit: 5 });
			assert.equal(first.first_check, true);
			assert.equal(first.marked_checked_uid, 31);
			assert.equal(first.ignored_hidden, 0);
			await append("noreply@shop.example", "ignored one"); // 32
			await append("friend@example.com", "shown"); // 33
			await append("noreply@shop.example", "ignored two"); // 34
			const next = await call(mcp, "list_emails", { new_only: true, mark_checked: true });
			assert.deepEqual(uids(next), [33]);
			assert.equal(next.total_matches, 1);
			assert.equal(next.ignored_hidden, 2, "both new ignored messages, and none of the older mail");
			assert.equal(next.marked_checked_uid, 33);
			const after = await call(mcp, "list_emails", { new_only: true });
			assert.deepEqual(uids(after), []);
			assert.equal(after.ignored_hidden, 1, "the ignored message above the mark is still new, and hidden again");
			assert.deepEqual(uids(await call(mcp, "list_emails", { new_only: true, include_ignored: true })), [34]);
		} finally {
			await mcp.close();
			await close(imap);
			rmSync(base, { recursive: true, force: true });
		}
	});

	it("include_ignored keeps hide_automated; new_only in compact form marks what it listed; a first check counts the folder", async () => {
		const base = mkdtempSync(join(tmpdir(), "imap-mcp-b24-"));
		const imap = await startServer(storage());
		const port = imap.address().port;
		const mcp = await connectMcp(envFor(port, { IMAP_STATE_DIR: join(base, "state"), IGNORE_SENDERS: IGNORE }));
		const append = (from: string, subject: string): Promise<void> =>
			appendRaw(
				port,
				"INBOX",
				`From: ${from}\r\nSubject: ${subject}\r\nMessage-ID: <${randomUUID()}@example.com>\r\n\r\nnew`,
				[],
			);
		const lineUids = (res: Reply<"list_emails">): (string | undefined)[] =>
			res.lines.map((line) => line.split("\t")[0]);
		try {
			const both = await call(mcp, "list_emails", { limit: 50, include_ignored: true, hide_automated: true });
			assert.deepEqual(
				uids(both),
				[16, 14, 13, 12, 11, 4, 3, 2, 1],
				"the ignored senders are back, the automated mail is not",
			);
			assert.equal(both.automated_hidden, 7);
			assert.equal("ignored_hidden" in both, false);

			const first = await call(mcp, "list_emails", { new_only: true, mark_checked: true, format: "compact", limit: 3 });
			assert.equal(first.first_check, true);
			assert.equal(first.messages, undefined);
			assert.equal(first.format, "compact");
			assert.deepEqual(lineUids(first), ["16", "14", "12"]);
			assert.equal(first.total_matches, 12, "a first check counts the folder's mail shown");
			assert.equal(first.ignored_hidden, 4, "and the folder's mail hidden, not only among the newest listed");
			assert.equal(first.marked_checked_uid, 16);

			await append("noreply@shop.example", "ignored"); // 17
			await append("friend@example.com", "shown"); // 18
			const next = await call(mcp, "list_emails", { new_only: true, mark_checked: true, format: "compact" });
			assert.deepEqual(lineUids(next), ["18"]);
			assert.equal(next.ignored_hidden, 1);
			assert.equal(next.marked_checked_uid, 18, "the mark moves to the highest UID listed in compact form too");
			assert.deepEqual((await call(mcp, "list_emails", { new_only: true, format: "compact" })).lines, []);
		} finally {
			await mcp.close();
			await close(imap);
			rmSync(base, { recursive: true, force: true });
		}
	});
});

/** The compact fixture, by UID: two senders and an attachment; an unparsable date and a long preview; a Message-ID Archive shares. */
function compactStorage(): MockStorage {
	const subject = encodedWord(`Line one\r\nLine\ttwo${LS}three${PS}four`);
	const evil = encodedWord("Evil\tName\r\nX");
	return {
		INBOX: {
			messages: [
				{
					raw:
						`From: Ann <ann@example.com>, Ben <ben@example.com>\r\nTo: me@example.com\r\nSubject: ${subject}\r\n` +
						"Message-ID: <c1@example.com>\r\nDate: Mon, 14 Dec 2026 09:30:00 +0100\r\n" +
						mime("mixed", [
							"Content-Type: text/plain; charset=utf-8\r\n\r\nHello\tthere\r\nworld",
							'Content-Type: application/pdf\r\nContent-Disposition: attachment; filename="a.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERg==',
						]),
					flags: ["\\Seen", "\\Answered"],
					internaldate: at(1),
				},
				{
					raw: `From: ${evil} <plain@example.com>\r\nSubject: Plain\r\nMessage-ID: <c2@example.com>\r\nDate: 2026-13-45T99:99 soon\r\n\r\n${"word ".repeat(40)}`,
					flags: ["\\Flagged", "\\Draft"],
					internaldate: at(2),
				},
				message(3, "Dup <dup@example.com>", "Original", { id: "dup@example.com" }),
			],
		},
		"": {
			separator: "/",
			folders: { Archive: { messages: [message(4, "Dup <dup@example.com>", "Changed", { id: "dup@example.com" })] } },
		},
	};
}

describe("the compact format (B24)", () => {
	let imap: MockImapServer;
	let mcp: Client;
	before(async () => {
		imap = await startServer(compactStorage());
		mcp = await connectMcp(envFor(imap.address().port));
	});
	after(async () => {
		await mcp?.close();
		if (imap) await close(imap);
	});

	const fields = (res: { lines: string[] }): string[][] => res.lines.map((line) => line.split("\t"));

	it("gives the columns and one line per message: UTC date, the first sender and +n, the flag letters", async () => {
		const json = await call(mcp, "list_emails", {});
		const res = await call(mcp, "list_emails", { format: "compact" });
		assert.equal(res.messages, undefined);
		assert.equal(res.format, "compact");
		assert.equal(res.folder, "INBOX");
		assert.equal(res.total_matches, json.total_matches, "every other field is kept");
		assert.deepEqual(res.columns, ["uid", "date", "from", "subject", "flags", "preview"]);
		const [third, second, first] = fields(res) as [string[], string[], string[]];
		assert.deepEqual(first, [
			"1",
			"2026-12-14 08:30",
			"Ann <ann@example.com> +1",
			"Line one Line two three four",
			"S A @",
			"Hello there world",
		]);
		assert.deepEqual(
			second.slice(0, 5),
			["2", "2026-13-45T99:99 soon", '"Evil Name X" <plain@example.com>', "Plain", "F D"],
			"a Date header that only starts like a date is kept whole",
		);
		assert.equal(third[1], "2026-12-01 08:03");
		assert.equal(third[4], "", "no flags");
	});

	it("cuts the preview at 80 characters with …", async () => {
		const [, second] = fields(await call(mcp, "list_emails", { format: "compact" }));
		const preview = second?.[5] as string;
		assert.ok(preview.endsWith("…"), preview);
		assert.ok([...preview].length <= 81, preview);
		assert.ok(preview.startsWith("word word"), preview);
	});

	it("keeps a subject or name with CR LF, a tab, U+2028 and U+2029 on one line and in one column", async () => {
		const res = await call(mcp, "list_emails", { format: "compact" });
		for (const line of res.lines) {
			assert.doesNotMatch(line, new RegExp(`[\\r\\n${LS}${PS}]`));
			assert.equal(line.split("\t").length, res.columns.length, line);
		}
	});

	// 2.3 audit, ST5 and ST6: format characters and wide spaces passed through, and a Date header that isn't a date was
	// kept whole however long.
	it("drops format characters (bidi, zero-width, BOM), makes wide spaces one space, and cuts a non-date Date at 40", () => {
		const row = (
			summary: CompactRow["summary"],
			from = [{ name: "Eve⁦‮", address: "eve@example.com" }],
		): CompactRow => ({
			msg: { uid: 7, envelope: { from }, flags: new Set<string>() },
			summary,
			preview: "pre​view  text",
		});
		const [line] = compactList([row({ date: "x".repeat(5000), subject: "A‮b​c﻿  d e⁦f⁩" })]).lines;
		assert.deepEqual(line?.split("\t"), [
			"7",
			`${"x".repeat(40)}…`,
			"Eve <eve@example.com>",
			"Abc d ef",
			"",
			"preview text",
		]);
		assert.equal(
			compactList([row({ date: "soon", subject: "s" })]).lines[0]?.split("\t")[1],
			"soon",
			"a short one is kept",
		);
		assert.equal(
			compactList([row({ date: "2026-12-14T08:30:00.000Z", subject: "s" })]).lines[0]?.split("\t")[1],
			"2026-12-14 08:30",
		);
	});

	it("has no preview column with previews: false", async () => {
		const res = await call(mcp, "list_emails", { format: "compact", previews: false });
		assert.deepEqual(res.columns, ["uid", "date", "from", "subject", "flags"]);
		assert.equal(fields(res)[2]?.length, 5);
	});

	it("adds the folder column with all_folders, and dup when a listed copy has duplicate_message_id", async () => {
		const json = await call(mcp, "search_emails", { all_folders: true });
		assert.ok(json.messages.some((m) => m.duplicate_message_id));
		const res = await call(mcp, "search_emails", { all_folders: true, format: "compact" });
		assert.deepEqual(res.columns, ["uid", "folder", "date", "from", "subject", "flags", "dup", "preview"]);
		assert.deepEqual(res.folders_searched, json.folders_searched);
		assert.deepEqual(
			fields(res).map((f) => [f[0], f[1], f[4], f[6]]),
			[
				["1", "Archive", "Changed", "yes"],
				["3", "INBOX", "Original", "yes"],
				["2", "INBOX", "Plain", ""],
				["1", "INBOX", "Line one Line two three four", ""],
			],
		);
		const plain = await call(mcp, "search_emails", { subject: "Plain", format: "compact" });
		assert.deepEqual(
			plain.columns,
			["uid", "date", "from", "subject", "flags", "preview"],
			"no dup column without a duplicate",
		);
		assert.equal(plain.folder, "INBOX");
		const short = await call(mcp, "search_emails", { all_folders: true, format: "compact", previews: false });
		assert.deepEqual(
			short.columns,
			["uid", "folder", "date", "from", "subject", "flags", "dup"],
			"dup last without previews",
		);
		assert.deepEqual(
			fields(short).map((f) => [f.length, f[6]]),
			[
				[7, "yes"],
				[7, "yes"],
				[7, ""],
				[7, ""],
			],
		);
	});

	it("an empty list has its columns and no lines", async () => {
		const res = await call(mcp, "search_emails", { subject: "nothing like this", format: "compact" });
		assert.deepEqual(res.lines, []);
		assert.equal(res.columns.length, 6);
	});

	it("is smaller than the JSON form: under 40% for 20 listed messages", async () => {
		const big = await startImap("gmail");
		const client = await connectMcp(envFor(big.address().port));
		try {
			// As the server prints a result (src/lib/server.ts's ok).
			const size = async (args: ToolArgs): Promise<number> =>
				Buffer.byteLength(JSON.stringify(await call(client, "list_emails", { limit: 20, ...args }), null, 2));
			const json = await size({});
			const compact = await size({ format: "compact" });
			// 34% here (the sample in docs/guide/saving-tokens.md: 38%); 2.3 review, CO12: the bound was 60%.
			assert.ok(compact < json * 0.4, `compact ${compact} bytes, JSON ${json}`);
		} finally {
			await client.close();
			await close(big);
		}
	});
});

describe("the compact format across accounts (B24)", () => {
	it("puts columns and lines in each account's entry, and the total cap counts lines", async () => {
		const one = await accountImap("gmail", "alice", `pw-${randomUUID()}`);
		const two = await accountImap("plain", "bob", `pw-${randomUUID()}`);
		const env = numberedEnv([[one], [two]]);
		const config = loadConfig(env);
		assert.deepEqual(validateConfig(config), []);
		const mcp = await connectConfig(config);
		const config5 = loadConfig(env);
		config5.accountResultLimit = 5;
		const capped = await connectConfig(config5);
		try {
			const res = await call(mcp, "list_emails", { account: "all", limit: 2, format: "compact" });
			assert.deepEqual(
				res.accounts.map((a) => [a.account, a.format, a.columns.length, a.lines.length]),
				[
					["work", "compact", 6, 2],
					["home", "compact", 6, 2],
				],
			);
			const search = await call(mcp, "search_emails", {
				account: ["home"],
				all_folders: true,
				limit: 2,
				format: "compact",
			});
			assert.deepEqual(search.accounts[0]?.columns.slice(0, 2), ["uid", "folder"]);
			const cut = await call(capped, "list_emails", { account: "all", limit: 3, format: "compact" });
			assert.deepEqual(cut.accounts[1], { account: "home", not_read: "result limit" });
			assert.equal(cut.result_limit_reached, true);
		} finally {
			for (const c of [mcp, capped]) await c.close();
			for (const s of [one, two]) await close(s.server);
		}
	});
});
