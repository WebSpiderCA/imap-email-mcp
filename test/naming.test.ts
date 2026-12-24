// The names (B69, D28, D48): the npm package's, which the README's configs start, and the one people see. What keeps the
// old name on purpose is checked where it is used: the credential marker (credentials.test.ts), the handshake's name
// (entry.test.ts) and the IMAP ID (config.test.ts).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { findProblems, getTarballName } from "../scripts/release-check.js";
import { DISPLAY_NAME } from "../src/lib/constants.ts";
import { MARKER } from "../src/lib/credentials.ts";

const PACKAGE = "@webspiderca/imap-email-mcp";
const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("the names", () => {
	const pkg = JSON.parse(read("package.json"));
	const readme = read("README.md");

	it("package.json and the lock file have the npm name; the command is still imap-email-mcp", () => {
		const lock = JSON.parse(read("package-lock.json"));
		assert.deepEqual([pkg.name, lock.name, lock.packages[""].name], [PACKAGE, PACKAGE, PACKAGE]);
		// One command, so npx runs it though its name isn't the package's.
		assert.deepEqual(pkg.bin, { "imap-email-mcp": "dist/index.js" });
		// Without this, npm publishes a scoped package as private.
		assert.deepEqual(pkg.publishConfig, { access: "public" });
	});

	it("the release check takes this package, and the README checks a release of it (B71)", () => {
		const release = { tag: `v${pkg.version}`, date: "2026-01-02", isOnMain: true, isApprovalNeeded: true };
		assert.deepEqual(findProblems({ manifest: pkg, repository: "WebSpiderCA/imap-email-mcp", ...release }), []);
		const verify = readme.slice(readme.indexOf("### Verify a release"), readme.indexOf("## Quick Start"));
		const [, version] = verify.match(/gh release download v(\S+)/) as RegExpMatchArray;
		assert.ok(verify.includes(`gh attestation verify ${getTarballName({ name: pkg.name, version })} `), verify);
		assert.ok(verify.includes(`npm pack ${PACKAGE}@${version}\``), verify);
	});

	it("the README's commands and client configs start that package", () => {
		const blocks = [...readme.matchAll(/^```(\w*)\r?\n([\s\S]*?)^```/gm)].map(([, language, text]) => ({
			language,
			// The pattern has this group in every match.
			text: text as string,
		}));
		// Another tool's npx line is no concern of this test.
		const commands = blocks.flatMap(({ text }) =>
			[...text.matchAll(/npx .*imap-email.*/g)].map(([line]) => line.trim()),
		);
		// The command alone, and in claude mcp add.
		assert.ok(commands.length >= 2, `${commands.length} npx commands`);
		for (const command of commands) assert.equal(command, `npx -y ${PACKAGE}`);
		const servers = blocks
			.filter(({ language, text }) => language === "json" && text.includes('"mcpServers"'))
			.map(({ text }) => JSON.parse(text).mcpServers["imap-email"]);
		// Cursor and Claude Desktop.
		assert.equal(servers.length, 2);
		for (const { command, args } of servers) assert.deepEqual([command, ...args], ["npx", "-y", PACKAGE]);
	});

	it("the READMEs' by-hand commands save a password where the server looks for it, under the name the config gives", () => {
		const [, name] = readme.match(/-e IMAP_PASSWORD_CREDENTIAL=(\S+)/) as RegExpMatchArray;
		const pluginReadme = read("plugin/README.md");
		assert.equal((pluginReadme.match(/--config imap_credential=(\S+)/) as RegExpMatchArray)[1], name);
		const commands = {
			windows: /`cmdkey \/generic:(\S+) \/user:(\S+) \/pass`/g,
			macos: /`security add-generic-password -U -s (\S+) -a (\S+) -w`/g,
			linux: /`secret-tool store --label="[^"]*" service (\S+) application (\S+)`/g,
		};
		for (const [system, command] of Object.entries(commands)) {
			const saved = [...readme.matchAll(command)].map(([, ...stored]) => stored);
			// In Quick Start, and in "Keeping your password out of the config".
			const expected = [
				[name, MARKER],
				[name, MARKER],
			];
			assert.deepEqual(saved, expected, system);
			const savedForPlugin = [...pluginReadme.matchAll(command)].map(([, ...stored]) => stored);
			assert.deepEqual(savedForPlugin, [[name, MARKER]], `${system}, the plugin's README`);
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
