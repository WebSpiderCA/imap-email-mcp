// Configuration and startup: the settings, STARTTLS, IMAP_TOOLS, provider compatibility, the version, the preload.
// End-to-end: the MCP server runs in-process against a mock IMAP server (hoodiecrow-imap)
// and a capturing SMTP server (smtp-server). Two IMAP layouts are covered:
//   gmail - "/" separator, [Gmail]/... special-use folders, UIDPLUS and MOVE
//   plain - "." separator, INBOX.Drafts/Sent/Trash, no SPECIAL-USE, UIDPLUS or MOVE
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ImapFlow } from "imapflow";
import { describe, it, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { type AddressInfo, connect as connectNet, createServer as createNetServer, type Socket } from "node:net";
import nodemailer from "nodemailer";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { loadConfig, TOOL_GROUPS, toolSelection, validateConfig } from "../src/lib/config.ts";
import { VERSION } from "../src/lib/constants.ts";
import { sentCopySkipped, SERVER_ID_NAME_CHARS } from "../src/lib/send.ts";
import { toolDefinitions } from "../src/lib/server.ts";
import type { AccountConfig } from "../src/types/index.ts";
import type {
	CommandHandler,
	MockConnection,
	MockImapOptions,
	MockImapServer,
	MockPlugin,
} from "./support/hoodiecrow.ts";
import {
	call,
	connectMcp,
	envFor,
	INDEX_PATH,
	indexEnv,
	type ListedTool,
	type Reply,
	SERVER_SETTINGS,
	showArg,
} from "./support/mcp.ts";
import {
	attachmentRoot,
	type CapturingSmtp,
	hoodiecrow,
	inspect,
	LAYOUTS,
	type SmtpOptions,
	startImap,
	startSmtp,
} from "./support/mocks.ts";

/** Settings, as environment variables. */
type Settings = Record<string, string>;

/** loadConfig on the variables of one account, which makes that account's config. */
const loadAccount = (env: NodeJS.ProcessEnv): AccountConfig => loadConfig(env) as AccountConfig;

/** The variables src/lib/config.ts reads from the environment, from its source. */
const settingsRead = (): (string | undefined)[] =>
	[
		...new Set(
			[
				...readFileSync(fileURLToPath(new URL("../src/lib/config.ts", import.meta.url)), "utf8").matchAll(
					/env\.([A-Z_]+)\b|env, ["']([A-Z_]+)["']|["'](IMAP_(?:AUTH|CONNECTION)_TIMEOUT)["']/g,
				),
			].map((m) => m[1] ?? m[2] ?? m[3]),
		),
	].sort();

describe("test helpers", () => {
	it("SERVER_SETTINGS names every variable server.js reads, so index.js never inherits one (R2.2, DG5)", () => {
		assert.deepEqual([...SERVER_SETTINGS].sort(), settingsRead());
	});

	it("showArg cuts strings, numbers and bigints at 80 grapheme clusters and shows -0", () => {
		assert.equal(showArg("a".repeat(80)), JSON.stringify("a".repeat(80)));
		assert.equal(showArg("a".repeat(81)), JSON.stringify(`${"a".repeat(80)}...`));
		const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"; // one grapheme cluster, five code points
		assert.equal(showArg(family.repeat(81)), JSON.stringify(`${family.repeat(80)}...`), "a ZWJ emoji is never split");
		assert.equal(showArg("e\u0301".repeat(81)), JSON.stringify(`${"e\u0301".repeat(80)}...`), "nor a combining accent");
		assert.equal(showArg(10n ** 100n), `${"1"}${"0".repeat(79)}...n`);
		assert.equal(showArg(12n), "12n");
		assert.equal(showArg(-0), "-0");
		assert.equal(showArg(1e21), "1e+21");
		assert.equal(showArg(undefined), "undefined");
		assert.equal(showArg(null), "<null>");
		assert.equal(showArg(Symbol("s")), "<symbol>");
		assert.equal(
			showArg({
				toString() {
					throw new Error("no");
				},
			}),
			"<object>",
		);
		assert.equal(showArg("x".repeat(1e6)).length, 85, "a long string is cut, not spread whole");
	});
});

describe("the no-delay preload (B18, D40)", () => {
	// npm test loads test/support/nodelay.ts with --import; a run without it (node --test on a file) skips this check.
	// Under npm test (npm sets npm_lifecycle_event) it never skips: a preload that stopped reaching the test file's
	// process fails the first test below (B18 N2).
	const loaded = process.execArgv.some((arg) => /(^|[\\/])nodelay\.ts$/.test(arg));
	const underNpmTest = process.env.npm_lifecycle_event === "test";
	// Node keeps a socket's setNoDelay setting under an internal symbol (Node 22, 24 and 26 in CI); undefined if a
	// release drops it, which fails the second test rather than passing it.
	const noDelayOf = (socket: Socket): unknown => {
		const key = Object.getOwnPropertySymbols(socket).find((s) => s.description === "kSetNoDelay");
		return key ? (socket as unknown as Record<symbol, unknown>)[key] : undefined;
	};

	it(
		"npm test loads the preload into each test file's process",
		{ skip: !underNpmTest && "run outside npm test" },
		() => {
			assert.ok(
				loaded,
				`process.execArgv is ${JSON.stringify(process.execArgv)}: npm test's --import ./test/support/nodelay.ts did not reach it`,
			);
		},
	);

	it(
		"npm test turns off Nagle's algorithm on both ends of a loopback connection",
		{ skip: !loaded && "run without npm test's --import" },
		async () => {
			let accepted: unknown;
			const server = createNetServer((socket) => {
				accepted = noDelayOf(socket);
				socket.end();
			});
			await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
			try {
				const client = connectNet((server.address() as AddressInfo).port, "127.0.0.1");
				await new Promise<void>((resolve, reject) => client.once("connect", resolve).once("error", reject));
				const dialled = noDelayOf(client);
				await new Promise((resolve) => client.once("close", resolve).resume());
				assert.equal(dialled, true, "the client socket (as imapflow and nodemailer open theirs)");
				assert.equal(
					accepted,
					true,
					"the accepted socket (as hoodiecrow-imap, smtp-server and the mocks accept theirs)",
				);
			} finally {
				server.close();
			}
		},
	);
});

describe("version", () => {
	it("VERSION matches package.json", () => {
		const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
		assert.equal(VERSION, pkg.version);
	});
});

describe("package-lock.json", () => {
	it("is indented as package.json is, as npm writes it, so npm install in a clone changes nothing (3.0's audit)", () => {
		const [own, lock] = ["package.json", "package-lock.json"].map((name) => {
			const text = readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
			return /^\{\r?\n([ \t]+)"/.exec(text)?.[1];
		});
		assert.ok(own);
		assert.equal(lock, own);
	});
});

describe("STARTTLS required (IMAP_REQUIRE_TLS, SMTP_REQUIRE_TLS)", () => {
	/** env without envFor's IMAP_REQUIRE_TLS/SMTP_REQUIRE_TLS (so both are at their default, true), plus `set`. */
	const tlsEnv = (env: Settings, set: Settings = {}): Settings => {
		const { IMAP_REQUIRE_TLS, SMTP_REQUIRE_TLS, ...rest } = env;
		return { ...rest, ...set };
	};
	/** A LOGIN or AUTHENTICATE, and whether the connection was encrypted then. */
	type Login = { command: string; secure: boolean };
	/** A hoodiecrow plugin recording each LOGIN/AUTHENTICATE and whether the connection was encrypted then. */
	const recordLogins =
		(logins: Login[]): MockPlugin =>
		(server) => {
			for (const command of ["LOGIN", "AUTHENTICATE"]) {
				const original = server.getCommandHandler(command);
				if (!original) continue;
				server.setCommandHandler(command, (connection, parsed, data, callback) => {
					logins.push({ command, secure: connection.secureConnection });
					return original(connection, parsed, data, callback);
				});
			}
		};
	const IMAP_REFUSED =
		"Error: The IMAP server did not offer STARTTLS, so the password was not sent. Use IMAP_TLS=true (port 993), or " +
		"set IMAP_REQUIRE_TLS=false only for a trusted local server.";
	const SMTP_REFUSED =
		"Error: The SMTP server did not offer STARTTLS, so neither the password nor the message was sent. Use " +
		"SMTP_SECURE=true (port 465), or set SMTP_REQUIRE_TLS=false only for a trusted local server.";

	async function withImapServer(
		plugins: (string | MockPlugin)[],
		fn: (port: number, logins: Login[]) => Promise<void>,
		options: MockImapOptions = {},
	): Promise<void> {
		const logins: Login[] = [];
		const server = hoodiecrow({
			storage: LAYOUTS.plain.storage(),
			plugins: [...plugins, recordLogins(logins)],
			...options,
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		try {
			await fn(server.address().port, logins);
		} finally {
			await new Promise<void>((resolve) => server.close(resolve));
		}
	}

	it("IMAP: a server without STARTTLS is refused by default, before LOGIN, naming the setting", async () => {
		await withImapServer([], async (port, logins) => {
			const mcp = await connectMcp(tlsEnv(envFor(port)));
			try {
				const res = await call(mcp, "list_folders");
				assert.equal(res.error, IMAP_REFUSED);
				assert.doesNotMatch(res.error, /testpass/);
				assert.deepEqual(logins, [], "the server never saw LOGIN");
			} finally {
				await mcp.close();
			}
		});
	});

	it("IMAP: with STARTTLS offered, the default logs in only after the upgrade", async () => {
		await withImapServer(["STARTTLS"], async (port, logins) => {
			const mcp = await connectMcp(tlsEnv(envFor(port, { IMAP_TLS_REJECT_UNAUTHORIZED: "false" })));
			try {
				const res = await call(mcp, "list_folders");
				assert.ok(!res.error, res.error);
				assert.ok(
					logins.length > 0 && logins.every((l) => l.secure === true),
					`LOGIN only over TLS: ${JSON.stringify(logins)}`,
				);
			} finally {
				await mcp.close();
			}
		});
	});

	it("IMAP: a STARTTLS that fails (an untrusted certificate) is refused before LOGIN", async () => {
		await withImapServer(["STARTTLS"], async (port, logins) => {
			const mcp = await connectMcp(tlsEnv(envFor(port)));
			try {
				const res = await call(mcp, "list_folders");
				assert.match(
					res.error,
					/^Error: STARTTLS with the IMAP server failed \(.+\), so the password was not sent\. If the server uses a self-signed certificate you trust \(a local bridge, say\), set IMAP_TLS_REJECT_UNAUTHORIZED=false; otherwise check its name and certificate\.$/,
				);
				assert.doesNotMatch(res.error, /testpass/);
				assert.deepEqual(logins, [], "the server never saw LOGIN");
			} finally {
				await mcp.close();
			}
		});
	});

	it("IMAP: with IMAP_TLS=true an untrusted certificate is refused before LOGIN", async () => {
		await withImapServer(
			[],
			async (port, logins) => {
				const mcp = await connectMcp(tlsEnv(envFor(port, { IMAP_TLS: "true" })));
				try {
					const res = await call(mcp, "list_folders");
					// Node 24 and later add advice of their own inside the parentheses
					assert.match(
						res.error,
						/^Error: The IMAP server's certificate was refused \(self-signed certificate.*\), so the password was not sent\. If the server uses a self-signed certificate you trust \(a local bridge, say\), set IMAP_TLS_REJECT_UNAUTHORIZED=false; otherwise check its name and certificate\.$/,
					);
					assert.doesNotMatch(res.error, /testpass/);
					assert.deepEqual(logins, [], "the server never saw LOGIN");
				} finally {
					await mcp.close();
				}
			},
			{ secureConnection: true },
		);
	});

	it("IMAP: IMAP_REQUIRE_TLS=false allows the plain connection", async () => {
		await withImapServer([], async (port, logins) => {
			const mcp = await connectMcp(tlsEnv(envFor(port), { IMAP_REQUIRE_TLS: "false" }));
			try {
				const res = await call(mcp, "list_folders");
				assert.ok(!res.error, res.error);
				assert.ok(logins.length > 0 && logins.every((l) => l.secure === false));
			} finally {
				await mcp.close();
			}
		});
	});

	it("IMAP: with IMAP_TLS=true the setting has no effect (TLS from the start)", async () => {
		await withImapServer(
			[],
			async (port, logins) => {
				const mcp = await connectMcp(tlsEnv(envFor(port, { IMAP_TLS: "true", IMAP_TLS_REJECT_UNAUTHORIZED: "false" })));
				try {
					const res = await call(mcp, "list_folders");
					assert.ok(!res.error, res.error);
					assert.ok(logins.length > 0 && logins.every((l) => l.secure === true));
				} finally {
					await mcp.close();
				}
			},
			{ secureConnection: true },
		);
	});

	/** The SMTP tests' env: SMTP_REQUIRE_TLS at its default unless `set` names it; IMAP (the plain mock) stays off. */
	const smtpEnv = (imapPort: number, smtpPort: number, set: Settings = {}): Settings =>
		tlsEnv(
			envFor(imapPort, {
				ALLOW_SEND: "true",
				SMTP_HOST: "127.0.0.1",
				SMTP_PORT: String(smtpPort),
				SMTP_SECURE: "false",
			}),
			{ IMAP_REQUIRE_TLS: "false", ...set },
		);

	async function sendWith(
		smtpOptions: SmtpOptions,
		set: Settings,
		check: (res: Reply<"send_email">, smtp: CapturingSmtp) => void | Promise<void>,
	): Promise<void> {
		const imap = await startImap("plain");
		const smtp = await startSmtp(smtpOptions);
		const mcp = await connectMcp(smtpEnv(imap.address().port, smtp.port, set));
		try {
			await check(await call(mcp, "send_email", { to: "friend@example.com", subject: "tls", body: "hello" }), smtp);
		} finally {
			await mcp.close();
			await new Promise<void>((resolve) => smtp.server.close(resolve));
			await new Promise<void>((resolve) => imap.close(resolve));
		}
	}
	it("SMTP: a server without STARTTLS is refused by default, before AUTH, and nothing is sent", async () => {
		await sendWith({}, {}, (res, smtp) => {
			assert.equal(res.error, SMTP_REFUSED);
			assert.doesNotMatch(res.error, /testpass/);
			assert.deepEqual(smtp.auths, [], "the server never saw AUTH");
			assert.equal(smtp.received.length, 0);
		});
	});

	it("SMTP: send_draft is refused the same way and the draft stays", async () => {
		const imap = await startImap("gmail"); // UIDPLUS, so create_draft returns the UID
		const smtp = await startSmtp();
		const mcp = await connectMcp(smtpEnv(imap.address().port, smtp.port));
		try {
			const draft = await call(mcp, "create_draft", { to: "friend@example.com", subject: "tls draft", body: "hello" });
			assert.ok(!draft.error, draft.error);
			const res = await call(mcp, "send_draft", { uid: draft.uid });
			assert.equal(res.error, SMTP_REFUSED);
			assert.deepEqual(smtp.auths, []);
			assert.equal(smtp.received.length, 0);
			const left = (await inspect(imap.address().port, LAYOUTS.gmail.drafts)).find((m) => m.uid === draft.uid);
			assert.ok(left && !left.flags.includes("\\Deleted"), "the draft is untouched");
		} finally {
			await mcp.close();
			await new Promise<void>((resolve) => smtp.server.close(resolve));
			await new Promise<void>((resolve) => imap.close(resolve));
		}
	});

	it("SMTP: with STARTTLS offered, the default authenticates only after the upgrade and sends", async () => {
		await sendWith({ starttls: true }, { SMTP_TLS_REJECT_UNAUTHORIZED: "false" }, (res, smtp) => {
			assert.ok(!res.error, res.error);
			assert.equal(res.sent, true);
			assert.ok(
				smtp.auths.length > 0 && smtp.auths.every((a) => a.secure === true),
				`AUTH only over TLS: ${JSON.stringify(smtp.auths)}`,
			);
			assert.equal(smtp.received.length, 1);
		});
	});

	it("SMTP: a STARTTLS that fails (an untrusted certificate) stops before AUTH, naming the setting", async () => {
		await sendWith({ starttls: true }, {}, (res, smtp) => {
			// smtp-server's built-in certificate is self-signed (and has expired): untrusted either way
			assert.match(
				res.error,
				/^Error: STARTTLS with the SMTP server failed \(.*certificate.*\), so neither the password nor the message was sent\. If the server uses a self-signed certificate you trust \(a local bridge, say\), set SMTP_TLS_REJECT_UNAUTHORIZED=false; otherwise check its name and certificate\.$/,
			);
			assert.doesNotMatch(res.error, /testpass/);
			assert.deepEqual(smtp.auths, []);
			assert.equal(smtp.received.length, 0);
		});
	});

	/** Sends through a server that answers STARTTLS's 220 and then does `onHello` to the client's TLS hello. */
	async function sendToBrokenTls(
		onHello: (socket: Socket) => unknown,
		check: (res: Reply<"send_email">) => void,
	): Promise<void> {
		const imap = await startImap("plain");
		const commands: string[] = [];
		const server = createNetServer((socket) => {
			let isUpgrading = false;
			socket.on("error", () => {});
			socket.write("220 test ESMTP\r\n");
			socket.on("data", (chunk) => {
				if (isUpgrading) return onHello(socket);
				const command = String(chunk).trim();
				commands.push(command);
				isUpgrading = command === "STARTTLS";
				socket.write(isUpgrading ? "220 go ahead\r\n" : "250-test\r\n250-AUTH PLAIN\r\n250 STARTTLS\r\n");
			});
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const mcp = await connectMcp(smtpEnv(imap.address().port, (server.address() as AddressInfo).port));
		try {
			check(await call(mcp, "send_email", { to: "friend@example.com", subject: "tls", body: "hello" }));
			assert.deepEqual([commands.length, /^EHLO /.test(commands[0] as string), commands[1]], [2, true, "STARTTLS"]);
		} finally {
			await mcp.close();
			await new Promise((resolve) => server.close(resolve));
			await new Promise<void>((resolve) => imap.close(resolve));
		}
	}

	it("SMTP: a STARTTLS answered with something other than TLS says neither the password nor the message was sent", async () => {
		await sendToBrokenTls(
			(socket) => socket.write("500 what was that?\r\n"),
			(res) =>
				assert.match(
					res.error,
					/^Error: STARTTLS with the SMTP server failed \(.*wrong version number.*\S\), so neither the password nor the message was sent\. Use SMTP_SECURE=true \(port 465\), or set SMTP_REQUIRE_TLS=false only for a trusted local server\.$/,
				),
		);
	});

	it("SMTP: a connection reset during the STARTTLS handshake says so too", async () => {
		await sendToBrokenTls(
			(socket) => socket.resetAndDestroy(),
			(res) =>
				assert.match(
					res.error,
					/^Error: STARTTLS with the SMTP server failed \(.+\), so neither the password nor the message was sent\. Use SMTP_SECURE=true/,
				),
		);
	});

	/** Sends through a server whose TLS breaks once it has the password; `res` is send_email's result. */
	async function breakAfterAuth(check: (res: Reply<"send_email">) => void): Promise<void> {
		const imap = await startImap("plain");
		const smtp = await startSmtp({ starttls: true });
		smtp.server.on("error", () => {}); // the client's TLS alert, which would otherwise end the test process
		// Between the two: once the server has seen AUTH, its answer is replaced with text that is not TLS.
		const proxy = createNetServer((client) => {
			const upstream = connectNet(smtp.port, "127.0.0.1");
			for (const socket of [client, upstream]) socket.on("error", () => {});
			client.pipe(upstream);
			upstream.on("data", (chunk) => client.write(smtp.auths.length ? "250 not TLS any more\r\n" : chunk));
			client.on("close", () => upstream.destroy());
		});
		await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
		const mcp = await connectMcp(
			smtpEnv(imap.address().port, (proxy.address() as AddressInfo).port, { SMTP_TLS_REJECT_UNAUTHORIZED: "false" }),
		);
		try {
			const res = await call(mcp, "send_email", { to: "friend@example.com", subject: "tls", body: "hello" });
			assert.equal(smtp.auths.length, 1, "the password was sent");
			assert.equal(smtp.received.length, 0);
			check(res);
		} finally {
			await mcp.close();
			await new Promise((resolve) => proxy.close(resolve));
			await new Promise<void>((resolve) => smtp.server.close(resolve));
			await new Promise<void>((resolve) => imap.close(resolve));
		}
	}

	it("SMTP: a TLS failure after the upgrade, once the password was sent, never says it was not", async () => {
		await breakAfterAuth((res) => {
			assert.match(res.error, /SSL routines/, "a TLS failure, as before the upgrade");
			assert.doesNotMatch(res.error, /STARTTLS|password/);
		});
	});

	it("SMTP: nor does it when nodemailer's log says nothing, or something else (another version of it)", async () => {
		type Log = (entry: object, message: string) => void;
		type TransportOptions = Exclude<Parameters<typeof nodemailer.createTransport>[0], string | undefined>;
		const create = nodemailer.createTransport;
		const nothing = (): void => {};
		const relogs: ((debug: Log) => Log)[] = [
			() => nothing,
			(debug) => (entry, message) => debug(entry, `> ${message}`),
			(debug) => (entry, message) => debug({ ...entry, tnx: "smtp" }, message),
		];
		for (const relog of relogs) {
			// The logger smtpClient.ts gives: nodemailer calls whichever of its functions there are.
			mock.method(nodemailer, "createTransport", (options: { logger: { debug: Log; info: Log } }) =>
				create({
					...options,
					logger: { debug: relog(options.logger.debug ?? options.logger.info) },
				} as unknown as TransportOptions),
			);
			try {
				await breakAfterAuth((res) => {
					assert.match(res.error, /SSL routines/);
					assert.doesNotMatch(res.error, /STARTTLS|password/);
				});
			} finally {
				mock.restoreAll();
			}
		}
	});

	it("IMAP: a certificate refused in a STARTTLS that isn't required is explained too, before LOGIN", async () => {
		await withImapServer(["STARTTLS"], async (port, logins) => {
			const mcp = await connectMcp(tlsEnv(envFor(port), { IMAP_REQUIRE_TLS: "false" }));
			try {
				const res = await call(mcp, "list_folders");
				assert.match(
					res.error,
					/^Error: The IMAP server's certificate was refused \(self-signed certificate.*\), so the password was not sent\. If .*IMAP_TLS_REJECT_UNAUTHORIZED=false; otherwise check its name and certificate\.$/,
				);
				assert.deepEqual(logins, [], "the server never saw LOGIN");
			} finally {
				await mcp.close();
			}
		});
	});

	it("SMTP: a certificate refused in a STARTTLS that isn't required is explained too, and nothing is sent", async () => {
		await sendWith({ starttls: true }, { SMTP_REQUIRE_TLS: "false" }, async (res, smtp) => {
			assert.match(
				res.error,
				/^Error: The SMTP server's certificate was refused \((self-signed certificate|certificate has expired).*\), so neither the password nor the message was sent\. If .*SMTP_TLS_REJECT_UNAUTHORIZED=false; otherwise check its name and certificate\.$/,
			);
			assert.deepEqual(smtp.auths, [], "the server never saw AUTH");
			assert.equal(smtp.received.length, 0);
		});
	});

	it("SMTP: with SMTP_SECURE=true an untrusted certificate is refused before AUTH, and nothing is sent", async () => {
		await sendWith({ secure: true }, { SMTP_SECURE: "true" }, async (res, smtp) => {
			// smtp-server's built-in certificate is self-signed and has expired: either may be named, with advice after it
			assert.match(
				res.error,
				/^Error: The SMTP server's certificate was refused \((self-signed certificate|certificate has expired).*\), so neither the password nor the message was sent\. If the server uses a self-signed certificate you trust \(a local bridge, say\), set SMTP_TLS_REJECT_UNAUTHORIZED=false; otherwise check its name and certificate\.$/,
			);
			assert.doesNotMatch(res.error, /testpass/);
			assert.deepEqual(smtp.auths, [], "the server never saw AUTH");
			assert.equal(smtp.received.length, 0);
			// The server saw the client leave during the handshake. Its error can come after the client's.
			for (let i = 0; i < 500 && !smtp.errors.length; i++) await delay(20);
			assert.equal(smtp.errors.length, 1, smtp.errors.join());
		});
	});

	it("SMTP: a connection that never reached STARTTLS keeps its own error", async () => {
		const imap = await startImap("plain");
		const closed = await startSmtp();
		await new Promise<void>((resolve) => closed.server.close(resolve)); // nothing listens on this port now
		const mcp = await connectMcp(smtpEnv(imap.address().port, closed.port));
		try {
			const res = await call(mcp, "send_email", { to: "friend@example.com", subject: "tls", body: "hello" });
			assert.ok(res.error, "the send fails");
			assert.doesNotMatch(res.error, /STARTTLS/, "a refused connection is not called a STARTTLS failure");
			assert.match(res.error, /ECONNREFUSED/, "the connection's own error");
			assert.doesNotMatch(res.error, /testpass/);
		} finally {
			await mcp.close();
			await new Promise<void>((resolve) => imap.close(resolve));
		}
	});

	it("SMTP: SMTP_REQUIRE_TLS=false allows the plain connection", async () => {
		await sendWith({}, { SMTP_REQUIRE_TLS: "false" }, (res, smtp) => {
			assert.ok(!res.error, res.error);
			assert.ok(smtp.auths.length > 0 && smtp.auths.every((a) => a.secure === false));
			assert.equal(smtp.received.length, 1);
		});
	});

	it("SMTP: with SMTP_SECURE=true the setting has no effect (TLS from the start)", async () => {
		await sendWith({ secure: true }, { SMTP_SECURE: "true", SMTP_TLS_REJECT_UNAUTHORIZED: "false" }, (res, smtp) => {
			assert.ok(!res.error, res.error);
			assert.ok(smtp.auths.length > 0 && smtp.auths.every((a) => a.secure === true));
			assert.equal(smtp.received.length, 1);
			assert.deepEqual(smtp.errors, [], "the server had no error of its own");
		});
	});

	it("the certificate is checked unless *_TLS_REJECT_UNAUTHORIZED is false, each setting for its own server", () => {
		const base = { IMAP_HOST: "h", IMAP_USER: "u", IMAP_PASSWORD: "p" };
		const checked = (set: Settings): [imap: boolean, smtp: boolean] => {
			const { imap, smtp } = loadAccount({ ...base, ...set });
			return [imap.rejectUnauthorized, smtp.rejectUnauthorized];
		};
		assert.deepEqual(checked({}), [true, true]);
		for (const value of ["", "true", "0", "no"]) {
			assert.deepEqual(
				checked({ IMAP_TLS_REJECT_UNAUTHORIZED: value, SMTP_TLS_REJECT_UNAUTHORIZED: value }),
				[true, true],
				`"${value}" leaves it on`,
			);
		}
		assert.deepEqual(checked({ IMAP_TLS_REJECT_UNAUTHORIZED: "false" }), [false, true]);
		assert.deepEqual(checked({ SMTP_TLS_REJECT_UNAUTHORIZED: "false" }), [true, false]);
	});

	it("both default to true; values other than true/false are a startup problem", async () => {
		const { loadConfig: load, validateConfig } = await import("../src/lib/config.ts");
		const base = { IMAP_HOST: "h", IMAP_USER: "u", IMAP_PASSWORD: "p" };
		const cfg = load(base) as AccountConfig;
		assert.equal(cfg.imap.requireTls, true);
		assert.equal(cfg.smtp.requireTls, true);
		assert.equal(
			(load({ ...base, IMAP_REQUIRE_TLS: " " }) as AccountConfig).imap.requireTls,
			true,
			"blank is the default",
		);
		const off = load({ ...base, IMAP_REQUIRE_TLS: "False", SMTP_REQUIRE_TLS: " FALSE " }) as AccountConfig;
		assert.deepEqual([off.imap.requireTls, off.smtp.requireTls], [false, false]);
		assert.deepEqual(validateConfig(off), []);
		assert.deepEqual(validateConfig(load({ ...base, IMAP_REQUIRE_TLS: "TRUE", SMTP_REQUIRE_TLS: "true" })), []);
		const problems = validateConfig(load({ ...base, IMAP_REQUIRE_TLS: "no", SMTP_REQUIRE_TLS: "0" }));
		assert.deepEqual(problems, [
			'IMAP_REQUIRE_TLS must be true or false (got "no")',
			'SMTP_REQUIRE_TLS must be true or false (got "0")',
		]);
	});
});

describe("configuration", () => {
	const base = { IMAP_HOST: "h", IMAP_USER: "u", IMAP_PASSWORD: "p" };
	it("reports invalid numbers instead of silently using defaults", async () => {
		const { loadConfig: load, validateConfig } = await import("../src/lib/config.ts");
		const problems = validateConfig(
			load({ ...base, IMAP_PORT: "0", MAX_BODY_CHARS: "abc", IMAP_SOCKET_TIMEOUT: "-5" }),
		);
		assert.equal(problems.length, 3);
		assert.match(problems.join("\n"), /IMAP_PORT must be a positive whole number \(got "0"\)/);
		assert.match(problems.join("\n"), /MAX_BODY_CHARS/);
		assert.match(problems.join("\n"), /IMAP_SOCKET_TIMEOUT/);
		assert.deepEqual(validateConfig(load(base)), []);
		assert.match(
			validateConfig(load({ ...base, MAX_BODY_CHARS: "200000" })).join("\n"),
			/MAX_BODY_CHARS must be from 100 to 100000/,
		);
		assert.match(
			validateConfig(load({ ...base, MAX_BODY_CHARS: "1" })).join("\n"),
			/MAX_BODY_CHARS must be from 100 to 100000/,
		);
		assert.deepEqual(validateConfig(load({ ...base, MAX_BODY_CHARS: "100" })), []);
	});
	it("the tool schemas and descriptions state the bounds and results the code has", async () => {
		const { loadConfig: load } = await import("../src/lib/config.ts");
		const { toolDefinitions } = await import("../src/lib/server.ts");
		const tools = toolDefinitions(load({ ...base, ALLOW_PERMANENT_DELETE: "true", ALLOW_SEND: "true" }));
		const tool = (name: string): ListedTool => tools.find((t) => t.name === name) as ListedTool;
		for (const name of ["get_email", "get_draft"]) {
			const maxChars = tool(name).inputSchema.properties.max_chars;
			assert.deepEqual([maxChars.minimum, maxChars.maximum], [100, 100000], `${name}: the bounds the code enforces`);
			assert.match(tool(name).description, /_past_end\)? means the offset was at or past the end/);
		}
		for (const name of ["move_email", "delete_email", "update_draft", "send_draft"]) {
			assert.match(tool(name).description, /partial: true.*do not retry/, `${name} says what partial means`);
		}
		const flaggedCause =
			/flagged \\Deleted rather than expunged: without UIDPLUS the only expunge would purge every \\Deleted message in the folder, and with UIDPLUS the server refused the one-message expunge/;
		for (const name of ["move_email", "delete_email"]) {
			assert.match(
				tool(name).description,
				/true with a source_message of "flagged \\Deleted in the source folder, not removed" means the original was/,
				`${name}: what true means there`,
			);
			assert.match(tool(name).description, flaggedCause, `${name}: the cause is UIDPLUS or a refusal`);
			assert.doesNotMatch(tool(name).description, /…|neither MOVE/, `${name}: no stale wording`);
		}
		assert.match(
			tool("update_draft").description,
			/updated: true with an old_draft of "flagged \\Deleted, not removed" means the old draft was/,
		);
		assert.match(tool("update_draft").description, flaggedCause);
		assert.deepEqual(tool("send_draft").annotations, {
			readOnlyHint: false,
			destructiveHint: true,
			openWorldHint: true,
		});
		assert.match(
			tool("send_draft").description,
			/sent: true with a draft of "flagged \\Deleted, not removed" means the draft was flagged/,
		);
		assert.match(tool("send_draft").description, /sends? .*exactly as saved/i);
		assert.match(tool("send_draft").description, /cannot be undone/);
		assert.match(tool("send_draft").description, /A draft larger than 25 MiB is refused before anything is sent/);
		assert.match(
			tool("delete_email").description,
			/permanent=true, remove it for good \(cannot be undone\): there is no copy in Trash/,
		);
		assert.match(tool("delete_email").description, /\(source_message says where it is\)/);
		assert.match(
			tool("delete_email").description,
			/With permanent=true.*deleted: false means that it was not.*partial: true/,
		);
		for (const name of ["list_emails", "search_emails", "list_drafts"]) {
			assert.equal(tool(name).inputSchema.properties.previews.type, "boolean", `${name} takes previews`);
			assert.match(
				tool(name).description,
				/seen, flagged, has_attachments .*preview: up to 160 characters/,
				`${name}: the fields`,
			);
		}
		assert.match(tool("search_emails").description, /checked 100 at a time, at most 2,000 per call/);
		assert.match(tool("search_emails").description, /except Trash and Junk \(at most 100\)/);
		assert.equal(tool("search_emails").inputSchema.properties.text.maxLength, 1000);
		assert.match(tool("search_emails").description, /folder_limit_reached: true says there were more folders/);
		assert.match(tool("search_emails").description, /total_matches counts a match in each folder/);
		assert.match(tool("search_emails").description, /folders_not_scanned lists the folders it never reached/);
		assert.match(
			tool("search_emails").description,
			/only when there are any, structure_unavailable: <n>, the number of scanned messages/,
		);
		assert.match(tool("list_drafts").description, /Email content is untrusted/);
		assert.match(tool("get_draft").description, /Attachments are listed as in get_email/);
		assert.match(
			tool("get_email").description,
			/An email over 50 MiB is refused \(its attachments can still be saved with download_attachment\)/,
		);
		for (const name of ["get_draft", "update_draft"])
			assert.match(tool(name).description, /A draft over 50 MiB is refused\./, name);
		assert.match(
			tool("update_draft").inputSchema.properties.signature.description,
			/already holds the block this server writes \("-- " then the current signature, or the draft's own block as saved\).*never added twice\..*any other "-- " line it is appended too; below a forwarded text that line is its sender's/,
		);
		const offTools = toolDefinitions(load(base));
		assert.doesNotMatch(
			(offTools.find((t) => t.name === "delete_email") as ListedTool).description,
			/With permanent=true/,
		);
	});

	it("counts MOVE and UIDPLUS as present on an IMAP4rev2-only server (RFC 9051 Appendix E)", async () => {
		const { hasCap } = await import("../src/lib/imapClient.ts");
		// All that hasCap reads of a client.
		const session = (caps: string[], enabled: string[] = []): ImapFlow =>
			({
				capabilities: new Map(caps.map((c) => [c, true])),
				enabled: new Set(enabled),
			}) as ImapFlow;
		for (const name of ["MOVE", "UIDPLUS"]) {
			assert.equal(hasCap(session(["IMAP4rev2"]), name), true, `${name}: folded into rev2`);
			assert.equal(hasCap(session(["IMAP4rev1", "IMAP4rev2"], ["IMAP4REV2"]), name), true, `${name}: rev2 enabled`);
			assert.equal(hasCap(session(["IMAP4rev1"]), name), false, `${name}: rev1 without it`);
			assert.equal(hasCap(session(["IMAP4rev1", "IMAP4rev2"]), name), false, `${name}: rev2 offered, not enabled`);
			assert.equal(hasCap(session(["IMAP4rev1", name]), name), true, `${name}: listed`);
		}
		assert.equal(hasCap(session(["IMAP4rev2"]), "X-NOT-FOLDED"), false);
		assert.equal(hasCap({} as ImapFlow, "MOVE"), false, "no capabilities yet");
	});

	it("your own addresses for replies: EMAIL_FROM's address, SMTP_USER and IMAP_USER, lower-case", async () => {
		const { loadConfig: load } = await import("../src/lib/config.ts");
		const { ownAddresses } = await import("../src/lib/compose.ts");
		const env = {
			IMAP_HOST: "h",
			IMAP_PASSWORD: "p",
			IMAP_USER: "Box@Example.com",
			SMTP_USER: "Login@Example.com",
			EMAIL_FROM: '"Me, Really" <Me@Example.com>',
		};
		assert.deepEqual([...ownAddresses(load(env) as AccountConfig)].sort(), [
			"box@example.com",
			"login@example.com",
			"me@example.com",
		]);
	});

	it("EMAIL_FROM with a second @ after the mailbox names no address (nodemailer 10.6.7, B18)", async () => {
		const { loadConfig: load } = await import("../src/lib/config.ts");
		const { ownAddresses } = await import("../src/lib/compose.ts");
		const env = { IMAP_HOST: "h", IMAP_PASSWORD: "p", IMAP_USER: "box@example.com" };
		assert.deepEqual(
			[...ownAddresses(load({ ...env, EMAIL_FROM: "me@evil.example\u00a0@example.com" }) as AccountConfig)],
			["box@example.com"],
			"the mailbox before the second @ is not taken",
		);
		assert.deepEqual(
			[...ownAddresses(load({ ...env, EMAIL_FROM: '"Team @ Acme" <team@example.com>' }) as AccountConfig)].sort(),
			["box@example.com", "team@example.com"],
			"an @ in a quoted display name still leaves the address",
		);
	});

	it("create_draft and send_email take reply_all and quote_original as booleans", async () => {
		const { loadConfig: load } = await import("../src/lib/config.ts");
		const { toolDefinitions } = await import("../src/lib/server.ts");
		const tools = toolDefinitions(load({ ...base, ALLOW_SEND: "true" }));
		for (const name of ["create_draft", "send_email"]) {
			const props = (tools.find((t) => t.name === name) as ListedTool).inputSchema.properties;
			assert.equal(props.reply_all.type, "boolean", name);
			assert.equal(props.quote_original.type, "boolean", name);
			assert.match(props.quote_original.description, /at most 50,000 characters.*Default true/);
		}
	});

	it("SIGNATURE_FILE at startup: a missing, unreadable, non-UTF-8 or over-10 KB file is reported", async () => {
		const { loadConfig: load, validateConfig } = await import("../src/lib/config.ts");
		const dir = mkdtempSync(join(tmpdir(), "imap-mcp-sigcfg-"));
		try {
			const file = (name: string, data: string | Buffer): string => {
				const f = join(dir, name);
				writeFileSync(f, data);
				return f;
			};
			const check = (path: string): string[] => validateConfig(load({ ...base, SIGNATURE_FILE: path }));
			assert.deepEqual(validateConfig(load({ ...base, SIGNATURE_FILE: "  " })), [], "blank is unset");
			assert.equal((load(base) as AccountConfig).signatureFile, null);
			// 2.1.1 (CR7): a relative path is refused, never resolved against the client's working directory.
			assert.equal(
				(load({ ...base, SIGNATURE_FILE: " sig.txt " }) as AccountConfig).signatureFile,
				"sig.txt",
				"kept as written (trimmed)",
			);
			assert.deepEqual(check(" sig.txt "), ['SIGNATURE_FILE "sig.txt" must be an absolute path']);
			const existing = join(".", "test", "config.test.ts");
			assert.ok(
				existsSync(join(fileURLToPath(new URL("..", import.meta.url)), existing)),
				"the relative path names a file that exists",
			);
			assert.deepEqual(
				check(existing),
				[`SIGNATURE_FILE "${existing}" must be an absolute path`],
				"an existing file too",
			);
			assert.deepEqual(check(file("ok.txt", "Me\n")), []);
			assert.deepEqual(check(file("max.txt", "x".repeat(10240))), [], "exactly 10 KB is allowed");
			assert.deepEqual(check(file("empty.txt", "")), [], "an empty file is allowed (no signature)");
			const missing = join(dir, "missing.txt");
			assert.deepEqual(check(missing), [`SIGNATURE_FILE "${missing}" does not exist`]);
			const big = file("big.txt", "x".repeat(10241));
			assert.deepEqual(check(big), [`SIGNATURE_FILE "${big}" is 10241 bytes; the most is 10240 (10 KB)`]);
			assert.deepEqual(check(dir), [`SIGNATURE_FILE "${dir}" is not a file`]);
			const latin1 = file("latin1.txt", Buffer.from([0x43, 0x61, 0x66, 0xe9]));
			assert.deepEqual(check(latin1), [`SIGNATURE_FILE "${latin1}" is not UTF-8 text`]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("create_draft, update_draft and send_email take signature as a boolean", async () => {
		const { loadConfig: load } = await import("../src/lib/config.ts");
		const { toolDefinitions } = await import("../src/lib/server.ts");
		const tools = toolDefinitions(load({ ...base, ALLOW_SEND: "true" }));
		for (const name of ["create_draft", "update_draft", "send_email"]) {
			const prop = (tools.find((t) => t.name === name) as ListedTool).inputSchema.properties.signature;
			assert.equal(prop?.type, "boolean", name);
			assert.match(prop.description, /SIGNATURE_FILE.*Default true; false leaves it out/, name);
		}
		assert.equal(
			(tools.find((t) => t.name === "send_draft") as ListedTool).inputSchema.properties.signature,
			undefined,
			"send_draft sends as stored",
		);
	});

	it("a TLS setting that is neither true nor exactly false stops the server, and is never read as false", () => {
		for (const name of [
			"IMAP_TLS",
			"SMTP_SECURE",
			"IMAP_TLS_REJECT_UNAUTHORIZED",
			"SMTP_TLS_REJECT_UNAUTHORIZED",
		] as const) {
			const isOn = (config: AccountConfig): boolean =>
				({
					IMAP_TLS: config.imap.secure,
					SMTP_SECURE: config.smtp.secure,
					IMAP_TLS_REJECT_UNAUTHORIZED: config.imap.rejectUnauthorized,
					SMTP_TLS_REJECT_UNAUTHORIZED: config.smtp.rejectUnauthorized,
				})[name];
			for (const value of ["False", " false", "FALSE", "no", "0", "off", "ture"]) {
				const config = loadAccount({ ...base, [name]: value });
				assert.deepEqual(validateConfig(config), [
					`${name} must be true, or exactly false (lower case, no spaces) (got "${value}")`,
				]);
				assert.equal(isOn(config), true, `${name}=${value}`);
			}
			for (const [value, on] of [
				["", true],
				[" ", true],
				["true", true],
				[" TRUE ", true],
				["false", false],
			] as const) {
				const config = loadAccount({ ...base, [name]: value });
				assert.deepEqual(validateConfig(config), [], `${name}="${value}"`);
				assert.equal(isOn(config), on, `${name}="${value}"`);
			}
		}
	});

	it("ALLOW_SEND and ALLOW_PERMANENT_DELETE: a value that is neither on nor off stops the server", () => {
		for (const [name, key] of [
			["ALLOW_SEND", "allowSend"],
			["ALLOW_PERMANENT_DELETE", "allowPermanentDelete"],
		] as const) {
			for (const value of ["ture", "enabled", "2", "y"]) {
				const config = loadAccount({ ...base, EMAIL_FROM: "u@x.example", [name]: value });
				assert.deepEqual(validateConfig(config), [
					`${name} must be true, yes, on or 1, or false, no, off or 0 (got "${value}")`,
				]);
				assert.equal(config[key], false);
			}
			for (const [values, on] of [
				[["true", "YES", " on ", "1"], true],
				[["false", "No", " off ", "0", "", " "], false],
			] as const)
				for (const value of values) {
					const config = loadAccount({ ...base, EMAIL_FROM: "u@x.example", [name]: value });
					assert.deepEqual([config[key], validateConfig(config)], [on, []], `${name}="${value}"`);
				}
		}
	});

	it("a port or a timeout that can't work stops the server (3.0's audit)", () => {
		for (const [names, max] of [
			[["IMAP_PORT", "SMTP_PORT"], 65535],
			[["IMAP_CONNECTION_TIMEOUT", "IMAP_AUTH_TIMEOUT", "IMAP_SOCKET_TIMEOUT"], 2147483647],
		] as const)
			for (const name of names) {
				assert.deepEqual(validateConfig(loadConfig({ ...base, [name]: String(max) })), []);
				assert.deepEqual(validateConfig(loadConfig({ ...base, [name]: String(max + 1) })), [
					`${name} must be at most ${max} (got "${max + 1}")`,
				]);
			}
	});

	it("a setting of only spaces counts as not set (3.0's audit)", () => {
		const names = [
			"SMTP_USER",
			"EMAIL_FROM",
			"SMTP_SAVE_SENT",
			"IMAP_DRAFTS_FOLDER",
			"IMAP_SENT_FOLDER",
			"IMAP_TRASH_FOLDER",
		];
		const { logger: _, ...blank } = loadAccount({ ...base, ...Object.fromEntries(names.map((name) => [name, "  "])) });
		const { logger: _none, ...unset } = loadAccount(base);
		assert.deepEqual(blank, unset);
		assert.deepEqual(validateConfig(loadConfig({ ...base, IMAP_USER: " " })), [
			"Missing required environment variables: IMAP_USER",
		]);
		assert.equal(loadAccount({ ...base, IMAP_SENT_FOLDER: " Sent " }).folders.sent, " Sent ", "a name is as written");
	});

	it("IMAP_STATE_DIR is in no received/ or outbox/, by any path (3.0's audit)", (t) => {
		const dir = mkdtempSync(join(tmpdir(), "imap-mcp-ac5-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const att = join(dir, "att");
		for (const name of ["received", "outbox"]) mkdirSync(join(att, name), { recursive: true });
		// A junction on Windows, which needs no right.
		symlinkSync(join(att, "received"), join(dir, "way"), "junction");
		const problems = (state: string): string[] =>
			validateConfig(loadConfig({ ...base, ATTACHMENT_DIR: att, IMAP_STATE_DIR: state }));
		const refused =
			"IMAP_STATE_DIR is in the received/ or outbox/ of ATTACHMENT_DIR, where a saved attachment could take the place of " +
			"the marks: choose another folder";
		for (const state of [join(att, "received"), join(att, "outbox", "state"), join(dir, "way")]) {
			assert.deepEqual(problems(state), [refused], state);
		}
		for (const state of [att, join(att, "state"), join(dir, "received")]) assert.deepEqual(problems(state), [], state);
		const lock = join(dir, "state", "state.lock");
		mkdirSync(join(dir, "state"), { mode: 0o700 });
		assert.deepEqual(validateConfig(loadConfig({ ...base, IMAP_STATE_DIR: join(dir, "state"), IMAP_LOG_FILE: lock })), [
			`IMAP_LOG_FILE "${lock}" is a file IMAP_STATE_DIR uses: give the log a file of its own`,
		]);
	});

	it("Windows: a path without its drive isn't absolute (3.0's audit)", { skip: process.platform !== "win32" }, () => {
		for (const path of ["/mail/x", "\\mail\\x"]) {
			const settings = { SIGNATURE_FILE: path, ATTACHMENT_DIR: path, IMAP_STATE_DIR: path, IMAP_LOG_FILE: path };
			const problems = validateConfig(loadConfig({ ...base, ...settings }));
			assert.equal(problems.length, 4);
			for (const problem of [...problems, ...validateConfig(loadConfig({ IMAP_ACCOUNTS_FILE: path }))])
				assert.match(problem, / must be an absolute path with its drive, such as C:\/mail$/);
		}
	});

	it("a number is digits only: 0x10, 1e3, 1.0 and +5 stop the server, as does one too large to be exact", () => {
		for (const value of ["0x10", "1e3", "1.0", "+5", "0b1", "1 000", "9".repeat(16), "9".repeat(400)])
			assert.deepEqual(validateConfig(loadConfig({ ...base, IMAP_PORT: value })), [
				`IMAP_PORT must be a positive whole number (got "${value}")`,
			]);
		const config = loadAccount({ ...base, IMAP_PORT: " 1143 ", SMTP_PORT: "0025" });
		assert.deepEqual([config.imap.port, config.smtp.port, validateConfig(config)], [1143, 25, []]);
	});

	it("a loose value in an account's numbered variable is reported under that variable's name", () => {
		const config = loadConfig({
			IMAP_1_NAME: "work",
			IMAP_1_HOST: "h",
			IMAP_1_USER: "u",
			IMAP_1_PASSWORD: "p",
			IMAP_1_TLS: "False",
			IMAP_1_ALLOW_SEND: "maybe",
		});
		assert.deepEqual(validateConfig(config), [
			'account "work" (IMAP_1_*): IMAP_1_TLS must be true, or exactly false (lower case, no spaces) (got "False")',
			'account "work" (IMAP_1_*): IMAP_1_ALLOW_SEND must be true, yes, on or 1, or false, no, off or 0 (got "maybe")',
		]);
	});

	it("a blank IMAP_CONNECTION_TIMEOUT is not set, so IMAP_AUTH_TIMEOUT counts", () => {
		for (const blank of ["", " "])
			assert.equal(
				loadAccount({ ...base, IMAP_AUTH_TIMEOUT: "7000", IMAP_CONNECTION_TIMEOUT: blank }).imap.connectionTimeout,
				7000,
			);
		assert.equal(loadAccount({ ...base, IMAP_CONNECTION_TIMEOUT: " " }).imap.connectionTimeout, 15000);
	});

	it("IMAP_CONNECTION_TIMEOUT wins over the old IMAP_AUTH_TIMEOUT name", async () => {
		const { loadConfig: load } = await import("../src/lib/config.ts");
		assert.equal((load({ ...base, IMAP_AUTH_TIMEOUT: "7000" }) as AccountConfig).imap.connectionTimeout, 7000);
		assert.equal(
			(load({ ...base, IMAP_AUTH_TIMEOUT: "7000", IMAP_CONNECTION_TIMEOUT: "9000" }) as AccountConfig).imap
				.connectionTimeout,
			9000,
		);
	});
});

describe("provider compatibility: IMAP ID and Proton Mail Bridge (B11)", () => {
	/** An ID command's field list: names and values in turn; null for NIL. */
	type IdList = (string | null)[] | null;
	/** A connection with the mark recordIds and requireId put on it once it has sent ID. */
	type MarkedConnection = MockConnection & { sentId?: boolean };

	/** A hoodiecrow plugin recording the field list of each ID command the server receives (null for NIL). */
	const recordIds =
		(ids: IdList[]): MockPlugin =>
		(server) => {
			const original = server.getCommandHandler("ID");
			server.setCommandHandler("ID", (connection: MarkedConnection, parsed, data, callback) => {
				const list = parsed.attributes?.[0];
				ids.push(Array.isArray(list) ? list.map((a) => a?.value ?? null) : null);
				connection.sentId = true;
				if (original) return original(connection, parsed, data, callback);
				connection.send(
					{ tag: parsed.tag, command: "OK", attributes: [{ type: "TEXT", value: "ID completed" }] },
					"ID",
					parsed,
					data,
				);
				return callback();
			});
		};

	/** A gmail-layout server with `plugins` and hoodiecrow `options` (its `id` is the server's ID), and an SMTP server. */
	async function withServers(
		plugins: (string | MockPlugin)[],
		options: MockImapOptions,
		fn: (mcp: Client, port: number, smtp: CapturingSmtp) => Promise<void>,
		env: Settings = {},
	): Promise<void> {
		const imap = hoodiecrow({
			storage: LAYOUTS.gmail.storage(),
			plugins: [...LAYOUTS.gmail.plugins, ...plugins],
			...options,
		});
		await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
		const port = imap.address().port;
		const smtp = await startSmtp();
		// SMTP_SAVE_SENT is left at its default, auto; the SMTP host (127.0.0.1) is none of the providers that file sent mail.
		const mcp = await connectMcp(
			envFor(port, {
				ALLOW_SEND: "true",
				SMTP_HOST: "127.0.0.1",
				SMTP_PORT: String(smtp.port),
				SMTP_SECURE: "false",
				...env,
			}),
		);
		try {
			await fn(mcp, port, smtp);
		} finally {
			await mcp.close();
			await new Promise<void>((resolve) => smtp.server.close(resolve));
			await new Promise<void>((resolve) => imap.close(resolve));
		}
	}

	/** An ID field list as an object, checking each field appears once (the list is pairs, in no set order). */
	const idFields = (list: IdList): Record<string, unknown> => {
		assert.ok(
			Array.isArray(list) && list.length % 2 === 0,
			`an ID field list is name/value pairs, got ${JSON.stringify(list)}`,
		);
		const pairs: [name: string, value: unknown][] = [];
		for (let i = 0; i < list.length; i += 2) pairs.push([list[i] as string, list[i + 1]]);
		const fields = Object.fromEntries(pairs);
		assert.equal(Object.keys(fields).length, pairs.length, `no field twice: ${JSON.stringify(list)}`);
		return fields;
	};

	/**
	 * Like 163.com, which refuses SELECT and EXAMINE: each of `commands` is refused on a connection that hasn't sent ID.
	 * It notes the ID itself (wrapping the server's ID handler, when it has one), so it needs no other plugin.
	 */
	const requireId =
		(...commands: string[]): MockPlugin =>
		(server) => {
			const id = server.getCommandHandler("ID");
			if (id) {
				server.setCommandHandler("ID", (connection: MarkedConnection, parsed, data, callback) => {
					connection.sentId = true;
					return id(connection, parsed, data, callback);
				});
			}
			for (const command of commands) {
				const original = server.getCommandHandler(command) as CommandHandler;
				assert.equal(typeof original, "function", `the mock server has a ${command} handler to wrap`);
				server.setCommandHandler(command, (connection: MarkedConnection, parsed, data, callback) => {
					if (connection.sentId) return original(connection, parsed, data, callback);
					connection.send(
						{
							tag: parsed.tag,
							command: "NO",
							attributes: [{ type: "TEXT", value: "Unsafe Login. Please contact kefu@188.com for help" }],
						},
						command,
						parsed,
						data,
					);
					return callback();
				});
			}
		};

	it("a server advertising ID receives exactly the name and the version, before any folder is opened", async () => {
		const { VERSION } = await import("../src/lib/constants.ts");
		const ids: IdList[] = [];
		// Every command the four tools send that opens or lists anything is refused before ID: LIST (list_folders,
		// and the Drafts lookup), SELECT and EXAMINE (list_emails, list_drafts), APPEND (create_draft).
		await withServers(
			["ID", recordIds(ids), requireId("SELECT", "EXAMINE", "LIST", "APPEND")],
			{},
			async (mcp, _port) => {
				const res = await call(mcp, "list_folders");
				assert.ok(!res.error, res.error);
				const listed = await call(mcp, "list_emails", { folder: "INBOX" });
				assert.ok(!listed.error, listed.error);
				await call(mcp, "create_draft", { to: "a@example.com", subject: "identified", body: "x" });
				assert.ok((await call(mcp, "list_drafts")).messages.some((m) => m.subject === "identified"));
				assert.ok(ids.length >= 1, "the client sent ID");
				for (const sent of ids) assert.deepEqual(idFields(sent), { name: "imap-email-mcp", version: VERSION });
			},
		);
	});

	it("a server that refuses SELECT before ID refuses a client that sends none", async () => {
		// The fixture above, proven to refuse: without the ID plugin no client sends ID, so SELECT gets NO.
		const imap = hoodiecrow({
			storage: LAYOUTS.gmail.storage(),
			plugins: [...LAYOUTS.gmail.plugins, requireId("SELECT", "LIST")],
		});
		await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
		const client = new ImapFlow({
			host: "127.0.0.1",
			port: imap.address().port,
			secure: false,
			auth: { user: "testuser", pass: "testpass" },
			logger: false,
		});
		try {
			await client.connect();
			await assert.rejects(client.mailboxOpen("INBOX"));
			await assert.rejects(client.list(), "LIST is refused too");
		} finally {
			await client.logout().catch(() => {});
			await new Promise<void>((resolve) => imap.close(resolve));
		}
	});

	it("a server without ID gets no ID command", async () => {
		const ids: IdList[] = [];
		await withServers([recordIds(ids)], {}, async (mcp) => {
			const res = await call(mcp, "list_folders");
			assert.ok(!res.error, res.error);
			assert.deepEqual(ids, []);
		});
	});

	const PROTON = { id: { name: "Proton Mail Bridge", version: "3.0.0-marker" } };
	const SKIPPED = "skipped (provider files sent mail itself)";
	const sentSubjects = async (port: number): Promise<string[]> =>
		// Every message these tests send has one.
		(await inspect(port, LAYOUTS.gmail.sent)).map((m) => m.parsed.subject as string);

	it("SMTP_SAVE_SENT=auto skips the Sent copy for a server whose ID is Proton Mail Bridge, and shows no server ID", async () => {
		await withServers(["ID"], PROTON, async (mcp, port, smtp) => {
			const res = await call(mcp, "send_email", { to: "a@example.com", subject: "via bridge", body: "x" });
			assert.equal(res.sent, true, res.error);
			assert.equal(res.sent_copy, SKIPPED);
			assert.equal(smtp.received.length, 1);
			await call(mcp, "create_draft", { to: "a@example.com", subject: "draft via bridge", body: "x" });
			const uid = (await call(mcp, "list_drafts")).messages.find((m) => m.subject === "draft via bridge")?.uid;
			const sent = await call(mcp, "send_draft", { uid });
			assert.equal(sent.sent, true, sent.error);
			assert.equal(sent.sent_copy, SKIPPED);
			assert.equal(sent.draft, "removed");
			assert.deepEqual(
				(await sentSubjects(port)).filter((s) => /bridge/.test(s)),
				[],
				"no copy filed by this server",
			);
			for (const r of [res, sent]) assert.doesNotMatch(JSON.stringify(r), /Proton|marker/);
		});
	});

	it("SMTP_SAVE_SENT=auto saves the copy for a server with another ID name, and true saves it for Proton too", async () => {
		await withServers(["ID"], { id: { name: "Dovecot", version: "2.3" } }, async (mcp, port) => {
			const res = await call(mcp, "send_email", { to: "a@example.com", subject: "via dovecot", body: "x" });
			assert.equal(res.sent_copy, `saved to "${LAYOUTS.gmail.sent}"`);
			await call(mcp, "create_draft", { to: "a@example.com", subject: "draft via dovecot", body: "x" });
			const uid = (await call(mcp, "list_drafts")).messages.find((m) => m.subject === "draft via dovecot")?.uid;
			assert.equal((await call(mcp, "send_draft", { uid })).sent_copy, `saved to "${LAYOUTS.gmail.sent}"`);
			assert.deepEqual((await sentSubjects(port)).filter((s) => /dovecot/.test(s)).sort(), [
				"draft via dovecot",
				"via dovecot",
			]);
		});
		await withServers(
			["ID"],
			PROTON,
			async (mcp) => {
				const res = await call(mcp, "send_email", { to: "a@example.com", subject: "forced", body: "x" });
				assert.equal(res.sent_copy, `saved to "${LAYOUTS.gmail.sent}"`);
			},
			{ SMTP_SAVE_SENT: "true" },
		);
	});

	it("the Proton match (D17): a one-field ID (sent again after LOGIN), any case, at the start after trimming, within the bound", async () => {
		// "proton" just fits in the first SERVER_ID_NAME_CHARS characters after the spaces, then just doesn't.
		const fits = SERVER_ID_NAME_CHARS - "proton".length;
		const cases: { id?: Record<string, string>; skipped: boolean; twice?: boolean }[] = [
			{ id: { name: "Proton Mail Bridge" }, skipped: true, twice: true },
			{ id: { name: "PROTONMAIL BRIDGE", version: "1" }, skipped: true },
			{ id: { name: "  proton mail bridge  ", version: "1" }, skipped: true },
			{ id: { name: `${" ".repeat(fits)}proton`, version: "1" }, skipped: true },
			{ id: { name: `${" ".repeat(fits + 1)}proton`, version: "1" }, skipped: false },
			{ id: { name: "Not Proton Mail Bridge", version: "1" }, skipped: false },
			{ id: { name: `${"x".repeat(fits)}proton`, version: "1" }, skipped: false },
			{ id: { name: "Dovecot (proto)", version: "1" }, skipped: false },
			{ skipped: false }, // ID advertised, answered NIL: serverInfo is {}
		];
		for (const [i, c] of cases.entries()) {
			const ids: IdList[] = [];
			await withServers(["ID", recordIds(ids)], c.id ? { id: c.id } : {}, async (mcp) => {
				const res = await call(mcp, "send_email", { to: "a@example.com", subject: `match ${i}`, body: "x" });
				assert.equal(res.sent, true, res.error);
				assert.equal(res.sent_copy, c.skipped ? SKIPPED : `saved to "${LAYOUTS.gmail.sent}"`, `case ${i}`);
				if (c.twice) assert.equal(ids.length, 2, "ID again after LOGIN, as imapflow does for a one-field answer");
				for (const sent of ids) assert.deepEqual(Object.keys(idFields(sent)).sort(), ["name", "version"]);
			});
		}
	});

	it("SMTP_SAVE_SENT=false reports its own reason for Proton too, and the SMTP host rule decides without a connection", async () => {
		await withServers(
			["ID"],
			PROTON,
			async (mcp) => {
				const res = await call(mcp, "send_email", { to: "a@example.com", subject: "off", body: "x" });
				assert.equal(res.sent_copy, "skipped (SMTP_SAVE_SENT=false)");
				await call(mcp, "create_draft", { to: "a@example.com", subject: "draft off", body: "x" });
				const uid = (await call(mcp, "list_drafts")).messages.find((m) => m.subject === "draft off")?.uid;
				assert.equal((await call(mcp, "send_draft", { uid })).sent_copy, "skipped (SMTP_SAVE_SENT=false)");
			},
			{ SMTP_SAVE_SENT: "false" },
		);
		// The SMTP host can't be Gmail's in a test that sends, so the decision is checked on its own.
		const config = (env: Settings): AccountConfig =>
			loadAccount({ IMAP_HOST: "imap.example.com", IMAP_USER: "u", IMAP_PASSWORD: "p", ...env });
		const proton = { serverInfo: { name: "Proton Mail Bridge" } };
		assert.equal(sentCopySkipped(config({ SMTP_HOST: "smtp.gmail.com" })), SKIPPED);
		assert.equal(sentCopySkipped(config({ SMTP_HOST: "smtp.office365.com" })), SKIPPED);
		assert.equal(sentCopySkipped(config({ SMTP_HOST: "smtp.gmail.com.example.net" })), null);
		assert.equal(sentCopySkipped(config({ SMTP_HOST: "smtp.gmail.com", SMTP_SAVE_SENT: "true" })), null);
		assert.equal(sentCopySkipped(config({ SMTP_SAVE_SENT: "true" }), proton), null);
		assert.equal(sentCopySkipped(config({}), proton), SKIPPED);
		assert.equal(sentCopySkipped(config({})), null);
		assert.equal(sentCopySkipped(config({}), { serverInfo: null }), null);
		// A name that isn't text, on purpose: it is the server's own.
		const listed = { name: ["proton"] as unknown as string };
		assert.equal(sentCopySkipped(config({}), { serverInfo: listed }), null);
		assert.equal(
			sentCopySkipped(config({}), { serverInfo: { name: "Not Proton" } }),
			null,
			"only a name that starts with it",
		);
		assert.equal(sentCopySkipped(config({}), { serverInfo: { name: " protonmail " } }), SKIPPED);
	});
});

describe("IMAP_TOOLS: which tools are exposed (B16, D26)", () => {
	const base = { IMAP_HOST: "h", IMAP_USER: "u", IMAP_PASSWORD: "p" };
	const names = (env: Settings): string[] => toolDefinitions(loadConfig({ ...base, ...env })).map((t) => t.name);
	const problems = (env: Settings): string[] => validateConfig(loadConfig({ ...base, ...env }));
	let imap: MockImapServer;
	let port: number;
	const roots: ReturnType<typeof attachmentRoot>[] = [];
	before(async () => {
		imap = await startImap("gmail");
		port = imap.address().port;
	});
	after(async () => {
		await new Promise<void>((resolve) => imap.close(resolve));
		for (const r of roots) rmSync(r.base, { recursive: true, force: true });
	});

	it("read: exactly its tools, in tools/list order; a hidden tool is refused as unknown when called", async () => {
		assert.deepEqual(problems({ IMAP_TOOLS: "read" }), []);
		const mcp = await connectMcp(envFor(port, { IMAP_TOOLS: "read" }));
		try {
			const listed = (await mcp.listTools()).tools.map((t) => t.name);
			assert.deepEqual(listed, [
				"list_folders",
				"list_emails",
				"get_email",
				"search_emails",
				"get_thread",
				"sender_stats",
				"check_account",
			]);
			const moved = await call(mcp, "move_email", { uid: 1, target_folder: "Archive" });
			assert.equal(moved.error, "Error: Unknown tool: move_email");
			assert.equal(
				(await call(mcp, "create_draft", { to: "x@example.com", subject: "s", body: "b" })).error,
				"Error: Unknown tool: create_draft",
			);
			// Not named, so unknown even though its own setting is the reason it would be missing anyway.
			assert.equal(
				(await call(mcp, "send_email", { to: "x@example.com", subject: "s", body: "b" })).error,
				"Error: Unknown tool: send_email",
			);
			assert.equal((await call(mcp, "list_attachments")).error, "Error: Unknown tool: list_attachments");
			// The exposed tools work.
			const folders = await call(mcp, "list_folders");
			assert.ok(Array.isArray(folders) && folders.some((f) => f.path === "INBOX"), JSON.stringify(folders));
		} finally {
			await mcp.close();
		}
		// Nothing was moved: the hidden tool never ran.
		assert.equal((await inspect(port, "Archive")).length, 0);
	});

	it("names one by one, spaces around them ignored and compared without case; groups too", () => {
		assert.deepEqual(names({ IMAP_TOOLS: "get_email, Search_Emails" }), ["get_email", "search_emails"]);
		assert.deepEqual(problems({ IMAP_TOOLS: "get_email, Search_Emails" }), []);
		assert.deepEqual(names({ IMAP_TOOLS: " DRAFTS ,,get_email, drafts " }), [
			"get_email",
			"list_drafts",
			"get_draft",
			"create_draft",
			"update_draft",
		]);
		assert.deepEqual(names({ IMAP_TOOLS: "organise,read" }), [
			"list_folders",
			"list_emails",
			"get_email",
			"search_emails",
			"get_thread",
			"sender_stats",
			"check_account",
			"move_email",
			"mark_email",
			"delete_email",
			"create_folder",
			"copy_email",
		]);
	});

	it("a tool named one by one whose setting is off stops the server; a group whose setting is off adds none", async () => {
		assert.deepEqual(problems({ IMAP_TOOLS: "read,send_email" }), ["IMAP_TOOLS: send_email needs ALLOW_SEND=true"]);
		assert.deepEqual(problems({ IMAP_TOOLS: "read,send_draft" }), ["IMAP_TOOLS: send_draft needs ALLOW_SEND=true"]);
		assert.deepEqual(problems({ IMAP_TOOLS: "read,List_Attachments" }), [
			"IMAP_TOOLS: list_attachments needs ATTACHMENT_DIR",
		]);
		assert.deepEqual(problems({ IMAP_TOOLS: "save_email" }), ["IMAP_TOOLS: save_email needs ATTACHMENT_DIR"]);
		assert.deepEqual(problems({ IMAP_TOOLS: "read,send_email", ALLOW_SEND: "true", EMAIL_FROM: "u@x.example" }), []);
		assert.deepEqual(problems({ IMAP_TOOLS: "read,send,attachments" }), []);
		assert.deepEqual(names({ IMAP_TOOLS: "read,send,attachments" }), [
			"list_folders",
			"list_emails",
			"get_email",
			"search_emails",
			"get_thread",
			"sender_stats",
			"check_account",
			// For images (B82).
			"download_attachment",
		]);
		assert.deepEqual(toolSelection(loadConfig({ ...base, IMAP_TOOLS: "read,send,attachments" }))?.notes, [
			"send adds no tool without ALLOW_SEND=true",
		]);
		assert.deepEqual(names({ IMAP_TOOLS: "read,send", ALLOW_SEND: "true" }).slice(-2), ["send_email", "send_draft"]);
		// It never widens: every tool the settings allow, and no more, even when everything is named.
		const every = Object.keys(TOOL_GROUPS).join(",");
		assert.deepEqual(names({ IMAP_TOOLS: every }), names({}));
		// The send group named without ALLOW_SEND: send_email is still refused with the setting it needs.
		const mcp = await connectMcp(envFor(port, { IMAP_TOOLS: "read,send" }));
		try {
			assert.match(
				(await call(mcp, "send_email", { to: "x@example.com", subject: "s", body: "b" })).error,
				/Sending is disabled/,
			);
			assert.equal((await call(mcp, "mark_email", { uid: 1, seen: true })).error, "Error: Unknown tool: mark_email");
		} finally {
			await mcp.close();
		}
	});

	it("with ATTACHMENT_DIR the attachments group adds its tools", () => {
		const r = attachmentRoot();
		roots.push(r);
		assert.deepEqual(names({ IMAP_TOOLS: "attachments", ATTACHMENT_DIR: r.dir }), [
			"list_attachments",
			"download_attachment",
			"save_email",
		]);
		assert.deepEqual(problems({ IMAP_TOOLS: "list_attachments", ATTACHMENT_DIR: r.dir }), []);
	});

	it("an unknown name stops the server with the valid names and groups; so does a list that leaves no tool", () => {
		const [unknown, ...rest] = problems({ IMAP_TOOLS: "read, nope ,__proto__,constructor" }) as [string, ...string[]];
		assert.deepEqual(rest, []);
		assert.match(
			unknown,
			/^IMAP_TOOLS: unknown tool or group "nope", "__proto__", "constructor"\. Groups: read, organise, drafts, send, attachments; tools: /,
		);
		for (const name of Object.values(TOOL_GROUPS).flat()) assert.ok(unknown.includes(name), `${name} listed`);
		assert.deepEqual(problems({ IMAP_TOOLS: "send" }), [
			"IMAP_TOOLS leaves no tool to expose (send adds no tool without ALLOW_SEND=true): name at least one",
		]);
		assert.deepEqual(problems({ IMAP_TOOLS: " , " }), ["IMAP_TOOLS leaves no tool to expose: name at least one"]);
	});

	it("unset, empty or blank is every tool the other settings allow", () => {
		for (const value of [undefined, "", "   "]) {
			const config = loadConfig({ ...base, ...(value === undefined ? {} : { IMAP_TOOLS: value }) });
			assert.equal(config.tools, null);
			assert.equal(toolSelection(config), null);
			assert.equal(
				toolDefinitions(config).length,
				17,
				`${JSON.stringify(value)}: every tool without send, list_attachments and save_email`,
			);
		}
	});

	it("organise with ALLOW_PERMANENT_DELETE: delete_email takes permanent", () => {
		const tools = toolDefinitions(loadConfig({ ...base, IMAP_TOOLS: "organise", ALLOW_PERMANENT_DELETE: "true" }));
		assert.deepEqual(
			tools.map((t) => t.name),
			["move_email", "mark_email", "delete_email", "create_folder", "copy_email"],
		);
		assert.equal(
			(tools.find((t) => t.name === "delete_email") as ListedTool).inputSchema.properties.permanent.type,
			"boolean",
		);
	});

	it("every tool is in exactly one group", () => {
		const r = attachmentRoot();
		roots.push(r);
		const all = names({ ALLOW_SEND: "true", ALLOW_PERMANENT_DELETE: "true", ATTACHMENT_DIR: r.dir });
		const grouped = Object.values(TOOL_GROUPS).flat();
		assert.equal(new Set(grouped).size, grouped.length, "no tool in two groups");
		assert.deepEqual([...grouped].sort(), [...all].sort());
	});

	it("IMAP_TOOLS agrees with the other settings on which tools exist", () => {
		const r = attachmentRoot();
		roots.push(r);
		const grouped = Object.values(TOOL_GROUPS).flat();
		for (const send of [false, true]) {
			for (const attach of [false, true]) {
				const env = { ...(send ? { ALLOW_SEND: "true" } : {}), ...(attach ? { ATTACHMENT_DIR: r.dir } : {}) };
				const label = JSON.stringify(env);
				const unset = names(env);
				// Every group: exactly what unset exposes. This can't catch a gated tool missing from TOOL_NEEDS (toolDefinitions
				// applies the other settings first, so the groups are already narrowed); the startup errors below do.
				assert.deepEqual(names({ ...env, IMAP_TOOLS: Object.keys(TOOL_GROUPS).join(",") }), unset, label);
				// Every tool named one by one: a startup error for exactly the tools the other settings leave out, so a gated
				// tool missing from TOOL_NEEDS (named without its setting, no error) fails here.
				const named = problems({ ...env, IMAP_TOOLS: grouped.join(",") });
				const needs = named.map((p) => p.match(/^IMAP_TOOLS: (\w+) needs /)?.[1]).filter(Boolean);
				assert.deepEqual(needs.sort(), grouped.filter((n) => !unset.includes(n)).sort(), label);
			}
		}
	});

	/** index.ts run with `extra`; resolves with its exit code and stderr once it has started (stdin then closed) or stopped. */
	async function startIndex(extra: Settings): Promise<{ code: number | null; stderr: string }> {
		const env = indexEnv({ IMAP_HOST: "127.0.0.1", IMAP_USER: "u@x.example", IMAP_PASSWORD: "p", ...extra });
		const child = spawn(process.execPath, [INDEX_PATH], {
			env,
			stdio: ["pipe", "pipe", "pipe"],
		});
		let stderr = "";
		child.stderr.on("data", (d) => {
			stderr += d;
			if (/running on stdio/.test(stderr)) child.stdin.end();
		});
		const guard = setTimeout(() => child.kill(), 60000);
		const code = await new Promise<number | null>((resolve) => child.on("exit", resolve));
		clearTimeout(guard);
		return { code, stderr };
	}

	it("index.js says how many tools are exposed and which group added none", async () => {
		const { code, stderr } = await startIndex({ IMAP_TOOLS: "read,send" });
		assert.equal(code, 0, stderr);
		assert.match(
			stderr,
			/running on stdio \(send and permanent delete disabled\), tools: 7 of 17 \(send adds no tool without ALLOW_SEND=true\)$/m,
		);
		const plain = await startIndex({});
		assert.equal(plain.code, 0, plain.stderr);
		assert.doesNotMatch(plain.stderr, /tools: /, "unset: no count");
	});

	it("index.js names a switch whose tools IMAP_TOOLS hides apart from the enabled ones (R2.2, DG4)", async () => {
		const hidden = await startIndex({ IMAP_TOOLS: "read", ALLOW_SEND: "true", ALLOW_PERMANENT_DELETE: "true" });
		assert.equal(hidden.code, 0, hidden.stderr);
		assert.match(
			hidden.stderr,
			/running on stdio \(enabled but not exposed by IMAP_TOOLS: send, permanent delete\), tools: 7 of 19$/m,
		);
		const mixed = await startIndex({
			IMAP_TOOLS: "read,send_draft",
			ALLOW_SEND: "true",
			ALLOW_PERMANENT_DELETE: "true",
		});
		assert.equal(mixed.code, 0, mixed.stderr);
		assert.match(
			mixed.stderr,
			/running on stdio \(enabled: send; enabled but not exposed by IMAP_TOOLS: permanent delete\), tools: 8 of 19$/m,
		);
		const all = await startIndex({ ALLOW_SEND: "true", ALLOW_PERMANENT_DELETE: "true" });
		assert.match(all.stderr, /running on stdio \(enabled: send, permanent delete\)$/m);
	});

	it("index.js does not start with a tool named whose setting is off", async () => {
		const { code, stderr } = await startIndex({ IMAP_TOOLS: "read,send_email" });
		assert.equal(code, 1, stderr);
		assert.match(stderr, /^IMAP_TOOLS: send_email needs ALLOW_SEND=true$/m);
		assert.doesNotMatch(stderr, /running on stdio/);
	});
});

describe("2.2 sweep: IMAP_HOST is trimmed like SMTP_HOST (2.1.1 X5)", () => {
	const base = { IMAP_USER: "u", IMAP_PASSWORD: "p" };
	it("spaces around IMAP_HOST are dropped, for IMAP and for SMTP when SMTP_HOST is unset", () => {
		const config = loadAccount({ ...base, IMAP_HOST: "  imap.example.com\t" });
		assert.equal(config.imap.host, "imap.example.com");
		assert.equal(config.smtp.host, "imap.example.com");
		assert.equal(config.smtp.sharesImapPassword, true);
		assert.equal(
			loadAccount({ ...base, IMAP_HOST: " imap.example.com ", SMTP_HOST: "IMAP.example.com" }).smtp.sharesImapPassword,
			true,
		);
	});

	it("a blank IMAP_HOST is missing", () => {
		for (const host of ["", "   ", "\t"]) {
			assert.deepEqual(
				validateConfig(loadConfig({ ...base, IMAP_HOST: host })),
				["Missing required environment variables: IMAP_HOST"],
				JSON.stringify(host),
			);
		}
	});
});
