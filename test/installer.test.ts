// B110: the installer for Claude Desktop: what is in the file, the form, and the server started from it as Claude Desktop does.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, inflateRawSync } from "node:zlib";
import { collectFiles, createZip, getInstallerName } from "../scripts/build-installer.js";
import { rewriteSpecifiers } from "../scripts/fix-dts-imports.js";
import { ACCOUNT_SETTINGS, SERVER_WIDE_SETTINGS } from "../src/lib/accounts.ts";
import { loadConfig } from "../src/lib/config.ts";
import { VERSION } from "../src/lib/constants.ts";
import { toolDefinitions } from "../src/lib/server.ts";
import { indexEnv } from "./support/mcp.ts";

/** A field of the form. */
type Field = { type: string; title: string; description: string; sensitive?: boolean; default: string | boolean };

/** The installer's manifest, as far as these tests read it. */
type Manifest = {
	version: string;
	server: { entry_point: string; mcp_config: { command: string; args: string[]; env: Record<string, string> } };
	compatibility: { runtimes: { node: string } };
	user_config: Record<string, Field>;
};

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
	version: string;
	engines: { node: string };
};

const folder = mkdtempSync(join(tmpdir(), "installer-test-"));
after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));

/** Makes what `npm pack` packs, with dist/ made from src/ as it is now, so that an old build can't stand in for it. */
function packServer(): string {
	const packed = join(folder, "packed");
	for (const name of ["package.json", "LICENSE"]) cpSync(join(ROOT, name), join(packed, name), { recursive: true });
	for (const path of readdirSync(join(ROOT, "src"), { recursive: true, encoding: "utf8" })) {
		if (!path.endsWith(".ts")) continue;
		const file = join(packed, "dist", path.replace(/\.ts$/, ".js"));
		mkdirSync(dirname(file), { recursive: true });
		const code = stripTypeScriptTypes(readFileSync(join(ROOT, "src", path), "utf8"));
		writeFileSync(file, rewriteSpecifiers(code).text);
	}
	// Neither is run, so neither goes in.
	writeFileSync(join(packed, "dist", "index.d.ts"), "");
	writeFileSync(join(packed, "dist", "index.js.map"), "");
	return packed;
}

/** Reads a zip by its directory, as an unpacking program does: each file's path, content and mode. */
function readZip(zip: Buffer): Map<string, { content: Buffer; mode: number }> {
	const end = zip.length - 22;
	assert.equal(zip.toString("latin1", end, end + 4), "PK\x05\x06");
	const files = new Map<string, { content: Buffer; mode: number }>();
	let at = zip.readUInt32LE(end + 16);
	for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
		assert.equal(zip.toString("latin1", at, at + 4), "PK\x01\x02");
		const [crc, packed, size] = [16, 20, 24].map((offset) => zip.readUInt32LE(at + offset)) as [number, number, number];
		const nameLength = zip.readUInt16LE(at + 28);
		const path = zip.toString("utf8", at + 46, at + 46 + nameLength);
		const start = zip.readUInt32LE(at + 42);
		assert.equal(zip.toString("latin1", start, start + 4), "PK\x03\x04");
		assert.equal(zip.toString("utf8", start + 30, start + 30 + zip.readUInt16LE(start + 26)), path);
		// The file's own header says the same as the directory, from the version to the lengths.
		assert.deepEqual(zip.subarray(start + 4, start + 30), zip.subarray(at + 6, at + 32));
		const data = start + 30 + nameLength;
		const content = inflateRawSync(zip.subarray(data, data + packed));
		assert.deepEqual([content.length, crc32(content)], [size, crc], path);
		files.set(path, { content, mode: zip.readUInt32LE(at + 38) >>> 16 });
		at += 46 + nameLength;
	}
	assert.equal(at, end, "nothing between the directory and the end");
	return files;
}

const packed = packServer();
const zip = createZip(collectFiles(packed));
const files = readZip(zip);
const manifest = JSON.parse(String(files.get("manifest.json")?.content)) as Manifest;

/** What Claude Desktop gives the server for a form with these fields filled in: every other one has its default. */
const fillIn = (form: Record<string, string | boolean>): Record<string, string> =>
	Object.fromEntries(
		Object.entries(manifest.server.mcp_config.env).map(([name, value]) => [
			name,
			value.replace(/^\$\{user_config\.(\w+)\}$/, (reference, key: string) =>
				String(form[key] ?? manifest.user_config[key]?.default ?? reference),
			),
		]),
	);

describe("the installer's file (B110)", () => {
	it("holds the form, the start file, the server and the packages of the lock file, and nothing else", () => {
		const { packages } = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8")) as {
			packages: Record<string, { dev?: boolean; version: string }>;
		};
		const needed = Object.keys(packages).filter((path) => path && !packages[path]?.dev);
		const holds = new Map<string, string[]>();
		for (const path of files.keys()) {
			// The longest path in the lock file that it is below: a package can have packages of its own.
			const owner = needed
				.filter((name) => path.startsWith(`server/${name}/`))
				.sort((a, b) => a.length - b.length)
				.at(-1);
			if (owner) holds.set(owner, [...(holds.get(owner) ?? []), path.slice(`server/${owner}/`.length)]);
			else assert.match(path, /^(?:manifest\.json|server\/(?:start\.js|package\.json|LICENSE|dist\/[\w/]+\.js))$/);
			assert.doesNotMatch(path, /\.(?:ts|cts|mts|map)$/);
			assert.doesNotMatch(path, /\/\.bin\/|\.\.|\\/);
		}
		assert.deepEqual([...holds.keys()].sort(), needed.sort());
		// Every file of each package that Node.js can use, data too: a package can read one that no test here gets to.
		for (const [owner, paths] of holds) {
			const onDisk = readdirSync(join(ROOT, owner), { recursive: true, withFileTypes: true })
				.filter((entry) => entry.isFile())
				.map((entry) => relative(join(ROOT, owner), join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
				.filter((path) => !/(?:^|\/)node_modules\/|\.(?:ts|cts|mts|map)$/.test(path));
			assert.deepEqual(paths.sort(), onDisk.sort(), owner);
		}
		for (const [path, { mode }] of files) assert.equal(mode, 0o100644, path);
	});

	it("is the same file each time, whatever the order the files were found in", () => {
		assert.deepEqual(createZip(new Map([...collectFiles(packed)].reverse())), zip);
	});

	it("isn't made from packages of another version than the lock file's", () => {
		const root = join(folder, "stale");
		mkdirSync(join(root, "node_modules", "a"), { recursive: true });
		cpSync(join(ROOT, "installer"), join(root, "installer"), { recursive: true });
		writeFileSync(join(root, "node_modules", "a", "package.json"), '{ "version": "1.0.1" }');
		const lock = (version: string): void =>
			writeFileSync(
				join(root, "package-lock.json"),
				JSON.stringify({
					packages: {
						"": {},
						"node_modules/a": { version },
						"node_modules/b": { version: "1.0.0", dev: true },
						"node_modules/c": { version: "1.0.0", optional: true },
					},
				}),
			);
		lock("1.0.0");
		assert.throws(() => collectFiles(packed, root), /node_modules\/a is 1\.0\.1, not 1\.0\.0 .*npm ci/);
		lock("1.0.1");
		const paths = [...collectFiles(packed, root).keys()].filter((path) => path.includes("node_modules"));
		assert.deepEqual(paths, ["server/node_modules/a/package.json"]);
	});

	it("has the server's version, in its name too, and the Node.js that the server needs", () => {
		assert.equal(manifest.version, pkg.version);
		assert.equal(getInstallerName(pkg.version), `imap-email-mcp-${VERSION}.mcpb`);
		assert.equal(manifest.compatibility.runtimes.node, pkg.engines.node);
		assert.ok(files.has(manifest.server.entry_point));
		assert.deepEqual(manifest.server.mcp_config.args, [`\${__dirname}/${manifest.server.entry_point}`]);
	});
});

describe("the installer's form (B110)", () => {
	const { env } = manifest.server.mcp_config;

	it("has a field for each setting it gives, each with a default, and only settings that there are", () => {
		const keys = Object.values(env).map((value) => value.match(/^\$\{user_config\.(\w+)\}$/)?.[1]);
		assert.deepEqual([...keys].sort(), Object.keys(manifest.user_config).sort());
		for (const name of Object.keys(env))
			assert.ok(Object.hasOwn(ACCOUNT_SETTINGS, name) || SERVER_WIDE_SETTINGS.includes(name), name);
		// Without a default, Claude Desktop gives the server the reference itself.
		for (const [key, field] of Object.entries(manifest.user_config)) {
			assert.equal(typeof field.default, field.type === "boolean" ? "boolean" : "string", key);
			assert.ok(field.title && field.description.endsWith("."), key);
		}
	});

	it("keeps passwords, and nothing else, in the system's secure storage", () => {
		const secret = Object.keys(env).filter((name) => {
			const key = env[name]?.slice("${user_config.".length, -1) ?? "";
			return manifest.user_config[key]?.sensitive;
		});
		assert.deepEqual(secret.sort(), ["IMAP_PASSWORD", "SMTP_PASSWORD"]);
	});

	it("leaves sending, permanent delete and attachments off until they are turned on", () => {
		const form = { imap_host: "imap.example.com", imap_user: "u@example.com", imap_password: "p" };
		const config = loadConfig(fillIn(form));
		assert.equal(config.accounts, undefined);
		if (config.accounts) return;
		assert.deepEqual([config.allowSend, config.allowPermanentDelete, config.attachmentDir], [false, false, null]);
		assert.deepEqual([config.smtp.secure, config.smtp.port], [true, 465]);
	});
});

describe("the server from the installer (B110)", () => {
	const installed = join(folder, "installed folder");

	before(() => {
		for (const [path, { content }] of files) {
			const file = join(installed, path);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, content);
		}
	});

	/** Starts it with a form filled in as given; what it wrote to stderr, and its tools when it runs. */
	const start = async (env: Record<string, string>): Promise<{ stderr: string; tools: unknown }> => {
		const args = manifest.server.mcp_config.args.map((arg) => arg.replace("${__dirname}", installed));
		const transport = new StdioClientTransport({
			command: process.execPath,
			args,
			env: indexEnv(env),
			cwd: folder,
			stderr: "pipe",
		});
		let stderr = "";
		transport.stderr?.on("data", (data: Buffer) => (stderr += data));
		const client = new Client({ name: "test", version: "1.0.0" });
		try {
			await client.connect(transport);
			return { stderr, tools: (await client.listTools()).tools };
		} catch {
			return { stderr, tools: null };
		} finally {
			await client.close();
		}
	};

	/** The tools that the sources define for settings, as a client gets them. */
	const toolsFor = (env: Record<string, string>): unknown =>
		JSON.parse(JSON.stringify(toolDefinitions(loadConfig(env))));

	const ACCOUNT = { imap_host: "127.0.0.1", imap_user: "u@example.com", imap_password: "p" };

	it("starts, and lists the tools that the form allows", async () => {
		const [plain, sending] = await Promise.all(
			[ACCOUNT, { ...ACCOUNT, allow_send: true }].map((form) => start(fillIn(form))),
		);
		assert.match(
			plain?.stderr ?? "",
			new RegExp(`${VERSION} running on stdio \\(send and permanent delete disabled\\)`),
		);
		assert.deepEqual(plain?.tools, toolsFor(fillIn(ACCOUNT)));
		assert.match(sending?.stderr ?? "", /\(enabled: send\)/);
		assert.deepEqual(sending?.tools, toolsFor(fillIn({ ...ACCOUNT, allow_send: true })));
	});

	it("takes an accounts file with the rest of the form untouched, and refuses it beside an account or a switch turned on", async () => {
		const file = join(folder, "accounts.json");
		const account = { IMAP_HOST: "127.0.0.1", IMAP_USER: "u@example.com", IMAP_PASSWORD_CREDENTIAL: "x" };
		writeFileSync(file, JSON.stringify({ accounts: { work: account } }), { mode: 0o600 });
		const [alone, withHost, withSending, empty] = await Promise.all(
			[
				{ accounts_file: file },
				{ accounts_file: file, imap_host: "127.0.0.1" },
				{ accounts_file: file, allow_send: true },
				{},
			].map((form) => start(fillIn(form))),
		);
		// It gets as far as the account's stored password, which there isn't.
		assert.match(alone?.stderr ?? "", /work.*IMAP_PASSWORD_CREDENTIAL/s);
		assert.doesNotMatch(alone?.stderr ?? "", /more than one way/);
		assert.match(withHost?.stderr ?? "", /more than one way: .*IMAP_HOST\)/);
		assert.match(withSending?.stderr ?? "", /more than one way: .*ALLOW_SEND\)/);
		assert.match(empty?.stderr ?? "", /^Missing required environment variables: IMAP_HOST, IMAP_USER, IMAP_PASSWORD/);
	});

	it("takes a field that Claude Desktop left as its reference for one that isn't filled in", async () => {
		const unset = Object.fromEntries(
			Object.entries(manifest.server.mcp_config.env).filter(([name]) => !/^IMAP_(?:HOST|USER|PASSWORD)$/.test(name)),
		);
		const { stderr, tools } = await start({ ...fillIn(ACCOUNT), ...unset });
		assert.match(stderr, /\(send and permanent delete disabled\)/);
		assert.deepEqual(tools, toolsFor(fillIn(ACCOUNT)));
	});
});
