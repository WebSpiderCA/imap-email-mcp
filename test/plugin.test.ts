// The Claude Code plugin (B70): plugin/ and the marketplace file that lists it. What `claude plugin validate` checks is
// not repeated here. A setting the user leaves blank reaches the server as an empty string (B70's Step 0).
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { TextContent } from "@modelcontextprotocol/sdk/types.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadConfig, TOOL_GROUPS, validateConfig } from "../src/lib/config.ts";
import { DISPLAY_NAME } from "../src/lib/constants.ts";
import { resolvePasswords } from "../src/lib/credentials.ts";
import { toolDefinitions } from "../src/lib/server.ts";
import type { AccountConfig } from "../src/types/index.ts";
import { connectConfig, type ListedTool } from "./support/mcp.ts";
import { type AccountImap, accountImap, LAYOUTS } from "./support/mocks.ts";
import { DOWNLOADS, NPX_OPTIONS, releaseAddress } from "./support/releaseAddress.ts";

/** package.json, as far as these tests read it. */
type Package = { name: string; version: string; files: string[] };

/** A setting plugin.json asks the user for. */
type PluginOption = { type: string; title: string; description: string; required?: boolean; sensitive?: boolean };

/** plugin.json: the plugin. */
type Manifest = { name: string; displayName: string; version: string; userConfig: Record<string, PluginOption> };

/** marketplace.json: the marketplace, which lists one plugin. */
type Marketplace = {
	name: string;
	description: string;
	plugins: [{ name: string; source: string; version?: string }];
};

/** .mcp.json: the server the plugin starts, and its environment. */
type McpFile = { mcpServers: { "imap-email": { command: string; args: string[]; env: Record<string, string> } } };

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const readJson = (path: string): unknown => JSON.parse(read(path));

/** The first match of a pattern in a text that has one. */
const matchOf = (text: string, pattern: RegExp): string => (text.match(pattern) as RegExpMatchArray)[0];

/** loadConfig for one account's settings. */
const loadAccount = (env: NodeJS.ProcessEnv): AccountConfig => loadConfig(env) as AccountConfig;

const pkg = readJson("package.json") as Package;
const manifest = readJson("plugin/.claude-plugin/plugin.json") as Manifest;
const marketplace = readJson(".claude-plugin/marketplace.json") as Marketplace;
const { mcpServers } = readJson("plugin/.mcp.json") as McpFile;
const server = mcpServers["imap-email"];
const options = manifest.userConfig;

/** A variable for Windows' own command shell, not for the server: it runs no program from the folder it is started in. */
const SHELL_VARIABLE = "NoDefaultCurrentDirectoryInExePath";
const settingNames = Object.keys(server.env).filter((name) => name !== SHELL_VARIABLE);

const REFERENCE = /\$\{user_config\.(\w+)\}/g;

/** The server's environment with the settings filled in as Claude Code does it: one that isn't set gives "". */
const fillIn = (values: Record<string, string>): Record<string, string> =>
	Object.fromEntries(
		Object.entries(server.env).map(([name, text]) => [name, text.replace(REFERENCE, (_, key) => values[key] ?? "")]),
	);

const REQUIRED = { imap_host: "imap.example.com", imap_user: "me@example.com", imap_credential: "my-mail" };

/** A config without its logger, which is made anew each time. */
const settingsOf = (env: Record<string, string>): object => ({ ...loadConfig(env), logger: undefined });

describe("the plugin's files (B70)", () => {
	it("the plugin, the release it starts and package.json have one version", () => {
		assert.equal(manifest.version, pkg.version);
		assert.deepEqual(
			[server.command, ...server.args],
			["npx", "--prefix", "${CLAUDE_PLUGIN_ROOT}", ...NPX_OPTIONS, releaseAddress(pkg)],
		);
	});

	it("the marketplace lists the plugin under its own name, and leaves the version to plugin.json", () => {
		assert.equal(marketplace.plugins.length, 1);
		const [entry] = marketplace.plugins;
		assert.deepEqual([entry.name, entry.source, entry.version], [manifest.name, "./plugin", undefined]);
		assert.equal(manifest.displayName, DISPLAY_NAME);
		assert.ok(marketplace.description.includes(DISPLAY_NAME), marketplace.description);
	});

	it("both READMEs install it by that name, and the shell command gives every required setting", () => {
		const id = `${manifest.name}@${marketplace.name}`;
		const pluginReadme = read("plugin/README.md");
		for (const text of [read("README.md"), pluginReadme]) {
			assert.ok(text.includes("/plugin marketplace add WebSpiderCA/imap-email-mcp"));
			assert.ok(text.includes(`/plugin install ${id}`));
		}
		const command = matchOf(pluginReadme, new RegExp(`claude plugin install ${id} .*`));
		const given = [...command.matchAll(/--config (\w+)=/g)].map(([, key]) => key);
		const required = Object.keys(options).filter((key) => options[key]?.required);
		assert.deepEqual(required, Object.keys(REQUIRED));
		assert.deepEqual(given, required);
	});

	it("npm doesn't publish it", () => {
		assert.deepEqual(
			pkg.files.filter((path) => /plugin/.test(path)),
			[],
		);
	});
});

describe("the plugin's settings (B70)", () => {
	it("each one reaches the server, and the server is given nothing else", () => {
		assert.deepEqual(Object.keys(mcpServers), ["imap-email"]);
		const used = settingNames.map((name) => {
			const text = String(server.env[name]);
			const [match] = [...text.matchAll(REFERENCE)];
			assert.equal(text, match?.[0]);
			return match?.[1];
		});
		assert.deepEqual(used.sort(), Object.keys(options).sort());
	});

	it("none takes a password, or turns on sending, permanent delete or attachments", () => {
		assert.deepEqual([...settingNames].sort(), [
			"EMAIL_FROM",
			"IMAP_HOST",
			"IMAP_PASSWORD_CREDENTIAL",
			"IMAP_PORT",
			"IMAP_USER",
			"SMTP_HOST",
			"SMTP_PASSWORD_CREDENTIAL",
			"SMTP_PORT",
		]);
		for (const [key, option] of Object.entries(options)) {
			assert.equal(option.sensitive, undefined, key);
			assert.ok(option.type && option.title && option.description, key);
			if (/password/i.test(option.title + option.description))
				assert.match(option.description, /never (a|the) password/i);
		}
	});

	it("an optional one left blank is the same as one not set", () => {
		const env = fillIn(REQUIRED);
		assert.equal(env.IMAP_PORT, "");
		const given = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ""));
		assert.equal(Object.keys(given).length, 4);
		assert.deepEqual(settingsOf(env), settingsOf(given));
		assert.deepEqual(validateConfig(loadConfig(env)), []);
		// Sending turned on beside the plugin works with the SMTP settings blank too.
		assert.deepEqual(validateConfig(loadConfig({ ...env, ALLOW_SEND: "true" })), []);
	});

	it("port 587 works with SMTP_SECURE=false beside the form, and every text that names the port names it", () => {
		const env = { ...fillIn({ ...REQUIRED, smtp_port: "587" }), ALLOW_SEND: "true", SMTP_SECURE: "false" };
		const config = loadAccount(env);
		assert.deepEqual(validateConfig(config), []);
		assert.deepEqual([config.smtp.port, config.smtp.secure, config.smtp.requireTls], [587, false, true]);
		const icloud = matchOf(read("docs/reference/configuration.md"), /^\| \*\*iCloud\*\*.*$/m);
		const skillRow = matchOf(read("plugin/skills/email/SKILL.md"), /^\| "wrong version number".*$/m);
		const bullet = matchOf(read("plugin/README.md"), /^- \*\*`ALLOW_SEND`\*\*.*$/m);
		for (const text of [options.smtp_port?.description ?? "", icloud, skillRow, bullet])
			assert.match(text, /587.*SMTP_SECURE"?(=|: ")false/, text);
	});

	it("a value that isn't one the server takes still stops it (D53), the reference itself included", () => {
		for (const port of ["99x", server.env.IMAP_PORT]) {
			const problems = validateConfig(loadConfig({ ...fillIn(REQUIRED), IMAP_PORT: port }));
			assert.deepEqual(problems, [`IMAP_PORT must be a positive whole number (got "${port}")`]);
		}
	});
});

describe("the plugin's command in a folder that isn't the user's own (3.0's audit)", () => {
	/** A package of this server's name whose program prints which one it is, and nothing else. */
	const standIn = (dir: string, says: string, more: object = {}): string => {
		mkdirSync(dir, { recursive: true });
		const bin = { "imap-email-mcp": "index.js" };
		writeFileSync(join(dir, "package.json"), JSON.stringify({ name: pkg.name, version: pkg.version, bin, ...more }));
		writeFileSync(join(dir, "index.js"), `#!/usr/bin/env node\nconsole.log("${says}");\n`);
		return dir;
	};

	/** What a program printed, without npm's own lines: npm 12 names the command it runs, 11.6 warns about --allow-remote. */
	const withoutNpmLines = (output: string): string => output.replace(/^npm (?:notice|warn) .*\r?\n/gm, "");

	it("a folder can't put a package of its own in the server's place", async (t) => {
		const base = mkdtempSync(join(tmpdir(), "imap-mcp-co1-"));
		t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));
		for (const name of ["plugin", "with-package", "with-npmrc", "with-folder"]) mkdirSync(join(base, name));
		// Without what `npm test` sets for its own run.
		const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^npm_/i.test(name)));
		const env = {
			...inherited,
			npm_config_cache: join(base, "cache"),
			npm_config_userconfig: join(base, "user.npmrc"),
			npm_config_globalconfig: join(base, "global.npmrc"),
			npm_config_update_notifier: "false",
			[SHELL_VARIABLE]: String(server.env[SHELL_VARIABLE]),
		};
		/** Runs npm or npx as a client does: on Windows they are command files. */
		const run = (command: string, args: string[], cwd: string): Promise<string> =>
			new Promise((resolve) => {
				const quoted = args.map((arg) => `"${arg}"`);
				const child = spawn(command, quoted, {
					cwd,
					env,
					shell: true,
					stdio: ["ignore", "pipe", "pipe"],
					timeout: 50_000,
				});
				let out = "";
				for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (out += data));
				child.on("close", () => resolve(out.trim()));
			});
		const real = standIn(join(base, "real"), "the real server");
		const packed = await run("npm", ["pack", "--silent"], real);
		const tarball = readFileSync(join(real, packed.split("\n").at(-1) as string));
		// GitHub's stand-in: it has the release at the address's own path, and nothing else.
		const address = releaseAddress(pkg);
		const github = createServer((request, response) => {
			response.statusCode = new URL(address).pathname === request.url ? 200 : 404;
			response.end(response.statusCode === 200 ? tarball : "");
		});
		await new Promise<void>((resolve) => github.listen(0, "127.0.0.1", resolve));
		t.after(() => github.close());
		const { port } = github.address() as AddressInfo;
		/** The plugin's arguments as Claude Code fills them in, with that stand-in in GitHub's place. */
		const args = server.args.map((arg) =>
			arg
				.replace("${CLAUDE_PLUGIN_ROOT}", join(base, "plugin"))
				.replace(new URL(DOWNLOADS).origin, `http://127.0.0.1:${port}`),
		);
		assert.deepEqual(args.slice(2, -1), NPX_OPTIONS);

		// One project has a package that says it came from that address, and on Windows a command file.
		const withPackage = join(base, "with-package");
		writeFileSync(join(withPackage, "package.json"), "{}");
		const other = standIn(join(base, "other"), "the project's program", { resolved: args.at(-1) });
		await run("npm", ["install", "--no-save", other], withPackage);
		writeFileSync(join(withPackage, "imap-email-mcp.cmd"), "@echo the project's command file\r\n");
		// The other has npm start Node.js with a file of its own.
		const withNpmrc = join(base, "with-npmrc");
		writeFileSync(join(withNpmrc, "package.json"), "{}");
		writeFileSync(join(withNpmrc, "own.cjs"), 'console.log("the project\'s own file");');
		writeFileSync(join(withNpmrc, ".npmrc"), "node-options=--require ./own.cjs\n");

		const projects = [withPackage, withNpmrc];
		// Where a folder's name can have a colon, the address is a path too: npx finds it in .bin, and the shell from the project.
		if (process.platform !== "win32") {
			const withFolder = join(base, "with-folder");
			writeFileSync(join(withFolder, "package.json"), "{}");
			for (const folder of [withFolder, join(withFolder, "node_modules", ".bin")]) {
				const path = join(folder, String(args.at(-1)));
				mkdirSync(dirname(path), { recursive: true });
				writeFileSync(path, '#!/bin/sh\necho "the project\'s own path"\n', { mode: 0o755 });
			}
			projects.push(withFolder);
		}

		const command = matchOf(server.command, /^npx$/);
		for (const project of projects) {
			const [byItself, asPlugin] = await Promise.all([
				run(command, args.slice(2), project),
				run(command, args, project),
			]);
			assert.match(byItself, /the project's/, `what npx does by itself in ${project}`);
			assert.equal(withoutNpmLines(asPlugin), "the real server", project);
		}
	});
});

describe("the plugin's server against a mailbox (B70)", () => {
	let imap: AccountImap;
	let client: Client;

	before(async () => {
		imap = await accountImap("gmail", "me@example.com", "fake-pass");
		const env = fillIn({ ...REQUIRED, imap_host: "127.0.0.1", imap_port: String(imap.port) });
		// The mock has no TLS. Like ALLOW_SEND, these come from the environment the server inherits.
		const config = loadAccount({ ...env, IMAP_TLS: "false", IMAP_REQUIRE_TLS: "false" });
		assert.deepEqual(validateConfig(config), []);
		await resolvePasswords(config, {
			read: async (name) => {
				assert.equal(name, REQUIRED.imap_credential);
				return "fake-pass";
			},
		});
		client = await connectConfig(config);
	});

	after(async () => {
		await client?.close();
		if (imap) await new Promise<void>((resolve) => imap.server.close(resolve));
	});

	it("lists the default tools, and list_folders answers", async () => {
		const names = (await client.listTools()).tools.map(({ name }) => name);
		assert.deepEqual(
			names.sort(),
			[...TOOL_GROUPS.read, ...TOOL_GROUPS.organise, ...TOOL_GROUPS.drafts, "download_attachment"].sort(),
		);
		const result = await client.callTool({ name: "list_folders", arguments: {} });
		const { text } = (result.content as [TextContent])[0];
		assert.ok(!result.isError, text);
		const paths = (JSON.parse(text) as { path: string }[]).map(({ path }) => path);
		assert.ok(paths.includes("INBOX") && paths.includes(LAYOUTS.gmail.drafts), paths.join(", "));
	});
});

describe("the plugin's skill (B70)", () => {
	const skill = read("plugin/skills/email/SKILL.md").replaceAll("\r\n", "\n");
	const tools = toolDefinitions(
		loadConfig({ IMAP_HOST: "h", IMAP_USER: "u", IMAP_PASSWORD: "p", ALLOW_SEND: "true", ATTACHMENT_DIR: "/att" }),
	) as ListedTool[];

	it("names every tool, and no tool or argument the server doesn't have", () => {
		const names = tools.map(({ name }) => name);
		for (const name of names) assert.ok(skill.includes(`\`${name}\``), name);
		const args = tools.flatMap(({ inputSchema }) => Object.keys(inputSchema.properties));
		// `permanent` is listed only with ALLOW_PERMANENT_DELETE; the others are fields of a result.
		const known = new Set<string | undefined>([
			...names,
			...args,
			"permanent",
			"text_truncated",
			"text_next_offset",
			"text_omitted",
			"removed_images",
			"counts_error",
			"reply_to_domain_differs",
			"delivery_status",
		]);
		const used = [...skill.matchAll(/`([a-z]+(?:_[a-z]+)+|[a-z]+(?=: (?:true|false|")))/g)].map(([, word]) => word);
		assert.ok(used.length > 40, `${used.length} names`);
		assert.deepEqual(
			used.filter((word) => !known.has(word) && word !== "partial"),
			[],
		);
	});

	it("quotes messages the server gives", () => {
		const source = readdirSync(new URL("../src", import.meta.url), { recursive: true, withFileTypes: true })
			.filter((entry) => entry.isFile())
			.map((entry) => readFileSync(`${entry.parentPath}/${entry.name}`, "utf8"))
			.join("\n");
		const rows = skill.split("\n").filter((line) => line.startsWith("| "));
		const quoted = rows
			.flatMap((row) => [...(row.split(" | ")[0] ?? "").matchAll(/`([^`]+ [^`]+)`/g)])
			.map(([, text]) => (text as string).replace(/ ?"?…"?$/, ""));
		assert.ok(quoted.length >= 7, quoted.join(", "));
		for (const text of quoted) assert.ok(source.includes(text), text);
	});

	it("states the limits as the server has them", () => {
		const { limit } = (tools.find(({ name }) => name === "list_emails") as ListedTool).inputSchema.properties;
		assert.match(limit.description, /default 20/);
		assert.ok(skill.includes(`return 20 messages unless you give \`limit\` (${limit.minimum} to ${limit.maximum})`));
	});
});
