// B75: list_folders with counts: true. Each selectable folder's messages and unread ones come from STATUS, in the one LIST
// where the server has LIST-STATUS, and a folder that can't be counted says why and is never shown as empty.
import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { CommandHandler, MockCommand, MockConnection, MockPlugin, MockStorage } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor } from "./support/mcp.ts";
import { hoodiecrow, type LayoutName, LAYOUTS, recordCommands, refuse, startImap } from "./support/mocks.ts";

/** Every command that opens a folder or changes something, and those that list and count. */
const RECORDED = ["LIST", "STATUS", "SELECT", "EXAMINE", "STORE", "UID STORE", "APPEND", "UID FETCH", "UID SEARCH"];

/** An answer to one command, in place of the server's own. */
type Answer = (connection: MockConnection, parsed: MockCommand, data: string) => void;

/** Makes a plugin that answers those of a command that `when` takes with `answer`. */
const onCommand =
	(command: string, when: (data: string) => boolean, answer: Answer): MockPlugin =>
	(server) => {
		const original = server.getCommandHandler(command) as CommandHandler;
		server.setCommandHandler(command, (connection, parsed, data, callback) => {
			if (!when(data)) return original(connection, parsed, data, callback);
			answer(connection, parsed, data);
			return callback();
		});
	};

/** Connects a client to a mock server for one test; both are closed at its end. */
async function connected(
	t: TestContext,
	layout: LayoutName | MockStorage,
	plugins: (string | MockPlugin)[] = [],
): Promise<Client> {
	const server =
		typeof layout === "string" ? await startImap(layout, plugins) : hoodiecrow({ storage: layout, plugins });
	if (typeof layout !== "string") await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const mcp = await connectMcp(envFor(server.address().port));
	t.after(async () => {
		await mcp.close();
		await new Promise<void>((resolve) => server.close(resolve));
	});
	return mcp;
}

/** Makes a plugin that changes the STATUS answers in a LIST: `change` gives what is sent, or null for nothing. */
const listAnswers =
	(change: (name: unknown, attributes: unknown[]) => unknown[] | null): MockPlugin =>
	(server) => {
		const list = server.getCommandHandler("LIST") as CommandHandler;
		server.setCommandHandler("LIST", (connection, parsed, data, callback) => {
			const send = connection.send;
			connection.send = (response, ...rest): void => {
				if (response.command !== "STATUS") return send.call(connection, response, ...rest);
				const given = response.attributes ?? [];
				const name = typeof given[0] === "object" ? (given[0] as { value: string } | null)?.value : given[0];
				const attributes = change(name, given);
				if (attributes) send.call(connection, { ...response, attributes }, ...rest);
			};
			return list(connection, parsed, data, () => {
				connection.send = send;
				callback();
			});
		});
	};

/** One item and its value, as a STATUS answer has them. */
const items = (name: string, value: number): unknown[] => [{ type: "ATOM", value: name }, value];

/** What Microsoft 365 says when it is asked too fast. */
const THROTTLED = "Request is throttled. Suggested Backoff Time: 50 milliseconds";

/** Makes an answer that refuses a command: with NO or BAD, and the server's words. */
const sayTo =
	(command: string, value: string): Answer =>
	(connection, parsed, data) =>
		connection.send({ tag: parsed.tag, command, attributes: [{ type: "TEXT", value }] }, parsed.command, parsed, data);

/** How many folders of a layout can be opened. */
const SELECTABLE = 6;

describe("list_folders with counts (B75)", () => {
	for (const layout of Object.keys(LAYOUTS) as LayoutName[]) {
		it(`${layout}: each selectable folder has its messages and unread ones, and none is opened`, async (t) => {
			const sent: string[] = [];
			const mcp = await connected(t, layout, [recordCommands(RECORDED, sent)]);
			const folders = await call(mcp, "list_folders", { counts: true });
			assert.equal(folders.filter((f) => f.selectable).length, SELECTABLE);
			assert.equal(sent.filter((c) => / STATUS /.test(c)).length, SELECTABLE, "one STATUS for each");
			assert.deepEqual(
				sent.filter((c) => !/ (?:STATUS|LIST) /.test(c)),
				[],
				"nothing is opened or changed",
			);
			const inbox = folders.find((f) => f.path === "INBOX");
			// 15 of the 30, and the one flagged \Deleted.
			assert.deepEqual([inbox?.messages, inbox?.unseen], [31, 16]);
			for (const folder of folders) {
				if (!folder.selectable) {
					assert.deepEqual(Object.keys(folder), ["path", "selectable"], folder.path);
					continue;
				}
				const listed = async (args: { unseen_only?: boolean }): Promise<number> =>
					(await call(mcp, "list_emails", { folder: folder.path, limit: 1, previews: false, ...args })).total_matches;
				assert.equal(folder.messages, await listed({}), folder.path);
				assert.equal(folder.unseen, await listed({ unseen_only: true }), folder.path);
				assert.ok(!("counts_error" in folder), folder.path);
			}
		});
	}

	it("without counts it stays one LIST, and the result has no counts", async (t) => {
		const sent: string[] = [];
		const mcp = await connected(t, "gmail", ["LIST-STATUS", recordCommands(RECORDED, sent)]);
		for (const args of [{}, { counts: false }, { counts: null }]) {
			sent.length = 0;
			const folders = await call(mcp, "list_folders", args);
			assert.ok(folders.every((f) => !("messages" in f || "unseen" in f || "counts_error" in f)));
			assert.ok(!sent.some((c) => /STATUS/.test(c)), sent.join());
			assert.equal(sent.filter((c) => / X?LIST .*\*/.test(c)).length, 1, sent.join());
		}
	});

	it("counts must be true or false", async (t) => {
		const mcp = await connected(t, "gmail");
		for (const counts of ["true", 1, []])
			assert.equal(
				(await call(mcp, "list_folders", { counts })).error,
				"Error: counts must be true or false",
				String(counts),
			);
	});

	it("a server with LIST-STATUS counts all in the LIST, with the same result", async (t) => {
		const sent: string[] = [];
		const one = await connected(t, "gmail", ["LIST-STATUS", recordCommands(RECORDED, sent)]);
		const each = await connected(t, "gmail");
		assert.deepEqual(
			await call(one, "list_folders", { counts: true }),
			await call(each, "list_folders", { counts: true }),
		);
		assert.ok(!sent.some((c) => / STATUS "?[A-Z[]/i.test(c) && !/ LIST /.test(c)), sent.join());
	});

	it("a folder that the LIST gave no counts for is asked for by itself", async (t) => {
		const sent: string[] = [];
		const dropped = listAnswers((name, attributes) => (name === "Archive" ? null : attributes));
		const mcp = await connected(t, "gmail", ["LIST-STATUS", dropped, recordCommands(["STATUS"], sent)]);
		const folders = await call(mcp, "list_folders", { counts: true });
		assert.equal(sent.length, 1);
		assert.match(sent[0] ?? "", /STATUS "?Archive/);
		assert.deepEqual(
			folders.filter((f) => f.selectable && typeof f.messages !== "number"),
			[],
		);
	});

	it("a server that has LIST-STATUS but refuses it is asked for each folder", async (t) => {
		for (const command of ["NO", "BAD"]) {
			const sent: string[] = [];
			const mcp = await connected(t, "gmail", [
				"LIST-STATUS",
				onCommand("LIST", (data) => /RETURN/.test(data) && /STATUS/.test(data), sayTo(command, "Not today")),
				recordCommands(["LIST", "STATUS"], sent),
			]);
			const folders = await call(mcp, "list_folders", { counts: true });
			assert.equal(folders.filter((f) => typeof f.messages === "number").length, SELECTABLE, command);
			assert.equal(sent.filter((c) => /RETURN.*STATUS/.test(c)).length, 1, command);
			assert.equal(sent.filter((c) => !/ LIST /.test(c)).length, SELECTABLE, `${command}: each folder once`);
		}
	});

	it("a server that asks to wait on LIST-STATUS isn't asked for each folder", async (t) => {
		const sent: string[] = [];
		const mcp = await connected(t, "gmail", [
			"LIST-STATUS",
			onCommand("LIST", (data) => /RETURN/.test(data) && /STATUS/.test(data), sayTo("BAD", THROTTLED)),
			recordCommands(["STATUS"], sent),
		]);
		const folders = (await call(mcp, "list_folders", { counts: true })).filter((f) => f.selectable);
		assert.deepEqual(sent, []);
		assert.equal(folders.length, SELECTABLE);
		for (const f of folders) assert.match(f.counts_error, /^The mail server asks to wait/);
	});

	it("an answer in LIST-STATUS without one of the counts is no count, and isn't asked for again", async (t) => {
		const sent: string[] = [];
		const cut = listAnswers((name, attributes) =>
			name === "Archive" ? [attributes[0], items("MESSAGES", 3)] : attributes,
		);
		const mcp = await connected(t, "gmail", ["LIST-STATUS", cut, recordCommands(["STATUS"], sent)]);
		const folders = await call(mcp, "list_folders", { counts: true });
		const archive = folders.find((f) => f.path === "Archive");
		assert.equal(archive?.counts_error, "the server gave no counts for this folder");
		assert.ok(!("messages" in archive || "unseen" in archive));
		assert.deepEqual(sent, []);
	});

	it("a refused folder says why, and the others are counted", async (t) => {
		const mcp = await connected(t, "gmail", [refuse("STATUS", (data) => /Archive/.test(data), "Permission denied")]);
		const folders = await call(mcp, "list_folders", { counts: true });
		assert.deepEqual(
			folders.find((f) => f.path === "Archive"),
			{
				path: "Archive",
				special_use: "\\Archive",
				selectable: true,
				counts_error: 'the server gave no counts for this folder (the server said "Permission denied")',
			},
		);
		assert.equal(folders.filter((f) => typeof f.messages === "number").length, SELECTABLE - 1);
	});

	it("an answer without one of the counts is no count", async (t) => {
		const partial = onCommand(
			"STATUS",
			(data) => /Archive/.test(data),
			(connection, parsed, data) => {
				connection.send(
					{ tag: "*", attributes: [{ type: "ATOM", value: "STATUS" }, "Archive", items("MESSAGES", 3)] },
					"STATUS",
					parsed,
					data,
				);
				connection.send({ tag: parsed.tag, command: "OK" }, "STATUS", parsed, data);
			},
		);
		const mcp = await connected(t, "gmail", [partial]);
		const archive = (await call(mcp, "list_folders", { counts: true })).find((f) => f.path === "Archive");
		assert.equal(archive?.counts_error, "the server gave no counts for this folder");
		assert.ok(!("messages" in archive));
	});

	it("a folder deleted meanwhile has counts_error, and the call goes on", async (t) => {
		let gone = false;
		const missing: MockPlugin = (server) => {
			const list = server.getCommandHandler("LIST") as CommandHandler;
			server.setCommandHandler("LIST", (connection, parsed, data, callback) => {
				// imapflow asks for the one folder after the NO: it isn't there any more.
				if (!gone || !/Archive/.test(data)) return list(connection, parsed, data, callback);
				connection.send({ tag: parsed.tag, command: "OK" }, "LIST", parsed, data);
				return callback();
			});
		};
		const no = refuse("STATUS", (data) => (gone = /Archive/.test(data)), "No such mailbox");
		const mcp = await connected(t, "gmail", [missing, no]);
		const folders = await call(mcp, "list_folders", { counts: true });
		assert.equal(
			folders.find((f) => f.path === "Archive")?.counts_error,
			'the folder isn\'t there any more (the server said "No such mailbox")',
		);
		assert.equal(folders.filter((f) => typeof f.messages === "number").length, SELECTABLE - 1);
	});

	it("a folder that the server says is gone isn't listed again to find out", async (t) => {
		const sent: string[] = [];
		const gone = onCommand(
			"STATUS",
			(data) => /Archive/.test(data),
			(connection, parsed) => connection.socket.write(`${parsed.tag} NO [NONEXISTENT] Unknown\r\n`),
		);
		const mcp = await connected(t, "gmail", [gone, recordCommands(["LIST"], sent)]);
		const folders = await call(mcp, "list_folders", { counts: true });
		assert.equal(
			folders.find((f) => f.path === "Archive")?.counts_error,
			'the folder isn\'t there any more (the server said "Unknown")',
		);
		assert.ok(!sent.some((c) => /Archive/.test(c)), sent.join("\n"));
	});

	it("nothing more is sent after a request to wait, also one that comes as NO, or in answer to the next LIST", async (t) => {
		for (const [name, plugins] of [
			["as NO", [onCommand("STATUS", (data) => /Archive/.test(data), sayTo("NO", THROTTLED))]],
			[
				"at the LIST",
				[
					refuse("STATUS", (data) => /Archive/.test(data), "Not today"),
					onCommand("LIST", (data) => /Archive/.test(data), sayTo("BAD", THROTTLED)),
				],
			],
		] as const) {
			const sent: string[] = [];
			const mcp = await connected(t, "gmail", [...plugins, recordCommands(["LIST", "STATUS", "EXAMINE"], sent)]);
			const folders = await call(mcp, "list_folders", { counts: true, keywords: true });
			assert.match(sent.at(-1) ?? "", name === "as NO" ? / STATUS .*Archive/ : / LIST .*Archive/, name);
			const after = folders.slice(folders.findIndex((f) => f.path === "Archive") + 1).filter((f) => f.selectable);
			assert.ok(after.length > 0, name);
			for (const f of after) assert.match(f.counts_error, /^The mail server asks to wait/, name);
		}
	});

	it("a folder that is gone is said to be also after a BAD, and when its name finds others", async (t) => {
		const folders_ = { INBOX: {}, "": { separator: "/", folders: { "100% more*": {}, "100% moreX": {} } } };
		for (const command of ["NO", "BAD"]) {
			const gone = onCommand("STATUS", (data) => /more\*/.test(data), sayTo(command, "No such mailbox"));
			const hidden: MockPlugin = (server) => {
				const list = server.getCommandHandler("LIST") as CommandHandler;
				server.setCommandHandler("LIST", (connection, parsed, data, callback) => {
					if (!/more\*/.test(data)) return list(connection, parsed, data, callback);
					connection.socket.write(`* LIST () "/" "100% moreX"\r\n${parsed.tag} OK done\r\n`);
					return callback();
				});
			};
			const mcp = await connected(t, folders_, [gone, hidden]);
			const folder = (await call(mcp, "list_folders", { counts: true })).find((f) => f.path === "100% more*");
			assert.match(String(folder?.counts_error), /^the folder isn't there any more/, command);
		}
	});

	it("a folder that is there isn't said to be gone where the account's folders have a prefix", async (t) => {
		const folders_ = { INBOX: {}, "INBOX.": { separator: ".", folders: { Archive: {} } } };
		const refused = onCommand("STATUS", () => true, sayTo("NO", "No permission to count"));
		const mcp = await connected(t, folders_, ["NAMESPACE", refused]);
		const folders = await call(mcp, "list_folders", { counts: true });
		assert.deepEqual(folders.map((f) => f.path).sort(), ["INBOX.Archive"]);
		for (const { path, counts_error } of folders) assert.doesNotMatch(String(counts_error), /any more/, String(path));
	});

	it("a server that puts a separator before every name is asked by the path, as it is opened", async (t) => {
		const slashed: MockPlugin = (server) => {
			const list = server.getCommandHandler("LIST") as CommandHandler;
			server.setCommandHandler("LIST", (connection, parsed, data, callback) => {
				if (!/ "?\*"?/.test(data)) return list(connection, parsed, data, callback);
				connection.socket.write(
					`* LIST () "/" INBOX\r\n* LIST () "/" "/Entw&APw-rfe"\r\n` +
						(/STATUS/.test(data) ? '* STATUS "Entw&APw-rfe" (MESSAGES 1 UNSEEN 1)\r\n' : "") +
						`${parsed.tag} OK done\r\n`,
				);
				return callback();
			});
		};
		const message = { raw: "Subject: x\r\n\r\nx" };
		const storage = { INBOX: {}, "": { separator: "/", folders: { "Entw&APw-rfe": { messages: [message] } } } };
		for (const plugins of [[], ["LIST-STATUS"]]) {
			const mcp = await connected(t, storage, [...plugins, slashed]);
			const folder = (await call(mcp, "list_folders", { counts: true })).find((f) => f.path === "Entwürfe");
			assert.deepEqual([folder?.messages, folder?.counts_error], [1, undefined]);
		}
	});

	it("another folder's numbers are never given", async (t) => {
		const wrong = onCommand(
			"STATUS",
			(data) => /Archive/.test(data),
			(connection, parsed) =>
				connection.socket.write(`* STATUS INBOX (MESSAGES 31 UNSEEN 16)\r\n${parsed.tag} OK done\r\n`),
		);
		const mcp = await connected(t, "gmail", [wrong]);
		const archive = (await call(mcp, "list_folders", { counts: true })).find((f) => f.path === "Archive");
		assert.equal(archive?.counts_error, "the server gave no counts for this folder");
		assert.ok(!("messages" in archive));
	});

	it("numbers that came before a refusal aren't kept", async (t) => {
		const words = "Some of the requested messages no longer exist";
		const early = (parsed: MockCommand): string =>
			`* STATUS Archive (MESSAGES 8 UNSEEN 7)\r\n${parsed.tag} NO ${words}\r\n`;
		const single = onCommand(
			"STATUS",
			(data) => /Archive/.test(data),
			(connection, parsed) => connection.socket.write(early(parsed)),
		);
		const all = onCommand(
			"LIST",
			(data) => /RETURN.*STATUS/.test(data),
			(connection, parsed) => connection.socket.write(early(parsed)),
		);
		const one = await connected(t, "gmail", [single]);
		const archive = (await call(one, "list_folders", { counts: true })).find((f) => f.path === "Archive");
		assert.equal(typeof archive?.counts_error, "string");
		assert.equal(archive?.messages, undefined);
		// Of all in one command: each is then asked for by itself.
		const sent: string[] = [];
		const many = await connected(t, "gmail", ["LIST-STATUS", all, recordCommands(["STATUS"], sent)]);
		const counted = (await call(many, "list_folders", { counts: true })).find((f) => f.path === "Archive");
		assert.notEqual(counted?.messages, 8);
		assert.equal(sent.length, SELECTABLE);
	});

	it("a BYE in answer to the command fails the call, as any lost connection does", async (t) => {
		const bye = onCommand(
			"STATUS",
			(data) => /Archive/.test(data),
			(connection, parsed) => connection.socket.write(`${parsed.tag} BYE closing\r\n`),
		);
		const mcp = await connected(t, "gmail", [bye]);
		assert.match((await call(mcp, "list_folders", { counts: true })).error, /^Error: .*[Cc]onnection/);
	});

	it("a server that asks to wait isn't asked again: the folders left say so", async (t) => {
		const sent: string[] = [];
		const throttled = onCommand("STATUS", () => sent.length >= 2, sayTo("BAD", THROTTLED));
		const mcp = await connected(t, "gmail", [throttled, recordCommands(["STATUS"], sent)]);
		const folders = (await call(mcp, "list_folders", { counts: true })).filter((f) => f.selectable);
		assert.equal(sent.length, 2);
		assert.equal(folders.filter((f) => typeof f.messages === "number").length, 1);
		const left = folders.filter((f) => "counts_error" in f);
		assert.equal(left.length, SELECTABLE - 1);
		for (const f of left)
			assert.match(f.counts_error, /^The mail server asks to wait before the next command .*try again/);
	});

	it("a connection lost while counting fails the call", async (t) => {
		let asked = 0;
		const lost = onCommand(
			"STATUS",
			() => ++asked === 3,
			(connection) => connection.socket.destroy(),
		);
		const mcp = await connected(t, "gmail", [lost]);
		assert.match((await call(mcp, "list_folders", { counts: true })).error, /^Error: .*(?:connection|Connection)/);
		assert.equal(asked, 3);
	});

	it("folders with spaces, quotes, backslashes and other letters are counted", async (t) => {
		// Each name as a mail server has it (IMAP's modified UTF-7), and as it is shown.
		const names = {
			"Two words": "Two words",
			'A "quoted" one': 'A "quoted" one',
			"back\\slash": "back\\slash",
			"Entw&APw-rfe": "Entwürfe",
			"&ZeVnLIqe-": "日本語",
			"100% &- more*": "100% & more*",
		};
		const message = { raw: "Subject: x\r\n\r\nx" };
		const folders_ = Object.fromEntries(Object.keys(names).map((n) => [n, { messages: [message] }]));
		for (const plugins of [[], ["LIST-STATUS"]]) {
			const sent: string[] = [];
			const mcp = await connected(t, { INBOX: {}, "": { separator: "/", folders: folders_ } }, [
				...plugins,
				recordCommands(["STATUS"], sent),
			]);
			const folders = (await call(mcp, "list_folders", { counts: true })).filter((f) => f.path !== "INBOX");
			assert.deepEqual(folders.map((f) => f.path).sort(), Object.values(names).sort());
			for (const f of folders) assert.deepEqual([f.messages, f.unseen, f.counts_error], [1, 1, undefined], f.path);
			assert.equal(sent.length, plugins.length ? 0 : folders.length + 1);
		}
	});
});
