// B21: several accounts in one server. The three ways of configuring them (one at a time), every refusal at startup,
// and two accounts end to end against two mock IMAP servers (each accepting only its own user and password) and two
// capturing SMTP servers: each call reaches only its account's servers, with only its account's password.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { SMTPServerAddress } from "smtp-server";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { ACCOUNT_SETTINGS, duplicateKey, othersMayWrite, SERVER_WIDE_SETTINGS } from "../src/lib/accounts.ts";
import { outboxAttachments } from "../src/lib/attachments.ts";
import { loadConfig, prepareAttachments, validateConfig } from "../src/lib/config.ts";
import { resolvePasswords } from "../src/lib/credentials.ts";
import { readSignature } from "../src/lib/signatureFile.ts";
import { toolDefinitions } from "../src/lib/server.ts";
import type { AccountConfig, ServerConfig, ToolDefinition } from "../src/types/index.ts";
import type { MockImapServer } from "./support/hoodiecrow.ts";
import {
	call,
	connectConfig,
	connectMcp,
	envFor,
	INDEX_PATH,
	indexEnv,
	type ListedTool,
	SERVER_SETTINGS,
} from "./support/mcp.ts";
import {
	type AccountImap,
	accountImap,
	type CapturingSmtp,
	inspect,
	type InspectedMessage,
	startImap,
	startSmtp,
} from "./support/mocks.ts";

/** A temporary folder (tempDir). */
type TempDir = { dir: string; done: () => void };

/** A temp folder for one test; removed by `done`. */
function tempDir(): TempDir {
	const dir = mkdtempSync(join(tmpdir(), "imap-mcp-b21-"));
	return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

/** IMAP_ACCOUNTS_FILE written with `json` (an object, or text as is) in a fresh temp folder; `fn(path)`, then removed. */
function withFile<T>(json: unknown, fn: (path: string, dir: string) => T): T {
	const t = tempDir();
	const path = join(t.dir, "accounts.json");
	writeFileSync(path, typeof json === "string" || Buffer.isBuffer(json) ? json : JSON.stringify(json));
	try {
		return fn(path, t.dir);
	} finally {
		t.done();
	}
}

const fileProblems = (json: unknown): string[] =>
	withFile(json, (path) => validateConfig(loadConfig({ IMAP_ACCOUNTS_FILE: path })));

const fileAccount = {
	IMAP_HOST: "imap.example.com",
	IMAP_USER: "u",
	IMAP_PASSWORD_CREDENTIAL: "imap-email-mcp-test-x",
};

const numbered = {
	IMAP_1_NAME: "work",
	IMAP_1_HOST: "imap.work.example",
	IMAP_1_USER: "w",
	IMAP_1_PASSWORD: "pw-w",
	IMAP_2_NAME: "home",
	IMAP_2_HOST: "imap.home.example",
	IMAP_2_USER: "h",
	IMAP_2_PASSWORD: "pw-h",
};

describe("several accounts: the settings (B21)", () => {
	it("every setting the server reads is per account or server-wide, and IMAP_ACCOUNTS_FILE is read", () => {
		assert.deepEqual([...Object.keys(ACCOUNT_SETTINGS), ...SERVER_WIDE_SETTINGS].sort(), [...SERVER_SETTINGS].sort());
	});

	it("the single-account variables make the config they always did, with no accounts list", () => {
		const config = loadConfig({ IMAP_HOST: "h", IMAP_USER: "u@x.example", IMAP_PASSWORD: "p", ALLOW_SEND: "true" });
		assert.equal(config.accounts, undefined);
		assert.equal(config.imap.host, "h");
		assert.equal(config.allowSend, true);
		assert.deepEqual(validateConfig(config), []);
	});

	it("numbered variables: each account read with the single account's defaults, nothing inherited, the server-wide settings shared", () => {
		const config = loadConfig({
			...numbered,
			IMAP_1_ALLOW_SEND: "true",
			IMAP_1_EMAIL_FROM: "w@work.example",
			IMAP_1_PORT: "1993",
			IMAP_2_ATTACHMENT_DIR: "",
			MAX_BODY_CHARS: "500",
			IMAP_TOOLS: "read,send",
		}) as ServerConfig;
		assert.equal(config.way, "numbered");
		assert.deepEqual(validateConfig(config), []);
		const [work, home] = config.accounts as [AccountConfig, AccountConfig];
		assert.deepEqual([work.name, home.name], ["work", "home"]);
		assert.deepEqual(
			[work.imap.host, work.imap.port, work.imap.user, work.imap.pass],
			["imap.work.example", 1993, "w", "pw-w"],
		);
		assert.deepEqual(
			[home.imap.host, home.imap.port, home.imap.user, home.imap.pass],
			["imap.home.example", 993, "h", "pw-h"],
		);
		assert.deepEqual([work.allowSend, home.allowSend], [true, false], "ALLOW_SEND is per account, off by default");
		assert.equal(home.attachmentDir, null, "blank is unset");
		assert.deepEqual([work.maxBodyChars, home.maxBodyChars], [500, 500]);
		assert.deepEqual(work.tools, ["read", "send"]);
		assert.equal(home.smtp.host, "imap.home.example", "SMTP defaults to its own account's IMAP host");
	});

	it("numbered variables: gaps are allowed and the accounts are in number order", () => {
		const config = loadConfig({
			IMAP_7_NAME: "b",
			IMAP_7_HOST: "h7",
			IMAP_7_USER: "u",
			IMAP_7_PASSWORD: "p",
			IMAP_3_NAME: "a",
			IMAP_3_HOST: "h3",
			IMAP_3_USER: "u",
			IMAP_3_PASSWORD: "p",
		}) as ServerConfig;
		assert.deepEqual(validateConfig(config), []);
		assert.deepEqual(
			config.accounts.map((a) => [a.name, a.imap.host]),
			[
				["a", "h3"],
				["b", "h7"],
			],
		);
	});

	it("numbered variables: a number without NAME, out of range, lower case, or an unknown or server-wide setting is refused", () => {
		const problems = validateConfig(
			loadConfig({
				...numbered,
				IMAP_3_HOST: "x",
				IMAP_21_NAME: "n",
				IMAP_0_NAME: "z",
				IMAP_01_NAME: "y",
				imap_4_name: "l",
				IMAP_1_HSOT: "x",
				IMAP_2_MAX_BODY_CHARS: "500",
				IMAP_2_TOOLS: "read",
			}),
		);
		assert.ok(
			problems.includes("IMAP_3_NAME is not set, but IMAP_3_HOST is: every numbered account needs a name"),
			problems.join("\n"),
		);
		for (const key of ["IMAP_21_NAME", "IMAP_0_NAME", "IMAP_01_NAME"]) {
			assert.ok(problems.includes(`${key}: accounts are numbered 1 to 20, without a leading zero`), key);
		}
		assert.ok(problems.includes("imap_4_name: write the numbered account variables in upper case"));
		assert.ok(problems.includes("IMAP_1_HSOT is not an account setting"));
		// An empty setting after IMAP_<n>_ is refused, not ignored (review finding 6).
		assert.deepEqual(validateConfig(loadConfig({ ...numbered, IMAP_2_: "x" })), ["IMAP_2_ is not an account setting"]);
		assert.ok(
			problems.includes(
				"IMAP_2_MAX_BODY_CHARS is not an account setting (MAX_BODY_CHARS is server-wide: set it once, as MAX_BODY_CHARS)",
			),
		);
		assert.ok(
			problems.includes(
				"IMAP_2_TOOLS is not an account setting (IMAP_TOOLS is server-wide: set it once, as IMAP_TOOLS)",
			),
		);
	});

	it("a bad, reserved or duplicate name is refused (numbered and file)", () => {
		for (const name of ["Work", "-x", "a b", "x".repeat(33), "ünï", "_x"]) {
			assert.match(
				validateConfig(loadConfig({ ...numbered, IMAP_1_NAME: name })).join("\n"),
				/IMAP_1_NAME: account name .* must be 1 to 32 lower-case letters/,
				name,
			);
			assert.match(
				fileProblems({ accounts: { [name]: fileAccount } }).join("\n"),
				/^IMAP_ACCOUNTS_FILE: account name .* must be 1 to 32/m,
				name,
			);
		}
		assert.deepEqual(
			validateConfig(loadConfig({ ...numbered, IMAP_1_NAME: "a".repeat(32), IMAP_2_NAME: "default" })),
			[],
			"32 characters; default is an ordinary name",
		);
		assert.ok(
			validateConfig(loadConfig({ ...numbered, IMAP_2_NAME: "all" })).includes(
				'IMAP_2_NAME: account name "all" is reserved (it means every account)',
			),
		);
		assert.match(fileProblems({ accounts: { all: fileAccount } }).join("\n"), /account name "all" is reserved/);
		assert.ok(
			validateConfig(loadConfig({ ...numbered, IMAP_2_NAME: "work" })).includes(
				'IMAP_1_NAME and IMAP_2_NAME are both "work": account names must be unique',
			),
		);
		const dup = `{"accounts": {"work": ${JSON.stringify(fileAccount)}, "work": ${JSON.stringify(fileAccount)}}}`;
		assert.deepEqual(
			fileProblems(dup).map((p) => p.replace(/"[^"]*accounts\.json"/, "<file>")),
			['IMAP_ACCOUNTS_FILE <file>: the key "work" appears twice in one object'],
		);
	});

	it("a numbered account's problems name it and its own variables", () => {
		const problems = validateConfig(
			loadConfig({
				...numbered,
				IMAP_2_HOST: "",
				IMAP_2_PORT: "x",
				IMAP_2_SMTP_HOST: "smtp.other",
				IMAP_2_ALLOW_SEND: "true",
				IMAP_2_EMAIL_FROM: "h@home.example",
			}),
		);
		assert.deepEqual(problems, [
			'account "home" (IMAP_2_*): Missing required environment variables: IMAP_2_HOST',
			'account "home" (IMAP_2_*): IMAP_2_PORT must be a positive whole number (got "x")',
			'account "home" (IMAP_2_*): IMAP_2_SMTP_HOST "smtp.other" is not IMAP_2_HOST, so the IMAP password is not sent to it: set IMAP_2_SMTP_PASSWORD ' +
				"or IMAP_2_SMTP_PASSWORD_CREDENTIAL (it may name the same credential as IMAP_2_PASSWORD_CREDENTIAL), or leave IMAP_2_SMTP_HOST unset to send through IMAP_2_HOST",
		]);
		// A setting name inside the operator's quoted value is left as written (review finding 4).
		const quotedName = validateConfig(
			loadConfig({ ...numbered, IMAP_2_SMTP_HOST: "IMAP_HOST", IMAP_2_ALLOW_SEND: "true" }),
		);
		assert.match(
			quotedName.join("\n"),
			/^account "home" \(IMAP_2_\*\): IMAP_2_SMTP_HOST "IMAP_HOST" is not IMAP_2_HOST, so/m,
			quotedName.join("\n"),
		);
	});

	it("at most 20 accounts", () => {
		const many: Record<string, string> = {};
		for (let i = 1; i <= 20; i++)
			Object.assign(many, {
				[`IMAP_${i}_NAME`]: `a${i}`,
				[`IMAP_${i}_HOST`]: "h",
				[`IMAP_${i}_USER`]: "u",
				[`IMAP_${i}_PASSWORD`]: "p",
			});
		assert.equal((loadConfig(many) as ServerConfig).accounts.length, 20);
		assert.deepEqual(validateConfig(loadConfig(many)), []);
		const accounts = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`a${i}`, fileAccount]));
		assert.match(fileProblems({ accounts }).join("\n"), /lists 21 accounts; the most is 20/);
		assert.equal(
			withFile(
				{ accounts: Object.fromEntries(Object.entries(accounts).slice(1)) },
				(path) => (loadConfig({ IMAP_ACCOUNTS_FILE: path }) as ServerConfig).accounts.length,
			),
			20,
		);
	});

	it("more than one way set is refused, naming what was found; a server-wide setting is never another way", () => {
		withFile({ accounts: { work: fileAccount } }, (path) => {
			const pairs: [env: NodeJS.ProcessEnv, re: RegExp][] = [
				[
					{ IMAP_ACCOUNTS_FILE: path, ...numbered },
					/IMAP_ACCOUNTS_FILE and numbered account variables \(IMAP_1_HOST, IMAP_1_NAME, IMAP_1_PASSWORD, IMAP_1_USER, IMAP_2_HOST and 3 more\)\./,
				],
				[
					{ IMAP_ACCOUNTS_FILE: path, IMAP_HOST: "h" },
					/IMAP_ACCOUNTS_FILE and single-account variables \(IMAP_HOST\)\./,
				],
				[
					{ ...numbered, ALLOW_SEND: "false" },
					/numbered account variables \(.*\) and single-account variables \(ALLOW_SEND\)\./,
				],
				[
					{ IMAP_ACCOUNTS_FILE: path, ...numbered, EMAIL_FROM: "x" },
					/IMAP_ACCOUNTS_FILE and numbered account variables .* and single-account variables \(EMAIL_FROM\)/,
				],
			];
			for (const [env, re] of pairs) {
				const problems = validateConfig(loadConfig(env));
				assert.match(problems.join("\n"), /^Accounts are configured more than one way: /);
				assert.match(problems[0] as string, re);
				assert.doesNotMatch(problems.join("\n"), /pw-|imap\.(work|home)\.example/, "names only, never values");
			}
			assert.deepEqual(
				validateConfig(
					loadConfig({
						IMAP_ACCOUNTS_FILE: path,
						MAX_BODY_CHARS: "500",
						MAX_ATTACHMENT_BYTES: "100",
						IMAP_TOOLS: "read",
					}),
				),
				[],
			);
			assert.deepEqual(validateConfig(loadConfig({ ...numbered, MAX_BODY_CHARS: "500", IMAP_TOOLS: "read" })), []);
			assert.deepEqual(
				validateConfig(loadConfig({ IMAP_ACCOUNTS_FILE: path, IMAP_HOST: "  " })),
				[],
				"a blank variable is unset",
			);
		});
	});
});

describe("several accounts: the accounts file (B21)", () => {
	it("typed settings resolved with the variables' defaults", () => {
		withFile(
			{
				accounts: {
					work: {
						...fileAccount,
						IMAP_PORT: 1993,
						IMAP_TLS: false,
						ALLOW_SEND: true,
						SMTP_SAVE_SENT: "false",
						EMAIL_FROM: "u@x.example",
					},
					home: { ...fileAccount, IMAP_USER: "h" },
				},
			},
			(path) => {
				const config = loadConfig({ IMAP_ACCOUNTS_FILE: `  ${path} ` }) as ServerConfig;
				assert.equal(config.way, "file");
				assert.deepEqual(validateConfig(config), []);
				const [work, home] = config.accounts as [AccountConfig, AccountConfig];
				assert.deepEqual(
					[work.imap.port, work.imap.secure, work.allowSend, work.saveSent, work.imap.passCredential],
					[1993, false, true, "false", "imap-email-mcp-test-x"],
				);
				assert.deepEqual(
					[home.imap.port, home.imap.secure, home.allowSend, home.saveSent, home.imap.user],
					[993, true, false, "auto", "h"],
				);
				assert.equal(work.imap.pass, undefined, "no password until the credential is read");
			},
		);
		// A BOM is allowed, as in SIGNATURE_FILE.
		assert.deepEqual(fileProblems(`\uFEFF${JSON.stringify({ accounts: { work: fileAccount } })}`), []);
	});

	it("a password, an unknown or server-wide key, or a wrong type is refused naming the account and key", () => {
		const problems = fileProblems({
			accounts: {
				work: {
					...fileAccount,
					IMAP_PASSWORD: "secret-1",
					SMTP_PASSWORD: "secret-2",
					IMAP_HSOT: "x",
					MAX_BODY_CHARS: 500,
				},
				home: {
					...fileAccount,
					IMAP_PORT: "993",
					ALLOW_SEND: "true",
					IMAP_HOST: 7,
					EMAIL_FROM: null,
					ATTACHMENT_DIR: ["x"],
					IMAP_TLS: {},
				},
			},
		});
		assert.deepEqual(problems, [
			'account "work" (IMAP_ACCOUNTS_FILE): IMAP_PASSWORD is not allowed in the file (no passwords in it): set IMAP_PASSWORD_CREDENTIAL to a stored credential\'s name',
			'account "work" (IMAP_ACCOUNTS_FILE): SMTP_PASSWORD is not allowed in the file (no passwords in it): set SMTP_PASSWORD_CREDENTIAL to a stored credential\'s name',
			'account "work" (IMAP_ACCOUNTS_FILE): unknown setting "IMAP_HSOT"',
			'account "work" (IMAP_ACCOUNTS_FILE): unknown setting "MAX_BODY_CHARS" (MAX_BODY_CHARS is server-wide: set it once, as MAX_BODY_CHARS)',
			'account "home" (IMAP_ACCOUNTS_FILE): IMAP_HOST must be a string (got number)',
			'account "home" (IMAP_ACCOUNTS_FILE): IMAP_PORT must be a number (got string)',
			'account "home" (IMAP_ACCOUNTS_FILE): ALLOW_SEND must be a boolean (got string)',
			'account "home" (IMAP_ACCOUNTS_FILE): EMAIL_FROM must be a string (got null)',
			'account "home" (IMAP_ACCOUNTS_FILE): ATTACHMENT_DIR must be a string (got array)',
			'account "home" (IMAP_ACCOUNTS_FILE): IMAP_TLS must be a boolean (got object)',
		]);
		assert.doesNotMatch(problems.join("\n"), /secret-/, "a password in the file is never repeated");
	});

	it("a missing setting is reported as the account's, with the variables' checks", () => {
		assert.deepEqual(fileProblems({ accounts: { work: { IMAP_USER: "u", IMAP_PORT: 0 } } }), [
			'account "work" (IMAP_ACCOUNTS_FILE): Missing required settings: IMAP_HOST, IMAP_PASSWORD (or IMAP_PASSWORD_CREDENTIAL)',
			'account "work" (IMAP_ACCOUNTS_FILE): IMAP_PORT must be a positive whole number (got "0")',
		]);
	});

	it("a number must be a safe whole number: 1e21 is not a port (review finding 5)", () => {
		// The text '1e21' is a JSON number that String() writes as 1e+21, which the variables' check would take.
		assert.deepEqual(
			fileProblems(
				`{"accounts": {"work": {"IMAP_HOST": "h", "IMAP_USER": "u", "IMAP_PASSWORD_CREDENTIAL": "c", "IMAP_PORT": 1e21}}}`,
			),
			[
				'account "work" (IMAP_ACCOUNTS_FILE): IMAP_PORT must be a positive whole number of at most 9007199254740991 (got "1e+21")',
			],
		);
		// A negative or fractional one is not told a limit it is under (B21 N2): what config.ts says of "-1" or "1.5".
		for (const value of [1.5, -1.5, -1e21]) {
			assert.deepEqual(fileProblems({ accounts: { work: { ...fileAccount, SMTP_PORT: value } } }), [
				`account "work" (IMAP_ACCOUNTS_FILE): SMTP_PORT must be a positive whole number (got ${JSON.stringify(String(value))})`,
			]);
		}
		assert.deepEqual(fileProblems({ accounts: { work: { ...fileAccount, SEND_LIMIT: 1.5 } } }), [
			'account "work" (IMAP_ACCOUNTS_FILE): SEND_LIMIT must be 0 or a positive whole number (got "1.5")',
		]);
		for (const extra of [{ IMAP_PORT: 993 }, { SEND_LIMIT: 0 }])
			assert.deepEqual(fileProblems({ accounts: { work: { ...fileAccount, ...extra } } }), []);
	});

	it("a relative, missing, unreadable, oversized, non-UTF-8 or invalid file, or the wrong shape, is refused", () => {
		const only = (env: NodeJS.ProcessEnv): string[] => validateConfig(loadConfig(env));
		assert.deepEqual(only({ IMAP_ACCOUNTS_FILE: "accounts.json" }), [
			'IMAP_ACCOUNTS_FILE "accounts.json" must be an absolute path',
		]);
		const t = tempDir();
		try {
			const gone = join(t.dir, "gone.json");
			assert.deepEqual(only({ IMAP_ACCOUNTS_FILE: gone }), [`IMAP_ACCOUNTS_FILE "${gone}" does not exist`]);
			assert.deepEqual(only({ IMAP_ACCOUNTS_FILE: t.dir }), [`IMAP_ACCOUNTS_FILE "${t.dir}" is not a file`]);
			const big = join(t.dir, "big.json");
			writeFileSync(big, `{"accounts":{"work":${JSON.stringify(fileAccount)}}}${" ".repeat(1024 * 1024)}`);
			assert.match(only({ IMAP_ACCOUNTS_FILE: big }).join("\n"), /is \d+ bytes; the most is 1048576 \(1 MiB\)$/);
			const edge = join(t.dir, "edge.json");
			const body = `{"accounts":{"work":${JSON.stringify(fileAccount)}}}`;
			writeFileSync(edge, body + " ".repeat(1024 * 1024 - body.length));
			assert.deepEqual(only({ IMAP_ACCOUNTS_FILE: edge }), [], "exactly 1 MiB is allowed");
		} finally {
			t.done();
		}
		const strip = (problems: string[]): string[] => problems.map((p) => p.replace(/"[^"]*accounts\.json"/, "<file>"));
		assert.deepEqual(strip(fileProblems(Buffer.from([0x7b, 0xff, 0x7d]))), [
			"IMAP_ACCOUNTS_FILE <file> is not UTF-8 text",
		]);
		const invalid = strip(fileProblems('{"accounts": {"work": {"IMAP_HOST": "secret-value" "x"}}}'));
		assert.equal(invalid.length, 1);
		assert.match(
			invalid[0] as string,
			/^IMAP_ACCOUNTS_FILE <file> is not valid JSON( at (line \d+ column \d+|character \d+))?$/,
		);
		assert.doesNotMatch(
			invalid[0] as string,
			/secret-value/,
			"the parser's message, which may quote the file, is not shown",
		);
		for (const shape of [[], "x", null, { accounts: [] }, { accounts: "x" }, {}]) {
			assert.match(
				strip(fileProblems(JSON.stringify(shape)))[0] as string,
				/^IMAP_ACCOUNTS_FILE <file> must hold \{ "accounts": /,
				JSON.stringify(shape),
			);
		}
		assert.deepEqual(strip(fileProblems({ accounts: {}, other: 1 })), [
			'IMAP_ACCOUNTS_FILE <file>: unknown key "other" (the file holds only "accounts")',
		]);
		assert.deepEqual(strip(fileProblems({ accounts: {} })), ["IMAP_ACCOUNTS_FILE <file> lists no accounts"]);
		assert.deepEqual(strip(fileProblems({ accounts: { work: "x" } })), [
			'account "work" (IMAP_ACCOUNTS_FILE) must be an object of settings (got string)',
		]);
		const twice = `{"accounts": {"work": {"IMAP_HOST": "a", "IMAP_USER": "u", "IMAP_HOST": "b"}}}`;
		assert.deepEqual(strip(fileProblems(twice)), [
			'IMAP_ACCOUNTS_FILE <file>: the key "IMAP_HOST" appears twice in one object',
		]);
	});

	it("duplicateKey finds a repeated key at any depth, and none in strings, arrays or separate objects", () => {
		assert.equal(duplicateKey('{"a": 1, "b": {"a": 2}, "c": [{"a": 1}, {"a": 2}], "d": "\\"a\\": 1, \\"a\\""}'), null);
		assert.equal(duplicateKey('{"a": {"x": 1, "y": [1, "x"], "x": 2}}'), "x");
		assert.equal(duplicateKey('{"\\u0061": 1, "a": 2}'), "a", "keys compared as decoded");
		assert.equal(duplicateKey('[{"k": 1}, {"k": 1, "k": 2}]'), "k");
	});

	it("duplicateKey ends with the text when a string has no closing quote", () => {
		// In a process of its own, so a scan that never ends fails the test instead of hanging the run.
		const url = new URL("../src/lib/accounts.ts", import.meta.url).href;
		const texts = ['{"a', '"', '{"a": "b\\', '{"a": 1, "a": 2, "b'];
		const script = `import { duplicateKey } from ${JSON.stringify(url)};
			console.log(JSON.stringify(${JSON.stringify(texts)}.map((t) => duplicateKey(t))));`;
		const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
			encoding: "utf8",
			timeout: 20000,
		});
		assert.equal(run.error, undefined);
		assert.deepEqual(JSON.parse(run.stdout), [null, null, null, "a"]);
	});
});

describe("several accounts: the tool list (B21)", () => {
	it("a tool is listed when any account allows it, then narrowed by IMAP_TOOLS for the whole server", () => {
		const names = (env: Record<string, string>): string[] =>
			toolDefinitions(loadConfig({ ...numbered, ...env })).map((t) => t.name);
		assert.ok(!names({}).includes("send_email"));
		assert.ok(names({ IMAP_2_ALLOW_SEND: "true" }).includes("send_email"));
		assert.deepEqual(names({ IMAP_2_ALLOW_SEND: "true", IMAP_TOOLS: "send_email,list_folders" }).sort(), [
			"list_folders",
			"send_email",
		]);
		assert.ok(
			validateConfig(loadConfig({ ...numbered, IMAP_TOOLS: "send_email" })).includes(
				"IMAP_TOOLS: send_email needs ALLOW_SEND=true",
			),
		);
		assert.deepEqual(
			validateConfig(
				loadConfig({
					...numbered,
					IMAP_2_ALLOW_SEND: "true",
					IMAP_2_EMAIL_FROM: "h@x.example",
					IMAP_TOOLS: "send_email",
				}),
			),
			[],
		);
	});

	it("download_attachment states each account's MAX_RECEIVED_BYTES when they differ", () => {
		const tool = (env: Record<string, string>): ToolDefinition =>
			toolDefinitions(
				loadConfig({ ...numbered, IMAP_1_ATTACHMENT_DIR: "/a", IMAP_2_ATTACHMENT_DIR: "/b", ...env }),
			).find((t) => t.name === "download_attachment") as ToolDefinition;
		assert.match(
			tool({ IMAP_1_MAX_RECEIVED_BYTES: "100", IMAP_2_MAX_RECEIVED_BYTES: "200" }).description,
			/take received\/ over each account's MAX_RECEIVED_BYTES \(work: 100, home: 200 bytes\) or /,
		);
		assert.match(
			tool({ IMAP_1_MAX_RECEIVED_BYTES: "100", IMAP_2_MAX_RECEIVED_BYTES: "100" }).description,
			/take received\/ over 100 bytes \(MAX_RECEIVED_BYTES\) or /,
		);
	});

	// 2.3 review (omp F1): toolView carried no ignore list, so with several accounts the sentence was never shown.
	it("list_emails and search_emails explain IGNORE_SENDERS when any account has it", () => {
		const said = (env: Record<string, string>): boolean[] =>
			toolDefinitions(loadConfig({ ...numbered, ...env }))
				.filter((t) => t.name === "list_emails" || t.name === "search_emails")
				.map((t) => t.description.includes("The account's IGNORE_SENDERS"));
		assert.deepEqual(said({ IMAP_2_IGNORE_SENDERS: "noreply@" }), [true, true]);
		assert.deepEqual(said({}), [false, false]);
	});
});

describe("several accounts: attachment folders and signatures (B21)", () => {
	it("two accounts may not share or nest an ATTACHMENT_DIR", () => {
		const t = tempDir();
		try {
			const a = join(t.dir, "a");
			const inner = join(a, "inner");
			const b = join(t.dir, "b");
			mkdirSync(inner, { recursive: true });
			mkdirSync(b);
			const env = (d1: string, d2: string): NodeJS.ProcessEnv => ({
				...numbered,
				IMAP_1_ATTACHMENT_DIR: d1,
				IMAP_2_ATTACHMENT_DIR: d2,
			});
			assert.deepEqual(validateConfig(loadConfig(env(a, b))), []);
			for (const [d1, d2] of [
				[a, a],
				[a, inner],
				[inner, a],
				[a, `${inner}${sep}..`],
			] as const) {
				const problems = validateConfig(loadConfig(env(d1, d2)));
				assert.ok(
					problems.includes(
						`account "work" (IMAP_1_*) and account "home" (IMAP_2_*): ATTACHMENT_DIR "${d1}" and "${d2}" are the same folder or one is inside ` +
							"the other: give each account a folder of its own",
					),
					`${d1} ${d2}: ${problems.join("\n")}`,
				);
			}
			if (process.platform === "win32") {
				assert.equal(validateConfig(loadConfig(env(a, a.toUpperCase()))).length, 1, "without case on Windows");
			}
		} finally {
			t.done();
		}
	});

	it("a SIGNATURE_FILE inside another account's ATTACHMENT_DIR is refused at startup and at every compose", () => {
		const t = tempDir();
		try {
			const a = join(t.dir, "a");
			const b = join(t.dir, "b");
			mkdirSync(a);
			mkdirSync(b);
			const inB = join(b, "sig.txt");
			const outside = join(t.dir, "sig.txt");
			writeFileSync(inB, "Sig");
			writeFileSync(outside, "Sig");
			const env = (sig: string): NodeJS.ProcessEnv => ({
				...numbered,
				IMAP_1_ATTACHMENT_DIR: a,
				IMAP_1_SIGNATURE_FILE: sig,
				IMAP_2_ATTACHMENT_DIR: b,
			});
			assert.deepEqual(validateConfig(loadConfig(env(outside))), []);
			assert.ok(
				validateConfig(loadConfig(env(inB))).includes(
					`account "work" (IMAP_1_*): IMAP_1_SIGNATURE_FILE "${inB}" is inside another account's attachment folder; keep the signature outside every attachment folder`,
				),
			);
			const [work] = (loadConfig(env(outside)) as ServerConfig).accounts as [AccountConfig, AccountConfig];
			assert.deepEqual(work.otherAttachmentDirs, [b], "only the paths");
			assert.equal(readSignature(work), "Sig");
			// A signature that comes to be inside another account's folder later is refused when a message is composed.
			assert.throws(
				() => readSignature({ ...work, signatureFile: inB }),
				/^ConfigError: SIGNATURE_FILE is inside another account's attachment folder/,
			);
		} finally {
			t.done();
		}
	});

	it("prepareAttachments makes each account's folders, a problem named by its account", () => {
		const t = tempDir();
		try {
			const a = join(t.dir, "a");
			const b = join(t.dir, "b");
			mkdirSync(a);
			mkdirSync(b);
			const config = loadConfig({ ...numbered, IMAP_1_ATTACHMENT_DIR: a, IMAP_2_ATTACHMENT_DIR: b });
			assert.deepEqual(validateConfig(config), []);
			rmSync(b, { recursive: true });
			assert.deepEqual(prepareAttachments(config), [
				`account "home" (IMAP_2_*): IMAP_2_ATTACHMENT_DIR "${b}" does not exist`,
			]);
		} finally {
			t.done();
		}
	});

	it("each account has its own folder: one changed after startup is refused, also when it leads to the other's (B95)", async () => {
		const t = tempDir();
		const dirs = { work: join(t.dir, "work"), home: join(t.dir, "home") };
		for (const dir of Object.values(dirs)) mkdirSync(dir);
		const config = loadConfig({ ...numbered, IMAP_1_ATTACHMENT_DIR: dirs.work, IMAP_2_ATTACHMENT_DIR: dirs.home });
		const [work, home] = (config as ServerConfig).accounts as [AccountConfig, AccountConfig];
		const mcp = await connectConfig(config);
		try {
			assert.deepEqual([...validateConfig(config), ...prepareAttachments(config)], []);
			for (const [name, dir] of Object.entries(dirs)) writeFileSync(join(dir, "outbox", `${name}.txt`), name);
			const attach = (account: AccountConfig, name: string): string | undefined =>
				outboxAttachments(account, { attachments: [name] })?.[0]?.attachment.content.toString();
			assert.deepEqual([attach(work, "work.txt"), attach(home, "home.txt")], ["work", "home"]);

			renameSync(join(dirs.work, "outbox"), join(t.dir, "parked"));
			symlinkSync(join(dirs.home, "outbox"), join(dirs.work, "outbox"), "junction");
			const changed =
				/outbox\/ is no longer the folder the server started with \(outbox is a symbolic link or junction;/;
			assert.match((await call(mcp, "list_attachments", { account: "work" })).error, changed);
			assert.throws(() => attach(work, "home.txt"), changed);
			const listed = await call(mcp, "list_attachments", { account: "home" });
			assert.deepEqual(
				listed.outbox.map((f) => f.name),
				["home.txt"],
				JSON.stringify(listed),
			);
			assert.equal(attach(home, "home.txt"), "home");
		} finally {
			await mcp.close();
			t.done();
		}
	});
});

describe("several accounts: the accounts file's own safety (2.3 audit)", () => {
	// AC3: the file could sit in an account's outbox/ and be attached and mailed out, with every account's details.
	it("IMAP_ACCOUNTS_FILE inside any account's ATTACHMENT_DIR is refused at startup", () => {
		const t = tempDir();
		try {
			const att = join(t.dir, "att");
			mkdirSync(join(att, "outbox"), { recursive: true });
			for (const path of [join(att, "outbox", "accounts.json"), join(att, "accounts.json")]) {
				const json = { accounts: { work: { ...fileAccount, ATTACHMENT_DIR: att }, home: fileAccount } };
				writeFileSync(path, JSON.stringify(json));
				assert.deepEqual(validateConfig(loadConfig({ IMAP_ACCOUNTS_FILE: path })), [
					`IMAP_ACCOUNTS_FILE "${path}" is inside account "work" (IMAP_ACCOUNTS_FILE)'s ATTACHMENT_DIR "${att}": keep it outside ` +
						"every attachment folder, since a file there can be attached and mailed out",
				]);
				rmSync(path);
			}
			const outside = join(t.dir, "accounts.json");
			writeFileSync(outside, JSON.stringify({ accounts: { work: { ...fileAccount, ATTACHMENT_DIR: att } } }));
			assert.deepEqual(validateConfig(loadConfig({ IMAP_ACCOUNTS_FILE: outside })), []);
		} finally {
			t.done();
		}
	});

	it("the accounts file is never attached, even moved into outbox/ after startup", () => {
		const t = tempDir();
		try {
			const att = join(t.dir, "att");
			mkdirSync(join(att, "outbox"), { recursive: true });
			const path = join(t.dir, "accounts.json");
			writeFileSync(path, JSON.stringify({ accounts: { work: { ...fileAccount, ATTACHMENT_DIR: att } } }));
			const config = loadConfig({ IMAP_ACCOUNTS_FILE: path }) as ServerConfig;
			assert.deepEqual([...validateConfig(config), ...prepareAttachments(config)], []);
			const work = config.accounts[0] as AccountConfig;
			writeFileSync(join(att, "outbox", "note.txt"), "a note");
			assert.equal(outboxAttachments(work, { attachments: ["note.txt"] })?.[0]?.size, 6, "another file is attached");
			renameSync(path, join(att, "outbox", "accounts.json"));
			assert.throws(() => outboxAttachments(work, { attachments: ["accounts.json"] }), {
				message:
					"outbox/accounts.json is the accounts file (IMAP_ACCOUNTS_FILE), which is never attached; nothing was saved or sent",
			});
		} finally {
			t.done();
		}
	});

	// AC4: the file decides which host each stored password is sent to; anyone who can write it can redirect them.
	it("othersMayWrite: the file and every folder above it owned by this user or root, writable only by the owner", () => {
		type Stat = { uid: number; mode: number; isDirectory: () => boolean };
		const dir = (uid: number, mode: number): Stat => ({ uid, mode: 0o40000 | mode, isDirectory: () => true });
		const file = (uid: number, mode: number): Stat => ({ uid, mode: 0o100000 | mode, isDirectory: () => false });
		/** othersMayWrite on /home/me/cfg/accounts.json with these stats (uid 1000 is this user). */
		const check = ({
			f = file(1000, 0o600),
			cfg = dir(1000, 0o700),
			home = dir(1000, 0o755),
			up = dir(0, 0o755),
			root = dir(0, 0o755),
		}: { f?: Stat; cfg?: Stat; home?: Stat; up?: Stat; root?: Stat } = {}): ReturnType<typeof othersMayWrite> => {
			const stats: Record<string, Stat> = {
				"/home/me/cfg/accounts.json": f,
				"/home/me/cfg": cfg,
				"/home/me": home,
				"/home": up,
				"/": root,
			};
			return othersMayWrite("/home/me/cfg/accounts.json", {
				platform: "linux",
				uid: 1000,
				realpath: (p) => p,
				stat: (p) => stats[p] as Stat,
			});
		};
		assert.equal(check(), null);
		assert.equal(check({ f: file(0, 0o644) }), null, "root may own it");
		assert.deepEqual(check({ f: file(1000, 0o664) }), { problem: "is writable by group or others", at: null });
		assert.deepEqual(check({ f: file(1000, 0o606) }), { problem: "is writable by group or others", at: null });
		assert.deepEqual(check({ f: file(1001, 0o600) }), { problem: "is owned by another user", at: null });
		assert.deepEqual(check({ cfg: dir(1000, 0o770) }), {
			problem: "is writable by group or others",
			at: "/home/me/cfg",
		});
		assert.deepEqual(check({ home: dir(1001, 0o755) }), { problem: "is owned by another user", at: "/home/me" });
		assert.equal(check({ up: dir(0, 0o1777) }), null, "a sticky folder owned by root, as /tmp");
		assert.deepEqual(check({ up: dir(1001, 0o1777) }), { problem: "is owned by another user", at: "/home" });
		assert.deepEqual(
			check({ up: dir(0, 0o777) }),
			{ problem: "is writable by group or others", at: "/home" },
			"not sticky",
		);
		assert.deepEqual(
			check({ f: { ...file(1000, 0o1666) } }),
			{ problem: "is writable by group or others", at: null },
			"the sticky bit never excuses the file",
		);
		// The real path is checked, so a link to a safe-looking place is followed.
		const seen: string[] = [];
		othersMayWrite("/link", {
			platform: "darwin",
			uid: 1000,
			realpath: () => "/home/me/cfg/accounts.json",
			stat: (p) => (
				seen.push(p),
				p === "/" || p === "/home" ? dir(0, 0o755) : p.endsWith(".json") ? file(1000, 0o600) : dir(1000, 0o700)
			),
		});
		assert.deepEqual(seen, ["/home/me/cfg/accounts.json", "/home/me/cfg", "/home/me", "/home", "/"]);
		// 2.3 review (omp note 2): the folders that hold the link count too, as someone who may write one can swap the link.
		const viaLink = (shared: Stat): ReturnType<typeof othersMayWrite> =>
			othersMayWrite("/shared/in/link", {
				platform: "linux",
				uid: 1000,
				realpath: (p) => (p === "/shared/in/link" ? "/home/me/cfg/accounts.json" : p),
				stat: (p) =>
					p === "/shared"
						? shared
						: p === "/" || p === "/home"
							? dir(0, 0o755)
							: p.endsWith(".json")
								? file(1000, 0o600)
								: dir(1000, 0o700),
			});
		assert.equal(viaLink(dir(0, 0o755)), null);
		assert.equal(viaLink(dir(0, 0o1777)), null, "a sticky folder owned by root");
		assert.deepEqual(viaLink(dir(0, 0o777)), { problem: "is writable by group or others", at: "/shared" });
		assert.deepEqual(viaLink(dir(1001, 0o755)), { problem: "is owned by another user", at: "/shared" });
		// Windows has no such modes; a missing file is left to the read's own error.
		assert.equal(othersMayWrite("C:\\x", { platform: "win32", uid: 0, stat: () => file(1, 0o666) }), null);
		assert.equal(
			othersMayWrite("/missing", {
				platform: "linux",
				uid: 1000,
				realpath: () => {
					throw Object.assign(new Error("x"), { code: "ENOENT" });
				},
			}),
			null,
		);
	});

	it(
		"on Linux and macOS, an accounts file writable by group or others, or in such a folder, is refused at startup",
		{ skip: process.platform === "win32" && "POSIX modes only" },
		() => {
			const t = tempDir();
			try {
				const cfg = join(t.dir, "cfg");
				mkdirSync(cfg, { mode: 0o700 });
				const path = join(cfg, "accounts.json");
				writeFileSync(path, JSON.stringify({ accounts: { work: fileAccount } }), { mode: 0o600 });
				chmodSync(path, 0o600);
				assert.deepEqual(validateConfig(loadConfig({ IMAP_ACCOUNTS_FILE: path })), []);
				chmodSync(path, 0o620);
				const advice =
					"only your user (or root) may own it and every folder above it, and only the owner may write them (chmod go-w)";
				assert.deepEqual(validateConfig(loadConfig({ IMAP_ACCOUNTS_FILE: path })), [
					`IMAP_ACCOUNTS_FILE "${path}" is writable by group or others; someone else could point its accounts at their own server: ${advice}`,
				]);
				chmodSync(path, 0o600);
				chmodSync(cfg, 0o777);
				assert.deepEqual(validateConfig(loadConfig({ IMAP_ACCOUNTS_FILE: path })), [
					`IMAP_ACCOUNTS_FILE "${path}": the folder "${realpathSync(cfg)}" above it is writable by group or others; someone else could point its accounts at their own server: ${advice}`,
				]);
				chmodSync(cfg, 0o700);
				// 2.3 review: a link to the safe file, in a folder others may write, is refused (they could swap the link).
				const shared = join(t.dir, "shared");
				mkdirSync(shared, { mode: 0o700 });
				const link = join(shared, "accounts.json");
				symlinkSync(path, link);
				assert.deepEqual(validateConfig(loadConfig({ IMAP_ACCOUNTS_FILE: link })), []);
				chmodSync(shared, 0o777);
				assert.deepEqual(validateConfig(loadConfig({ IMAP_ACCOUNTS_FILE: link })), [
					`IMAP_ACCOUNTS_FILE "${link}": the folder "${realpathSync(shared)}" above it is writable by group or others; someone else could point its accounts at their own server: ${advice}`,
				]);
				chmodSync(shared, 0o700);
			} finally {
				t.done();
			}
		},
	);
});

/** An account's servers, its attachment folder if it has one, and what else sets it apart. */
type AccountSetup = {
	imap: AccountImap;
	smtp: CapturingSmtp;
	dir?: string;
	user: string;
	from: string;
	extra: Record<string, boolean>;
};

/** Each account's settings by their single-account names (typed, as an accounts file holds them). */
function accountSettings({ imap, smtp, dir, user, from, extra }: AccountSetup): Record<string, unknown> {
	return {
		IMAP_HOST: "127.0.0.1",
		IMAP_PORT: imap.port,
		IMAP_TLS: false,
		IMAP_REQUIRE_TLS: false,
		IMAP_USER: user,
		EMAIL_FROM: from,
		SMTP_HOST: "127.0.0.1",
		SMTP_PORT: smtp.port,
		SMTP_SECURE: false,
		SMTP_REQUIRE_TLS: false,
		SMTP_SAVE_SENT: "true",
		...(dir ? { ATTACHMENT_DIR: dir } : {}),
		...extra,
	};
}

for (const way of ["numbered", "file"]) {
	describe(`two accounts end to end, ${way} configuration (B21)`, () => {
		let work: AccountImap;
		let home: AccountImap;
		let smtpWork: CapturingSmtp;
		let smtpHome: CapturingSmtp;
		let dirs: TempDir;
		let mcp: Client;
		let config: ServerConfig;
		const creds: Record<string, string> = {};

		before(async () => {
			work = await accountImap("gmail", "alice", `pw-a-${randomUUID()}`);
			home = await accountImap("plain", "bob", `pw-b-${randomUUID()}`);
			smtpWork = await startSmtp();
			smtpHome = await startSmtp();
			dirs = tempDir();
			const workDir = join(dirs.dir, "work");
			mkdirSync(workDir);
			const workSettings = accountSettings({
				imap: work,
				smtp: smtpWork,
				dir: workDir,
				user: "alice",
				from: "Alice <alice@work.example>",
				extra: { ALLOW_SEND: true, ALLOW_PERMANENT_DELETE: true },
			});
			const homeSettings = accountSettings({
				imap: home,
				smtp: smtpHome,
				user: "bob",
				from: "Bob <bob@home.example>",
				extra: {},
			});
			const { alice } = work.server.users as { alice: { password: string } };
			const { bob } = home.server.users as { bob: { password: string } };
			const passwords = { work: alice.password, home: bob.password };
			if (way === "numbered") {
				const env: Record<string, string> = {};
				for (const [n, name, settings] of [
					[1, "work", workSettings],
					[2, "home", homeSettings],
				] as const) {
					env[`IMAP_${n}_NAME`] = name;
					for (const [k, v] of Object.entries(settings))
						env[`IMAP_${n}_${k.startsWith("IMAP_") ? k.slice(5) : k}`] = String(v);
					env[`IMAP_${n}_PASSWORD`] = passwords[name];
				}
				config = loadConfig(env) as ServerConfig;
			} else {
				// No password in the file: credential names, read here by a stand-in for the store (as index.ts reads them).
				const accounts: Record<string, unknown> = {};
				for (const [name, settings] of [
					["work", workSettings],
					["home", homeSettings],
				] as const) {
					const credential = `imap-email-mcp-test-${randomUUID()}`;
					creds[credential] = passwords[name];
					accounts[name] = { ...settings, IMAP_PASSWORD_CREDENTIAL: credential };
				}
				const path = join(dirs.dir, "accounts.json");
				writeFileSync(path, JSON.stringify({ accounts }));
				config = loadConfig({ IMAP_ACCOUNTS_FILE: path }) as ServerConfig;
			}
			assert.deepEqual(validateConfig(config), []);
			for (const account of config.accounts) {
				await resolvePasswords(account, {
					read: async (name) =>
						Object.hasOwn(creds, name) ? (creds[name] as string) : Promise.reject(new Error("no such credential")),
				});
			}
			assert.deepEqual(prepareAttachments(config), []);
			mcp = await connectConfig(config);
		});
		// Everything started is stopped even when `before` failed part way, so a failing run ends instead of hanging.
		after(async () => {
			await mcp?.close();
			for (const s of [work, home, smtpWork, smtpHome].filter(Boolean))
				await new Promise<void>((resolve) => s.server.close(resolve));
			dirs?.done();
		});

		/** `fn`'s call reached only `target`'s IMAP server (at least once) and never the other's. */
		async function only<T>(target: AccountImap, fn: () => Promise<T>): Promise<T> {
			const other = target === work ? home : work;
			const before = [target.connections, other.connections] as const;
			const out = await fn();
			assert.ok(target.connections > before[0], "the account's own server was used");
			assert.equal(other.connections, before[1], "the other account's server was never reached");
			return out;
		}

		it("every tool takes account: required, the names as an enum, saying which accounts allow what", async () => {
			const tools = (await mcp.listTools()).tools as ListedTool[];
			const names = tools.map((t) => t.name).sort();
			assert.deepEqual(
				names,
				toolDefinitions(config)
					.map((t) => t.name)
					.sort(),
			);
			for (const name of ["send_email", "send_draft", "list_attachments", "download_attachment", "save_email"] as const)
				assert.ok(names.includes(name), `${name}: allowed by work, so listed`);
			for (const tool of tools) {
				const prop = tool.inputSchema.properties.account;
				// The read tools that take several accounts (B22) take "all" or a list as well; test/multiread.test.ts pins them.
				const one = ["list_folders", "list_emails", "search_emails", "sender_stats", "check_account"].includes(
					tool.name,
				)
					? prop.anyOf[0]
					: prop;
				assert.deepEqual([one.type, one.enum.filter((n) => n !== "all")], ["string", ["work", "home"]], tool.name);
				assert.ok(tool.inputSchema.required.includes("account"), tool.name);
				assert.match(
					prop.description,
					/Sending \(ALLOW_SEND\): work\. Permanent delete \(ALLOW_PERMANENT_DELETE\): work\. Attachments \(ATTACHMENT_DIR\): work\./,
				);
			}
			assert.ok(
				tools.find((t) => t.name === "delete_email")?.inputSchema.properties.permanent,
				"permanent is offered: work allows it",
			);
		});

		it("account missing, unknown or not a string is refused, listing the names, before any connection", async () => {
			const before = [work.connections, home.connections];
			assert.equal(
				(await call(mcp, "list_folders")).error,
				"Error: account is required: this server has several accounts (work, home)",
			);
			assert.equal(
				(await call(mcp, "list_emails", { account: null })).error,
				"Error: account is required: this server has several accounts (work, home)",
			);
			assert.equal(
				(await call(mcp, "list_folders", { account: "office" })).error,
				'Error: Unknown account "office": the accounts are work, home',
			);
			// "all" and a list are only for list_folders, list_emails, search_emails, sender_stats and check_account (B22, test/multiread.test.ts).
			assert.match(
				(await call(mcp, "list_drafts", { account: "all" })).error,
				/^Error: list_drafts takes one account, not "all" or a list/,
			);
			assert.equal(
				(await call(mcp, "list_folders", { account: "WORK" })).error,
				'Error: Unknown account "WORK": the accounts are work, home',
			);
			assert.match(
				(await call(mcp, "list_drafts", { account: ["work"] })).error,
				/^Error: list_drafts takes one account, not "all" or a list/,
			);
			assert.equal(
				(await call(mcp, "list_folders", { account: { name: "work" } })).error,
				"Error: Unknown account of type object: the accounts are work, home",
			);
			assert.equal(
				(await call(mcp, "list_folders", { account: "x".repeat(100) })).error,
				`Error: Unknown account "${"x".repeat(40)}...": the accounts are work, home`,
			);
			// Cut between characters, never in the middle of an emoji.
			assert.equal(
				(await call(mcp, "list_folders", { account: `${"x".repeat(39)}📧📧` })).error,
				`Error: Unknown account "${"x".repeat(39)}📧...": the accounts are work, home`,
			);
			assert.equal(
				(await call(mcp, "list_folders", { account: "__proto__" })).error,
				'Error: Unknown account "__proto__": the accounts are work, home',
			);
			assert.deepEqual([work.connections, home.connections], before);
		});

		it("read: each account's own mailbox, with account in the result", async () => {
			const workFolders = await only(work, () => call(mcp, "list_folders", { account: "work" }));
			assert.equal(workFolders.account, "work");
			assert.ok(workFolders.folders.some((f) => f.path === "[Gmail]/Sent Mail"));
			const homeFolders = await only(home, () => call(mcp, "list_folders", { account: "home" }));
			assert.equal(homeFolders.account, "home");
			assert.ok(homeFolders.folders.some((f) => f.path === "INBOX.Sent"));
			const listed = await only(home, () => call(mcp, "list_emails", { account: "home", limit: 2 }));
			assert.equal(listed.account, "home");
			assert.equal(listed.messages.length, 2);
			const email = await only(work, () => call(mcp, "get_email", { account: "work", uid: 3 }));
			assert.deepEqual([email.account, email.subject], ["work", "Message 3"]);
			const found = await only(home, () => call(mcp, "search_emails", { account: "home", subject: "Message 12" }));
			assert.equal(found.account, "home");
			assert.deepEqual(
				found.messages.map((m) => m.subject),
				["Message 12"],
			);
			const thread = await only(work, () => call(mcp, "get_thread", { account: "work", uid: 1 }));
			assert.equal(thread.account, "work");
			assert.ok(!thread.error);
		});

		it("organise: a change in one account's mailbox leaves the other's alone", async () => {
			const marked = await only(home, () => call(mcp, "mark_email", { account: "home", uid: 1, seen: true }));
			assert.equal(marked.account, "home");
			assert.ok(!marked.error, JSON.stringify(marked));
			assert.ok((await inspect(home.port, "INBOX")).find((m) => m.uid === 1)?.flags.includes("\\Seen"));
			const same = (await inspect(work.port, "INBOX")).find((m) => m.uid === 1) as InspectedMessage;
			assert.ok(!same.flags.includes("\\Seen"));
			const moved = await only(work, () =>
				call(mcp, "move_email", { account: "work", uid: 7, target_folder: "Archive" }),
			);
			assert.equal(moved.account, "work");
			assert.equal((await inspect(work.port, "Archive")).length, 1);
			assert.equal((await inspect(home.port, "INBOX.Archive")).length, 0);
			assert.ok((await inspect(home.port, "INBOX")).some((m) => m.uid === 7));
			const trashed = await only(home, () => call(mcp, "delete_email", { account: "home", uid: 9 }));
			assert.equal(trashed.account, "home");
			assert.equal((await inspect(home.port, "INBOX.Trash")).length, 1);
		});

		it("permanent delete for an account without ALLOW_PERMANENT_DELETE is refused while another has it, nothing done", async () => {
			const before = [work.connections, home.connections];
			const res = await call(mcp, "delete_email", { account: "home", uid: 11, permanent: true });
			assert.equal(
				res.error,
				'Error: Permanent deletion is not allowed for account "home" (its ALLOW_PERMANENT_DELETE is off); accounts that allow it: work. Nothing was deleted.',
			);
			assert.deepEqual([work.connections, home.connections], before, "no connection");
			assert.ok((await inspect(home.port, "INBOX")).some((m) => m.uid === 11));
			const gone = await only(work, () => call(mcp, "delete_email", { account: "work", uid: 11, permanent: true }));
			assert.deepEqual([gone.account, gone.deleted], ["work", true]);
		});

		it("drafts: saved in the account's own Drafts, From its own address", async () => {
			const draft = await only(home, () =>
				call(mcp, "create_draft", { account: "home", to: "x@example.com", subject: "home draft", body: "b" }),
			);
			assert.equal(draft.account, "home");
			const saved = (await inspect(home.port, "INBOX.Drafts")).find((m) => m.parsed.subject === "home draft");
			assert.equal(saved?.parsed.from?.value[0]?.address, "bob@home.example");
			assert.equal((await inspect(work.port, "[Gmail]/Drafts")).length, 0);
			const drafts = await only(work, () => call(mcp, "list_drafts", { account: "work" }));
			assert.deepEqual([drafts.account, drafts.messages.length], ["work", 0]);
			const homeDrafts = await only(home, () => call(mcp, "list_drafts", { account: "home" }));
			const uid = homeDrafts.messages.find((m) => m.subject === "home draft")?.uid;
			const got = await only(home, () => call(mcp, "get_draft", { account: "home", uid }));
			assert.deepEqual([got.account, got.subject], ["home", "home draft"]);
			const updated = await only(home, () =>
				call(mcp, "update_draft", { account: "home", uid, subject: "home draft 2" }),
			);
			assert.ok(!updated.error, JSON.stringify(updated));
			assert.equal(updated.account, "home");
		});

		it("send: through the account's own SMTP server; an account without ALLOW_SEND is refused, nothing sent, the tool still listed", async () => {
			const before = [work.connections, home.connections];
			const refused = await call(mcp, "send_email", { account: "home", to: "x@example.com", subject: "s", body: "b" });
			assert.equal(
				refused.error,
				'Error: Sending is not allowed for account "home" (its ALLOW_SEND is off); accounts that can send: work. Nothing was sent.',
			);
			assert.match(
				(await call(mcp, "send_draft", { account: "home", uid: 1 })).error,
				/^Error: Sending is not allowed for account "home"/,
			);
			assert.deepEqual([work.connections, home.connections], before);
			assert.deepEqual([smtpWork.received.length, smtpHome.received.length], [0, 0]);
			assert.ok((await mcp.listTools()).tools.some((t) => t.name === "send_email"));
			const sent = await only(work, () =>
				call(mcp, "send_email", { account: "work", to: "x@example.com", subject: "from work", body: "b" }),
			);
			assert.equal(sent.account, "work");
			assert.ok(!sent.error, JSON.stringify(sent));
			assert.deepEqual([smtpWork.received.length, smtpHome.received.length], [1, 0]);
			assert.equal((smtpWork.received[0]?.envelope.mailFrom as SMTPServerAddress).address, "alice@work.example");
		});

		it("attachments: the account's own folder; an account without ATTACHMENT_DIR is refused, also for attachments in a draft", async () => {
			writeFileSync(join(dirs.dir, "work", "outbox", "report.txt"), "data");
			const listed = await call(mcp, "list_attachments", { account: "work" });
			assert.equal(listed.account, "work");
			assert.deepEqual(
				listed.outbox.map((f) => f.name),
				["report.txt"],
			);
			const before = [work.connections, home.connections];
			const message =
				'Error: Attachments are not set up for account "home" (it has no ATTACHMENT_DIR); accounts with attachments: work. Nothing was done.';
			assert.equal((await call(mcp, "list_attachments", { account: "home" })).error, message);
			assert.equal((await call(mcp, "download_attachment", { account: "home", uid: 1 })).error, message);
			assert.equal(
				(
					await call(mcp, "create_draft", {
						account: "home",
						to: "x@example.com",
						subject: "s",
						body: "b",
						attachments: ["report.txt"],
					})
				).error,
				message,
			);
			assert.equal((await call(mcp, "update_draft", { account: "home", uid: 1, attachments: [] })).error, message);
			assert.deepEqual([work.connections, home.connections], before);
			const draft = await only(work, () =>
				call(mcp, "create_draft", {
					account: "work",
					to: "x@example.com",
					subject: "with file",
					body: "b",
					attachments: ["report.txt"],
				}),
			);
			assert.equal(draft.account, "work");
			assert.ok(!draft.error, JSON.stringify(draft));
			const downloaded = await only(work, () =>
				call(mcp, "download_attachment", { account: "work", uid: draft.uid, folder: "[Gmail]/Drafts" }),
			);
			assert.equal(downloaded.account, "work");
			// Its list is in result, not folders (review finding 1): only list_folders' list is in folders.
			assert.ok(!Object.hasOwn(downloaded, "folders"), JSON.stringify(downloaded));
			assert.ok(Array.isArray(downloaded.result), JSON.stringify(downloaded));
			assert.deepEqual(
				downloaded.result.map((a) => a.filename),
				["report.txt"],
			);
			assert.match(downloaded.result[0]?.saved_as as string, /^received\/report/);
		});

		it("each server saw only its own account's user", () => {
			assert.ok(work.logins.length > 0 && home.logins.length > 0);
			for (const line of work.logins) assert.doesNotMatch(line, /bob/, line);
			for (const line of home.logins) assert.doesNotMatch(line, /alice/, line);
			assert.ok(work.logins.some((l) => /alice/.test(l)) && home.logins.some((l) => /bob/.test(l)));
		});
	});
}

describe("one account (B21)", () => {
	let imap: MockImapServer;
	before(async () => {
		imap = await startImap("gmail");
	});
	after(async () => {
		await new Promise<void>((resolve) => imap.close(resolve));
	});

	it('the single account is "default": account may be left out or named, nothing else', async () => {
		const mcp = await connectMcp(envFor(imap.address().port));
		try {
			const plain = await call(mcp, "list_emails", { limit: 1 });
			assert.equal(plain.account, undefined, "the result is today's");
			assert.deepEqual(await call(mcp, "list_emails", { limit: 1, account: "default" }), plain);
			assert.equal(
				(await call(mcp, "list_emails", { account: "work" })).error,
				'Error: Unknown account "work": the accounts are default',
			);
			for (const tool of (await mcp.listTools()).tools as ListedTool[])
				assert.equal(tool.inputSchema.properties.account, undefined, tool.name);
		} finally {
			await mcp.close();
		}
	});

	it("one numbered account: the same tools and results as the single account, under its own name", async () => {
		const single = envFor(imap.address().port, { ALLOW_SEND: "true", SMTP_PORT: "1" });
		const one: Record<string, string> = { IMAP_1_NAME: "work" };
		for (const [k, v] of Object.entries(single)) one[`IMAP_1_${k.startsWith("IMAP_") ? k.slice(5) : k}`] = v;
		const a = await connectMcp(single);
		const b = await connectMcp(one);
		try {
			assert.deepEqual((await b.listTools()).tools, (await a.listTools()).tools);
			assert.deepEqual(await call(b, "list_emails", { limit: 3 }), await call(a, "list_emails", { limit: 3 }));
			assert.deepEqual(
				await call(b, "list_emails", { limit: 3, account: "work" }),
				await call(a, "list_emails", { limit: 3 }),
			);
			assert.equal(
				(await call(b, "list_emails", { account: "default" })).error,
				'Error: Unknown account "default": the accounts are work',
			);
		} finally {
			await a.close();
			await b.close();
		}
	});
});

/** index.ts started with `settings` (nothing inherited); stdin closed once it runs; resolves { code, stderr }. */
function startIndex(settings: Record<string, string>): Promise<{ code: number | null; stderr: string }> {
	const child = spawn(process.execPath, [INDEX_PATH], {
		env: indexEnv(settings),
		stdio: ["pipe", "pipe", "pipe"],
	});
	let stderr = "";
	child.stderr.on("data", (d) => {
		stderr += d;
		if (/running on stdio/.test(stderr)) child.stdin.end();
	});
	const guard = setTimeout(() => child.kill(), 60000);
	return new Promise((resolve) =>
		child.on("exit", (code) => {
			clearTimeout(guard);
			resolve({ code, stderr });
		}),
	);
}

describe("startup with several accounts (B21, index.js)", () => {
	let imap: MockImapServer;
	let connections = 0;
	before(async () => {
		imap = await startImap("gmail");
		imap.server.on("connection", () => connections++);
	});
	after(async () => {
		await new Promise<void>((resolve) => imap.close(resolve));
	});
	const account = (n: number, name: string, extra: Record<string, string> = {}): Record<string, string> => ({
		[`IMAP_${n}_NAME`]: name,
		[`IMAP_${n}_HOST`]: "127.0.0.1",
		[`IMAP_${n}_PORT`]: String(imap.address().port),
		[`IMAP_${n}_TLS`]: "false",
		[`IMAP_${n}_REQUIRE_TLS`]: "false",
		[`IMAP_${n}_USER`]: "testuser",
		...extra,
	});

	it("the startup message lists every account and what each enables", async () => {
		const t = tempDir();
		try {
			const started = await startIndex({
				...account(1, "work", {
					IMAP_1_PASSWORD: "testpass",
					IMAP_1_ALLOW_SEND: "true",
					IMAP_1_EMAIL_FROM: "w@x.example",
					IMAP_1_ATTACHMENT_DIR: t.dir,
				}),
				...account(2, "home", { IMAP_2_PASSWORD: "testpass" }),
			});
			assert.equal(started.code, 0, started.stderr);
			assert.match(
				started.stderr,
				/running on stdio, 2 accounts: work \(enabled: send, attachments\), home \(send and permanent delete disabled\)$/m,
			);
			assert.ok(!started.stderr.includes("testpass"));
		} finally {
			t.done();
		}
	});

	it("a credential problem in the second account stops the server, named, before any account is used", async () => {
		const before = connections;
		const missing = `imap-email-mcp-test-missing-${randomUUID()}`;
		const started = await startIndex({
			...account(1, "work", { IMAP_1_PASSWORD: "testpass" }),
			...account(2, "home", { IMAP_2_PASSWORD_CREDENTIAL: missing }),
		});
		assert.equal(started.code, 1, started.stderr);
		assert.match(
			started.stderr,
			new RegExp(
				`^account "home" \\(IMAP_2_\\*\\): IMAP_2_PASSWORD_CREDENTIAL: Could not read the credential "${missing}"`,
				"m",
			),
		);
		assert.doesNotMatch(started.stderr, /running on stdio/);
		assert.equal(connections, before, "no account's server was reached");
	});

	it("every account's settings are checked before any password is read", async () => {
		const missing = `imap-email-mcp-test-missing-${randomUUID()}`;
		const started = await startIndex({
			...account(1, "work", { IMAP_1_PASSWORD_CREDENTIAL: missing }),
			...account(2, "home", { IMAP_2_PASSWORD: "testpass", IMAP_2_HOST: "" }),
		});
		assert.equal(started.code, 1, started.stderr);
		assert.match(
			started.stderr,
			/^account "home" \(IMAP_2_\*\): Missing required environment variables: IMAP_2_HOST$/m,
		);
		assert.doesNotMatch(started.stderr, /Could not read the credential/, "the first account's credential was not read");
	});

	it("two ways set stops the server", async () => {
		const started = await startIndex({ ...account(1, "work", { IMAP_1_PASSWORD: "testpass" }), IMAP_USER: "u" });
		assert.equal(started.code, 1, started.stderr);
		assert.match(
			started.stderr,
			/^Accounts are configured more than one way: numbered account variables \(.*\) and single-account variables \(IMAP_USER\)/m,
		);
	});
});
