// The names (B69, D28, D48): the package's, the address of its release, which the documents' configs start while npm doesn't
// have it (R3.0c), and the one people see. What keeps the old name on purpose is checked where it is used: the credential marker (credentials.test.ts), the handshake's name
// (entry.test.ts) and the IMAP ID (config.test.ts).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { findProblems, getTarballName } from "../scripts/release-check.js";
import { DISPLAY_NAME } from "../src/lib/constants.ts";
import { MARKER } from "../src/lib/credentials.ts";
import { DOWNLOADS, NPX_OPTIONS, releaseAddress } from "./support/releaseAddress.ts";

const PACKAGE = "@webspiderca/imap-email-mcp";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("the names", () => {
	const pkg = JSON.parse(read("package.json"));
	const readme = read("README.md");
	const guide = read("docs/guide/getting-started.md");
	const configuration = read("docs/reference/configuration.md");

	it("package.json and the lock file have the npm name; the command is still imap-email-mcp", () => {
		const lock = JSON.parse(read("package-lock.json"));
		assert.deepEqual([pkg.name, lock.name, lock.packages[""].name], [PACKAGE, PACKAGE, PACKAGE]);
		// One command, so npx runs it though its name isn't the package's.
		assert.deepEqual(pkg.bin, { "imap-email-mcp": "dist/index.js" });
		// Without this, npm publishes a scoped package as private.
		assert.deepEqual(pkg.publishConfig, { access: "public" });
	});

	it("the release check takes this package without an npm environment, and the guide checks a release of it (B71)", () => {
		const release = { tag: `v${pkg.version}`, date: "2026-01-02", isOnMain: true, isApprovalNeeded: false };
		assert.deepEqual(findProblems({ manifest: pkg, repository: "WebSpiderCA/imap-email-mcp", ...release }), []);
		const verify = read("docs/guide/checking-a-release.md");
		assert.ok(verify.includes(`gh release download v${pkg.version} `), verify);
		assert.ok(verify.includes(`gh attestation verify ${getTarballName(pkg)} `), verify);
		assert.ok(verify.includes(`--source-ref refs/tags/v${pkg.version}`), verify);
	});

	/** The files of a folder and of those in it, by their paths from the repository's root. */
	const filesIn = (folder: string): string[] =>
		readdirSync(new URL(`../${folder}`, import.meta.url), { recursive: true, withFileTypes: true })
			.filter((entry) => entry.isFile())
			.map((entry) => relative(ROOT, join(entry.parentPath, entry.name)).replaceAll("\\", "/"));

	/** What people read and the plugin's files, by name. Of the changelog only this version's part: the others name their own. */
	const documents = [
		...["README.md", "CONTRIBUTING.md", "SECURITY.md", ".env.example", ".claude-plugin/marketplace.json"],
		// Without the plans, and TypeDoc's pages, which only npm run docs:api makes.
		...filesIn("docs").filter((path) => !/^docs\/(?:backlog|api)\//.test(path)),
		...filesIn("plugin"),
	].map((file): [string, string] => [file, read(file).replaceAll("\r\n", "\n")]);
	const changes = read("CHANGELOG.md")
		.replaceAll("\r\n", "\n")
		.split(/\n(?=## \[)/);
	documents.push(["CHANGELOG.md", changes.find((text) => text.startsWith(`## [${pkg.version}]`)) ?? ""]);

	it(
		"no document sends anyone to npm for the package while package.json is private (R3.0c)",
		{ skip: !pkg.private },
		() => {
			assert.ok(documents.length > 15 && documents.every(([, text]) => text), documents.map(([file]) => file).join());
			// A command with the name in it, or the name with a version.
			const isFetched = new RegExp(`(?:npx|npm [a-z]+) [^\\x60\\n]*${PACKAGE}|${PACKAGE}@`);
			let count = 0;
			for (const [file, text] of documents) {
				// A paragraph, or an entry of a list. An installed copy has the name in its path.
				for (const part of text.split(/\n\n|\n(?=- )/)) {
					if (!part.replaceAll(`node_modules/${PACKAGE}`, "").includes(PACKAGE)) continue;
					assert.match(part.replace(/\s+/g, " "), /isn't on npm yet/, `${file}: ${part}`);
					assert.doesNotMatch(part, isFetched, `${file}: ${part}`);
					count++;
				}
			}
			assert.equal(count, 2, "the README and the changelog say it");
		},
	);

	it("every address of a release is that of package.json's version (R3.0c)", () => {
		let count = 0;
		for (const [file, text] of documents) {
			for (const [address] of text.matchAll(
				/https?:[^\s"'`<>()]*\/releases\/download\/[^\s"'`<>()]*|[\w-]+-\d[\w.-]*\.tgz/g,
			)) {
				assert.ok([releaseAddress(pkg), getTarballName(pkg)].includes(address), `${file}: ${address}`);
				if (address.startsWith(DOWNLOADS)) count++;
			}
		}
		assert.ok(count >= 20, `${count} addresses`);
	});

	it("the documents' commands and client configs start that release", () => {
		const start = [...NPX_OPTIONS, releaseAddress(pkg)];
		// A block in a list is indented.
		const blocks = [
			...documents
				.map(([, text]) => text)
				.join("\n")
				.matchAll(/^ *```(\w*)\r?\n([\s\S]*?)^ *```/gm),
		].map(([, language, text]) => ({
			language,
			// The pattern has this group in every match.
			text: text as string,
		}));
		// Another tool's npx line is no concern of this test.
		const commands = blocks.flatMap(({ text }) =>
			[...text.matchAll(/npx .*imap-email.*/g)].map(([line]) => line.trim()),
		);
		// In claude mcp add for Windows and for the others, in the README and two pages; and the command alone, on two pages.
		assert.equal(commands.length, 11);
		for (const command of commands) assert.equal(command, ["npx", ...start].join(" "));
		const servers = blocks
			.filter(({ language, text }) => language === "json" && text.includes('"mcpServers"'))
			.flatMap(({ text }) => Object.entries<{ command: string; args: string[] }>(JSON.parse(text).mcpServers))
			.filter(([name]) => name.startsWith("imap-email"));
		// Claude Desktop, Cursor, a file that has another server too, several accounts, a recipe and a job.
		assert.equal(servers.length, 6);
		for (const [name, { command, args }] of servers) assert.deepEqual([command, ...args], ["npx", ...start], name);
	});

	it("claude mcp add gives both switches as false, so that a project's settings can't turn them on", () => {
		const lines = `${readme}\n${guide}`.replace(/\\\r?\n/g, " ").match(/^claude mcp add .*$/gm) ?? [];
		assert.equal(lines.length, 4);
		for (const line of lines)
			assert.match(line, / -e ALLOW_SEND=false\s+-e ALLOW_PERMANENT_DELETE=false\s+(?:--|'--') npx /);
	});

	it("the documents' by-hand commands save a password where the server looks for it, under the name the config gives", () => {
		const [, name] = readme.match(/-e IMAP_PASSWORD_CREDENTIAL=(\S+)/) as RegExpMatchArray;
		const pluginReadme = read("plugin/README.md");
		assert.equal((pluginReadme.match(/--config imap_credential=(\S+)/) as RegExpMatchArray)[1], name);
		const commands = {
			windows: /`cmdkey \/generic:(\S+) \/user:(\S+) \/pass`/g,
			macos: /`security add-generic-password -U -s (\S+) -a (\S+) -w`/g,
			linux: /`secret-tool store --label="[^"]*" service (\S+) application (\S+)`/g,
		};
		for (const [system, command] of Object.entries(commands)) {
			for (const [file, text] of Object.entries({ readme, configuration, pluginReadme })) {
				const saved = [...text.matchAll(command)].map(([, ...stored]) => stored);
				assert.deepEqual(saved, [[name, MARKER]], `${system}, ${file}`);
			}
		}
	});

	it("the display name is in full wherever it is shown", () => {
		assert.equal(DISPLAY_NAME, "IMAP Email MCP Server (Enterprise Fork)");
		assert.equal(readme.split(/\r?\n/)[0], `# ${DISPLAY_NAME}`);
		assert.ok(pkg.description.startsWith(DISPLAY_NAME), pkg.description);
		const sources = ["src", "scripts"].flatMap((dir) =>
			readdirSync(new URL(`../${dir}`, import.meta.url), { recursive: true, withFileTypes: true })
				.filter((entry) => entry.isFile())
				.map((entry): [string, string] => [entry.name, readFileSync(`${entry.parentPath}/${entry.name}`, "utf8")]),
		);
		assert.ok(sources.length > 30, `${sources.length} files read`);
		// A line break inside the name is fine, also in a comment.
		const short = /IMAP Email MCP Server(?!\s+(?:[*#] )?\(Enterprise\s+(?:[*#] )?Fork\)).*/;
		const files: [string, string][] = [["README.md", readme], [".env.example", read(".env.example")], ...sources];
		for (const [file, text] of files) {
			assert.equal(text.match(short)?.[0], undefined, `${file} has the name without "(Enterprise Fork)"`);
		}
	});
});
