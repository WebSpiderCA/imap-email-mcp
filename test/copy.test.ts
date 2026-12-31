// B108: copy_email copies emails with COPY alone, so the originals stay as they are.
import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { CommandHandler, MockFolder, MockPlugin } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor } from "./support/mcp.ts";
import { hoodiecrow, inspect, MUTATING_COMMANDS, recordCommands, refuse } from "./support/mocks.ts";

/** Makes a folder with one message of each subject, all of them read. */
const holding = (...subjects: string[]): MockFolder => ({
	messages: subjects.map((subject) => ({
		raw: `From: a@example.com\r\nSubject: ${subject}\r\nMessage-ID: <${subject}@example.com>\r\n\r\nx`,
		flags: ["\\Seen"],
	})),
});

/** Connects a client to a mock with three emails in INBOX; `sent` gets the commands that change something. */
async function connected(
	t: TestContext,
	plugins: (string | MockPlugin)[] = ["UIDPLUS"],
	env: Record<string, string> = {},
): Promise<{ mcp: Client; sent: string[]; port: number }> {
	const sent: string[] = [];
	const server = hoodiecrow({
		storage: {
			INBOX: holding("one", "two", "three"),
			"": {
				separator: "/",
				folders: {
					Archive: {},
					Parent: { flags: ["\\Noselect"] },
					Bin: { ...holding("binned"), "special-use": "\\Trash", folders: { Inner: {} } },
					Junk: { ...holding("junked"), "special-use": "\\Junk" },
					"[Gmail]": { flags: ["\\Noselect"], folders: { Starred: {}, "All Mail": { "special-use": "\\All" } } },
				},
			},
		},
		plugins: ["SPECIAL-USE", ...plugins, recordCommands([...MUTATING_COMMANDS, "CREATE", "APPEND"], sent)],
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address();
	const mcp = await connectMcp(envFor(port, env));
	t.after(async () => {
		await mcp.close();
		await new Promise<void>((resolve) => server.close(resolve));
	});
	return { mcp, sent, port };
}

/** The commands without their tags. */
const untagged = (sent: string[]): string[] => sent.map((line) => line.trim().replace(/^\S+ /, ""));

/** Drops the connection when UID 2 is to be copied. */
const dropsSecond: MockPlugin = (server) => {
	const copy = server.getCommandHandler("UID COPY") as CommandHandler;
	server.setCommandHandler("UID COPY", (connection, parsed, data, callback) => {
		if (!/ UID COPY 2 /.test(data)) return copy(connection, parsed, data, callback);
		connection.socket.destroy();
		return callback();
	});
};

const LOST =
	'The connection was lost while copying UID 2. The copy may be in "Archive": look there, and do not copy it again before that';

describe("copy_email (B108)", () => {
	it("copies one email with one COPY, and the original stays as it is", async (t) => {
		const { mcp, sent, port } = await connected(t);
		const before = (await inspect(port, "INBOX")).map(({ uid, flags }) => [uid, flags]);
		assert.deepEqual(await call(mcp, "copy_email", { uid: 2, target_folder: "Archive" }), {
			copied: true,
			uid: 2,
			from: "INBOX",
			to: "Archive",
			new_uid: 1,
			copied_as: "separate_email",
		});
		assert.deepEqual(untagged(sent), ["UID COPY 2 Archive"]);
		assert.deepEqual(
			(await inspect(port, "INBOX")).map(({ uid, flags }) => [uid, flags]),
			before,
		);
		assert.deepEqual(
			(await inspect(port, "Archive")).map((m) => m.parsed.subject),
			["two"],
		);
	});

	it("copies a list one by one, and names what isn't there; without UIDPLUS there are no new UIDs", async (t) => {
		const { mcp, sent } = await connected(t, []);
		assert.deepEqual(await call(mcp, "copy_email", { uids: [3, 9, 1], target_folder: "Archive" }), {
			copied: [3, 1],
			not_found: [9],
			from: "INBOX",
			to: "Archive",
			new_uids: null,
			copied_as: "separate_email",
		});
		assert.deepEqual(untagged(sent), ["UID COPY 3 Archive", "UID COPY 1 Archive"]);
		assert.match((await call(mcp, "copy_email", { uid: 9, target_folder: "Archive" })).error, /No message with UID 9/);
	});

	it("refuses its own folder, Trash, Spam and a folder that isn't there, and copies nothing", async (t) => {
		const { mcp, sent } = await connected(t, ["UIDPLUS"], { IMAP_TRASH_FOLDER: "Archive" });
		for (const [target, message] of [
			["INBOX", /are the same folder on this server/],
			["inbox", /are the same folder on this server/],
			["Archive", /^Error: "Archive" is Trash, or inside it: delete_email moves an email there\. Nothing was copied$/],
			["Bin", /is Trash, or inside it/],
			["bin", /is Trash, or inside it/],
			["Bin/Inner", /is Trash, or inside it/],
			["Junk", /^Error: "Junk" is Spam, or inside it: move_email moves an email there\. Nothing was copied$/],
			["Nowhere", /^Error: There is no folder "Nowhere"/],
			["Parent", /^Error: There is no folder "Parent"/],
		] as const) {
			for (const which of [{ uid: 1 }, { uids: [1, 2] }])
				assert.match((await call(mcp, "copy_email", { ...which, target_folder: target })).error, message, target);
		}
		assert.deepEqual(sent, []);
	});

	it("MOVE_TARGETS counts for it too, before any connection", async (t) => {
		const mcp = await connectMcp(envFor(1, { MOVE_TARGETS: "Archive" }));
		t.after(() => mcp.close());
		assert.match(
			(await call(mcp, "copy_email", { uid: 1, target_folder: "Other" })).error,
			/target_folder "Other" isn't allowed: MOVE_TARGETS allows only "Archive"/,
		);
	});

	it("on Gmail a copy is a label, and nothing is copied out of Trash or Spam", async (t) => {
		const { mcp, sent } = await connected(t, ["UIDPLUS", "X-GM-EXT-1"]);
		for (const [folder, name] of [
			["Bin", "Trash"],
			["Junk", "Spam"],
		] as const) {
			assert.equal(
				(await call(mcp, "copy_email", { uid: 1, folder, target_folder: "Archive" })).error,
				`Error: On Gmail a copy out of ${name} takes the email out of it: use move_email if that is meant. Nothing was copied`,
			);
		}
		assert.deepEqual(sent, []);
		const res = await call(mcp, "copy_email", { uid: 1, target_folder: "Archive" });
		assert.deepEqual([res.copied, res.copied_as], [true, "gmail_label"]);
		for (const name of ["[Gmail]/All Mail", "[Gmail]/Starred"])
			assert.match(
				(await call(mcp, "copy_email", { uid: 1, target_folder: name })).error,
				/is one of Gmail's own folders: a copy goes only to INBOX or a label of your own\. Nothing was copied$/,
			);
	});

	it("elsewhere an email can be copied out of Trash", async (t) => {
		const { mcp } = await connected(t);
		assert.equal((await call(mcp, "copy_email", { uid: 1, folder: "Bin", target_folder: "Archive" })).copied, true);
	});

	it("a refused copy has the server's words, and the rest of a list goes on", async (t) => {
		const { mcp } = await connected(t, [refuse("UID COPY", (data) => / UID COPY 2 /.test(data), "Over quota")]);
		const reason = 'The server refused to copy UID 2 to "Archive" (the server said "Over quota"); nothing was copied';
		assert.equal((await call(mcp, "copy_email", { uid: 2, target_folder: "Archive" })).error, `Error: ${reason}`);
		const many = await call(mcp, "copy_email", { uids: [1, 2, 3], target_folder: "Archive" });
		assert.deepEqual([many.copied, many.failed, many.not_attempted], [[1, 3], { 2: reason }, undefined]);
	});

	it("a connection lost during a copy says that the copy may be there, and the rest isn't tried", async (t) => {
		const { mcp } = await connected(t, [dropsSecond]);
		assert.equal((await call(mcp, "copy_email", { uid: 2, target_folder: "Archive" })).error, `Error: ${LOST}`);
		const many = await call(mcp, "copy_email", { uids: [1, 2, 3], target_folder: "Archive" });
		assert.deepEqual([many.copied, many.failed, many.not_attempted], [[1], { 2: LOST }, [3]]);
	});
});
