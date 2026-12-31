// B61: the log. What a line looks like, that no password reaches one and email content only when asked for, the log
// file's rules, and which events are logged.
import { after, describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import fs, {
	chmodSync,
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { TextContent } from "@modelcontextprotocol/sdk/types.js";
import { ImapFlow } from "imapflow";
import { loadConfig, validateConfig } from "../src/lib/config.ts";
import { VERSION } from "../src/lib/constants.ts";
import { getErrorKind, InputError, type Secret } from "../src/lib/errors.ts";
import { LogFile, logFileProblem } from "../src/lib/logFile.ts";
import { Logger } from "../src/lib/logger.ts";
import { sendMessage } from "../src/lib/smtpClient.ts";
import type { AccountConfig, Config, LogSettings, ServerConfig, ToolArgs, ToolName } from "../src/types/index.ts";
import { assertNoSecret, type EchoLogin, startEchoImap, startEchoSmtp } from "./support/echo.ts";
import type { MockMessage } from "./support/hoodiecrow.ts";
import { call, connectConfig, envFor, INDEX_PATH, indexEnv, type Reply, sendEnv } from "./support/mcp.ts";
import { type AccountImap, accountImap, type CapturingSmtp, LAYOUTS, mime, startSmtp } from "./support/mocks.ts";

const POSIX = process.platform !== "win32";
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z /;

/** Everything these tests write is in one folder, removed at the end. Its real path, so macOS's /tmp link isn't in it. */
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "imap-mcp-log-")));
after(() => rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 }));

let folders = 0;
/** A new folder under ROOT that only this user can write. */
function newFolder(): string {
	const dir = join(ROOT, `f${folders++}`);
	mkdirSync(dir, { mode: 0o700 });
	return dir;
}

/** `fn()` with what the logger prints collected: its lines are the result. */
async function withStderr(fn: () => unknown): Promise<string[]> {
	const { error } = console;
	const lines: string[] = [];
	console.error = (...args) => lines.push(args.map(String).join(" "));
	try {
		await fn();
	} finally {
		console.error = error;
	}
	return lines;
}

/** The lines a logger with `settings` prints for `fn(logger)`, each without its time, which must be there. */
async function linesOf(
	fn: (log: Logger) => unknown,
	logins: Secret[] = [],
	settings: Partial<LogSettings> = {},
): Promise<string[]> {
	const lines = await withStderr(() =>
		fn(new Logger(logins, { level: "debug", file: null, content: false, ...settings })),
	);
	return lines.map((line) => {
		assert.match(line, TIME);
		return line.replace(TIME, "");
	});
}

/** The lines of a log file, without their times. */
const readLog = (path: string): string[] =>
	readFileSync(path, "utf8")
		.trimEnd()
		.split("\n")
		.map((line) => {
			assert.match(line, TIME);
			return line.replace(TIME, "");
		});

/** A log line's fields. */
type Fields = Record<string, string>;

/** A log line's fields: quoted values unquoted, the rest as text. */
const fieldsOf = (line: string): Fields =>
	Object.fromEntries(
		// The pattern has both groups in every match.
		([...line.matchAll(/ (\w+)=("(?:[^"\\]|\\.)*"|<[^>]*>|\S+)/g)] as unknown as [string, string, string][]).map(
			([, key, value]) => [key, value.startsWith('"') ? JSON.parse(value) : value],
		),
	);

/** The lines of one event, as their fields. */
const eventsOf = (lines: string[], event: string): Fields[] =>
	lines.filter((line) => line.split(" ")[1] === event).map(fieldsOf);

describe("a log line (B61)", () => {
	it("has the time, the level, the event and its fields, text quoted, an undefined field left out", async () => {
		const lines = await linesOf((log) =>
			log.write("info", "tool_call", () => ({ tool: "get_email", ms: 12, isDone: true, none: undefined })),
		);
		assert.deepEqual(lines, ['info tool_call tool="get_email" ms=12 isDone=true']);
	});

	it("is one line whatever a value holds, and a value can't end its own quotes", async () => {
		const subject = 'Hi"\r\n2026-01-01T00:00:00.000Z level=error\u2028x\u0085\u001b[31m\u202e\u{e0001}\\';
		const [line, ...rest] = (await linesOf((log) => log.write("info", "e", () => ({ subject, last: 1 })))) as [
			string,
			...string[],
		];
		assert.deepEqual(rest, []);
		assert.match(line, /^info e subject="Hi\\"\\r\\n[\x20-\x7e]*" last=1$/, "printable ASCII only");
		assert.deepEqual(fieldsOf(line), { subject, last: "1" });
	});

	it("shows content only with IMAP_LOG_CONTENT, else its length", async () => {
		const write = (log: Logger): void => log.write("debug", "e", () => ({ body: { content: "two\nlines" } }));
		assert.deepEqual(await linesOf(write), ["debug e body=<content: 9 chars>"]);
		assert.deepEqual(await linesOf(write, [], { content: true }), ['debug e body="two\\nlines"']);
	});

	it("replaces the value of a field whose name says it is a secret", async () => {
		const names = ["password", "imapPassword", "client_secret", "TOKEN", "apiKey"];
		const [line] = await linesOf((log) =>
			log.write("info", "e", () => Object.fromEntries(names.map((name) => [name, { content: "hunter2" }]))),
		);
		assert.equal(line, `info e ${names.map((name) => `${name}="<SECRET>"`).join(" ")}`);
	});

	it("is written at its level and the more serious ones only", async () => {
		const all = ["error", "warn", "info", "debug"] as const;
		for (const [i, level] of all.entries()) {
			const write = (log: Logger): void => all.forEach((name) => log.write(name, "e", () => ({})));
			assert.deepEqual(
				await linesOf(write, [], { level }),
				all.slice(0, i + 1).map((name) => `${name} e`),
			);
		}
	});

	it("isn't printed without IMAP_LOG_LEVEL, and its fields aren't asked for; a plain message always is", async () => {
		const unasked = (): never => assert.fail("asked for the fields");
		const lines = await withStderr(() => {
			const log = new Logger();
			log.write("error", "e", unasked);
			log.write("info", "e", unasked, "as it is");
			new Logger([], { level: "error", file: null, content: false }).write("info", "e", unasked, "whatever the level");
			new Logger([], { level: "debug", file: null, content: false }).write("info", "e", unasked, "once");
		});
		assert.deepEqual(lines, ["as it is", "whatever the level", "once"]);
	});

	it("cuts a very long value, saying how long it was", async () => {
		const [line] = await linesOf((log) => log.write("info", "e", () => ({ text: "y".repeat(100_001) })));
		assert.equal(line, `info e text="${"y".repeat(100_000)}... (100001 chars)"`);
	});

	it("says an error's kind, never its text", () => {
		const cause = Object.assign(new Error("secret text"), { code: "ECONNRESET" });
		assert.deepEqual(getErrorKind(new InputError("quotes an argument")), { error: "InputError" });
		assert.deepEqual(getErrorKind(new InputError("x", { cause })), { error: "InputError", code: "ECONNRESET" });
		assert.deepEqual(getErrorKind(Object.assign(new Error("x"), { code: "a b" })), { error: "Error" });
		assert.deepEqual(getErrorKind("thrown text"), { error: "string" });
	});
});

/** Passwords that quoting, escaping, JSON or a regular expression would change, one holding another. */
const PASSWORDS = [
	'pa"ss\\Word-1',
	'x-PA"SS\\word-1-y',
	"with spaces  and\ttab",
	"line\r\nbreak\u2028sep",
	"a.*+?^${}()|[]\\/b",
	'\\\\n\\"end\\',
	"p\u00e4ss\u00adw\u200brd\u{1f511}",
	"$&$1`'%s%d",
];
const LOGINS = PASSWORDS.map((pass, i) => ({ user: `user${i}@example.com`, pass }));

describe("no password in a log line (B61)", () => {
	/** `pass` as a line may have it: as echoed, in JSON (some writers escape every character outside ASCII that JSON
	 * needn't), and either quoted again. */
	const spellings = (pass: string): string[] => {
		const json = (s: string): string => JSON.stringify(s).slice(1, -1);
		const escaped = json(pass).replace(
			/[\u00ad\u200b\u2028]/g,
			(c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
		);
		return [pass, json(pass), json(json(pass)), escaped, pass.replace(/["\\]/g, "\\$&")];
	};
	const base64 = (s: string): string => Buffer.from(s).toString("base64");

	it("whatever it holds, however it is written, in any field, with several accounts", async () => {
		for (const { user, pass } of LOGINS) {
			for (const form of [...spellings(pass), base64(pass), base64(`\0${user}\0${pass}`)]) {
				for (const echo of [form, form.toUpperCase()]) {
					const text = `before ${echo} after`;
					const [line] = (await linesOf(
						(log) =>
							log.write("info", "e", () => ({
								text,
								body: { content: text },
								result: { content: JSON.stringify({ text }, null, 2) },
							})),
						LOGINS,
						{ content: true },
					)) as [string];
					const fields = fieldsOf(line);
					for (const value of [fields.text, fields.body, JSON.parse(fields.result as string).text])
						assert.equal(value, "before [password] after", JSON.stringify(echo));
				}
			}
		}
	});

	it("not even where no field was redacted: the whole line is, once it is built", async () => {
		// Each half is in a field of its own, so only the finished line holds the password.
		const login = { user: "u", pass: 'one" two="2' };
		const [line] = await linesOf((log) => log.write("info", "e", () => ({ a: "one", two: "2" })), [login]);
		assert.equal(line, 'info e a="[password]"');
	});

	it("a password at the cut isn't split by it", async () => {
		const pass = "cut-here-please";
		const text = "y".repeat(100_000 - 5) + pass;
		const [line] = (await linesOf((log) => log.write("info", "e", () => ({ text })), [{ pass }])) as [string];
		assert.ok(!line.includes("cut-"), line.slice(-60));
	});

	it("a password read after the logger was made is known to it", async () => {
		const login: Secret = { user: "u" };
		const [line] = await linesOf(
			(log) => {
				login.pass = "from-the-store";
				log.write("info", "e", () => ({ text: "from-the-store" }));
			},
			[login],
		);
		assert.equal(line, 'info e text="[password]"');
	});
});

describe("the log file (B61)", () => {
	const LINE = "x".repeat(99);

	it("is made for its owner only, and appended to", () => {
		const path = join(newFolder(), "imap.log");
		const file = new LogFile(path);
		assert.ok(!existsSync(path), "not before it is opened");
		file.open();
		assert.equal(readFileSync(path, "utf8"), "");
		file.append("one");
		new LogFile(path).append("two");
		assert.equal(readFileSync(path, "utf8"), "one\ntwo\n");
		if (POSIX) assert.equal(statSync(path).mode & 0o777, 0o600);
	});

	it("is renamed to .1 when a line would take it over the limit, replacing the last one", () => {
		const dir = newFolder();
		const path = join(dir, "imap.log");
		const file = new LogFile(path, 250);
		for (const n of [1, 2, 3, 4, 5]) file.append(`${n}${LINE.slice(1)}`);
		const firsts = (name: string): string[] | null => readFileSync(join(dir, name), "utf8").match(/^\d/gm);
		assert.deepEqual([firsts("imap.log.1"), firsts("imap.log")], [["3", "4"], ["5"]]);
		assert.deepEqual(readdirSync(dir).sort(), ["imap.log", "imap.log.1"], "nothing else is left");
		if (POSIX) assert.equal(statSync(path).mode & 0o777, 0o600);
		new LogFile(path, 10).append(LINE);
		assert.equal(readFileSync(path, "utf8"), `${LINE}\n`, "a line over the limit has a file of its own");
	});

	it("holds 10 MiB", () => {
		const path = join(newFolder(), "imap.log");
		writeFileSync(path, `${"x".repeat(10 * 1024 * 1024 - 101)}\n`, { mode: 0o600 });
		const file = new LogFile(path);
		file.append(LINE);
		assert.equal(statSync(path).size, 10 * 1024 * 1024);
		file.append(LINE);
		assert.deepEqual([statSync(path).size, statSync(`${path}.1`).size], [100, 10 * 1024 * 1024]);
	});

	it("that can't be renamed is written to twice the limit, then refused", () => {
		const path = join(newFolder(), "imap.log");
		mkdirSync(join(`${path}.1`, "in the way"), { recursive: true });
		const file = new LogFile(path, 250);
		for (let i = 0; i < 5; i++) file.append(LINE);
		assert.throws(() => file.append(LINE), { name: "EmailMcpError", message: /^IMAP_LOG_FILE is full/ });
		assert.equal(statSync(path).size, 500);
	});

	it("a file that is no marker is left alone, however old", () => {
		const path = join(newFolder(), "imap.log");
		const old = new Date(Date.now() - 11_000);
		writeFileSync(`${path}.rotating`, "someone's");
		utimesSync(`${path}.rotating`, old, old);
		const file = new LogFile(path, 250);
		for (let i = 0; i < 4; i++) file.append(LINE);
		assert.equal(readFileSync(`${path}.rotating`, "utf8"), "someone's");
	});

	it("another process renaming it is left to, unless it ended while doing so", () => {
		const path = join(newFolder(), "imap.log");
		const marker = `${path}.rotating`;
		const file = new LogFile(path, 250);
		writeFileSync(marker, "");
		for (let i = 0; i < 3; i++) file.append(LINE);
		assert.ok(existsSync(marker) && !existsSync(`${path}.1`), "written on");
		const old = new Date(Date.now() - 11_000);
		utimesSync(marker, old, old);
		file.append(LINE);
		file.append(LINE);
		assert.deepEqual([existsSync(marker), statSync(`${path}.1`).size, statSync(path).size], [false, 400, 100]);
	});

	it("renamed by another process at the same moment isn't renamed again", (t) => {
		const path = join(newFolder(), "imap.log");
		const [file, other] = [new LogFile(path, 250), new LogFile(path, 250)];
		file.append(LINE);
		file.append(LINE);
		// The other one's whole turn comes between this one's look at the size and its marker.
		const { openSync } = fs;
		let isOthersTurn = true;
		t.after(() => {
			fs.openSync = openSync;
			syncBuiltinESMExports();
		});
		fs.openSync = (name, ...rest) => {
			if (isOthersTurn && String(name).endsWith(".rotating")) {
				isOthersTurn = false;
				other.append(LINE);
			}
			return openSync(name, ...rest);
		};
		syncBuiltinESMExports();
		file.append(LINE);
		assert.ok(!isOthersTurn);
		assert.deepEqual([statSync(`${path}.1`).size, statSync(path).size], [200, 200]);
	});

	it("a line cut short by a full disk doesn't take the next one with it", (t) => {
		const path = join(newFolder(), "imap.log");
		const file = new LogFile(path);
		const { writeSync } = fs;
		const restore = (): void => {
			fs.writeSync = writeSync;
			syncBuiltinESMExports();
		};
		t.after(restore);
		fs.writeSync = (fd, data) => writeSync(fd, (data as Buffer).subarray(0, 3));
		syncBuiltinESMExports();
		assert.throws(() => file.append("first"), { message: "IMAP_LOG_FILE took only part of a line" });
		restore();
		file.append("second");
		file.append("third");
		assert.equal(readFileSync(path, "utf8"), "fir\nsecond\nthird\n");
	});

	it("a line after one cut short that makes the file rotate starts the new file, without an empty line", (t) => {
		const path = join(newFolder(), "imap.log");
		const file = new LogFile(path, 10);
		const { writeSync } = fs;
		const restore = (): void => {
			fs.writeSync = writeSync;
			syncBuiltinESMExports();
		};
		t.after(restore);
		fs.writeSync = (fd, data) => writeSync(fd, (data as Buffer).subarray(0, 3));
		syncBuiltinESMExports();
		assert.throws(() => file.append("first"), { message: "IMAP_LOG_FILE took only part of a line" });
		restore();
		file.append("seventh");
		assert.deepEqual([readFileSync(`${path}.1`, "utf8"), readFileSync(path, "utf8")], ["fir", "seventh\n"]);
	});

	it("a line that another process is just writing isn't taken for one that was cut", (t) => {
		const path = join(newFolder(), "imap.log");
		writeFileSync(path, "first ha", { mode: 0o600 });
		const { readSync } = fs;
		let isFirstLook = true;
		t.after(() => {
			fs.readSync = readSync;
			syncBuiltinESMExports();
		});
		// The other one's line gets its end right after this one's first look.
		fs.readSync = ((...args: Parameters<typeof readSync>) => {
			const read = readSync(...args);
			if (isFirstLook) {
				isFirstLook = false;
				fs.appendFileSync(path, "lf\n");
			}
			return read;
		}) as typeof readSync;
		syncBuiltinESMExports();
		new LogFile(path).append("second");
		assert.equal(readFileSync(path, "utf8"), "first half\nsecond\n");
		fs.appendFileSync(path, "cut");
		new LogFile(path).append("last");
		assert.equal(readFileSync(path, "utf8"), "first half\nsecond\ncut\nlast\n");
	});

	it("a line isn't joined to one that grows at every look and never ends", (t) => {
		const path = join(newFolder(), "imap.log");
		writeFileSync(path, "x", { mode: 0o600 });
		const { readSync } = fs;
		t.after(() => {
			fs.readSync = readSync;
			syncBuiltinESMExports();
		});
		let looks = 0;
		fs.readSync = ((...args: Parameters<typeof readSync>) => {
			const read = readSync(...args);
			looks++;
			fs.appendFileSync(path, "x");
			return read;
		}) as typeof readSync;
		syncBuiltinESMExports();
		new LogFile(path).append("next");
		assert.equal(looks, 5);
		assert.equal(readFileSync(path, "utf8"), "xxxxxx\nnext\n");
	});

	it("below a line that was cut, a line that is just too much for the file is renamed like any other", () => {
		const path = join(newFolder(), "imap.log");
		writeFileSync(path, "12345678", { mode: 0o600 });
		new LogFile(path, 10).append("a");
		assert.deepEqual([readFileSync(path, "utf8"), readFileSync(`${path}.1`, "utf8")], ["a\n", "12345678"]);
	});

	it("shared by several processes loses no line when it is renamed", async (t) => {
		const path = join(newFolder(), "imap.log");
		const [names, count] = [["a", "b", "c", "d"], 200];
		// 4 x 200 lines of about 87 bytes: over the limit once, never twice, so .1 and the file hold them all.
		const children = names.map((name) =>
			fork(fileURLToPath(new URL("./support/logwriter.ts", import.meta.url)), [path, "45000", name, String(count)]),
		);
		t.after(() => children.forEach((child) => child.kill()));
		const ended = Promise.all(children.map((child) => new Promise((resolve) => child.once("exit", resolve))));
		const answers = (): Promise<unknown[]> =>
			Promise.all(children.map((child) => new Promise((resolve) => child.once("message", resolve))));
		assert.deepEqual(new Set(await answers()), new Set(["ready"]));
		const done = answers();
		children.forEach((child) => child.send("go"));
		assert.deepEqual((await done).flat(), []);
		// Not only answered: a process killed while it ends leaves an empty coverage file, which fails the coverage job.
		await ended;
		const lines = [`${path}.1`, path].flatMap((file) => readFileSync(file, "utf8").trimEnd().split("\n"));
		const expected = names.flatMap((name) => Array.from({ length: count }, (_, i) => `${name} ${i} ${"x".repeat(80)}`));
		assert.deepEqual(lines.sort(), expected.sort());
	});

	/** Whether this user may make symbolic links (Windows needs a right for it). */
	const canLink = (() => {
		try {
			symlinkSync(ROOT, join(ROOT, "probe"));
			return true;
		} catch {
			return false;
		}
	})();

	/** The file at `path` is refused at startup, and at every line: it can be replaced while the server runs. */
	const assertRefused = (path: string, problem: string): void => {
		assert.equal(logFileProblem(path), `IMAP_LOG_FILE "${path}" ${problem}`);
		assert.throws(() => new LogFile(path).append("x"), { message: `IMAP_LOG_FILE ${problem}` });
	};

	it("is never a folder, or a file with another hard link", () => {
		const dir = newFolder();
		const at = (name: string): string => join(dir, name);
		mkdirSync(at("folder"));
		assertRefused(at("folder"), "is not a plain file");
		writeFileSync(at("two"), "", { mode: 0o600 });
		linkSync(at("two"), at("names"));
		assertRefused(at("two"), "has another hard link");
	});

	it("is never a link, whether what it leads to exists or not", { skip: !canLink && "no right to link" }, () => {
		const dir = newFolder();
		const at = (name: string): string => join(dir, name);
		writeFileSync(at("target"), "", { mode: 0o600 });
		symlinkSync(at("target"), at("link"));
		symlinkSync(at("nowhere"), at("dangling"));
		assert.match(logFileProblem(at("dangling")) as string, /is not a plain file$/);
		assert.ok(!existsSync(at("nowhere")), "the startup check makes nothing");
		for (const name of ["link", "dangling"]) assertRefused(at(name), "is not a plain file");
		assert.equal(statSync(at("target")).size, 0);
		// Windows follows the link when it opens it: an empty file may be made there, and nothing is written to it.
		if (POSIX) assert.ok(!existsSync(at("nowhere")));
	});

	it("needs an absolute path in a folder that exists; the check makes nothing", () => {
		const dir = newFolder();
		assert.equal(logFileProblem("imap.log"), 'IMAP_LOG_FILE "imap.log" must be an absolute path');
		const lost = join(dir, "no", "imap.log");
		assert.equal(logFileProblem(lost), `IMAP_LOG_FILE "${lost}": its folder does not exist; make it first`);
		writeFileSync(join(dir, "file"), "");
		const under = join(dir, "file", "imap.log");
		assert.equal(logFileProblem(under), `IMAP_LOG_FILE "${under}": its folder is not a folder`);
		assert.equal(logFileProblem(join(dir, "imap.log")), null);
		assert.deepEqual(readdirSync(dir), ["file"]);
	});

	it("others may neither read nor write it, nor write its folder", { skip: !POSIX && "no modes on Windows" }, () => {
		const dir = newFolder();
		const path = join(dir, "imap.log");
		writeFileSync(path, "");
		for (const mode of [0o640, 0o604, 0o620, 0o602]) {
			chmodSync(path, mode);
			assert.match(
				logFileProblem(path) as string,
				/can be read or written by others \(chmod 600 it\)$/,
				mode.toString(8),
			);
			assert.throws(() => new LogFile(path).append("x"), /can be read or written by others/);
		}
		chmodSync(path, 0o600);
		assert.equal(logFileProblem(path), null);
		chmodSync(dir, 0o770);
		for (const name of ["imap.log", "new.log"])
			assert.match(
				logFileProblem(join(dir, name)) as string,
				/: the folder ".*" is writable by group or others; only your user/,
			);
		chmodSync(dir, 0o700);
	});

	it("a line that can't be written is reported once, and nothing is thrown", async () => {
		const dir = newFolder();
		const path = join(dir, "imap.log");
		const log = new Logger([], { level: null, file: path, content: false });
		const lines = await withStderr(() => {
			log.write("info", "e", () => ({}));
			assert.deepEqual(readdirSync(dir), [], "nothing before openFile");
			assert.equal(log.openFile(), null);
			log.write("info", "first", () => ({}));
			rmSync(path);
			mkdirSync(path);
			log.write("info", "lost", () => ({}));
			log.write("info", "lost", () => ({}));
		});
		const said = "[imap-email-mcp] A log line was not written: IMAP_LOG_FILE is not a plain file.";
		assert.deepEqual(lines, [`${said} The tools go on; this is said only once.`]);
		assert.equal(log.openFile(), "IMAP_LOG_FILE is not a plain file");
	});

	it("nor by fields that can't be made, or a stderr that fails: the file still gets its lines", async () => {
		const path = join(newFolder(), "imap.log");
		const { error } = console;
		console.error = () => {
			throw new Error("EPIPE");
		};
		try {
			const log = new Logger([], { level: "info", file: path, content: false });
			assert.equal(log.openFile(), null);
			log.write("error", "plain", () => ({}), "message");
			log.write("info", "structured", () => ({}));
		} finally {
			console.error = error;
		}
		assert.deepEqual(readLog(path), ["error plain", "info structured"]);
		const settings: LogSettings = { level: "debug", file: null, content: false };
		const lines = await withStderr(() =>
			new Logger([], settings).write("info", "e", () => {
				throw new Error("not shown");
			}),
		);
		assert.match(lines.join("\n"), /^\[imap-email-mcp\] A log line was not written: the line could not be made\./);
	});
});

describe("the log settings (B61)", () => {
	const BASE = { IMAP_HOST: "h", IMAP_USER: "u", IMAP_PASSWORD: "p" };
	const problems = (extra: Record<string, string>): string[] => validateConfig(loadConfig({ ...BASE, ...extra }));

	it("are off by default; the level is taken in any case, and a value they don't take stops the server", () => {
		assert.deepEqual(loadConfig(BASE).log, { level: null, file: null, content: false });
		assert.deepEqual(loadConfig({ ...BASE, IMAP_LOG_LEVEL: " Debug ", IMAP_LOG_CONTENT: "TRUE" }).log, {
			level: "debug",
			file: null,
			content: true,
		});
		assert.deepEqual(problems({ IMAP_LOG_LEVEL: " ", IMAP_LOG_FILE: " ", IMAP_LOG_CONTENT: "" }), []);
		assert.deepEqual(problems({ IMAP_LOG_LEVEL: "verbose", IMAP_LOG_CONTENT: "yes" }), [
			'IMAP_LOG_LEVEL must be error, warn, info or debug (got "verbose")',
			'IMAP_LOG_CONTENT must be true or false (got "yes")',
		]);
		assert.deepEqual(problems({ IMAP_LOG_FILE: "imap.log" }), ['IMAP_LOG_FILE "imap.log" must be an absolute path']);
	});

	it("are the server's: every account has them, and none may set its own", () => {
		const dir = newFolder();
		const numbered = { IMAP_1_NAME: "work", IMAP_1_HOST: "h", IMAP_1_USER: "u", IMAP_1_PASSWORD: "p" };
		const config = loadConfig({ ...numbered, IMAP_LOG_LEVEL: "warn" }) as ServerConfig;
		const [account] = config.accounts as [AccountConfig];
		assert.deepEqual([config.log.level, account.log.level], ["warn", "warn"]);
		assert.equal(account.logger, config.logger);
		// A handler is given its own account's config, which carries the logger: no other account's password is in reach.
		const { logger } = loadConfig({ ...numbered, IMAP_1_PASSWORD: "in-no-field" });
		assert.ok(!(inspect(logger, { depth: null, showHidden: true }) + JSON.stringify(logger)).includes("in-no-field"));
		assert.deepEqual(validateConfig(loadConfig({ ...numbered, IMAP_1_LOG_LEVEL: "warn" })), [
			"IMAP_1_LOG_LEVEL is not an account setting (IMAP_LOG_LEVEL is server-wide: set it once, as IMAP_LOG_LEVEL)",
		]);
		assert.deepEqual(validateConfig(loadConfig({ ...numbered, IMAP_LOG_LEVEL: "loud" })), [
			'IMAP_LOG_LEVEL must be error, warn, info or debug (got "loud")',
		]);
		const file = join(dir, "accounts.json");
		const work = { IMAP_HOST: "h", IMAP_USER: "u", IMAP_PASSWORD_CREDENTIAL: "c" };
		for (const [name, value] of [
			["IMAP_LOG_LEVEL", "debug"],
			["IMAP_LOG_FILE", join(dir, "imap.log")],
			["IMAP_LOG_CONTENT", true],
		] as const) {
			writeFileSync(file, JSON.stringify({ accounts: { work: { ...work, [name]: value } } }), { mode: 0o600 });
			assert.deepEqual(validateConfig(loadConfig({ IMAP_ACCOUNTS_FILE: file })), [
				`account "work" (IMAP_ACCOUNTS_FILE): unknown setting "${name}" (${name} is server-wide: set it once, as ${name})`,
			]);
		}
	});

	it("the file is in no ATTACHMENT_DIR, and isn't a file another setting uses", () => {
		const dir = newFolder();
		const at = (name: string): string => join(dir, name);
		mkdirSync(at("att"));
		mkdirSync(at("state"), { mode: 0o700 });
		const inside = join(at("att"), "imap.log");
		const advice = "keep it outside every attachment folder, since a file there can be attached and mailed out";
		assert.deepEqual(problems({ ATTACHMENT_DIR: at("att"), IMAP_LOG_FILE: inside }), [
			`IMAP_LOG_FILE "${inside}" is inside ATTACHMENT_DIR "${at("att")}": ${advice}`,
		]);
		const accounts = {
			home: { IMAP_HOST: "h", IMAP_USER: "u", IMAP_PASSWORD_CREDENTIAL: "c", ATTACHMENT_DIR: at("att") },
		};
		writeFileSync(at("accounts.json"), JSON.stringify({ accounts }), { mode: 0o600 });
		const several = (file: string): string[] =>
			validateConfig(loadConfig({ IMAP_ACCOUNTS_FILE: at("accounts.json"), IMAP_LOG_FILE: file }));
		assert.deepEqual(several(inside), [
			`IMAP_LOG_FILE "${inside}" is inside account "home" (IMAP_ACCOUNTS_FILE)'s ATTACHMENT_DIR "${at("att")}": ${advice}`,
		]);
		const uses = (file: string, setting: string): string[] => [
			`IMAP_LOG_FILE "${file}" is a file ${setting} uses: give the log a file of its own`,
		];
		assert.deepEqual(several(at("accounts.json")), uses(at("accounts.json"), "IMAP_ACCOUNTS_FILE"));
		writeFileSync(at("sig.1"), "me", { mode: 0o600 });
		assert.deepEqual(
			problems({ SIGNATURE_FILE: at("sig.1"), IMAP_LOG_FILE: at("sig") }),
			uses(at("sig"), "SIGNATURE_FILE"),
		);
		writeFileSync(at("log.rotating"), "me", { mode: 0o600 });
		assert.deepEqual(
			problems({ SIGNATURE_FILE: at("log.rotating"), IMAP_LOG_FILE: at("log") }),
			uses(at("log"), "SIGNATURE_FILE"),
		);
		const state = join(at("state"), "state.json");
		assert.deepEqual(problems({ IMAP_STATE_DIR: at("state"), IMAP_LOG_FILE: state }), uses(state, "IMAP_STATE_DIR"));
		assert.deepEqual(problems({ ATTACHMENT_DIR: at("att"), IMAP_LOG_FILE: at("imap.log") }), []);
	});

	it("the file isn't reached through a link into ATTACHMENT_DIR", () => {
		const dir = newFolder();
		mkdirSync(join(dir, "att"));
		// A junction on Windows, which needs no right.
		symlinkSync(join(dir, "att"), join(dir, "way"), "junction");
		const [problem, ...rest] = problems({
			ATTACHMENT_DIR: join(dir, "att"),
			IMAP_LOG_FILE: join(dir, "way", "imap.log"),
		});
		assert.match(problem as string, /is inside ATTACHMENT_DIR/);
		assert.deepEqual(rest, []);
	});
});

/** What email content and a call's arguments are marked with. */
const MARK = "zebra-mark";
const ACCOUNTS: [work: EchoLogin & { name: string }, home: EchoLogin & { name: string }] = [
	{ user: "work@example.com", pass: 'w "o\\rk.*$(x) [1]', name: "work" },
	{ user: "home@example.com", pass: "home+pass|word?{2}", name: "home" },
];

/** What the server answers to each request these tests send. */
type RequestResults = {
	initialize: unknown;
	"tools/list": { tools: { name: string }[] };
	"tools/call": { content: [TextContent]; isError?: boolean };
};

/** index.ts as a child process (startServer). */
type ServerProcess = {
	notify: (method: string) => void;
	closeStderr: () => void;
	request: <Method extends keyof RequestResults>(method: Method, params: object) => Promise<RequestResults[Method]>;
	end: () => Promise<{ code: number | null; stdout: string; stderr: string }>;
};

/**
 * index.ts as a child process, spoken to as a client does, with everything it wrote to stdout kept.
 *
 * @return `request(method, params)`, a promise of its result, rejected when the process ends first; `closeStderr()`, as a
 *   client that wants none of it does; and `end()`, which closes stdin and gives a promise of the exit code, stdout and
 *   stderr.
 */
function startServer(settings: Record<string, string>): ServerProcess {
	const child = spawn(process.execPath, [INDEX_PATH], { env: indexEnv(settings), stdio: "pipe" });
	const guard = setTimeout(() => child.kill(), 60_000);
	let [stdout, stderr, id] = ["", "", 0];
	// Each result goes to the request of its number, which knows its type.
	const waiting = new Map<number, { resolve: (result: never) => void; reject: (err: Error) => void }>();
	child.stdout.on("data", (data) => (stdout += data));
	child.stderr.on("data", (data) => (stderr += data));
	createInterface({ input: child.stdout }).on("line", (line) => {
		const message = JSON.parse(line);
		waiting.get(message.id)?.resolve(message.result as never);
	});
	const closed = new Promise<number | null>((resolve) => child.on("close", resolve));
	child.stdin.on("error", () => {});
	child.on("close", () => waiting.forEach(({ reject }) => reject(new Error("the server ended"))));
	const send = (message: object): boolean => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
	return {
		notify: (method) => send({ method }),
		closeStderr: () => child.stderr.destroy(),
		request: (method, params) =>
			new Promise((resolve, reject) => {
				waiting.set(++id, { resolve, reject });
				send({ id, method, params });
			}),
		end: async () => {
			child.stdin.end();
			const code = await closed;
			clearTimeout(guard);
			return { code, stdout, stderr };
		},
	};
}

/** The two accounts' settings: every switch on, each with an ATTACHMENT_DIR holding a file to attach. */
function sessionEnv(imaps: AccountImap[], smtp: CapturingSmtp): Record<string, string> {
	return Object.fromEntries(
		ACCOUNTS.flatMap(({ name, user, pass }, i) => {
			const dir = newFolder();
			mkdirSync(join(dir, "outbox"));
			writeFileSync(join(dir, "outbox", `${MARK}.txt`), MARK);
			return Object.entries({
				...envFor((imaps[i] as AccountImap).port, sendEnv(smtp)),
				IMAP_NAME: name,
				IMAP_USER: user,
				IMAP_PASSWORD: pass,
				ALLOW_PERMANENT_DELETE: "true",
				ATTACHMENT_DIR: dir,
			}).map(([key, value]) => [`IMAP_${i + 1}_${key.replace(/^IMAP_/, "")}`, value]);
		}),
	);
}

/** Calls every tool, on mail whose subject, text, HTML and file name hold MARK and both accounts' passwords. */
async function runSession(server: ServerProcess): Promise<void> {
	const results: Record<string, unknown> = {};
	const callTool = async <Name extends ToolName>(name: Name, args: ToolArgs): Promise<Reply<Name>> => {
		const { content, isError } = await server.request("tools/call", { name, arguments: { account: "work", ...args } });
		assert.ok(!isError, `${name}: ${content[0].text}`);
		results[name] = JSON.parse(content[0].text);
		return results[name] as Reply<Name>;
	};
	await server.request("initialize", {
		protocolVersion: "2025-06-18",
		capabilities: {},
		clientInfo: { name: "test", version: "1" },
	});
	server.notify("notifications/initialized");
	const { tools } = await server.request("tools/list", {});
	const mail = { to: `${MARK}@example.com`, subject: `${MARK} subject`, body: `${MARK} ${ACCOUNTS[0].pass}` };
	await callTool("list_folders", { account: "all" });
	await callTool("list_emails", { account: "all", limit: 5 });
	await callTool("search_emails", { subject: MARK });
	await callTool("get_email", { uid: 32, include_html: true });
	await callTool("get_thread", { uid: 32 });
	await callTool("sender_stats", {});
	await callTool("check_account", {});
	await callTool("list_attachments", { uid: 32 });
	await callTool("download_attachment", { uid: 32 });
	await callTool("save_email", { uid: 32 });
	await callTool("mark_email", { uid: 1, seen: true });
	await callTool("move_email", { uid: 2, target_folder: LAYOUTS.gmail.archive });
	await callTool("delete_email", { uid: 3, permanent: true });
	await callTool("delete_email", { uids: [4, 5, 999] });
	await callTool("create_folder", { path: MARK });
	await callTool("copy_email", { uid: 32, target_folder: MARK });
	const draft = await callTool("create_draft", { ...mail, attachments: [`${MARK}.txt`] });
	await callTool("list_drafts", {});
	await callTool("get_draft", { uid: draft.uid });
	const again = `**${MARK}** [again](https://example.com/${MARK})`;
	const updated = await callTool("update_draft", { uid: draft.uid, body: again, body_format: "markdown" });
	await callTool("send_draft", { uid: updated.new_uid });
	await callTool("send_email", { account: "home", ...mail });
	assert.deepEqual(Object.keys(results).sort(), tools.map((t) => t.name).sort(), "every tool was called");
	const refused = await server.request("tools/call", { name: MARK, arguments: { [MARK]: MARK } });
	assert.ok(refused.isError);
}

/** The message every tool reads: MARK and both passwords in its subject, text, HTML and file name. */
const markedMessage = (): MockMessage => {
	const text = `${MARK} ${ACCOUNTS.map(({ pass }) => pass).join(" and ")}\r\n2026-01-01 level=error`;
	return {
		raw:
			`From: ${MARK} <a@example.com>\r\nTo: me@example.com\r\nSubject: ${MARK} ${ACCOUNTS[1].pass}\r\n` +
			"Message-ID: <marked@example.com>\r\nDate: Mon, 02 Feb 2026 12:00:00 +0000\r\n" +
			mime("mixed", [
				mime("alternative", [
					`Content-Type: text/plain\r\n\r\n${text}`,
					`Content-Type: text/html\r\n\r\n<p>${text}</p>`,
				])
					.replaceAll("BB", "CC")
					.replace("MIME-Version: 1.0\r\n", ""),
				`Content-Type: text/plain; name="${MARK}.txt"\r\nContent-Disposition: attachment; filename="${MARK}.txt"\r\n\r\n${text}`,
			]),
		internaldate: new Date("2026-02-02T12:00:00Z"),
	};
};

/** The mock servers of a session: the work account's inbox has markedMessage as UID 32. */
async function startSessionServers(t: TestContext): Promise<Record<string, string>> {
	const smtp = await startSmtp();
	const inbox = LAYOUTS.gmail.storage;
	LAYOUTS.gmail.storage = () => {
		const storage = inbox();
		(storage.INBOX as { messages: MockMessage[] }).messages.push(markedMessage());
		return storage;
	};
	let imaps: AccountImap[];
	try {
		imaps = await Promise.all(ACCOUNTS.map(({ user, pass }) => accountImap("gmail", user, pass)));
	} finally {
		LAYOUTS.gmail.storage = inbox;
	}
	t.after(async () => {
		await new Promise<void>((resolve) => smtp.server.close(resolve));
		await Promise.all(imaps.map(({ server }) => new Promise<void>((resolve) => server.close(resolve))));
	});
	return sessionEnv(imaps, smtp);
}

describe("a whole session over stdio (B61)", () => {
	/** The session with `settings` added; the exit, stdout and startup line are checked. */
	async function session(t: TestContext, settings: Record<string, string>): Promise<string[]> {
		const server = startServer({ ...(await startSessionServers(t)), ...settings });
		try {
			await runSession(server);
		} catch (err) {
			const { stderr } = await server.end();
			throw new Error(`the session failed: ${(err as Error).message}; stderr: ${stderr}`, { cause: err });
		}
		const { code, stdout, stderr } = await server.end();
		assert.equal(code, 0, stderr);
		for (const line of stdout.trimEnd().split("\n")) assert.equal(JSON.parse(line).jsonrpc, "2.0", "only the protocol");
		assertNoSecret(stderr, ACCOUNTS, "stderr");
		const started = stderr
			.split(/\r?\n/)
			.filter((line) => line.startsWith(`IMAP Email MCP Server (Enterprise Fork) ${VERSION} running on stdio, 2`));
		assert.equal(started.length, 1, stderr);
		return stderr.trimEnd().split(/\r?\n/);
	}

	it("without the settings: the startup line on stderr, and nothing else anywhere", async (t) => {
		assert.equal((await session(t, {})).length, 1);
	});

	it("with a file only: its lines at info, no content, stderr as without it", async (t) => {
		const path = join(newFolder(), "imap.log");
		assert.equal((await session(t, { IMAP_LOG_FILE: path })).length, 1);
		const text = readFileSync(path, "utf8");
		assertNoSecret(text, ACCOUNTS, "the file");
		assert.ok(!text.includes(MARK), text);
		const lines = readLog(path);
		assert.match(
			lines[0] as string,
			/^info startup message="IMAP Email MCP Server \(Enterprise Fork\) .* running on stdio, 2 accounts: work /,
		);
		const calls = eventsOf(lines, "tool_call");
		assert.equal(calls.length, 23);
		assert.ok(calls.slice(0, -1).every(({ outcome, ms }) => outcome === "ok" && /^\d+$/.test(ms as string)));
		assert.deepEqual(
			calls.slice(0, 3).map(({ tool, account }) => [tool, account]),
			[
				["list_folders", "work,home"],
				["list_emails", "work,home"],
				["search_emails", "work"],
			],
		);
		assert.equal(calls.at(-1)?.tool, "unknown", "a name that is no tool's is the caller's text");
		assert.equal(calls.at(-1)?.outcome, "refused");
		const sent = { outcome: "accepted", accepted: "1", rejected: "0" };
		assert.deepEqual(eventsOf(lines, "send"), [
			{ account: "work", ...sent },
			{ account: "home", ...sent },
		]);
		assert.deepEqual(eventsOf(lines, "delete"), [
			{ account: "work", permanent: "true", deleted: "true", partial: "false" },
			{
				account: "work",
				permanent: "false",
				deleted: "2",
				partial: "0",
				not_found: "1",
				failed: "0",
				not_attempted: "0",
			},
		]);
		assert.deepEqual(eventsOf(lines, "tool_result"), []);
	});

	it("at debug, on stderr and in the file: the results' lengths, still no content", async (t) => {
		const path = join(newFolder(), "imap.log");
		const stderr = await session(t, { IMAP_LOG_FILE: path, IMAP_LOG_LEVEL: "debug" });
		const text = readFileSync(path, "utf8");
		assertNoSecret(text, ACCOUNTS, "the file");
		assert.ok(!(text + stderr.join()).includes(MARK));
		const lines = readLog(path);
		assert.deepEqual(
			stderr.filter((line) => TIME.test(line)).map((line) => line.replace(TIME, "")),
			lines.filter((line) => !line.startsWith("info startup ")),
			"the same lines, the startup line plain",
		);
		const results = eventsOf(lines, "tool_result");
		assert.equal(results.length, 23);
		assert.ok(results.every(({ result }) => /^<content: \d+ chars>$/.test(result as string)));
	});

	it("with IMAP_LOG_CONTENT: the content, never a password, and a warning at startup", async (t) => {
		const path = join(newFolder(), "imap.log");
		const settings = { IMAP_LOG_FILE: path, IMAP_LOG_LEVEL: "debug", IMAP_LOG_CONTENT: "true" };
		const stderr = await session(t, settings);
		assert.match(stderr[0] as string, /^Warning: IMAP_LOG_CONTENT is on: /);
		const text = readFileSync(path, "utf8");
		assertNoSecret(text, ACCOUNTS, "the file");
		const lines = readLog(path);
		assert.match(lines[0] as string, /^warn content_logged message="Warning: IMAP_LOG_CONTENT is on: /);
		const [email] = eventsOf(lines, "tool_result").filter(({ tool }) => tool === "get_email");
		const { subject, text: body, html, attachments } = JSON.parse(email?.result as string) as Reply<"get_email">;
		assert.equal(subject, `${MARK} [password]`);
		assert.equal(body.trim(), `${MARK} [password] and [password]\n2026-01-01 level=error`);
		assert.match(html, /zebra-mark \[password\] and \[password\]/);
		assert.equal(attachments[0]?.filename, `${MARK}.txt`);
		// The message's line break and its fake level made no line of their own: 1 warning, 1 startup, and each event.
		assert.ok(lines.every((line) => /^(info|warn|debug) [a-z_]+ /.test(line)));
	});

	it("a startup that fails before the file is made leaves none", async () => {
		const dir = newFolder();
		const path = join(dir, "imap.log");
		const base = { IMAP_HOST: "127.0.0.1", IMAP_USER: "u", IMAP_LOG_FILE: path };
		const early = await startServer(base).end();
		assert.equal(early.code, 1);
		assert.match(
			early.stderr,
			/^Missing required environment variables: IMAP_PASSWORD .*\r?\nPlease set these variables/,
		);
		assert.deepEqual(readdirSync(dir), []);
		const started = await startServer({ ...base, IMAP_PASSWORD: "none-of-it" }).end();
		assert.equal(started.code, 0, started.stderr);
		assert.deepEqual(readdirSync(dir), ["imap.log"]);
	});

	it(
		"a startup that fails after the file is made says why in it too",
		{ skip: (!POSIX || process.getuid?.() === 0) && "needs a folder this user can't write" },
		async (t) => {
			const [dir, att] = [newFolder(), newFolder()];
			chmodSync(att, 0o500);
			t.after(() => chmodSync(att, 0o700));
			const path = join(dir, "imap.log");
			const login = { IMAP_HOST: "127.0.0.1", IMAP_USER: "u", IMAP_PASSWORD: "none-of-it" };
			const { code, stderr } = await startServer({ ...login, IMAP_LOG_FILE: path, ATTACHMENT_DIR: att }).end();
			assert.equal(code, 1);
			const [failed, ...rest] = readLog(path) as [string, ...string[]];
			assert.deepEqual([fieldsOf(failed).message, rest], [stderr.trimEnd(), []]);
			assert.match(failed, /^error startup_failed message="ATTACHMENT_DIR/);
		},
	);
});

describe("what is logged of a failure (B61)", () => {
	/** `fn(mcp)` with the file at debug; the lines it made. `config` may be changed first. */
	async function logged(
		env: Record<string, string>,
		fn: (mcp: Client, config: Config) => Promise<unknown>,
		content: boolean = false,
	): Promise<{ lines: string[]; text: string }> {
		const path = join(newFolder(), "imap.log");
		const config = loadConfig({
			...env,
			IMAP_LOG_FILE: path,
			IMAP_LOG_LEVEL: "debug",
			IMAP_LOG_CONTENT: String(content),
		});
		let mcp: Client;
		await withStderr(async () => {
			assert.equal(config.logger?.openFile(), null);
			mcp = await connectConfig(config);
			try {
				await fn(mcp, config);
			} finally {
				await mcp.close();
			}
		});
		return { lines: readLog(path), text: readFileSync(path, "utf8") };
	}
	const LOGIN = { user: "work@example.com", pass: 'pa"ss\\Word-1' };
	const loginEnv = (imap: number, smtp: number): Record<string, string> =>
		envFor(imap, { ...sendEnv({ port: smtp }), IMAP_USER: LOGIN.user, IMAP_PASSWORD: LOGIN.pass });
	const MAIL = { to: "a@example.com", subject: MARK, body: MARK };

	it("a refused IMAP login, an echoed password taken out, its causes too", async (t) => {
		const server = await startEchoImap(LOGIN, "AUTH=PLAIN");
		t.after(() => server.close());
		const { lines, text } = await logged(loginEnv(server.port, 1), (mcp) => call(mcp, "list_folders"), true);
		assertNoSecret(text, [LOGIN], "the file");
		const [refused] = eventsOf(lines, "login_refused") as [Fields];
		assert.deepEqual([refused.account, refused.protocol], ["default", "imap"]);
		assert.match(refused.reason as string, /^Login failed for account "default": you said \[password\] and/);
		const [call1] = eventsOf(lines, "tool_call") as [Fields];
		assert.deepEqual([call1.outcome, call1.error], ["error", "ImapError"]);
		assert.ok(lines.some((line) => line.startsWith("warn tool_call ")));
		assert.match(
			eventsOf(lines, "tool_result")[0]?.cause as string,
			/^ImapError: Login failed [^]*\nCaused by: Error: /,
		);
	});

	it("a connection error by its kind in the file, an echoed password taken out", async (t) => {
		const { connect } = ImapFlow.prototype;
		t.after(() => (ImapFlow.prototype.connect = connect));
		ImapFlow.prototype.connect = async function () {
			this.emit("error", Object.assign(new Error(`said ${LOGIN.pass}\r\nforged`), { code: "ECONNRESET" }));
			throw new Error("closed");
		};
		const { lines } = await logged(loginEnv(1, 1), (mcp) => call(mcp, "list_folders"));
		assert.deepEqual(
			lines.filter((line) => line.startsWith("error ")),
			[
				'error imap_connection_error account="default" error="Error" code="ECONNRESET" reason="said [password]\\r\\nforged"',
			],
		);
	});

	it("a refused SMTP login, a message refused, and one whose outcome is unknown", async (t) => {
		for (const [at, outcome, error] of [
			["AUTH", "failed", "Error"],
			["message", "failed", "Error"],
			["no code", "unknown", "Error"],
		] as const) {
			const server = await startEchoSmtp(LOGIN, "PLAIN", at);
			t.after(() => server.close());
			const { lines, text } = await logged(loginEnv(1, server.port), (mcp) => call(mcp, "send_email", MAIL));
			assertNoSecret(text, [LOGIN], "the file");
			assert.ok(!text.includes(MARK));
			const [send, ...more] = eventsOf(lines, "send") as [Fields, ...Fields[]];
			assert.deepEqual([send.outcome, send.error, more.length], [outcome, error, 0], at);
			assert.deepEqual(
				eventsOf(lines, "login_refused").map(({ protocol }) => protocol),
				at === "AUTH" ? ["smtp"] : [],
			);
		}
	});

	it("a refused argument is not quoted, and a call to no account names none", async () => {
		const { lines, text } = await logged(envFor(1), async (mcp) => {
			await call(mcp, "get_email", { uid: MARK });
			await call(mcp, "get_email", { uid: 1, account: MARK });
		});
		assert.ok(!text.includes(MARK), text);
		const calls = eventsOf(lines, "tool_call").map(({ ms: _ms, ...rest }) => rest);
		assert.deepEqual(calls, [
			{ tool: "get_email", account: "default", outcome: "error", error: "InputError" },
			{ tool: "get_email", outcome: "refused" },
		]);
	});

	it("an account that fails in a read of several, by name", async (t) => {
		const imap = await accountImap("gmail", ACCOUNTS[0].user, ACCOUNTS[0].pass);
		t.after(() => new Promise<void>((resolve) => imap.server.close(resolve)));
		const env = Object.fromEntries(
			ACCOUNTS.flatMap(({ name, user, pass }, i) =>
				Object.entries({ NAME: name, HOST: "127.0.0.1", PORT: String(i ? 1 : imap.port), USER: user, PASSWORD: pass })
					.concat([
						["TLS", "false"],
						["REQUIRE_TLS", "false"],
					])
					.map(([key, value]) => [`IMAP_${i + 1}_${key}`, value]),
			),
		);
		const { lines } = await logged(env, (mcp) => call(mcp, "list_folders", { account: "all" }));
		const [{ account, outcome, accounts_failed: failed }] = eventsOf(lines, "tool_call") as [Fields];
		assert.deepEqual([account, outcome, failed], ["work,home", "ok", "home"]);
	});

	it("a stderr the client has closed ends nothing: every send is reported as sent", async (t) => {
		const smtp = await startSmtp();
		t.after(() => new Promise<void>((resolve) => smtp.server.close(resolve)));
		const server = startServer({ ...envFor(1, sendEnv(smtp)), SMTP_SAVE_SENT: "false", IMAP_LOG_LEVEL: "debug" });
		const clientInfo = { name: "test", version: "1" };
		await server.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo });
		server.closeStderr();
		for (let i = 1; i <= 3; i++) {
			const { content } = await server.request("tools/call", { name: "send_email", arguments: MAIL });
			assert.deepEqual([JSON.parse(content[0].text).sent, smtp.received.length], [true, i]);
		}
		assert.equal((await server.end()).code, 0);
	});

	it("a log that fails changes no result: an accepted send is reported as sent", async (t) => {
		const smtp = await startSmtp();
		t.after(() => new Promise<void>((resolve) => smtp.server.close(resolve)));
		const path = join(newFolder(), "imap.log");
		const env = { ...envFor(1, sendEnv(smtp)), IMAP_LOG_FILE: path, SMTP_SAVE_SENT: "false" };
		const config = loadConfig(env) as AccountConfig;
		assert.equal(config.logger?.openFile(), null);
		rmSync(path);
		mkdirSync(path);
		const mcp = await connectConfig(config);
		let result!: Reply<"send_email">;
		const stderr = await withStderr(async () => {
			result = await call(mcp, "send_email", MAIL);
			await sendMessage(config, { from: "me@example.com", to: "a@example.com", text: "t" });
		});
		await mcp.close();
		assert.deepEqual([result.sent, result.accepted, smtp.received.length], [true, ["a@example.com"], 2]);
		assert.equal(stderr.length, 1, "said once");
	});
});
