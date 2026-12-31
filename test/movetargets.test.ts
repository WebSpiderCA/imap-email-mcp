// B105: MOVE_TARGETS, the only folders that mail may be moved to.
import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { loadConfig, MAX_MOVE_TARGETS, validateConfig } from "../src/lib/config.ts";
import { toolDefinitions } from "../src/lib/server.ts";
import type { AccountConfig } from "../src/types/index.ts";
import type { MockPlugin } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor } from "./support/mcp.ts";
import { hoodiecrow, inbox, recordCommands } from "./support/mocks.ts";

/** Connects a client with this MOVE_TARGETS to a mock; `sent` gets the commands that change an email. */
async function connected(
	t: TestContext,
	targets: string,
	plugins: (string | MockPlugin)[] = [],
): Promise<{ mcp: Client; sent: string[] }> {
	const sent: string[] = [];
	const server = hoodiecrow({
		storage: { INBOX: inbox(), "": { separator: "/", folders: { Archive: {}, Other: {}, Trash: {} } } },
		plugins: [...plugins, recordCommands(["UID COPY", "UID MOVE", "UID STORE"], sent)],
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const mcp = await connectMcp(envFor(server.address().port, { MOVE_TARGETS: targets }));
	t.after(async () => {
		await mcp.close();
		await new Promise<void>((resolve) => server.close(resolve));
	});
	return { mcp, sent };
}

const REFUSED = `isn't allowed: MOVE_TARGETS allows only "Archive", "Inbox", written just so. Nothing was changed`;

const base = envFor(1);
/** What is wrong with the settings at startup. */
const problems = (value: string): string[] => validateConfig(loadConfig({ ...base, MOVE_TARGETS: value }));

describe("MOVE_TARGETS (B105)", () => {
	it("any other folder is refused before any connection, for uid and for uids, in any other spelling too", async (t) => {
		const mcp = await connectMcp({ ...base, MOVE_TARGETS: " Archive , Inbox" });
		t.after(() => mcp.close());
		for (const folder of ["Other", "archive", "Archive/", "Archive ", "Archive/x", "Trash"]) {
			for (const which of [{ uid: 1 }, { uids: [1, 2] }]) {
				const { error } = await call(mcp, "move_email", { ...which, target_folder: folder });
				assert.equal(error, `Error: target_folder "${folder}" ${REFUSED}`);
			}
		}
	});

	it("a folder in the list is moved to, INBOX in any case, and delete_email still moves to Trash", async (t) => {
		const { mcp } = await connected(t, "Archive,Inbox");
		const moved = await call(mcp, "move_email", { uid: 1, target_folder: "Archive" });
		assert.equal(moved.moved, true);
		const back = { uid: moved.new_uid ?? 1, source_folder: "Archive", target_folder: "INBOX" };
		assert.equal((await call(mcp, "move_email", back)).moved, true);
		assert.equal((await call(mcp, "delete_email", { uid: 2 })).deleted, true);
	});

	it("on Gmail a label can be added only when it is in the list, and any can be removed", async (t) => {
		const { mcp, sent } = await connected(t, "Archive,Inbox", ["X-GM-EXT-1"]);
		assert.equal(
			(await call(mcp, "mark_email", { uid: 1, seen: true, add_keywords: ["Archive", "Other"] })).error,
			`Error: add_keywords: the label "Other" ${REFUSED}`,
		);
		assert.deepEqual(sent, []);
		const { labels = [] } = await call(mcp, "mark_email", { uid: 1, add_keywords: ["Archive"] });
		assert.ok(labels.includes("Archive"));
		assert.equal((await call(mcp, "mark_email", { uid: 1, remove_keywords: ["Other"] })).error, undefined);
	});

	it("elsewhere a keyword is no folder, so any can be added", async (t) => {
		const { mcp } = await connected(t, "Archive");
		assert.equal((await call(mcp, "mark_email", { uid: 1, add_keywords: ["Other"] })).error, undefined);
	});

	it("unset allows every folder; set but empty, or with a bad entry, the server doesn't start", () => {
		assert.equal((loadConfig(base) as AccountConfig).moveTargets, null);
		assert.deepEqual(problems("Archive,Büro/2026"), []);
		for (const empty of ["", "  ", ",", " , "])
			assert.deepEqual(problems(empty), [
				"MOVE_TARGETS is empty: name the folders that mail may be moved to, or remove the setting to allow all",
			]);
		// Also for one of several accounts, and beside them.
		const { IMAP_HOST = "", IMAP_USER = "", IMAP_PASSWORD = "" } = base as Record<string, string>;
		const numbered = {
			IMAP_1_NAME: "a",
			IMAP_1_HOST: IMAP_HOST,
			IMAP_1_USER: IMAP_USER,
			IMAP_1_PASSWORD: IMAP_PASSWORD,
		};
		assert.deepEqual(validateConfig(loadConfig(numbered)), []);
		for (const empty of ["", "  "]) {
			const [problem = "", ...more] = validateConfig(loadConfig({ ...numbered, IMAP_1_MOVE_TARGETS: empty }));
			assert.match(problem, /MOVE_TARGETS is empty: name the folders/);
			assert.deepEqual(more, []);
			const beside = validateConfig(loadConfig({ ...numbered, MOVE_TARGETS: empty }));
			assert.match(beside.join(), /^Accounts are configured more than one way: .*MOVE_TARGETS/);
		}
		assert.deepEqual(problems("Archive,,b\u0007,"), [
			"MOVE_TARGETS entry 2 is empty (two commas together, or one at the start or end)",
			"MOVE_TARGETS entry 3 holds a control character or a line break",
			"MOVE_TARGETS entry 4 is empty (two commas together, or one at the start or end)",
		]);
		const list = (n: number): string => Array.from({ length: n }, (_, i) => `f${i}`).join(",");
		assert.deepEqual(problems(list(MAX_MOVE_TARGETS)), []);
		assert.deepEqual(problems(list(MAX_MOVE_TARGETS + 1)), ["MOVE_TARGETS has 51 entries; the most is 50"]);
	});

	it("move_email's description names the folders: the account's, every account's, or each one's", () => {
		const { IMAP_HOST, IMAP_USER, IMAP_PASSWORD } = base as Record<string, string>;
		const own = { NAME: "a", HOST: IMAP_HOST, USER: IMAP_USER, PASSWORD: IMAP_PASSWORD };
		const settings = (n: number, more: Record<string, string>): Record<string, string> =>
			Object.fromEntries(Object.entries({ ...own, ...more }).map(([key, value]) => [`IMAP_${n}_${key}`, value ?? ""]));
		const said = (env: Record<string, string>): string | undefined =>
			toolDefinitions(loadConfig(env))
				.find(({ name }) => name === "move_email")
				?.description.match(/The user's MOVE_TARGETS.*?written just so: (.*?)\./)?.[1];
		assert.equal(said(base), undefined);
		assert.equal(said({ ...base, MOVE_TARGETS: "A,B" }), '"A", "B"');
		const two = (first: Record<string, string>, second: Record<string, string>): string | undefined =>
			said({ ...settings(1, { NAME: "work", ...first }), ...settings(2, { NAME: "home", ...second }) });
		assert.equal(two({ MOVE_TARGETS: "A" }, { MOVE_TARGETS: "A" }), '"A"');
		assert.equal(two({ MOVE_TARGETS: "A" }, { MOVE_TARGETS: "B,C" }), 'for work "A"; for home "B", "C"');
		assert.equal(two({ MOVE_TARGETS: "A" }, {}), 'for work "A"');
		assert.equal(two({}, {}), undefined);
	});
});
