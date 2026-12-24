// B60: the classes of the errors the server raises on purpose, what they keep of the error behind them, and that no
// password a server echoes reaches a result or stderr, with the causes printed.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/lib/config.ts";
import * as errors from "../src/lib/errors.ts";
import { withImap } from "../src/lib/imapClient.ts";
import { readSignature } from "../src/lib/signatureFile.ts";
import { sendMessage } from "../src/lib/smtpClient.ts";
import { assertNoSecret, type EchoLogin, startEchoImap, startEchoSmtp } from "./support/echo.ts";
import type { AccountConfig, ServerConfig } from "../src/types/index.ts";
import { type AcrossReply, call, connectMcp, INDEX_PATH, indexEnv, type Reply } from "./support/mcp.ts";

const { describeError, EmailMcpError, getErrorField, getErrorMessage, ImapError, redactSecret, SmtpError } = errors;

/** Two accounts' logins. The passwords have what LOGIN quotes, and one holds the other's in another letter case. */
const WORK = { user: "work@example.com", pass: 'pa"ss\\Word-1' };
const HOME = { user: "home@example.com", pass: 'x-PA"SS\\word-1-y' };
const LOGINS = [WORK, HOME];

/** An error of the server's, as the tests read it: the mail library's error it was made from is its cause. */
type Rejection = Error & {
	cause: Error & { code?: string; authenticationFailed?: boolean; responseText: string };
};

/** What `promise` rejects with. */
const rejection = (promise: Promise<unknown>): Promise<Rejection> =>
	promise.then(
		() => assert.fail("it didn't reject"),
		(err: Rejection) => err,
	);

/** `fn()` with console.error's lines collected: they are its result. */
async function withStderr(fn: () => Promise<unknown>): Promise<string> {
	const { error } = console;
	const lines: string[] = [];
	console.error = (...args) => lines.push(args.map(String).join(" "));
	try {
		await fn();
	} finally {
		console.error = error;
	}
	return lines.join("\n");
}

/** An account's ports. */
type Ports = { imap: number; smtp: number };

/** The settings of accounts "work" and "home", on their own IMAP and SMTP ports (two), able to send. */
const twoAccounts = (ports: Ports[]): Record<string, string> =>
	Object.fromEntries(
		["work", "home"].flatMap((name, i) =>
			Object.entries({
				NAME: name,
				HOST: "127.0.0.1",
				PORT: String((ports[i] as Ports).imap),
				TLS: "false",
				REQUIRE_TLS: "false",
				USER: (LOGINS[i] as EchoLogin).user,
				PASSWORD: (LOGINS[i] as EchoLogin).pass,
				SMTP_HOST: "127.0.0.1",
				SMTP_PORT: String((ports[i] as Ports).smtp),
				SMTP_SECURE: "false",
				SMTP_REQUIRE_TLS: "false",
				ALLOW_SEND: "true",
			}).map(([key, value]) => [`IMAP_${i + 1}_${key}`, value]),
		),
	);

const MAIL = { from: "me@example.com", to: "a@example.com", subject: "s", text: "t" };

describe("the error classes (B60)", () => {
	const KINDS = [
		"ConfigError",
		"InputError",
		"ImapError",
		"SmtpError",
		"SendOutcomeUnknownError",
		"FolderChanged",
		"EncodingMismatch",
	] as const;

	it("each is an EmailMcpError with its own name, its message and its cause", () => {
		for (const name of ["EmailMcpError", ...KINDS] as const) {
			const cause = new Error("behind it");
			const err = new errors[name]("what went wrong", { cause });
			assert.ok(err instanceof errors[name] && err instanceof EmailMcpError && err instanceof Error, name);
			assert.deepEqual(
				[err.name, err.message, err.cause, String(err)],
				[name, "what went wrong", cause, `${name}: what went wrong`],
			);
			for (const options of [undefined, {}, { cause: undefined }])
				assert.ok(!("cause" in new errors[name]("x", options)), `${name}: no cause unless one is given`);
			assert.equal(new errors[name]("x", { cause: null }).cause, null);
			for (const other of KINDS) assert.equal(err instanceof errors[other], other === name, `${name}, ${other}`);
		}
	});

	it("getErrorField and getErrorMessage take anything that can be thrown", () => {
		assert.equal(getErrorField(Object.assign(new Error("x"), { code: "EACCES" }), "code"), "EACCES");
		for (const thrown of [null, undefined, "text", 5, false]) {
			assert.equal(getErrorField(thrown, "message"), undefined);
			assert.equal(getErrorMessage(thrown), String(thrown));
		}
		assert.equal(getErrorMessage(new Error("x")), "x");
		assert.equal(getErrorMessage(new errors.InputError("")), "InputError");
		assert.equal(getErrorMessage({ message: 7 }), 7);
	});

	it("a file that can't be read keeps the system's error as the cause, and its path out of the message", () => {
		const dir = mkdtempSync(join(tmpdir(), "imap-mcp-b60-"));
		try {
			assert.throws(
				() => readSignature({ signatureFile: join(dir, "none.txt"), attachmentDir: null }),
				(err) =>
					err instanceof errors.ConfigError &&
					(err.cause as NodeJS.ErrnoException).code === "ENOENT" &&
					!err.message.includes(dir),
			);
		} finally {
			rmSync(dir, { recursive: true });
		}
	});

	it("no reply to the message is SendOutcomeUnknownError; a connection refused before it is not", async () => {
		const server = await startEchoSmtp(WORK, "PLAIN", "no code");
		const smtp = { host: "127.0.0.1", port: server.port, secure: false, requireTls: false, ...WORK };
		try {
			const unknown = await rejection(sendMessage({ smtp } as AccountConfig, MAIL));
			assert.ok(unknown instanceof errors.SendOutcomeUnknownError, unknown.name);
			assert.ok(!(unknown instanceof SmtpError), "an SmtpError says nothing was sent");
			assert.equal(unknown.cause.code, "EMESSAGE");
		} finally {
			await server.close();
		}
		const refused = await rejection(sendMessage({ smtp } as AccountConfig, MAIL));
		assert.ok(!(refused instanceof EmailMcpError), "nodemailer's own error");
	});
});

describe("describeError: an error and its causes, for stderr (B60)", () => {
	it("prints each error's name, message and frames, and what isn't an error as text", () => {
		const cause = Object.assign(new TypeError("two\nlines"), { cause: "a string" });
		const text = describeError(new ImapError("one", { cause }), []);
		assert.match(
			text,
			/^ImapError: one\n {4}at [^]+\nCaused by: TypeError: two\nlines\n {4}at [^]+\nCaused by: a string$/,
		);
		assert.equal(text.split("ImapError").length, 2, "the stack's own first line isn't repeated");
		const bare = Object.assign(new Error("no stack"), { stack: undefined, cause: null });
		assert.equal(describeError(bare, []), "Error: no stack\nCaused by: null");
		assert.equal(describeError(undefined, []), "undefined");
		assert.equal(
			describeError({ message: "no Error", cause: { code: 1 } }, []),
			"no Error\nCaused by: [object Object]",
		);
	});

	it("prints a message once, with a line like a stack frame in it or changed after the error was made", () => {
		const framed = describeError(new ImapError("one\n    at two\nthree"), []);
		assert.match(framed, /^ImapError: one\n {4}at two\nthree\n {4}at /);
		assert.equal(framed.split("three").length, 2);
		// The stack keeps the message it had when it was first read; the second new one is also in the first frame's path.
		for (const message of ["refused: 550 no", "errors.test.js", null]) {
			const changed = new Error("refused");
			const frames = (changed.stack as string).slice("Error: refused".length);
			// null on purpose: JavaScript lets a library set it.
			changed.message = message as string;
			assert.equal(describeError(changed, []), `Error: ${message}${frames}`);
		}
	});

	it("never throws, whatever was thrown", () => {
		const hostile = {
			get cause() {
				throw new Error("no");
			},
		};
		for (const thrown of [hostile, Object.create(null)])
			assert.equal(describeError(thrown, []), "an error that can't be read");
	});

	it("ends on a cause that points to itself or back, and after ten causes", () => {
		const lines = (err: unknown): string[] => describeError(err, []).split("\nCaused by: ");
		const self = new Error("self");
		self.cause = self;
		assert.deepEqual(lines(self).slice(1), ["an error printed above"]);
		const back = new Error("back", { cause: new Error("behind") });
		(back.cause as Error).cause = back;
		assert.deepEqual([lines(back).length, lines(back)[2]], [3, "an error printed above"]);
		const chain = (n: number): Error => (n ? new Error(`e${n}`, { cause: chain(n - 1) }) : new Error("last"));
		assert.match(lines(chain(10))[10] as string, /^Error: last/);
		assert.deepEqual([lines(chain(11)).length, lines(chain(11))[11]], [12, "more errors, not printed"]);
	});

	it("takes out every account's password, one that holds another's whole", () => {
		assert.equal(redactSecret(`a ${HOME.pass} b ${WORK.pass} c`, LOGINS), "a [password] b [password] c");
		assert.equal(redactSecret("p", [{ user: "u" }, {}]), "p", "a login with no password takes out nothing");
		// The one-line spelling of the longer one holds the shorter.
		assert.equal(redactSecret("a b c d", [{ pass: "b c" }, { pass: "a  b\tc d" }]), "[password]");
	});
});

describe("a server that echoes the password (B60)", () => {
	for (const auth of ["AUTH=PLAIN", "AUTH=LOGIN", ""] as const) {
		it(`IMAP, ${auth || "LOGIN"}: not in a result, on stderr, or in the error printed with its causes`, async () => {
			const servers = await Promise.all(LOGINS.map((login) => startEchoImap(login, auth)));
			const env = twoAccounts(servers.map(({ port }) => ({ imap: port, smtp: 1 })));
			const mcp = await connectMcp(env);
			try {
				let results!: [Reply<"list_folders">, AcrossReply<"list_emails">, Reply<"create_draft">];
				const stderr = await withStderr(async () => {
					results = [
						await call(mcp, "list_folders", { account: "work" }),
						await call(mcp, "list_emails", { account: "all" }),
						await call(mcp, "create_draft", { account: "home", to: "a@example.com", subject: "s", body: "b" }),
					];
				});
				assert.match(results[0].error, /^Error: Login failed for account "work": you said \[password\] and/);
				assert.deepEqual(results[1].accounts_failed, ["work", "home"]);
				assertNoSecret(
					results.map((r) => r.error ?? (r as AcrossReply<"list_emails">).accounts.map((a) => a.error).join()).join(),
					LOGINS,
					"results",
				);
				assertNoSecret(stderr, LOGINS, "stderr");
				for (const account of (loadConfig(env) as ServerConfig).accounts) {
					const err = await rejection(withImap(account, async () => {}));
					assert.ok(err instanceof ImapError && err.cause.authenticationFailed);
					assert.ok(err.cause.responseText.includes(account.imap.pass as string), "the cause has the echo");
					// imapflow keeps the reply beside its message: as the message, the chain would show it.
					err.cause.message = err.cause.responseText;
					const printed = describeError(err, LOGINS);
					assert.match(printed, /\nCaused by: Error: you said \[password\]/);
					assertNoSecret(printed, LOGINS, "the chain");
				}
				assert.deepEqual(
					servers.map(({ state }) => state.logins),
					[3, 3],
				);
			} finally {
				await mcp.close();
				await Promise.all(servers.map((server) => server.close()));
			}
		});
	}

	const AUTHS = ["PLAIN", "LOGIN"] as const;
	for (const auth of AUTHS) {
		it(`SMTP, AUTH ${auth}: a refused login is not in a result, on stderr, or in the error with its causes`, async () => {
			const servers = await Promise.all(LOGINS.map((login) => startEchoSmtp(login, auth, "AUTH")));
			const env = twoAccounts(servers.map(({ port }) => ({ imap: 1, smtp: port })));
			const mcp = await connectMcp(env);
			try {
				for (const [i, account] of (loadConfig(env) as ServerConfig).accounts.entries()) {
					let res!: Reply<"send_email">;
					const stderr = await withStderr(async () => {
						res = await call(mcp, "send_email", {
							account: account.name,
							to: "a@example.com",
							subject: "s",
							body: "b",
						});
					});
					assert.match(res.error, /^Error: Login failed for account "\w+" \(SMTP\): 550-you said \[password\] and/);
					assertNoSecret(res.error + stderr, LOGINS, `result and stderr, account ${i + 1}`);
					const err = await rejection(sendMessage(account, MAIL));
					assert.ok(err instanceof SmtpError && err.cause.code === "EAUTH");
					assert.ok(err.cause.message.includes(account.smtp.pass as string), "the cause has the echo");
					assertNoSecret(describeError(err, LOGINS), LOGINS, "the chain");
				}
			} finally {
				await mcp.close();
				await Promise.all(servers.map((server) => server.close()));
			}
		});
	}

	// What nodemailer put in the message was passed on: the server's whole reply, password and all.
	for (const at of ["greeting", "EHLO", "MAIL", "RCPT", "DATA", "message", "no code"] as const) {
		it(`SMTP, refusing at ${at}: not in a result, on stderr, or in the error with its causes`, async () => {
			const servers = await Promise.all(
				LOGINS.map((login, i) => startEchoSmtp(login, AUTHS[i] as "PLAIN" | "LOGIN", at)),
			);
			const env = twoAccounts(servers.map(({ port }) => ({ imap: 1, smtp: port })));
			const mcp = await connectMcp(env);
			try {
				for (const account of (loadConfig(env) as ServerConfig).accounts) {
					let res!: Reply<"send_email">;
					const stderr = await withStderr(async () => {
						res = await call(mcp, "send_email", {
							account: account.name,
							to: "a@example.com",
							subject: "s",
							body: "b",
						});
					});
					assert.match(res.error, /you said \[password\] and .* there/);
					assert.equal(/unknown whether it was sent/.test(res.error), at === "no code", res.error);
					assertNoSecret(res.error + stderr, LOGINS, "result and stderr");
					const err = await rejection(sendMessage(account, MAIL));
					assert.equal(err.name, at === "no code" ? "SendOutcomeUnknownError" : "SmtpError");
					assert.ok(err.cause.message.includes(account.smtp.pass as string), "the cause has the echo");
					assertNoSecret(describeError(err, LOGINS), LOGINS, "the chain");
				}
			} finally {
				await mcp.close();
				await Promise.all(servers.map((server) => server.close()));
			}
		});
	}

	it("SMTP, a STARTTLS reply cut off by the close: not in the error, nor in it with its causes", async () => {
		for (const login of LOGINS) {
			const server = await startEchoSmtp(login, "PLAIN", "STARTTLS");
			// The IMAP password is another one: the SMTP server is sent only its own.
			const smtp = { host: "127.0.0.1", port: server.port, secure: false, requireTls: true, ...login };
			try {
				const err = await rejection(
					sendMessage({ smtp, imap: { user: login.user, pass: "another" } } as AccountConfig, MAIL),
				);
				assert.match(
					err.message,
					/^STARTTLS with the SMTP server failed \(Connection closed unexpectedly: 454 you said \[password\] and .* there\), so neither the password nor the message was sent\. /,
				);
				assert.ok(err instanceof SmtpError && err.cause.message.includes(login.pass), "the cause has the echo");
				assertNoSecret(err.message, LOGINS, "the message");
				assertNoSecret(describeError(err, LOGINS), LOGINS, "the chain");
			} finally {
				await server.close();
			}
		}
	});

	it("only the server's reply is changed: nodemailer's own words are not, whatever the password", async () => {
		const login = { user: "u", pass: "command" };
		const server = await startEchoSmtp(login, "PLAIN", "MAIL");
		const smtp = { host: "127.0.0.1", port: server.port, secure: false, requireTls: false, ...login };
		try {
			const err = await rejection(sendMessage({ smtp } as AccountConfig, MAIL));
			assert.match(err.message, /^Mail command failed: 550-you said \[password\] and /);
		} finally {
			await server.close();
		}
		const closed = await rejection(sendMessage({ smtp: { ...smtp, pass: "p" } } as AccountConfig, MAIL));
		assert.doesNotMatch(closed.message, /\[password\]/);
	});

	it("a fatal error prints its causes with every account's password taken out, and exits 1", () => {
		const base64 = (s: string): string => Buffer.from(s).toString("base64");
		const echoes = LOGINS.flatMap(({ user, pass }) => [pass, base64(pass), base64(`\0${user}\0${pass}`)]);
		const ports = [
			{ imap: 1, smtp: 1 },
			{ imap: 1, smtp: 1 },
		];
		const { status, stdout, stderr } = spawnSync(
			process.execPath,
			["--import", new URL("./support/fatal.ts", import.meta.url).href, INDEX_PATH],
			{
				env: indexEnv({ ...twoAccounts(ports), FATAL_ECHO: JSON.stringify(echoes) }),
				encoding: "utf8",
				timeout: 60000,
			},
		);
		assert.deepEqual([status, stdout], [1, ""], stderr);
		assert.match(stderr, /^Error: can't start\n {4}at /m);
		assert.equal(stderr.split("Caused by: Error: the server said [password]\n").length, 7, stderr);
		assert.match(stderr, /\nCaused by: an error printed above\r?\n$/);
		assertNoSecret(stderr, LOGINS, "stderr");
	});
});

describe("the end of a server that runs (index.js)", () => {
	const LOGIN = { user: "a@example.com", pass: "geheim-7781" };

	/** index.js run with its input left open; `onStart` gets the process once the server runs. How it ended by itself. */
	async function run(
		more: Record<string, string>,
		nodeArgs: string[],
		onStart?: (child: ChildProcessWithoutNullStreams) => void,
	): Promise<{ status: number | null; stderr: string }> {
		const login = { IMAP_HOST: "127.0.0.1", IMAP_USER: LOGIN.user, IMAP_PASSWORD: LOGIN.pass };
		const child = spawn(process.execPath, [...nodeArgs, INDEX_PATH], { env: indexEnv({ ...login, ...more }) });
		const guard = setTimeout(() => child.kill(), 60000);
		let stderr = "";
		let isRunning = false;
		child.stdin.on("error", () => {});
		child.stderr.on("data", (data) => {
			stderr += data;
			if (isRunning || !/running on stdio/.test(stderr)) return;
			isRunning = true;
			onStart?.(child);
		});
		const status = await new Promise<number | null>((resolve) => child.on("close", resolve));
		clearTimeout(guard);
		assert.ok(isRunning, stderr);
		return { status, stderr };
	}

	it("an error nothing handles is printed without the password, is in the log file, and exits 1", async (t) => {
		const dir = mkdtempSync(join(tmpdir(), "imap-mcp-end-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const file = join(dir, "imap.log");
		const support = new URL("./support/uncaught.ts", import.meta.url).href;
		const { status, stderr } = await run({ FATAL_ECHO: LOGIN.pass, IMAP_LOG_FILE: file }, ["--import", support]);
		assert.equal(status, 1, stderr);
		assertNoSecret(stderr, [LOGIN], "stderr");
		assert.match(stderr, /^Error: the server said \[password\]\n {4}at /m);
		const log = readFileSync(file, "utf8");
		assertNoSecret(log, [LOGIN], "the log");
		assert.match(log, /^\S+ error fatal_error error="Error" message=<content: \d+ chars>$/m);
	});

	it("a client that closes the server's output ends it with 0, though its input is open", async () => {
		const { status, stderr } = await run({}, [], (child) => {
			child.stdout.destroy();
			const params = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } };
			child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params })}\n`);
		});
		assert.equal(status, 0, stderr);
		assert.doesNotMatch(stderr, /EPIPE|EOF|\n {4}at /);
	});
});
