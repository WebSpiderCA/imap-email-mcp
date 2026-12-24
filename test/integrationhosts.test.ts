// The integration tests' own guard (B63), checked here because it needs no server: their settings go through
// localConfig, which refuses any host but this machine, so nothing they do can reach a real mailbox.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccountConfig } from "../src/types/index.ts";
import { connect, localConfig } from "./integration/servers.ts";

const LOCAL = {
	IMAP_HOST: "localhost",
	IMAP_USER: "u@localhost",
	IMAP_PASSWORD: "p",
	SMTP_HOST: "localhost",
	SMTP_PASSWORD: "p",
	ALLOW_SEND: "true",
};
const REFUSED = /connect to localhost only/;

/** localConfig for one account's settings. */
const localAccount = (env: Record<string, string>): AccountConfig => localConfig(env) as AccountConfig;

/** A change to LOCAL that is refused, and what it is. */
const REFUSED_CHANGES: [string, Record<string, string>][] = [
	["another IMAP host", { IMAP_HOST: "imap.example.com" }],
	["another SMTP host", { SMTP_HOST: "smtp.example.com" }],
	["a name that only starts like it", { IMAP_HOST: "localhost.example.com" }],
	["an address of the local network", { SMTP_HOST: "192.168.1.10" }],
	["no host", { IMAP_HOST: "" }],
];

describe("the integration tests connect to this machine only (B63)", () => {
	it("takes localhost and 127.0.0.1", () => {
		assert.equal(localAccount(LOCAL).imap.host, "localhost");
		assert.equal(localAccount({ ...LOCAL, IMAP_HOST: "127.0.0.1" }).imap.host, "127.0.0.1");
	});

	for (const [what, change] of REFUSED_CHANGES) {
		it(`refuses ${what}`, () => {
			assert.throws(() => localConfig({ ...LOCAL, ...change }), REFUSED);
			assert.throws(() => connect({ ...LOCAL, ...change }), REFUSED);
		});
	}

	it("refuses another host in any account, numbered or from an accounts file", () => {
		const numbered = {
			IMAP_1_NAME: "here",
			IMAP_1_HOST: "localhost",
			IMAP_1_USER: "u",
			IMAP_1_PASSWORD: "p",
			IMAP_2_NAME: "there",
			IMAP_2_HOST: "imap.example.com",
			IMAP_2_USER: "u",
			IMAP_2_PASSWORD: "p",
		};
		assert.throws(() => localConfig(numbered), REFUSED);
		assert.throws(
			() => localConfig({ ...numbered, IMAP_2_HOST: "localhost", IMAP_2_SMTP_HOST: "smtp.example.com" }),
			REFUSED,
		);
		assert.equal(localConfig({ ...numbered, IMAP_2_HOST: "localhost" }).accounts?.length, 2);
		const dir = mkdtempSync(join(tmpdir(), "imap-mcp-b63-"));
		try {
			const file = join(dir, "accounts.json");
			for (const hosts of [
				{ IMAP_HOST: "imap.example.com" },
				{ IMAP_HOST: "localhost", SMTP_HOST: "smtp.example.com" },
			]) {
				const there = { ...hosts, IMAP_USER: "u", IMAP_PASSWORD_CREDENTIAL: "c" };
				writeFileSync(file, JSON.stringify({ accounts: { there } }), { mode: 0o600 });
				assert.throws(() => localConfig({ IMAP_ACCOUNTS_FILE: file }), REFUSED);
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
