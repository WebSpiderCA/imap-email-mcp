// B22: the read tools across accounts. list_folders, list_emails, search_emails, sender_stats and check_account take account: "all" or a list of
// names; the accounts are read one after another, each over its own connection, and the result is grouped by account,
// a failed account listed as failed (never as empty), the accounts past the total cap listed as not read. Every other
// tool takes one account. Each account has its own mock IMAP server, accepting only its own user and password.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { randomUUID } from "node:crypto";
import { loadConfig, validateConfig } from "../src/lib/config.ts";
import { ACCOUNT_RESULT_LIMIT } from "../src/lib/server.ts";
import { accountReads } from "../src/lib/tools/read.ts";
import { MAX_LIMIT } from "../src/lib/validation.ts";
import type { ServerConfig, ToolArgs, ToolName } from "../src/types/index.ts";
import type { MockImapServer, MockPlugin } from "./support/hoodiecrow.ts";
import { type AcrossReply, call, connectConfig, connectMcp, envFor, type ListedTool } from "./support/mcp.ts";
import {
	accountImap,
	type AccountImap,
	appendRaw,
	type CapturingSmtp,
	stall,
	startImap,
	startSmtp,
} from "./support/mocks.ts";

/** An account of a test's config; `extra` are more settings, by their names without the prefix. */
type TestAccount = {
	name: string;
	imap: AccountImap;
	user: string;
	password: string;
	extra?: Record<string, string | number>;
};

/** The accounts of the main tests. */
type AccountName = "work" | "home" | "side";

/** An account's entry in a listing across accounts. */
type Entry = AcrossReply<"list_emails">["accounts"][number];

/** An account's entry in list_folders' result across accounts. */
type FolderEntry = AcrossReply<"list_folders">["accounts"][number];

/** An account's entry whichever of the three tools gave it: a listing has messages, list_folders' has folders. */
type AnyEntry = { account: string; error: string; messages?: unknown[]; folders?: unknown[] };

/** The numbered variables for `list` ({ name, imap, user, password, extra }), account n being list[n - 1]. */
function numberedEnv(list: TestAccount[]): Record<string, string> {
	const env: Record<string, string> = {};
	list.forEach(({ name, imap, user, password, extra = {} }, i) => {
		const n = i + 1;
		const settings = {
			NAME: name,
			HOST: "127.0.0.1",
			PORT: imap.port,
			TLS: "false",
			REQUIRE_TLS: "false",
			USER: user,
			PASSWORD: password,
			...extra,
		};
		for (const [k, v] of Object.entries(settings)) env[`IMAP_${n}_${k}`] = String(v);
	});
	return env;
}

/** A config from the numbered variables, checked; `limit` sets the test-only total cap. */
function configFor(list: TestAccount[], limit?: number): ServerConfig {
	const config = loadConfig(numberedEnv(list)) as ServerConfig;
	assert.deepEqual(validateConfig(config), []);
	if (limit !== undefined) config.accountResultLimit = limit;
	return config;
}

describe("reads across accounts (B22)", () => {
	// Both filled in `before`, one of each per account.
	const servers = {} as Record<AccountName, AccountImap>;
	const accounts = {} as Record<AccountName, TestAccount>;
	/** Which account's server each connection reached, in order. */
	const order: AccountName[] = [];
	let smtp: CapturingSmtp;
	let two: Client;
	let three: Client;
	let failing: Client;
	let capped: Client;

	before(async () => {
		for (const [name, layout, user] of [
			["work", "gmail", "alice"],
			["home", "plain", "bob"],
			["side", "gmail", "carol"],
		] as const) {
			const password = `pw-${name}-${randomUUID()}`;
			servers[name] = await accountImap(layout, user, password);
			servers[name].server.server.on("connection", () => order.push(name));
			accounts[name] = { name, imap: servers[name], user, password };
			// A message only this account has, the newest in its INBOX.
			await appendRaw(
				servers[name].port,
				"INBOX",
				`From: x@example.com\r\nSubject: only in ${name}\r\nMessage-ID: <${name}@example.com>\r\n\r\nhi`,
				[],
			);
		}
		smtp = await startSmtp();
		const send = {
			ALLOW_SEND: "true",
			SMTP_HOST: "127.0.0.1",
			SMTP_PORT: smtp.port,
			SMTP_SECURE: "false",
			SMTP_REQUIRE_TLS: "false",
			EMAIL_FROM: "a@work.example",
		};
		two = await connectConfig(configFor([{ ...accounts.work, extra: send }, accounts.home]));
		three = await connectConfig(configFor([accounts.work, accounts.home, accounts.side]));
		// "broken" is home's server with a wrong password: its login is refused.
		failing = await connectConfig(
			configFor([accounts.work, { ...accounts.home, name: "broken", password: "wrong-password" }]),
		);
		capped = await connectConfig(configFor([accounts.work, accounts.home, accounts.side], 5));
	});
	// Everything started is stopped even when `before` failed part way.
	after(async () => {
		for (const c of [two, three, failing, capped]) await c?.close();
		for (const s of [...Object.values(servers), smtp].filter(Boolean))
			await new Promise<void>((resolve) => s.server.close(resolve));
	});

	/** `fn`'s call: each server's new connections, and the accounts reached in order. */
	async function reached<Out>(
		fn: () => Promise<Out>,
	): Promise<{ out: Out; counts: Record<string, number>; order: AccountName[] }> {
		const start = Object.fromEntries(Object.entries(servers).map(([k, s]) => [k, s.connections]));
		const from = order.length;
		const out = await fn();
		const counts = Object.fromEntries(
			Object.entries(servers).map(([k, s]) => [k, s.connections - (start[k] as number)]),
		);
		return { out, counts, order: order.slice(from) };
	}

	const names = (res: { accounts: { account: string }[] }): string[] => res.accounts.map((a) => a.account);
	const newest = (entry: Entry): string | undefined => entry.messages[0]?.subject;

	it('the widened tools take a name, "all" or a list; every other tool takes one name, saying so', async () => {
		const tools = (await three.listTools()).tools as ListedTool[];
		for (const tool of tools) {
			const prop = tool.inputSchema.properties.account;
			assert.ok(tool.inputSchema.required.includes("account"), tool.name);
			if (["list_folders", "list_emails", "search_emails", "sender_stats", "check_account"].includes(tool.name)) {
				assert.deepEqual(
					prop.anyOf,
					[
						{ type: "string", enum: ["work", "home", "side", "all"] },
						{
							type: "array",
							items: { type: "string", enum: ["work", "home", "side"] },
							minItems: 1,
							maxItems: 3,
							uniqueItems: true,
						},
					],
					tool.name,
				);
				assert.match(prop.description, /"all" for every account/, tool.name);
				assert.match(
					prop.description,
					new RegExp(`At most ${ACCOUNT_RESULT_LIMIT} messages are listed in all`),
					tool.name,
				);
			} else {
				assert.deepEqual([prop.type, prop.enum], ["string", ["work", "home", "side"]], tool.name);
				assert.match(
					prop.description,
					/one account, never "all" or a list \(only list_folders, list_emails, search_emails, sender_stats, check_account read several\)/,
					tool.name,
				);
			}
		}
		assert.ok(ACCOUNT_RESULT_LIMIT >= MAX_LIMIT, "one account at the largest limit always fits");
	});

	it('list_emails: "all" reads every account in configuration order, each over its own connection', async () => {
		const { out, counts, order: seen } = await reached(() => call(three, "list_emails", { account: "all", limit: 2 }));
		assert.deepEqual(names(out), ["work", "home", "side"]);
		assert.deepEqual(seen, ["work", "home", "side"], "one after another, in order");
		assert.deepEqual(counts, { work: 1, home: 1, side: 1 });
		for (const entry of out.accounts) {
			assert.deepEqual(
				Object.keys(entry).slice(0, 2),
				["account", "folder"],
				"the account's own result, account first",
			);
			assert.equal(entry.folder, "INBOX");
			assert.equal(entry.messages.length, 2, "limit applies to each account");
			assert.equal(newest(entry), `only in ${entry.account}`, "each account's own mailbox");
			assert.equal(typeof entry.total_matches, "number");
		}
		assert.equal(out.accounts_failed, undefined, "none failed");
		assert.equal(out.result_limit_reached, undefined);
	});

	it("list_emails: a list is read in its order, and only the accounts named are reached", async () => {
		const {
			out,
			counts,
			order: seen,
		} = await reached(() => call(three, "list_emails", { account: ["side", "work"], limit: 1 }));
		assert.deepEqual(names(out), ["side", "work"]);
		assert.deepEqual(seen, ["side", "work"]);
		assert.deepEqual(counts, { work: 1, home: 0, side: 1 });
		assert.deepEqual(out.accounts.map(newest), ["only in side", "only in work"]);
		const pair = await reached(() =>
			call(two, "list_emails", { account: ["home", "work"], limit: 1, unseen_only: true }),
		);
		assert.deepEqual(names(pair.out), ["home", "work"]);
		assert.deepEqual(pair.counts, { work: 1, home: 1, side: 0 });
		// Each entry is exactly what the account alone gives.
		assert.deepEqual(
			pair.out.accounts[0],
			await call(two, "list_emails", { account: "home", limit: 1, unseen_only: true }),
		);
	});

	it('search_emails: "all" and a list, with and without all_folders', async () => {
		const { out, counts } = await reached(() => call(three, "search_emails", { account: "all", subject: "only in" }));
		assert.deepEqual(names(out), ["work", "home", "side"]);
		assert.deepEqual(counts, { work: 1, home: 1, side: 1 });
		for (const entry of out.accounts) {
			assert.deepEqual([entry.folder, entry.messages.map((m) => m.subject)], ["INBOX", [`only in ${entry.account}`]]);
		}
		const across = await reached(() =>
			call(three, "search_emails", { account: ["home", "side"], subject: "only in", all_folders: true }),
		);
		assert.deepEqual(names(across.out), ["home", "side"]);
		assert.deepEqual(across.counts, { work: 0, home: 1, side: 1 });
		for (const entry of across.out.accounts) {
			assert.ok(
				Array.isArray(entry.folders_searched) && entry.folders_searched.includes("INBOX"),
				JSON.stringify(entry),
			);
			assert.deepEqual(
				entry.messages.map((m) => [m.folder, m.subject]),
				[["INBOX", `only in ${entry.account}`]],
			);
		}
		assert.deepEqual(
			across.out.accounts[1],
			await call(three, "search_emails", { account: "side", subject: "only in", all_folders: true }),
		);
		const both = await call(two, "search_emails", { account: "all", subject: "Message 12", all_folders: true });
		assert.deepEqual(names(both), ["work", "home"]);
		for (const entry of both.accounts)
			assert.deepEqual(
				entry.messages.map((m) => m.subject),
				["Message 12"],
				entry.account,
			);
	});

	it('list_folders: "all" gives each account\'s folders under its name', async () => {
		const { out, counts } = await reached(() => call(three, "list_folders", { account: "all" }));
		assert.deepEqual(names(out), ["work", "home", "side"]);
		assert.deepEqual(counts, { work: 1, home: 1, side: 1 });
		const [work, home, side] = out.accounts as [FolderEntry, FolderEntry, FolderEntry];
		assert.ok(work.folders.some((f) => f.path === "[Gmail]/Sent Mail"));
		assert.ok(home.folders.some((f) => f.path === "INBOX.Sent"));
		assert.ok(!home.folders.some((f) => f.path === "[Gmail]/Sent Mail"));
		assert.deepEqual(side.folders, work.folders, "the same layout");
		const listed = await call(two, "list_folders", { account: ["home"] });
		assert.deepEqual(listed, { accounts: [await call(two, "list_folders", { account: "home" })] });
	});

	it('list_folders with counts: "all" counts each account\'s folders, over one connection for each (B75)', async () => {
		const { out, counts } = await reached(() => call(three, "list_folders", { account: "all", counts: true }));
		assert.deepEqual(names(out), ["work", "home", "side"]);
		assert.deepEqual(counts, { work: 1, home: 1, side: 1 });
		for (const { account, folders } of out.accounts) {
			assert.equal(folders.find((f) => f.path === "INBOX")?.messages, 32, account);
			assert.ok(folders.every((f) => !f.selectable || typeof f.unseen === "number"));
		}
		const bad = await call(two, "list_folders", { account: "all", counts: "yes" });
		assert.equal(bad.error, "Error: counts must be true or false");
	});

	it("an account whose login is refused is listed with its error and in accounts_failed, the others' messages kept", async () => {
		for (const [tool, args] of [
			["list_emails", { limit: 2 }],
			["search_emails", { subject: "only in" }],
			["search_emails", { all_folders: true, limit: 1 }],
			["list_folders", {}],
		] as const) {
			const res = await call(failing, tool, { account: "all", ...args });
			assert.deepEqual(names(res), ["work", "broken"], tool);
			assert.deepEqual(res.accounts_failed, ["broken"], tool);
			const [work, broken] = res.accounts as unknown as [AnyEntry, AnyEntry];
			assert.ok(!work.error && (work.messages?.length || work.folders?.length), `${tool}: ${JSON.stringify(work)}`);
			assert.deepEqual(Object.keys(broken), ["account", "error"], `${tool}: never shown as empty`);
			assert.equal(
				broken.error,
				'Login failed for account "broken": Login failed: authentication failure',
				`${tool}: the account and the server's reason (2.3 live check)`,
			);
			assert.ok(
				!broken.error.includes("wrong-password") && !broken.error.includes(accounts.work.password),
				"no password",
			);
		}
		// The error is what a call for that account alone says.
		const alone = await call(failing, "list_emails", { account: "broken" });
		const grouped = await call(failing, "list_emails", { account: ["broken"] });
		assert.equal(alone.error, `Error: ${grouped.accounts[0]?.error}`);
	});

	it("a read that throws a value with no text fails only its own account", async () => {
		const real = accountReads.list_folders;
		const nothing = Object.create(null); // String() throws TypeError on it
		try {
			for (const thrown of [nothing, { message: nothing }, { message: Symbol("x") }]) {
				accountReads.list_folders = (args): ReturnType<typeof real> => {
					const { limit, read } = real(args);
					return {
						limit,
						read: async (config) => {
							if (config.name === "work") throw thrown;
							return read(config);
						},
					};
				};
				const res = await call(two, "list_folders", { account: "all" });
				assert.ok(!res.error, res.error);
				assert.deepEqual(res.accounts[0], { account: "work", error: "the read failed, and the error has no text" });
				assert.ok(
					res.accounts[1]?.folders.some((f) => f.path === "INBOX.Sent"),
					"home is still read",
				);
				assert.deepEqual(res.accounts_failed, ["work"]);
			}
		} finally {
			accountReads.list_folders = real;
		}
	});

	it("a folder only one account has fails only the other", async () => {
		const res = await call(two, "list_emails", { account: "all", folder: "[Gmail]/Sent Mail" });
		assert.deepEqual(names(res), ["work", "home"]);
		assert.deepEqual(res.accounts_failed, ["home"]);
		const [work, home] = res.accounts as [Entry, Entry];
		assert.deepEqual([work.folder, work.error], ["[Gmail]/Sent Mail", undefined]);
		assert.ok(Array.isArray(work.messages));
		assert.deepEqual(Object.keys(home), ["account", "error"]);
		const found = await call(two, "search_emails", { account: ["home", "work"], folder: "INBOX.Sent" });
		assert.deepEqual(found.accounts_failed, ["work"]);
		assert.deepEqual(
			found.accounts.map((a) => Boolean(a.error)),
			[false, true],
		);
	});

	it('refused before any connection: an unknown, repeated or non-string entry, an empty list, a bad argument, "all" on other tools', async () => {
		const list = "the accounts are work, home";
		const cases: [tool: ToolName, args: ToolArgs, error: string | undefined][] = [
			["list_emails", { account: ["work", "office"] }, `Error: Unknown account "office" in the list: ${list}`],
			[
				"list_emails",
				{ account: [] },
				`Error: account is an empty list: name one or more accounts, or "all" (${list})`,
			],
			[
				"search_emails",
				{ account: ["work", "home", "work"] },
				`Error: account "work" is in the list twice: name each account once (${list})`,
			],
			["list_folders", { account: ["work", 1] }, `Error: Unknown account of type number in the list: ${list}`],
			["list_folders", { account: [null] }, `Error: Unknown account of type null in the list: ${list}`],
			["list_emails", { account: ["all"] }, `Error: Unknown account "all" in the list: ${list}`],
			["list_emails", { account: ["WORK"] }, `Error: Unknown account "WORK" in the list: ${list}`],
			["list_emails", { account: Array(21).fill("work") }, `Error: account lists 21 names; the most is 20 (${list})`],
			["list_emails", { account: "all", limit: 0 }, "Error: limit must be a positive number"],
			["search_emails", { account: ["work", "home"], since_date: "soon" }, undefined],
			[
				"get_email",
				{ account: "all", uid: 1 },
				`Error: get_email takes one account, not "all" or a list: only list_folders, list_emails, search_emails, sender_stats, check_account read several (${list})`,
			],
			[
				"get_thread",
				{ account: ["work"], uid: 1 },
				`Error: get_thread takes one account, not "all" or a list: only list_folders, list_emails, search_emails, sender_stats, check_account read several (${list})`,
			],
			[
				"send_email",
				{ account: "all", to: "x@example.com", subject: "s", body: "b" },
				`Error: send_email takes one account, not "all" or a list: only list_folders, list_emails, search_emails, sender_stats, check_account read several (${list})`,
			],
			[
				"move_email",
				{ account: ["work", "home"], uid: 1, target_folder: "Archive" },
				`Error: move_email takes one account, not "all" or a list: only list_folders, list_emails, search_emails, sender_stats, check_account read several (${list})`,
			],
		];
		for (const [tool, args, error] of cases) {
			const { out, counts } = await reached(() => call(two, tool, args));
			if (error) assert.equal(out.error, error, `${tool} ${JSON.stringify(args).slice(0, 80)}`);
			else assert.match(out.error ?? "", /^Error: since_date/, JSON.stringify(out));
			assert.deepEqual(counts, { work: 0, home: 0, side: 0 }, `${tool}: no connection`);
		}
		assert.equal(smtp.received.length, 0, "nothing sent");
	});

	it("the total cap: the accounts past it are listed as not read, never dropped", async () => {
		// A test cap of 5: with limit 2, work and home are read (2 + 2 listed, and 4 + 2 > 5 stops before side).
		const res = await reached(() => call(capped, "list_emails", { account: "all", limit: 2 }));
		assert.deepEqual(names(res.out), ["work", "home", "side"]);
		assert.deepEqual(res.out.accounts[2], { account: "side", not_read: "result limit" });
		assert.equal(res.out.result_limit_reached, true);
		assert.equal(res.out.accounts_failed, undefined, "not read is not failed");
		assert.deepEqual(res.counts, { work: 1, home: 1, side: 0 }, "an account not read is not reached");
		assert.equal(
			res.out.accounts.slice(0, 2).reduce((n, a) => n + a.messages.length, 0),
			4,
		);
		// Only what is listed counts: one message from work leaves room for the others.
		const fewer = await call(capped, "search_emails", {
			account: ["work", "home", "side"],
			subject: "only in",
			limit: 2,
		});
		assert.equal(fewer.result_limit_reached, undefined);
		assert.deepEqual(
			fewer.accounts.map((a) => a.messages.length),
			[1, 1, 1],
		);
		// The first account is always read; with limit 3 the rest are not.
		const big = await call(capped, "list_emails", { account: ["home", "side", "work"], limit: 3 });
		assert.deepEqual(
			big.accounts.map((a) => a.not_read ?? a.messages.length),
			[3, "result limit", "result limit"],
		);
		// The first account's list is never cut short, even by a test cap below its limit (default 20 > 5).
		const whole = await call(capped, "list_emails", { account: "all" });
		assert.deepEqual(
			whole.accounts.map((a) => a.not_read ?? a.messages.length),
			[20, "result limit", "result limit"],
		);
		// list_folders lists no messages, so the cap never stops it.
		const folders = await call(capped, "list_folders", { account: "all" });
		assert.deepEqual([names(folders), folders.result_limit_reached], [["work", "home", "side"], undefined]);
	});

	// Review fix (finding 2): the cap counts search_emails' merged list across folders too.
	it("the total cap with search_emails all_folders: the messages listed across folders count", async () => {
		const res = await reached(() =>
			call(capped, "search_emails", { account: "all", subject: "Message", all_folders: true, limit: 2 }),
		);
		assert.deepEqual(
			res.out.accounts.map((a) => a.not_read ?? a.messages.length),
			[2, 2, "result limit"],
		);
		assert.equal(res.out.result_limit_reached, true);
		assert.deepEqual(res.counts, { work: 1, home: 1, side: 0 });
	});

	// Review fix (minor note 2): a test cap that is not a whole number of at least 1 would never stop (NaN) or stop all.
	it("an accountResultLimit that is not a whole number of at least 1 is refused before any connection", async () => {
		for (const bad of [Number.NaN, "five", 2.5, 0, Symbol("cap"), {}]) {
			// A wrong cap on purpose, whatever its type.
			const odd = await connectConfig(configFor([accounts.work, accounts.home], bad as number));
			try {
				// The tool list neither shows the bad value nor fails (B22 leftover nit): it states the default cap.
				const tools = (await odd.listTools()).tools as ListedTool[];
				const account = tools.find((t) => t.name === "list_emails")?.inputSchema.properties.account;
				assert.match(JSON.stringify(account), /At most 100 messages are listed in all/, String(bad));
				const res = await reached(() => call(odd, "list_emails", { account: "all" }));
				assert.equal(res.out.error, "Error: accountResultLimit must be a whole number of at least 1", String(bad));
				assert.deepEqual(res.counts, { work: 0, home: 0, side: 0 }, String(bad));
			} finally {
				await odd.close();
			}
		}
	});

	// Review fix (finding 2): has_attachment's scan budget is each account's own, as it would be alone (Step 0, point 2).
	// 2.3 audit, CO2: the limit is set on each account's config, which is the one the read uses, and each account has 3
	// matches against a budget of 2, so one budget shared by the accounts would leave the second with scanned: 0.
	it("search_emails has_attachment: each account has its own scan budget", async () => {
		for (const name of ["work", "home"] as const) {
			for (const n of [1, 2, 3]) {
				await appendRaw(
					servers[name].port,
					"INBOX",
					`From: x@example.com\r\nSubject: attached in ${name} ${n}\r\nMessage-ID: <att-${name}-${n}@example.com>\r\n` +
						'Content-Type: multipart/mixed; boundary="BB"\r\n\r\n--BB\r\nContent-Type: text/plain\r\n\r\nhi\r\n' +
						'--BB\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename="a.txt"\r\n\r\nfile\r\n--BB--\r\n',
					[],
				);
			}
		}
		const config = configFor([accounts.work, accounts.home]);
		for (const account of config.accounts) account.attachmentScanLimit = 2;
		const one = await connectConfig(config);
		try {
			const res = await call(one, "search_emails", {
				account: "all",
				subject: "attached in",
				has_attachment: true,
				limit: 5,
			});
			assert.deepEqual(
				res.accounts.map((a) => a.account),
				["work", "home"],
			);
			for (const entry of res.accounts) {
				assert.deepEqual(
					[entry.scanned, entry.scan_limit_reached, entry.messages.map((m) => m.subject)],
					[2, true, [`attached in ${entry.account} 3`, `attached in ${entry.account} 2`]],
					JSON.stringify(entry),
				);
			}
			const none = await call(one, "search_emails", { account: "all", subject: "attached in", has_attachment: false });
			for (const entry of none.accounts)
				assert.deepEqual(
					[entry.scanned, entry.scan_limit_reached, entry.messages],
					[2, true, []],
					JSON.stringify(entry),
				);
		} finally {
			await one.close();
		}
	});
});

// 2.3 audit, AC1: the accounts were read one after another with only IMAP_SOCKET_TIMEOUT (5 minutes) to end a stall.
describe("reads across accounts: a server that stops answering fails only its own account (2.3 audit, AC1)", () => {
	const servers: AccountImap[] = [];
	const stalled = { stalled: false };
	let mcp: Client;
	before(async () => {
		const list: TestAccount[] = [];
		const setUp: [name: string, user: string, plugins: MockPlugin[]][] = [
			["slow", "alice", [stall(["EXAMINE", "LIST", "LSUB"], stalled)]],
			["quick", "bob", []],
		];
		for (const [name, user, plugins] of setUp) {
			const password = `pw-${name}-${randomUUID()}`;
			const imap = await accountImap("gmail", user, password, plugins);
			servers.push(imap);
			// A connection timeout of 1 s against a socket timeout of 20 s: a stall must end at the first.
			list.push({ name, imap, user, password, extra: { CONNECTION_TIMEOUT: "1000", SOCKET_TIMEOUT: "20000" } });
		}
		mcp = await connectConfig(configFor(list));
	});
	after(async () => {
		await mcp?.close();
		for (const s of servers) await new Promise<void>((resolve) => s.server.close(resolve));
	});

	for (const [tool, args] of [
		["list_emails", { limit: 2 }],
		["search_emails", { subject: "Message", limit: 2 }],
		["list_folders", {}],
	] as const) {
		it(`${tool}: the stalled account fails after its connection timeout, and the next is still read`, async () => {
			stalled.stalled = true;
			const start = Date.now();
			let res;
			try {
				res = await call(mcp, tool, { account: "all", ...args });
			} finally {
				stalled.stalled = false;
			}
			const took = Date.now() - start;
			assert.ok(took < 10000, `took ${took} ms`);
			assert.deepEqual(res.accounts_failed, ["slow"]);
			const [slow, quick] = res.accounts as unknown as [AnyEntry, AnyEntry];
			assert.match(
				slow.error,
				/^timed out: the IMAP server sent nothing for 1 s, this account's IMAP_CONNECTION_TIMEOUT, which bounds each account in a read across accounts; a call for this account alone waits up to its IMAP_SOCKET_TIMEOUT \(20 s\)$/,
			);
			assert.equal(quick.account, "quick");
			assert.equal(quick.error, undefined);
		});
	}

	it("once its server answers again, the account is read across accounts as before", async () => {
		const res = await call(mcp, "list_emails", { account: "all", limit: 1 });
		assert.equal(res.accounts_failed, undefined);
		assert.deepEqual(
			res.accounts.map((a) => a.messages.length),
			[1, 1],
		);
	});
});

describe("reads across accounts: a server that keeps sending fails only its own account (R3.0a)", () => {
	const servers: AccountImap[] = [];
	const state = { talking: false };
	/** Answers these commands, while `talking`, with untagged lines without end, never with the tagged one. */
	const talk: MockPlugin = (server) => {
		for (const command of ["EXAMINE", "LIST", "LSUB"]) {
			const original = server.getCommandHandler(command);
			if (!original) continue;
			server.setCommandHandler(command, (connection, parsed, data, callback) => {
				if (!state.talking) return original(connection, parsed, data, callback);
				const timer = setInterval(() => connection.socket.write("* OK still working\r\n"), 50);
				connection.socket.once("close", () => clearInterval(timer));
				return undefined;
			});
		}
	};
	let mcp: Client;
	let config: ServerConfig;
	before(async () => {
		const list: TestAccount[] = [];
		for (const [name, user, plugins] of [
			["endless", "alice", [talk]],
			["quick", "bob", []],
		] as [string, string, MockPlugin[]][]) {
			const password = `pw-${name}-${randomUUID()}`;
			const imap = await accountImap("gmail", user, password, plugins);
			servers.push(imap);
			list.push({ name, imap, user, password, extra: { CONNECTION_TIMEOUT: "1000", SOCKET_TIMEOUT: "20000" } });
		}
		config = configFor(list);
		mcp = await connectConfig(config);
	});
	after(async () => {
		await mcp?.close();
		for (const s of servers) await new Promise<void>((resolve) => s.server.close(resolve));
	});

	it("an IMAP_SOCKET_TIMEOUT longer than a timer can be isn't a limit of no time", async () => {
		const quick = config.accounts?.[1];
		assert.ok(quick);
		const { socketTimeout } = quick.imap;
		quick.imap.socketTimeout = 3_000_000_000;
		try {
			assert.equal((await call(mcp, "list_emails", { account: "all" })).accounts_failed, undefined);
		} finally {
			quick.imap.socketTimeout = socketTimeout;
		}
	});

	for (const tool of ["list_emails", "list_folders"] as const) {
		it(`${tool}: a server that keeps sending without answering is given up at the limit`, async () => {
			const endless = config.accounts?.[0];
			assert.ok(endless);
			state.talking = true;
			endless.imap.readLimit = 1_500;
			try {
				const late = AbortSignal.timeout(8_000);
				const res = (await Promise.race([
					call(mcp, tool, { account: "all" }),
					new Promise<never>((_resolve, reject) => {
						late.addEventListener("abort", () => reject(new Error("no answer after 8 s")), { once: true });
					}),
				])) as unknown as { accounts_failed: string[]; accounts: [AnyEntry, AnyEntry] };
				assert.deepEqual(res.accounts_failed, ["endless"]);
				assert.match(
					res.accounts[0].error,
					/^timed out: the IMAP server kept sending, but this account's read wasn't done after 1\.5 s, the most an account gets in a read across accounts; a call for this account alone has no such limit$/,
				);
				assert.equal(res.accounts[1].error, undefined);
			} finally {
				state.talking = false;
				delete endless.imap.readLimit;
			}
			const again = await call(mcp, tool, { account: "all" });
			assert.equal(again.accounts_failed, undefined);
		});
	}
});

describe("reads across accounts with one account (B22)", () => {
	let imap: MockImapServer;
	before(async () => {
		imap = await startImap("gmail");
	});
	after(async () => {
		await new Promise<void>((resolve) => imap.close(resolve));
	});

	it('"all" and a list of its name give the grouped shape; a plain call is unchanged', async () => {
		const port = imap.address().port;
		const single = await connectMcp(envFor(port));
		const one: Record<string, string> = { IMAP_1_NAME: "work" };
		for (const [k, v] of Object.entries(envFor(port))) one[`IMAP_1_${k.startsWith("IMAP_") ? k.slice(5) : k}`] = v;
		const numbered = await connectMcp(one);
		try {
			const plain = await call(single, "list_emails", { limit: 2 });
			assert.equal(plain.account, undefined, "today's result");
			assert.deepEqual(await call(single, "list_emails", { account: "all", limit: 2 }), {
				accounts: [{ account: "default", ...(plain as object) }],
			});
			assert.deepEqual(await call(single, "list_emails", { account: ["default"], limit: 2 }), {
				accounts: [{ account: "default", ...(plain as object) }],
			});
			const folders = await call(single, "list_folders");
			assert.ok(Array.isArray(folders), "today's list");
			assert.deepEqual(await call(single, "list_folders", { account: "all" }), {
				accounts: [{ account: "default", folders }],
			});
			assert.deepEqual(await call(numbered, "search_emails", { account: "all", subject: "Message 3", limit: 1 }), {
				accounts: [
					{
						account: "work",
						...((await call(single, "search_emails", { subject: "Message 3", limit: 1 })) as object),
					},
				],
			});
			assert.equal(
				(await call(single, "get_email", { account: "all", uid: 1 })).error,
				'Error: get_email takes one account, not "all" or a list: only list_folders, list_emails, search_emails, sender_stats, check_account read several (the accounts are default)',
			);
			assert.equal(
				(await call(numbered, "list_emails", { account: ["default"] })).error,
				'Error: Unknown account "default" in the list: the accounts are work',
			);
			for (const tool of (await single.listTools()).tools as ListedTool[])
				assert.equal(tool.inputSchema.properties.account, undefined, tool.name);
		} finally {
			await single.close();
			await numbered.close();
		}
	});
});
