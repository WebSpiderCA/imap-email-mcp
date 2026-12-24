// B23: new mail since the last check. With IMAP_STATE_DIR, list_emails takes new_only (only the UIDs above the one
// stored for the account and folder) and mark_checked (move the stored UID forward). The state is a local file,
// state.json, per account and folder the folder's UIDVALIDITY and the highest UID marked; nothing changes on the mail
// server. Every test has its own temporary directory, removed in a finally, and its own mock IMAP server.
import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs, {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { ImapFlow } from "imapflow";
import {
	markChecked,
	MAX_STATE_BYTES,
	MAX_STATE_FOLDERS,
	readState,
	serverId,
	STATE_FILE,
	stateDirProblem,
} from "../src/lib/checkState.ts";
import { loadConfig, validateConfig } from "../src/lib/config.ts";
import { InputError } from "../src/lib/errors.ts";
import type { AccountConfig, ServerConfig } from "../src/types/index.ts";
import type { CommandHandler, MockPlugin } from "./support/hoodiecrow.ts";
import {
	call,
	connectConfig,
	connectMcp,
	envFor,
	INDEX_PATH,
	indexEnv,
	type ListedTool,
	type Reply,
} from "./support/mcp.ts";
import {
	accountImap,
	type AccountImap,
	appendRaw,
	startImap,
	unsolicitedFetch,
	type UnsolicitedState,
} from "./support/mocks.ts";

/** What withState gives its test. */
type StateTest = { mcp: Client; port: number; stateDir: string; base: string; env: Record<string, string> };

/** withState's options: more settings, where IMAP_STATE_DIR is, and plugins for the mock server. */
type StateTestOptions = {
	extra?: Record<string, string>;
	stateDir?: (base: string) => string;
	plugins?: MockPlugin[];
};

/** A folder's entry in state.json. */
type FolderEntry = { uidvalidity: string; last_uid: number; checked_at: string };

/** An account's entry in state.json; every folder the tests mark as if it were always there. */
type AccountEntry = { server: string; folders: Record<"INBOX" | "Archive", FolderEntry> };

/** state.json as the tests read it: every account they name as if it were always there. */
type StateFile = { version: number; accounts: Record<"default" | "work" | "home" | "broken", AccountEntry> };

/** stateDirProblem's options, and the stat a test gives it in place of the system's. */
type DirOptions = NonNullable<Parameters<typeof stateDirProblem>[1]>;
type StatStandIn = NonNullable<DirOptions["stat"]>;
type FolderStat = ReturnType<StatStandIn>;

/** What markChecked is told. */
type MarkOptions = Parameters<typeof markChecked>[1];

/** An account of a test's config. */
type TestAccount = { name: string; imap: AccountImap; user: string; password: string };

/** A fresh temporary directory for `fn(base)`, removed afterwards whatever happens. */
async function inTempDir<Result>(fn: (base: string) => Result): Promise<Awaited<Result>> {
	const base = mkdtempSync(join(tmpdir(), "imap-mcp-b23-"));
	try {
		return await fn(base);
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
}

/**
 * `fn({ mcp, port, stateDir, base, env })` against a fresh mock server (gmail layout: INBOX holds UIDs 1 to 31, so
 * UIDNEXT is 32) and a server whose IMAP_STATE_DIR is <base>/state, not yet made; everything is closed and removed after.
 */
async function withState(
	fn: (test: StateTest) => Promise<void>,
	{ extra = {}, stateDir: dirOf = (base) => join(base, "state"), plugins = [] }: StateTestOptions = {},
): Promise<void> {
	return inTempDir(async (base) => {
		const imap = await startImap("gmail", plugins);
		const port = imap.address().port;
		const stateDir = dirOf(base);
		const env = envFor(port, { IMAP_STATE_DIR: stateDir, ...extra });
		let mcp: Client | undefined;
		try {
			mcp = await connectMcp(env);
			return await fn({ mcp, port, stateDir, base, env });
		} finally {
			await mcp?.close();
			await new Promise<void>((resolve) => imap.close(resolve));
		}
	});
}

const uids = (res: { messages: { uid: number }[] }): number[] => res.messages.map((m) => m.uid);

const stateOf = (dir: string): StateFile => JSON.parse(readFileSync(join(dir, STATE_FILE), "utf8")) as StateFile;

/** A state file written by hand. */
function writeState(dir: string, json: unknown): void {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, STATE_FILE), typeof json === "string" ? json : JSON.stringify(json));
}

const append = (port: number, subject: string, flags: string[] = []): Promise<void> =>
	appendRaw(
		port,
		"INBOX",
		`From: new@example.com\r\nSubject: ${subject}\r\nMessage-ID: <${randomUUID()}@example.com>\r\n\r\nnew mail`,
		flags,
	);

/** The mock's INBOX entry as a mark stores it, for the hand-written files. */
const inboxEntry = (last_uid: number, uidvalidity = "1"): FolderEntry => ({
	uidvalidity,
	last_uid,
	checked_at: "2026-12-14T08:00:00.000Z",
});

/**
 * A hoodiecrow plugin for a server that answers EXAMINE (a read-only open) oddly: each untagged response named `<code>`
 * (UIDVALIDITY, UIDNEXT) is left out, or with `value` its number is replaced.
 */
const oddExamine =
	(code: string, value?: number): MockPlugin =>
	(server) => {
		const original = server.getCommandHandler("EXAMINE") as CommandHandler;
		server.setCommandHandler("EXAMINE", (connection, parsed, data, callback) => {
			const send = connection.send;
			connection.send = function (response, description, ...rest) {
				if (!String(description).endsWith(` ${code}`)) return send.call(this, response, description, ...rest);
				if (value === undefined) return undefined;
				// It ends with its code, so its first value is the section that holds it.
				const [section, ...others] = response.attributes as [{ section: unknown[] }, ...unknown[]];
				const edited = { ...response, attributes: [{ ...section, section: [section.section[0], value] }, ...others] };
				return send.call(this, edited, description, ...rest);
			};
			return original(connection, parsed, data, (...args) => {
				connection.send = send;
				return callback(...args);
			});
		});
	};

/**
 * A hoodiecrow plugin that delivers a message to INBOX just before the server answers its second UID SEARCH. A
 * new_only call's searches on a first check without a usable UIDNEXT (oddExamine) are, in order, the baseline (UID
 * SEARCH ALL for the highest UID, taken before the listing) and then the listing; the message arrives between the two. A later change adding a search before the listing would move the
 * delivery, so the test using this checks the listing's result, not only the count of searches.
 */
const deliverBeforeSecondSearch =
	(subject: string): MockPlugin =>
	(server) => {
		const original = server.getCommandHandler("UID SEARCH") as CommandHandler;
		let searches = 0;
		server.setCommandHandler("UID SEARCH", (connection, parsed, data, callback) => {
			if (++searches === 2)
				server.appendMessage("INBOX", [], new Date(), `From: new@example.com\r\nSubject: ${subject}\r\n\r\nnew mail`);
			return original(connection, parsed, data, callback);
		});
	};

/** `fn` throws an InputError (a refusal, shown as given) whose message matches `re`. */
const refused = (fn: () => Promise<unknown>, re: RegExp, message?: string): Promise<void> =>
	assert.rejects(fn, (err) => err instanceof InputError && re.test(err.message), message);

/** Make `folder` on the mock, as another mail client would. */
async function createFolder(port: number, folder: string): Promise<void> {
	const c = new ImapFlow({
		host: "127.0.0.1",
		port,
		secure: false,
		auth: { user: "testuser", pass: "testpass" },
		logger: false,
	});
	await c.connect();
	try {
		await c.mailboxCreate(folder);
	} finally {
		await c.logout();
	}
}

describe("new mail since the last check (B23)", () => {
	it("off without IMAP_STATE_DIR: no new_only or mark_checked in the schema, and passing either is refused", async () => {
		const imap = await startImap("gmail");
		let mcp: Client | undefined;
		try {
			mcp = await connectMcp(envFor(imap.address().port));
			const tool = (await mcp.listTools()).tools.find((t) => t.name === "list_emails") as ListedTool;
			assert.equal(tool.inputSchema.properties.new_only, undefined);
			assert.equal(tool.inputSchema.properties.mark_checked, undefined);
			assert.doesNotMatch(tool.description, /new_only/);
			for (const args of [{ new_only: true }, { new_only: false }, { mark_checked: true }, { new_only: "yes" }]) {
				const res = await call(mcp, "list_emails", args);
				assert.match(res.error ?? "", /^Error: (new_only|mark_checked) needs IMAP_STATE_DIR/, JSON.stringify(args));
			}
			assert.equal((await call(mcp, "list_emails", { limit: 1 })).messages.length, 1, "list_emails is as before");
		} finally {
			await mcp?.close();
			await new Promise<void>((resolve) => imap.close(resolve));
		}
	});

	it("on: the schema has both, the description explains them, and mark_checked needs new_only", async () => {
		await withState(async ({ mcp, stateDir }) => {
			const tool = (await mcp.listTools()).tools.find((t) => t.name === "list_emails") as ListedTool;
			assert.equal(tool.inputSchema.properties.new_only.type, "boolean");
			assert.equal(tool.inputSchema.properties.mark_checked.type, "boolean");
			assert.match(tool.description, /more_new: true/);
			assert.match(tool.description, /nothing is changed on the mail server/);
			assert.ok(!tool.description.includes(stateDir), "the path is not in the description");
			for (const other of ["search_emails", "get_thread", "list_folders"]) {
				const t = (await mcp.listTools()).tools.find((x) => x.name === other) as ListedTool;
				assert.equal(t.inputSchema.properties.new_only, undefined, other);
			}
			assert.match(
				(await call(mcp, "list_emails", { mark_checked: true })).error,
				/mark_checked: true needs new_only: true/,
			);
			assert.match(
				(await call(mcp, "list_emails", { new_only: true, mark_checked: true, folder: "INBOX", limit: 0 })).error,
				/limit/,
			);
			assert.equal(existsSync(stateDir), false, "a refused call makes nothing");
		});
	});

	it("startup: a relative path and a path that is a file are errors naming the variable, not the path; it is server-wide", async () => {
		await inTempDir(async (base) => {
			const file = join(base, "not-a-dir");
			writeFileSync(file, "x");
			const problems = (value: string): string[] => validateConfig(loadConfig(envFor(1, { IMAP_STATE_DIR: value })));
			assert.deepEqual(problems("relative/state"), ["IMAP_STATE_DIR must be an absolute path"]);
			assert.deepEqual(problems(file), ["IMAP_STATE_DIR exists and is not a directory"]);
			// Through a file: POSIX can't check it (ENOTDIR) and stops the server; Windows says it is missing, so the first
			// mark fails instead (the failed-write test).
			assert.deepEqual(
				problems(join(file, "state")),
				process.platform === "win32" ? [] : ["IMAP_STATE_DIR can't be checked (ENOTDIR)"],
			);
			assert.deepEqual(problems(join(base, "missing", "state")), [], "a missing folder is made on the first mark");
			assert.deepEqual(problems(base), []);
			assert.equal(existsSync(join(base, "missing")), false, "startup makes nothing");
			assert.equal(loadConfig(envFor(1, { IMAP_STATE_DIR: "  " })).stateDir, null, "blank is off");
			// Server-wide: per account it is refused, as the plain variable it applies to every account.
			const numbered = {
				IMAP_1_NAME: "work",
				IMAP_1_HOST: "h1",
				IMAP_1_USER: "u1",
				IMAP_1_PASSWORD: "p1",
				IMAP_2_NAME: "home",
				IMAP_2_HOST: "h2",
				IMAP_2_USER: "u2",
				IMAP_2_PASSWORD: "p2",
			};
			assert.ok(
				validateConfig(loadConfig({ ...numbered, IMAP_2_STATE_DIR: base })).includes(
					"IMAP_2_STATE_DIR is not an account setting (IMAP_STATE_DIR is server-wide: set it once, as IMAP_STATE_DIR)",
				),
			);
			const accountsFile = join(base, "accounts.json");
			writeFileSync(
				accountsFile,
				JSON.stringify({
					accounts: { work: { IMAP_HOST: "h", IMAP_USER: "u", IMAP_PASSWORD_CREDENTIAL: "c", IMAP_STATE_DIR: base } },
				}),
			);
			assert.match(
				validateConfig(loadConfig({ IMAP_ACCOUNTS_FILE: accountsFile })).join("\n"),
				/unknown setting "IMAP_STATE_DIR" \(IMAP_STATE_DIR is server-wide/,
			);
			const config = loadConfig({ ...numbered, IMAP_STATE_DIR: base }) as ServerConfig;
			assert.deepEqual(validateConfig(config), []);
			assert.deepEqual(
				config.accounts.map((a) => a.stateDir),
				[base, base],
			);
			assert.deepEqual(validateConfig(loadConfig({ ...numbered, IMAP_STATE_DIR: "rel" })), [
				"IMAP_STATE_DIR must be an absolute path",
			]);
		});
	});

	// 2.3 audit, ST8: the folder's 0700 was set only when a mark made it; one that others could write was accepted.
	it("startup on Linux and macOS: an existing IMAP_STATE_DIR others can write, or in a folder they can, is refused, naming no path", async () => {
		await inTempDir(async (base) => {
			const advice =
				"only your user (or root) may own it and every folder above it, and only the owner may write them (chmod go-w)";
			// The folder as /home/me/state (its real path, by the stand-in), its parents /home/me, /home and /.
			const stats =
				(mode: number, upMode = 0o755, upUid = 1000): StatStandIn =>
				(p) =>
					p === "/home/me/state"
						? { uid: 1000, mode: 0o40000 | mode, isDirectory: () => true }
						: { uid: p === "/" ? 0 : upUid, mode: 0o40000 | upMode, isDirectory: () => true };
			const posix = (stat: StatStandIn): DirOptions => ({
				platform: "linux",
				uid: 1000,
				realpath: () => "/home/me/state",
				stat,
			});
			assert.equal(stateDirProblem(base, posix(stats(0o700))), null);
			assert.equal(
				stateDirProblem(base, posix(stats(0o775))),
				`IMAP_STATE_DIR is writable by group or others; ${advice}`,
			);
			assert.equal(
				stateDirProblem(base, posix(stats(0o700, 0o757))),
				`IMAP_STATE_DIR: a folder above it is writable by group or others; ${advice}`,
			);
			assert.equal(
				stateDirProblem(base, posix(stats(0o700, 0o755, 1001))),
				`IMAP_STATE_DIR: a folder above it is owned by another user; ${advice}`,
			);
			assert.equal(
				stateDirProblem(base, { ...posix(stats(0o777)), platform: "win32" }),
				null,
				"Windows has no such modes",
			);
			if (process.platform !== "win32") {
				const shared = join(base, "shared");
				mkdirSync(shared);
				chmodSync(shared, 0o777);
				assert.deepEqual(validateConfig(loadConfig(envFor(1, { IMAP_STATE_DIR: shared }))), [
					`IMAP_STATE_DIR is writable by group or others; ${advice}`,
				]);
				chmodSync(shared, 0o700);
				assert.deepEqual(validateConfig(loadConfig(envFor(1, { IMAP_STATE_DIR: shared }))), []);
			}
		});
	});

	// B67: a folder that didn't exist yet was accepted without a look at the folders above it.
	it("startup on Linux and macOS: a missing IMAP_STATE_DIR is refused when others can write the folders above it, naming no path", async () => {
		await inTempDir(async (base) => {
			const advice =
				"only your user (or root) may own it and every folder above it, and only the owner may write them (chmod go-w)";
			// chmod is wrong for /tmp, so a missing folder's refusal also says what to do there.
			const makeIt = "it doesn't exist yet: in a shared folder such as /tmp, make it yourself first (mkdir -m 700)";
			// base, the nearest folder that exists, stands for /home/me; above it are /home and /.
			const asked: string[] = [];
			const folder = (uid: number, mode: number): FolderStat => ({
				uid,
				mode: 0o40000 | mode,
				isDirectory: () => true,
			});
			const posix = (stats: Record<string, FolderStat>): DirOptions => ({
				platform: "linux",
				uid: 1000,
				realpath: (path) => {
					asked.push(path);
					return "/home/me";
				},
				stat: (path) => stats[path] ?? folder(0, 0o755),
			});
			const missing = join(base, "a", "b", "state");
			const mine = folder(1000, 0o755);
			const cases: [stats: Record<string, FolderStat>, problem: string | null][] = [
				[{ "/home/me": mine }, null],
				[{ "/home/me": folder(0, 0o755) }, null],
				[{ "/home/me": folder(1000, 0o775) }, "is writable by group or others"],
				[{ "/home/me": folder(1000, 0o757) }, "is writable by group or others"],
				[{ "/home/me": folder(1001, 0o755) }, "is owned by another user"],
				// The sticky bit keeps others from replacing a folder, not from making a missing one first.
				[{ "/home/me": folder(0, 0o1777) }, "is writable by group or others"],
				[{ "/home/me": mine, "/home": folder(0, 0o1777) }, null],
				[{ "/home/me": mine, "/home": folder(0, 0o777) }, "is writable by group or others"],
				[{ "/home/me": mine, "/": folder(1001, 0o755) }, "is owned by another user"],
			];
			for (const [stats, problem] of cases) {
				const expected = problem && `IMAP_STATE_DIR: a folder above it ${problem}; ${advice}; ${makeIt}`;
				for (const dir of [missing, join(base, "state")]) {
					asked.length = 0;
					assert.equal(stateDirProblem(dir, posix(stats)), expected);
					assert.equal(asked[0], base, "the nearest folder that exists is the one checked");
				}
			}
			const open = posix({ "/home/me": folder(1000, 0o777) });
			assert.equal(stateDirProblem(missing, { ...open, platform: "win32" }), null, "Windows has no such modes");

			// A link (on Windows a junction) to a folder that isn't there: as the folder itself, and among those above it.
			const link = join(base, "link");
			symlinkSync(join(base, "gone"), link, "junction");
			const safe = posix({ "/home/me": mine });
			assert.equal(stateDirProblem(link, safe), "IMAP_STATE_DIR can't be checked (ENOENT)");
			assert.equal(stateDirProblem(`${link}/`, safe), "IMAP_STATE_DIR can't be checked (ENOENT)");
			assert.equal(
				stateDirProblem(join(link, "state"), safe),
				"IMAP_STATE_DIR: a folder above it can't be checked (ENOENT)",
			);
			assert.equal(stateDirProblem(link, { ...safe, platform: "win32" }), null);
			mkdirSync(join(base, "gone"));
			asked.length = 0;
			assert.equal(stateDirProblem(join(link, "state"), safe), null);
			assert.equal(asked[0], link, "a link to a folder is checked as the path was given, so its own folder counts too");
			assert.deepEqual(readdirSync(base).sort(), ["gone", "link"], "nothing was made");
		});
	});

	it("an IMAP_STATE_DIR with .. after a symlink: the folder checked, made and read is the same one", async () => {
		const throughLink = (base: string): string => {
			mkdirSync(join(base, "elsewhere", "sub"), { recursive: true });
			symlinkSync(join(base, "elsewhere", "sub"), join(base, "link"), "junction");
			// To the system this is elsewhere/state; to join, which finds state.json, it is state.
			return `${join(base, "link")}${sep}..${sep}state`;
		};
		await withState(
			async ({ mcp, stateDir, base }) => {
				const marked = await call(mcp, "list_emails", { new_only: true, mark_checked: true });
				assert.equal(marked.marked_checked_uid, 31, marked.error);
				assert.equal(stateOf(join(base, "state")).accounts.default.folders.INBOX.last_uid, 31);
				assert.deepEqual(readdirSync(join(base, "elsewhere")), ["sub"]);
				const asked: string[] = [];
				const posix: DirOptions = { platform: "linux", uid: 1000, realpath: (path) => (asked.push(path), "/") };
				stateDirProblem(stateDir, { ...posix, stat: () => ({ uid: 0, mode: 0o40755, isDirectory: () => true }) });
				assert.equal(asked[0], join(base, "state"));
			},
			{ stateDir: throughLink },
		);
	});

	it(
		"startup: a missing IMAP_STATE_DIR under a folder others can write stops the server, and nothing is made",
		{ skip: process.platform === "win32" && "Windows has no such modes" },
		async () => {
			await inTempDir(async (base) => {
				const shared = join(base, "shared");
				const own = join(shared, "own");
				mkdirSync(own, { recursive: true });
				const link = join(base, "link");
				symlinkSync(own, link);
				const start = (dir: string): SpawnSyncReturns<string> =>
					spawnSync(process.execPath, [INDEX_PATH], {
						env: indexEnv(envFor(1, { IMAP_STATE_DIR: dir })),
						input: "",
						encoding: "utf8",
						timeout: 30_000,
					});
				for (const [mode, dir] of [
					[0o777, join(shared, "state")],
					[0o1777, join(shared, "a", "state")],
					[0o775, join(own, "state")],
					[0o777, join(link, "state")],
				] as const) {
					chmodSync(shared, mode);
					const { status, stderr } = start(dir);
					assert.equal(status, 1, stderr);
					assert.match(stderr, /^IMAP_STATE_DIR: a folder above it is writable by group or others; /);
					assert.ok(!stderr.includes(base), "no path");
				}
				chmodSync(shared, 0o755);
				for (const dir of [join(shared, "a", "state"), join(link, "state")]) {
					const { status, stderr } = start(dir);
					assert.equal(status, 0, stderr);
					assert.match(stderr, /running on stdio/);
				}
				assert.deepEqual([readdirSync(shared), readdirSync(own)], [["own"], []], "the first mark makes the folder");
			});
		},
	);

	it("first check: the newest limit, first_check: true; mark_checked stores UIDNEXT - 1 in a file of the documented shape", async () => {
		await withState(async ({ mcp, stateDir }) => {
			const first = await call(mcp, "list_emails", { new_only: true, limit: 5 });
			assert.equal(first.new_only, true);
			assert.equal(first.first_check, true);
			assert.equal(first.stored_uid, undefined, "nothing was compared");
			assert.deepEqual(uids(first), [31, 30, 29, 28, 27]);
			assert.equal(first.total_matches, 31);
			assert.equal(first.marked_checked_uid, undefined);
			assert.equal(existsSync(stateDir), false, "only a mark writes");
			// The same listing as list_emails without new_only.
			const plain = await call(mcp, "list_emails", { limit: 5 });
			assert.deepEqual(first.messages, plain.messages);
			const marked = await call(mcp, "list_emails", { new_only: true, mark_checked: true, limit: 2, previews: false });
			assert.equal(marked.first_check, true);
			assert.deepEqual(uids(marked), [31, 30]);
			assert.equal(marked.marked_checked_uid, 31, "UIDNEXT - 1");
			const text = readFileSync(join(stateDir, STATE_FILE), "utf8");
			const state = JSON.parse(text);
			assert.deepEqual(Object.keys(state), ["version", "accounts"]);
			assert.equal(state.version, 1);
			assert.deepEqual(Object.keys(state.accounts), ["default"]);
			assert.match(state.accounts.default.server, /^[0-9a-f]{16}$/);
			assert.deepEqual(Object.keys(state.accounts.default.folders), ["INBOX"]);
			const inbox = state.accounts.default.folders.INBOX;
			assert.deepEqual(Object.keys(inbox), ["uidvalidity", "last_uid", "checked_at"]);
			assert.equal(typeof inbox.uidvalidity, "string");
			assert.match(inbox.uidvalidity, /^\d+$/);
			assert.equal(inbox.last_uid, 31);
			assert.equal(new Date(inbox.checked_at).toISOString(), inbox.checked_at);
			for (const leak of ["Message", "Sender", "@", "testpass", "testuser", "127.0.0.1"])
				assert.ok(!text.includes(leak), `no ${leak} in the file`);
			// INBOX in any case is the same entry.
			const again = await call(mcp, "list_emails", { new_only: true, folder: "inbox" });
			assert.equal(again.stored_uid, 31);
			assert.deepEqual(uids(again), []);
		});
	});

	it("the next check lists only what arrived; nothing new lists none (N:*); without mark_checked it lists the same again", async () => {
		await withState(async ({ mcp, port }) => {
			await call(mcp, "list_emails", { new_only: true, mark_checked: true, limit: 1 });
			await append(port, "arrived one");
			const next = await call(mcp, "list_emails", { new_only: true });
			assert.equal(next.stored_uid, 31);
			assert.equal(next.first_check, undefined);
			assert.deepEqual(
				next.messages.map((m) => [m.uid, m.subject]),
				[[32, "arrived one"]],
			);
			assert.equal(next.total_matches, 1, "total_matches counts the new matches");
			assert.equal(typeof next.messages[0]?.preview, "string");
			assert.deepEqual(await call(mcp, "list_emails", { new_only: true }), next, "not marked: the same again");
			const marked = await call(mcp, "list_emails", { new_only: true, mark_checked: true });
			assert.deepEqual([uids(marked), marked.marked_checked_uid], [[32], 32]);
			// Nothing new: UID SEARCH 33:* still answers with UID 32, the folder's last message; it is not listed.
			const none = await call(mcp, "list_emails", { new_only: true, mark_checked: true });
			assert.deepEqual([none.stored_uid, uids(none), none.total_matches, none.marked_checked_uid], [32, [], 0, 32]);
			assert.equal(none.more_new, undefined);
		});
	});

	it("more new than limit: the oldest limit, more_new: true; marking page by page lists every one, none skipped", async () => {
		await withState(async ({ mcp, port }) => {
			await call(mcp, "list_emails", { new_only: true, mark_checked: true, limit: 1 });
			for (let i = 1; i <= 5; i++) await append(port, `batch ${i}`);
			const seen: number[] = [];
			const pages: [uids: number[], more: boolean, marked: number][] = [];
			for (;;) {
				const page = await call(mcp, "list_emails", { new_only: true, mark_checked: true, limit: 2 });
				pages.push([uids(page), page.more_new === true, page.marked_checked_uid]);
				seen.push(...uids(page));
				if (!page.more_new) break;
			}
			assert.deepEqual(pages, [
				[[33, 32], true, 33],
				[[35, 34], true, 35],
				[[36], false, 36],
			]);
			assert.deepEqual(
				seen.sort((a, b) => a - b),
				[32, 33, 34, 35, 36],
				"every new message listed once",
			);
			const first = await call(mcp, "list_emails", { new_only: true, limit: 2 });
			assert.deepEqual(uids(first), []);
		});
	});

	it("unseen_only with new_only: only the new unread ones", async () => {
		await withState(async ({ mcp, port }) => {
			await call(mcp, "list_emails", { new_only: true, mark_checked: true, limit: 1 });
			await append(port, "unread a");
			await append(port, "read b", ["\\Seen"]);
			await append(port, "unread c");
			const res = await call(mcp, "list_emails", { new_only: true, unseen_only: true });
			assert.deepEqual(
				res.messages.map((m) => m.subject),
				["unread c", "unread a"],
			);
			assert.equal(res.total_matches, 2);
			assert.deepEqual(uids(await call(mcp, "list_emails", { new_only: true })), [34, 33, 32]);
		});
	});

	it("since_date and before_date with new_only; new_only: false is the plain listing", async () => {
		await withState(async ({ mcp, port, stateDir }) => {
			const plain = await call(mcp, "list_emails", { new_only: false, limit: 3 });
			assert.deepEqual([uids(plain), plain.new_only, plain.first_check], [[31, 30, 29], undefined, undefined]);
			assert.equal(existsSync(stateDir), false, "a plain listing makes nothing");
			await call(mcp, "list_emails", { new_only: true, mark_checked: true });
			await append(port, "today");
			assert.deepEqual(uids(await call(mcp, "list_emails", { new_only: true, since_date: "2000-01-01" })), [32]);
			const before = await call(mcp, "list_emails", { new_only: true, before_date: "2000-01-01" });
			assert.deepEqual([uids(before), before.stored_uid, before.total_matches], [[], 31, 0]);
		});
	});

	it("a server giving no UIDVALIDITY fails the call; without UIDNEXT, or with one past the largest UID, the baseline is the highest UID", async () => {
		await withState(
			async ({ mcp, stateDir }) => {
				const res = await call(mcp, "list_emails", { new_only: true, mark_checked: true });
				assert.match(
					res.error ?? "",
					/^Error: The server gave no UIDVALIDITY for "INBOX", so new_only can't tell which of its messages are new$/,
				);
				assert.equal(existsSync(stateDir), false);
			},
			{ plugins: [oddExamine("UIDVALIDITY")] },
		);
		for (const [name, plugin] of [
			["no UIDNEXT", oddExamine("UIDNEXT")],
			["UIDNEXT past 2^32 - 1", oddExamine("UIDNEXT", 9999999999)],
		] as const) {
			await withState(
				async ({ mcp, stateDir }) => {
					const first = await call(mcp, "list_emails", { new_only: true, mark_checked: true, limit: 2 });
					assert.deepEqual([uids(first), first.first_check, first.marked_checked_uid], [[31, 30], true, 31], name);
					assert.equal(stateOf(stateDir).accounts.default.folders.INBOX.last_uid, 31, name);
				},
				{ plugins: [plugin] },
			);
		}
		// Without UIDNEXT the baseline comes from a search, taken before the listing: a message that arrives between the
		// two searches is listed, not marked unseen.
		await withState(
			async ({ mcp }) => {
				const res = await call(mcp, "list_emails", { new_only: true, mark_checked: true, limit: 2 });
				assert.deepEqual(
					[uids(res), res.messages[0]?.subject, res.marked_checked_uid],
					[[32, 31], "arrived meanwhile", 32],
				);
			},
			{ plugins: [oddExamine("UIDNEXT"), deliverBeforeSecondSearch("arrived meanwhile")] },
		);
	});

	it("a changed UIDVALIDITY: uidvalidity_changed, re-baselined on mark; another server is a first check, its entry kept", async () => {
		await withState(async ({ mcp, stateDir, env }) => {
			const server = serverId(loadConfig(env) as AccountConfig);
			writeState(stateDir, {
				version: 1,
				accounts: { default: { server, folders: { INBOX: inboxEntry(5, "999"), Archive: inboxEntry(0) } } },
			});
			const changed = await call(mcp, "list_emails", { new_only: true, limit: 3 });
			assert.equal(changed.uidvalidity_changed, true);
			assert.equal(changed.first_check, undefined);
			assert.equal(changed.stored_uid, undefined, "the stored UID meant other messages");
			assert.deepEqual(uids(changed), [31, 30, 29]);
			const marked = await call(mcp, "list_emails", { new_only: true, limit: 3, mark_checked: true });
			assert.equal(marked.marked_checked_uid, 31);
			const folders = stateOf(stateDir).accounts.default.folders;
			assert.deepEqual([folders.INBOX.uidvalidity, folders.INBOX.last_uid], ["1", 31]);
			assert.deepEqual(folders.Archive, inboxEntry(0), "the other folder is kept");
			// Another mailbox under the same account name.
			writeState(stateDir, {
				version: 1,
				accounts: {
					default: { server: "0123456789abcdef", folders: { INBOX: inboxEntry(30), Archive: inboxEntry(0) } },
				},
			});
			const other = await call(mcp, "list_emails", { new_only: true, limit: 3, mark_checked: true });
			assert.equal(other.first_check, true);
			assert.equal(other.stored_uid, undefined);
			assert.deepEqual(uids(other), [31, 30, 29], "not compared with the other mailbox's 30");
			const { accounts } = stateOf(stateDir) as { accounts: Record<string, AccountEntry | undefined> };
			assert.deepEqual(accounts.default?.folders.INBOX, inboxEntry(30), "the other mailbox's entry is kept");
			const own = accounts[`default-${server}`];
			assert.deepEqual([own?.server, Object.keys(own?.folders ?? {})], [server, ["INBOX"]]);
			const again = await call(mcp, "list_emails", { new_only: true });
			assert.deepEqual([again.first_check, again.stored_uid, again.total_matches], [undefined, 31, 0]);
		});
	});

	it("corrupt files give state_warning and are treated as empty; a mark keeps the file aside and writes a fresh one", async () => {
		const cases: Record<string, [content: unknown, why: RegExp]> = {
			"bad JSON": ['{"version": 1, "accounts": {', /is not valid JSON/],
			"wrong version": [{ version: 2, accounts: {} }, /is not version 1/],
			"a string last_uid": [
				{
					version: 1,
					accounts: {
						default: { server: "0123456789abcdef", folders: { INBOX: { ...inboxEntry(31), last_uid: "31" } } },
					},
				},
				/last_uid/,
			],
			"a __proto__ folder key": [
				'{"version":1,"accounts":{"default":{"server":"0123456789abcdef","folders":{"__proto__":{"polluted":true}}}}}',
				/folder key other than/,
			],
			"a key twice": ['{"version":1,"version":1,"accounts":{}}', /a key twice/],
		};
		for (const [name, [content, why]] of Object.entries(cases)) {
			await withState(async ({ mcp, stateDir }) => {
				writeState(stateDir, content);
				const original = readFileSync(join(stateDir, STATE_FILE), "utf8");
				const res = await call(mcp, "list_emails", { new_only: true, limit: 2 });
				assert.match(res.state_warning ?? "", /^IMAP_STATE_DIR: state\.json /, name);
				assert.match(res.state_warning, why, name);
				assert.match(res.state_warning, /treated as empty/, name);
				assert.ok(!res.state_warning.includes(stateDir), `${name}: no path`);
				assert.ok(!res.state_warning.includes("polluted"), `${name}: no content`);
				assert.equal(res.first_check, true, `${name}: as empty`);
				assert.equal(({} as { polluted?: unknown }).polluted, undefined, `${name}: nothing reached Object.prototype`);
				assert.equal(
					readFileSync(join(stateDir, STATE_FILE), "utf8"),
					original,
					`${name}: a read never changes the file`,
				);
				const marked = await call(mcp, "list_emails", { new_only: true, limit: 2, mark_checked: true });
				assert.equal(marked.marked_checked_uid, 31, name);
				const kept = readdirSync(stateDir).filter((f) => f.startsWith(`${STATE_FILE}.corrupt-`));
				assert.equal(kept.length, 1, `${name}: kept once`);
				const [copy] = kept as [string];
				assert.match(copy, /^state\.json\.corrupt-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z$/, name);
				assert.equal(readFileSync(join(stateDir, copy), "utf8"), original, `${name}: never changed or deleted`);
				assert.equal(stateOf(stateDir).accounts.default.folders.INBOX.last_uid, 31, `${name}: a fresh file`);
				assert.equal(
					(await call(mcp, "list_emails", { new_only: true })).state_warning,
					undefined,
					`${name}: fine now`,
				);
			});
		}
	});

	it("a valid entry for a folder named __proto__ is only a key, kept when another folder is marked", async () => {
		await withState(async ({ mcp, stateDir, env }) => {
			const server = serverId(loadConfig(env) as AccountConfig);
			writeState(
				stateDir,
				`{"version":1,"accounts":{"default":{"server":"${server}","folders":{"__proto__":${JSON.stringify(inboxEntry(7))}}}}}`,
			);
			const state = readState(stateDir);
			assert.equal(state.warning, undefined);
			assert.deepEqual(state.accounts.get("default")?.folders.get("__proto__"), inboxEntry(7));
			await call(mcp, "list_emails", { new_only: true, mark_checked: true });
			const text = readFileSync(join(stateDir, STATE_FILE), "utf8");
			assert.match(text, /"__proto__": \{/);
			const after = readState(stateDir).accounts.get("default")?.folders;
			assert.deepEqual([...(after?.keys() ?? [])].sort(), ["INBOX", "__proto__"]);
			assert.deepEqual(after?.get("__proto__"), inboxEntry(7));
		});
	});

	it("the stored UID never moves backward when an older state is merged", async () => {
		await inTempDir(async (base) => {
			const dir = join(base, "state");
			const mark = (uid: number, uidvalidity = "1"): Promise<number> =>
				markChecked(dir, { account: "work", server: "0123456789abcdef", folder: "INBOX", uidvalidity, uid });
			assert.equal(await mark(40), 40);
			// Another process, which read the state when it was lower, marks 25: the file keeps 40.
			assert.equal(await mark(25), 40);
			assert.equal(readState(dir).accounts.get("work")?.folders.get("INBOX")?.last_uid, 40);
			assert.equal(await mark(41), 41);
			// A new UIDVALIDITY is a new numbering: its baseline replaces the old one.
			assert.equal(await mark(3, "2"), 3);
			assert.deepEqual(readdirSync(dir), [STATE_FILE], "no temporary file left");
		});
	});

	it("a mark that fails to write fails the call after the listing, naming the variable, and marks nothing", async () => {
		await withState(
			async ({ mcp, base, stateDir }) => {
				// A file where the folder's parent should be: the folder can't be made.
				writeFileSync(join(base, "blocked"), "x");
				const res = await call(mcp, "list_emails", { new_only: true, mark_checked: true });
				assert.match(
					res.error ?? "",
					/^Error: IMAP_STATE_DIR: the state could not be written \(\w+\), so nothing was marked checked$/,
				);
				assert.ok(!res.error.includes(base), "no path");
				assert.equal(existsSync(stateDir), false);
			},
			{ stateDir: (base) => join(base, "blocked", "state") },
		);
	});

	it(`the ${MAX_STATE_FOLDERS + 1}st folder is refused, naming the cap, and the file is unchanged`, async () => {
		await withState(async ({ mcp, stateDir, env }) => {
			const server = serverId(loadConfig(env) as AccountConfig);
			const folders = Object.fromEntries(
				Array.from({ length: MAX_STATE_FOLDERS }, (_, i) => [`Folder ${i}`, inboxEntry(i)]),
			);
			writeState(stateDir, { version: 1, accounts: { default: { server, folders } } });
			const before = readFileSync(join(stateDir, STATE_FILE), "utf8");
			const res = await call(mcp, "list_emails", { new_only: true, mark_checked: true });
			assert.match(
				res.error ?? "",
				new RegExp(`^Error: IMAP_STATE_DIR holds ${MAX_STATE_FOLDERS} folders for account "default", the most`),
			);
			assert.equal(readFileSync(join(stateDir, STATE_FILE), "utf8"), before);
			// A folder already in the file is still marked.
			writeState(stateDir, {
				version: 1,
				accounts: { default: { server, folders: { ...folders, "Folder 0": undefined, INBOX: inboxEntry(30) } } },
			});
			const ok = await call(mcp, "list_emails", { new_only: true, mark_checked: true });
			assert.deepEqual([uids(ok), ok.marked_checked_uid], [[31], 31]);
		});
	});

	it(
		"owner-only modes: state.json 0600 and its folder 0700",
		{ skip: process.platform === "win32" && "POSIX modes only" },
		async () => {
			await withState(async ({ mcp, stateDir }) => {
				await call(mcp, "list_emails", { new_only: true, mark_checked: true });
				assert.equal(statSync(join(stateDir, STATE_FILE)).mode & 0o777, 0o600);
				assert.equal(statSync(stateDir).mode & 0o777, 0o700);
			});
		},
	);

	it("a folder name the file can't hold (over 1000 characters, a line break, NUL) is refused at mark, before anything is made", async () => {
		await inTempDir(async (base) => {
			const dir = join(base, "state");
			const mark = (folder: string): Promise<number> =>
				markChecked(dir, { account: "work", server: "0123456789abcdef", folder, uidvalidity: "1", uid: 5 });
			for (const folder of ["F".repeat(1001), "a\nb", "a\rb", "a\0b", ""]) {
				await refused(
					() => mark(folder),
					/^IMAP_STATE_DIR can't store this folder's name \(at most 1000 characters, no line break or NUL\), so nothing was marked checked$/,
					JSON.stringify(folder.slice(0, 5)),
				);
				assert.equal(existsSync(dir), false, "nothing made");
			}
			assert.equal(await mark("F".repeat(1000)), 5);
			const state = readState(dir);
			assert.equal(state.warning, undefined, "what a mark writes, the next read takes");
			assert.equal(state.accounts.get("work")?.folders.get("F".repeat(1000))?.last_uid, 5);
		});
	});

	it("through the tool: a folder named over 1000 characters is listed but not marked, and the file is unchanged", async () => {
		await withState(async ({ mcp, port, stateDir }) => {
			const long = "L".repeat(1001);
			await createFolder(port, long);
			await call(mcp, "list_emails", { new_only: true, mark_checked: true });
			const before = readFileSync(join(stateDir, STATE_FILE), "utf8");
			assert.equal((await call(mcp, "list_emails", { folder: long, new_only: true })).first_check, true, "listed");
			const res = await call(mcp, "list_emails", { folder: long, new_only: true, mark_checked: true });
			assert.match(
				res.error ?? "",
				/^Error: IMAP_STATE_DIR can't store this folder's name .*, so nothing was marked checked$/,
			);
			assert.equal(readFileSync(join(stateDir, STATE_FILE), "utf8"), before);
			assert.equal(
				(await call(mcp, "list_emails", { new_only: true })).state_warning,
				undefined,
				"the other entries stay usable",
			);
		});
	});

	it("a corrupt copy never overwrites another taken at the same moment", async () => {
		await inTempDir(async (base) => {
			const dir = join(base, "state");
			const now = new Date("2026-12-14T08:00:00.000Z");
			const copy = join(dir, `${STATE_FILE}.corrupt-2026-12-14T08-00-00.000Z`);
			writeState(dir, "not json");
			writeFileSync(copy, "another process's copy");
			// The writer doesn't check for the name: it copies the file to it exclusively (COPYFILE_EXCL), taking -1 when it is
			// there. The stub (existsSync never sees a file) is only for the old check-then-rename, which would overwrite the
			// other process's copy: it keeps this test failing if that ever comes back.
			mock.method(fs, "existsSync", () => false);
			syncBuiltinESMExports();
			try {
				await markChecked(dir, {
					account: "work",
					server: "0123456789abcdef",
					folder: "INBOX",
					uidvalidity: "1",
					uid: 5,
					now,
				});
			} finally {
				mock.restoreAll();
				syncBuiltinESMExports();
			}
			assert.equal(readFileSync(copy, "utf8"), "another process's copy", "not overwritten");
			assert.equal(readFileSync(`${copy}-1`, "utf8"), "not json");
			assert.deepEqual(readdirSync(dir).sort(), [
				STATE_FILE,
				`${STATE_FILE}.corrupt-2026-12-14T08-00-00.000Z`,
				`${STATE_FILE}.corrupt-2026-12-14T08-00-00.000Z-1`,
			]);
		});
	});

	it("the caps on read and write: over 1 MiB or not UTF-8 is corrupt, a directory fails, the 21st account and a mark past 1 MiB are refused", async () => {
		await inTempDir(async (base) => {
			const dir = join(base, "state");
			const mark = (account: string, folder = "INBOX"): Promise<number> =>
				markChecked(dir, { account, server: "0123456789abcdef", folder, uidvalidity: "1", uid: 5 });
			writeState(dir, `{"version":1,"accounts":{}}${" ".repeat(MAX_STATE_BYTES)}`);
			assert.match(
				readState(dir).warning as string,
				/^IMAP_STATE_DIR: state\.json is over 1048576 bytes \(1 MiB\), so it was treated as empty/,
			);
			writeFileSync(join(dir, STATE_FILE), Buffer.from([0x7b, 0xff, 0x7d]));
			assert.match(
				readState(dir).warning as string,
				/^IMAP_STATE_DIR: state\.json is not UTF-8 text, so it was treated as empty/,
			);
			rmSync(join(dir, STATE_FILE));
			mkdirSync(join(dir, STATE_FILE));
			assert.throws(
				() => readState(dir),
				/^EmailMcpError: IMAP_STATE_DIR: state\.json (is not a file|can't be read \(\w+\))$/,
			);
			await assert.rejects(
				() => mark("work"),
				/^EmailMcpError: IMAP_STATE_DIR: state\.json (is not a file|can't be read \(\w+\))$/,
				"a mark fails too",
			);
			rmSync(join(dir, STATE_FILE), { recursive: true });
			// 20 accounts: the 21st is refused and the file is unchanged; one of the 20 is still marked.
			const entry = { server: "0123456789abcdef", folders: { INBOX: inboxEntry(1) } };
			writeState(dir, {
				version: 1,
				accounts: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`a${i}`, entry])),
			});
			const twenty = readFileSync(join(dir, STATE_FILE), "utf8");
			await refused(
				() => mark("a20"),
				/^IMAP_STATE_DIR holds the marks of 20 mailboxes, the most, so account "a20" was not marked checked$/,
			);
			assert.equal(readFileSync(join(dir, STATE_FILE), "utf8"), twenty);
			assert.equal(await mark("a0"), 5);
			// Just under 1 MiB as a mark writes it: one more long folder name would pass it.
			const name = (i: number): string => `${String(i).padStart(4, "0")}${"n".repeat(990)}`;
			const accounts: Record<string, { server: string; folders: Record<string, FolderEntry> }> = {};
			let n = 0;
			for (let a = 0; ; a++) {
				const folders: Record<string, FolderEntry> = {};
				for (let f = 0; f < MAX_STATE_FOLDERS; f++) folders[name(n++)] = inboxEntry(1);
				accounts[`b${a}`] = { server: "0123456789abcdef", folders };
				const size = Buffer.byteLength(JSON.stringify({ version: 1, accounts }, null, 2));
				if (size > MAX_STATE_BYTES - 200 * 1024) break;
			}
			// Folders off the last account until the file (with its final newline) is at most 1 MiB: an entry is 1129 bytes
			// as written, so it is within one entry of the cap and one more (1131 bytes, a 1000-character name) passes it.
			const [lastName, { folders: last }] = Object.entries(accounts).at(-1) as [
				string,
				{ folders: Record<string, FolderEntry> },
			];
			for (const key of Object.keys(last)) {
				if (Buffer.byteLength(JSON.stringify({ version: 1, accounts }, null, 2)) < MAX_STATE_BYTES) break;
				delete last[key];
			}
			writeFileSync(join(dir, STATE_FILE), `${JSON.stringify({ version: 1, accounts }, null, 2)}\n`);
			const full = readFileSync(join(dir, STATE_FILE), "utf8");
			assert.equal(readState(dir).warning, undefined, "still readable");
			await refused(
				() => mark(lastName, "X".repeat(1000)),
				/^IMAP_STATE_DIR: the state would pass 1048576 bytes \(1 MiB\), so nothing was marked checked$/,
			);
			assert.equal(readFileSync(join(dir, STATE_FILE), "utf8"), full);
		});
	});
});

describe("new mail since the last check across accounts (B23 with B22)", () => {
	/** The numbered variables for `list` ({ name, imap, user, password }). */
	const numberedEnv = (list: TestAccount[]): Record<string, string> =>
		Object.fromEntries(
			list.flatMap(({ name, imap, user, password }, i) =>
				Object.entries({
					NAME: name,
					HOST: "127.0.0.1",
					PORT: imap.port,
					TLS: "false",
					REQUIRE_TLS: "false",
					USER: user,
					PASSWORD: password,
				}).map(([k, v]) => [`IMAP_${i + 1}_${k}`, String(v)]),
			),
		);

	it('"all": each account keeps its own entry; a failed account\'s entry is left untouched', async () => {
		await inTempDir(async (base) => {
			const stateDir = join(base, "state");
			const servers: AccountImap[] = [];
			const clients: Client[] = [];
			try {
				// Filled in the loop, one per name.
				const accounts = {} as Record<"work" | "home", TestAccount>;
				for (const [name, user] of [
					["work", "alice"],
					["home", "bob"],
				] as const) {
					const password = `pw-${name}-${randomUUID()}`;
					const imap = await accountImap("gmail", user, password);
					servers.push(imap);
					accounts[name] = { name, imap, user, password };
				}
				const config = loadConfig({ ...numberedEnv([accounts.work, accounts.home]), IMAP_STATE_DIR: stateDir });
				assert.deepEqual(validateConfig(config), []);
				const two = await connectConfig(config);
				clients.push(two);
				const tool = (await two.listTools()).tools.find((t) => t.name === "list_emails") as ListedTool;
				assert.equal(tool.inputSchema.properties.new_only.type, "boolean", "listed with several accounts");
				const first = await call(two, "list_emails", { account: "all", new_only: true, mark_checked: true, limit: 1 });
				assert.deepEqual(
					first.accounts.map((a) => [a.account, a.first_check, a.marked_checked_uid]),
					[
						["work", true, 31],
						["home", true, 31],
					],
				);
				const state = stateOf(stateDir);
				assert.deepEqual(Object.keys(state.accounts), ["work", "home"]);
				assert.notEqual(state.accounts.work.server, state.accounts.home.server, "each its own mailbox");
				await appendRaw(accounts.work.imap.port, "INBOX", "Subject: work news\r\n\r\nx", []);
				const next = await call(two, "list_emails", { account: "all", new_only: true, mark_checked: true });
				assert.deepEqual(
					next.accounts.map((a) => [a.account, a.messages.map((m) => m.subject), a.marked_checked_uid]),
					[
						["work", ["work news"], 32],
						["home", [], 31],
					],
				);
				// "broken" reaches home's server with a wrong password: its login fails, and its entry stays as it was.
				const brokenEntry = { server: "0123456789abcdef", folders: { INBOX: inboxEntry(12) } };
				const now = stateOf(stateDir);
				writeState(stateDir, { version: 1, accounts: { ...now.accounts, broken: brokenEntry } });
				const failing = await connectConfig(
					loadConfig({
						...numberedEnv([accounts.work, { ...accounts.home, name: "broken", password: "wrong-password" }]),
						IMAP_STATE_DIR: stateDir,
					}),
				);
				clients.push(failing);
				await appendRaw(accounts.work.imap.port, "INBOX", "Subject: more work\r\n\r\nx", []);
				const res = await call(failing, "list_emails", { account: "all", new_only: true, mark_checked: true });
				assert.deepEqual(res.accounts_failed, ["broken"]);
				assert.deepEqual(
					res.accounts[0]?.messages.map((m) => m.subject),
					["more work"],
				);
				const after = stateOf(stateDir);
				assert.deepEqual(after.accounts.broken, brokenEntry, "the failed account's entry is untouched");
				assert.equal(after.accounts.work.folders.INBOX.last_uid, 33);
				assert.deepEqual(after.accounts.home, now.accounts.home, "an account not in this config is kept");
				// One account by name: its entry alone moves.
				await appendRaw(accounts.work.imap.port, "INBOX", "Subject: work later\r\n\r\nx", []);
				await appendRaw(accounts.home.imap.port, "INBOX", "Subject: home news\r\n\r\nx", []);
				const one = await call(two, "list_emails", { account: "home", new_only: true, mark_checked: true });
				assert.deepEqual(
					[one.messages.map((m) => m.subject), one.stored_uid, one.marked_checked_uid],
					[["home news"], 31, 32],
				);
				const named = stateOf(stateDir);
				assert.equal(named.accounts.home.folders.INBOX.last_uid, 32);
				assert.deepEqual(named.accounts.work, after.accounts.work, "the other account is untouched");
				// Refused once for the whole call, before any connection, when mark_checked comes without new_only.
				assert.match(
					(await call(two, "list_emails", { account: "all", mark_checked: true })).error,
					/mark_checked: true needs new_only: true/,
				);
			} finally {
				for (const c of clients) await c.close();
				for (const s of servers) await new Promise<void>((resolve) => s.server.close(resolve));
			}
		});
	});
});

describe("new mail since the last check: what the server sends and what a mark may store (2.3 audit)", () => {
	// ST1: imapflow gave the listing's fetch every untagged FETCH that arrived during it.
	it("an unsolicited FETCH for a newer message during the listing is not listed and never moves the mark past it (ST1)", async () => {
		const inject: UnsolicitedState = {};
		await withState(
			async ({ mcp, port }) => {
				assert.equal(
					(await call(mcp, "list_emails", { new_only: true, mark_checked: true, limit: 3, previews: false }))
						.marked_checked_uid,
					31,
				);
				for (let i = 1; i <= 10; i++) await append(port, `new ${i}`);
				// While UIDs 32 to 34 are fetched, the server reports that another client flagged 41.
				inject.row = { seq: 41, uid: 41 };
				const page = await call(mcp, "list_emails", { new_only: true, mark_checked: true, limit: 3, previews: false });
				assert.deepEqual([uids(page), page.more_new, page.marked_checked_uid], [[34, 33, 32], true, 34]);
				const compact = await call(mcp, "list_emails", {
					new_only: true,
					mark_checked: true,
					limit: 3,
					format: "compact",
					previews: false,
				});
				assert.deepEqual(
					[compact.lines.map((l) => Number(l.split("\t")[0])), compact.marked_checked_uid],
					[[37, 36, 35], 37],
				);
				inject.row = null;
				// Nothing passed over: the rest are still new.
				assert.deepEqual(uids(await call(mcp, "list_emails", { new_only: true, previews: false })), [41, 40, 39, 38]);
			},
			{ plugins: [unsolicitedFetch(inject)] },
		);
	});

	it("an unsolicited FETCH never adds a row to a plain or compact listing, or to all_folders (ST1)", async () => {
		const inject: UnsolicitedState = { row: { seq: 99, uid: 99 } };
		await withState(
			async ({ mcp }) => {
				const plain = await call(mcp, "list_emails", { limit: 3, previews: false });
				assert.deepEqual(uids(plain), [31, 30, 29]);
				const compact = await call(mcp, "list_emails", { limit: 3, format: "compact", previews: false });
				assert.deepEqual(
					compact.lines.map((l) => l.split("\t")[0]),
					["31", "30", "29"],
				);
				const all = await call(mcp, "search_emails", { all_folders: true, limit: 100, previews: false });
				assert.ok(!all.messages.some((m) => m.uid === 99), "no phantom row");
				assert.equal(all.messages.length, all.total_matches - (all.duplicates_skipped ?? 0));
				// Previews too: a flag update for a listed message during the preview fetch never blanks its preview.
				inject.row = { seq: 31, uid: 31 };
				inject.when = /BODY\.PEEK\[/i;
				const shown = await call(mcp, "list_emails", { limit: 2 });
				assert.deepEqual(
					shown.messages.map((m) => [m.uid, m.preview.length > 0]),
					[
						[31, true],
						[30, true],
					],
				);
			},
			{ plugins: [unsolicitedFetch(inject)] },
		);
	});

	// ST2: a FETCH row without a UID made the mark NaN, written as null, and the file corrupt for every account.
	it("a row without a UID during a mark neither breaks the mark nor the other accounts' entries (ST2)", async () => {
		const inject: UnsolicitedState = {};
		await withState(
			async ({ mcp, port, stateDir }) => {
				await call(mcp, "list_emails", { new_only: true, mark_checked: true, limit: 3, previews: false });
				const home = { server: "0123456789abcdef", folders: { INBOX: inboxEntry(12) } };
				writeState(stateDir, { version: 1, accounts: { ...stateOf(stateDir).accounts, home } });
				await append(port, "one");
				await append(port, "two");
				inject.row = { seq: 5, uid: undefined };
				const page = await call(mcp, "list_emails", {
					new_only: true,
					mark_checked: true,
					format: "compact",
					previews: false,
				});
				inject.row = null;
				assert.deepEqual([page.lines.map((l) => l.split("\t")[0]), page.marked_checked_uid], [["33", "32"], 33]);
				const after = await call(mcp, "list_emails", { new_only: true, previews: false });
				assert.deepEqual([after.state_warning, after.stored_uid], [undefined, 33]);
				assert.deepEqual(stateOf(stateDir).accounts.home, home, "another account's entry is untouched");
			},
			{ plugins: [unsolicitedFetch(inject)] },
		);
	});

	it("markChecked refuses a UID or UIDVALIDITY the reader would reject, writing nothing (ST2)", async () => {
		await inTempDir(async (base) => {
			const dir = join(base, "state");
			// Most of the values given here are wrong on purpose.
			const mark = (over: { [Name in keyof MarkOptions]?: unknown }): Promise<number> =>
				markChecked(dir, {
					account: "work",
					server: "0123456789abcdef",
					folder: "INBOX",
					uidvalidity: "7",
					uid: 5,
					...over,
				} as MarkOptions);
			assert.equal(await mark({}), 5);
			const before = readFileSync(join(dir, STATE_FILE), "utf8");
			for (const uid of [Number.NaN, null, undefined, -1, 1.5, 4294967296, "6", Number.MAX_SAFE_INTEGER + 1]) {
				await assert.rejects(
					() => mark({ uid }),
					(err) =>
						err instanceof InputError &&
						/can't store what the server gave for this folder.*nothing was marked checked/.test(err.message),
					String(uid),
				);
			}
			for (const uidvalidity of [undefined, 7, "", "x1", "1".repeat(21)]) {
				await assert.rejects(() => mark({ uid: 9, uidvalidity }), InputError, String(uidvalidity));
			}
			assert.equal(readFileSync(join(dir, STATE_FILE), "utf8"), before, "nothing written");
			assert.equal(await mark({ uid: 4294967295 }), 4294967295, "the highest UID is stored");
		});
	});

	// ST4: a mark moved to the highest UID listed, so new mail a filter left out below it was passed over.
	it("mark_checked is refused with unseen_only, since_date, before_date or unanswered, nothing marked (ST4)", async () => {
		await withState(async ({ mcp, port, stateDir }) => {
			await call(mcp, "list_emails", { new_only: true, mark_checked: true, limit: 1 });
			await append(port, "read on the phone", ["\\Seen"]);
			await append(port, "unread");
			const before = readFileSync(join(stateDir, STATE_FILE), "utf8");
			for (const [filter, key] of [
				[{ unseen_only: true }, "unseen_only"],
				[{ since_date: "2000-01-01" }, "since_date"],
				[{ before_date: "2100-01-01" }, "before_date"],
				[{ unanswered: true }, "unanswered"],
			] as const) {
				const res = await call(mcp, "list_emails", { new_only: true, mark_checked: true, ...filter });
				assert.match(
					res.error,
					new RegExp(`^Error: mark_checked can't be used with ${key}: the mark moves to the highest UID listed`),
					key,
				);
			}
			assert.equal(readFileSync(join(stateDir, STATE_FILE), "utf8"), before, "nothing marked");
			// Without mark_checked the filter still works, and a mark without one passes nothing over.
			assert.deepEqual(uids(await call(mcp, "list_emails", { new_only: true, unseen_only: true })), [33]);
			assert.deepEqual(uids(await call(mcp, "list_emails", { new_only: true, mark_checked: true })), [33, 32]);
		});
	});

	// CO5: `<stored+1>:*` also answers with the folder's last message; its hidden count must leave that one out too.
	it("a check with nothing new counts no hidden mail, even when the last message is from an ignored sender (CO5)", async () => {
		await withState(
			async ({ mcp, port }) => {
				await appendRaw(
					port,
					"INBOX",
					`From: noreply@shop.example\r\nSubject: ad\r\nMessage-ID: <${randomUUID()}@example.com>\r\n\r\nbuy`,
					[],
				);
				const first = await call(mcp, "list_emails", { new_only: true, mark_checked: true });
				assert.deepEqual([first.first_check, first.marked_checked_uid, first.ignored_hidden], [true, 32, 1]);
				const none = await call(mcp, "list_emails", { new_only: true });
				assert.deepEqual([none.stored_uid, uids(none), none.total_matches, none.ignored_hidden], [32, [], 0, 0]);
			},
			{ extra: { IGNORE_SENDERS: "noreply@" } },
		);
	});

	// Three servers with one mailbox each: a client that has an entry for each calls every one of their accounts "default".
	it("servers with different mailboxes and the same account name share a state folder, and lose no mark", async (t) => {
		await inTempDir(async (base) => {
			const stateDir = join(base, "state");
			const check = async (mcp: Client): Promise<Reply<"list_emails">> =>
				call(mcp, "list_emails", { new_only: true, mark_checked: true, limit: 5, previews: false });
			const servers: { imap: AccountImap; mcp: Client }[] = [];
			t.after(() => Promise.all(servers.map(({ mcp, imap }) => mcp.close().finally(() => imap.server.close()))));
			for (const user of ["a@example.com", "b@example.com", "c@example.com"]) {
				const imap = await accountImap("gmail", user, "pw");
				const login = { IMAP_USER: user, IMAP_PASSWORD: "pw", IMAP_STATE_DIR: stateDir };
				servers.push({ imap, mcp: await connectMcp(envFor(imap.port, login)) });
			}
			for (const { mcp } of servers) assert.equal((await check(mcp)).first_check, true);
			for (const { imap } of servers) for (let i = 0; i < 7; i++) await append(imap.port, `new ${i}`);
			// In turns, as clients do: the oldest 5 of the 7 new ones, then the last 2.
			for (const expected of [[36, 35, 34, 33, 32], [38, 37], []]) {
				for (const { mcp } of servers) {
					const res = await check(mcp);
					assert.deepEqual([res.first_check, uids(res)], [undefined, expected]);
				}
			}
			const { accounts } = stateOf(stateDir) as { accounts: Record<string, AccountEntry> };
			for (const [name, { server }] of Object.entries(accounts)) {
				assert.match(name, /^[a-z0-9][a-z0-9_-]{0,31}$/, "a name that 2.3.0 reads");
				assert.ok(name === "default" || name === `default-${server}`, name);
			}
			// The first mailbox's entry removed by hand: the others still find theirs.
			delete accounts.default;
			writeState(stateDir, { version: 1, accounts });
			assert.equal((await check((servers[1] as (typeof servers)[number]).mcp)).stored_uid, 38);
		});
	});
});
