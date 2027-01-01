// B109: the folders outside the account's own tree, which other users share or which are public (NAMESPACE, RFC 2342):
// listed with whose they are, opened by the path listed, and never taken for one of the account's own.
import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { CommandHandler, MockFolder, MockImapServer, MockPlugin, MockStorage } from "./support/hoodiecrow.ts";
import type { ImapFlow } from "imapflow";
import { openSharedFolders, ownerOf } from "../src/lib/sharedFolders.ts";
import { call, connectMcp, envFor, sendEnv } from "./support/mcp.ts";
import { hoodiecrow, inbox, recordCommands, refuse, startSmtp } from "./support/mocks.ts";

/** Makes a folder with one message of this subject for each. */
const holding = (...subjects: string[]): MockFolder => ({
	messages: subjects.map((subject) => ({
		raw: `From: a@example.com\r\nSubject: ${subject}\r\nMessage-ID: <${subject.replace(/\W/g, "")}@example.com>\r\n\r\ntext`,
	})),
});

/** The folders the account has on both servers. */
const own = (): Record<string, MockFolder> => ({ Drafts: {}, Sent: {}, Trash: {}, Projects: holding("own project") });

/** The namespaces that aren't the account's: another user's folder, and a public tree with a Trash and Sent of its own. */
const others = (): MockStorage => ({
	"user.": { separator: ".", type: "user", folders: { bob: holding("from bob") } },
	"shared.": {
		separator: ".",
		type: "shared",
		folders: {
			team: holding("team one", "team two"),
			Trash: { ...holding("team trash"), "special-use": "\\Trash" },
			Sent: { ...holding("team sent"), "special-use": "\\Sent" },
		},
	},
});

/** A server that keeps the account's folders under "INBOX.", with `more` beside those that it has. */
const prefixed = (more: Record<string, MockFolder> = {}): MockStorage => ({
	INBOX: inbox(),
	"INBOX.": { separator: ".", type: "personal", folders: { ...own(), ...more } },
	...others(),
});

/** A server whose own folders have no prefix. */
const plain = (): MockStorage => ({
	INBOX: inbox(),
	"": { separator: ".", type: "personal", folders: own() },
	...others(),
});

/** Every command that names a folder. */
const RECORDED = ["LIST", "STATUS", "SELECT", "EXAMINE", "UID COPY", "UID MOVE", "UID STORE", "UID EXPUNGE", "APPEND"];

/** The folders outside the account, as list_folders gives them. */
const SHARED = [
	["shared.Sent", "shared"],
	["shared.Trash", "shared"],
	["shared.team", "shared"],
	["user.bob", "other_user"],
];

/** Lists INBOX for `LIST "" "INBOX"` also where the account's folders have a prefix, as real servers do and the mock doesn't. */
const listsInbox: MockPlugin = (server) => {
	const list = server.getCommandHandler("LIST") as CommandHandler;
	server.setCommandHandler("LIST", (connection, parsed, data, callback) => {
		if (/ LIST "" "?INBOX"?\s*$/.test(data))
			connection.send(
				{ tag: "*", attributes: [{ type: "ATOM", value: "LIST" }, [], ".", "INBOX"] },
				"LIST",
				parsed,
				data,
			);
		return list(connection, parsed, data, callback);
	});
};

/** Connects a client to a mock server for one test; both are closed at its end. */
async function connected(
	t: TestContext,
	storage: MockStorage,
	plugins: (string | MockPlugin)[] = [],
	env: Record<string, string> = {},
): Promise<{ mcp: Client; server: MockImapServer }> {
	const server = hoodiecrow({ storage, plugins: ["NAMESPACE", ...("" in storage ? [] : [listsInbox]), ...plugins] });
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const mcp = await connectMcp({ ...envFor(server.address().port), ...env });
	t.after(async () => {
		await mcp.close();
		await new Promise<void>((resolve) => server.close(resolve));
	});
	return { mcp, server };
}

/** The subjects in a folder, newest first. */
const subjectsIn = async (mcp: Client, folder: string): Promise<string[]> =>
	(await call(mcp, "list_emails", { folder })).messages.map((m) => m.subject);

/** The folders of a listing that aren't the account's own, each with its owner. */
const sharedOf = (folders: { path: string; owner?: string }[]): unknown[] =>
	folders
		.filter((f) => f.owner)
		.map((f) => [f.path, f.owner])
		.sort();

describe("folders outside the account's own tree (B109)", () => {
	for (const [name, storage, prefix] of [
		["a prefix for the account's own folders", prefixed, "INBOX."],
		["no prefix", plain, ""],
	] as const) {
		it(`${name}: list_folders gives them last, with whose they are`, async (t) => {
			const { mcp } = await connected(t, storage(), ["SPECIAL-USE"]);
			const folders = await call(mcp, "list_folders");
			assert.deepEqual(sharedOf(folders), SHARED);
			const firstShared = folders.findIndex((f) => f.owner);
			assert.ok(folders.slice(firstShared).every((f) => f.owner && f.selectable && !f.special_use));
			assert.deepEqual(
				folders
					.slice(0, firstShared)
					.map((f) => f.path)
					.sort(),
				["INBOX", ...Object.keys(own()).map((f) => prefix + f)].sort(),
			);
		});

		it(`${name}: they are read by the path listed, and counted`, async (t) => {
			const { mcp } = await connected(t, storage());
			assert.deepEqual((await subjectsIn(mcp, "shared.team")).sort(), ["team one", "team two"]);
			assert.deepEqual(await subjectsIn(mcp, "user.bob"), ["from bob"]);
			assert.equal((await call(mcp, "get_email", { uid: 1, folder: "user.bob" })).subject, "from bob");
			assert.deepEqual(await subjectsIn(mcp, "Projects"), ["own project"]);
			assert.deepEqual(await subjectsIn(mcp, `${prefix}Projects`), ["own project"]);
			const team = (await call(mcp, "list_folders", { counts: true })).find((f) => f.path === "shared.team");
			assert.deepEqual([team?.messages, team?.unseen, team?.counts_error], [2, 2, undefined]);
		});

		it(`${name}: an email moves between them and the account's own`, async (t) => {
			const { mcp } = await connected(t, storage(), ["UIDPLUS", "MOVE"]);
			const out = await call(mcp, "move_email", { uid: 1, source_folder: "shared.team", target_folder: "Projects" });
			assert.equal(out.moved, true, JSON.stringify(out));
			assert.deepEqual(await subjectsIn(mcp, "shared.team"), ["team two"]);
			assert.deepEqual((await subjectsIn(mcp, "Projects")).sort(), ["own project", "team one"]);
			const back = await call(mcp, "move_email", { uid: 1, source_folder: "Projects", target_folder: "user.bob" });
			assert.equal(back.moved, true, JSON.stringify(back));
			assert.deepEqual((await subjectsIn(mcp, "user.bob")).sort(), ["from bob", "own project"]);
		});

		it(`${name}: a deleted email goes to the account's own Trash, also from a folder called Trash`, async (t) => {
			const { mcp } = await connected(t, storage(), ["SPECIAL-USE", "UIDPLUS", "MOVE"]);
			for (const folder of ["shared.team", "shared.Trash"]) {
				const out = await call(mcp, "delete_email", { uid: 1, folder });
				assert.deepEqual([out.deleted, out.moved_to], [true, `${prefix}Trash`], JSON.stringify(out));
			}
			assert.deepEqual((await subjectsIn(mcp, "Trash")).sort(), ["team one", "team trash"]);
			const again = await call(mcp, "delete_email", { uid: 1, folder: "Trash" });
			assert.match(again.error, /already in Trash/);
		});

		it(`${name}: a draft is saved in the account's own Drafts`, async (t) => {
			const storageWith = storage();
			(storageWith["shared."] as MockFolder & { folders: Record<string, MockFolder> }).folders.Drafts = {
				"special-use": "\\Drafts",
			};
			const { mcp } = await connected(t, storageWith, ["SPECIAL-USE", "UIDPLUS"]);
			const draft = await call(mcp, "create_draft", { to: "a@example.com", subject: "mine", body: "x" });
			assert.equal(draft.folder, `${prefix}Drafts`, JSON.stringify(draft));
			assert.deepEqual(await subjectsIn(mcp, "shared.Drafts"), []);
		});

		it(`${name}: all_folders searches them only when asked, without their Trash`, async (t) => {
			const { mcp } = await connected(t, storage(), ["SPECIAL-USE"]);
			const query = { all_folders: true, limit: 50 };
			const without = await call(mcp, "search_emails", query);
			assert.ok(!without.folders_searched.some((f: string) => /^(?:shared|user)\./.test(f)));
			const asked = await call(mcp, "search_emails", { ...query, shared_folders: true });
			assert.deepEqual(asked.folders_searched, [...without.folders_searched, "shared.Sent", "shared.team", "user.bob"]);
			assert.equal(asked.total_matches, without.total_matches + 4);
			assert.ok(!("shared_folders_skipped" in asked));
		});
	}

	it("a server that lists them with the account's own: all_folders says how many it leaves out", async (t) => {
		const { "": root, ...rest } = plain();
		const tree = { ...(root as { folders: Record<string, MockFolder> }).folders };
		// The mock lists what is in the account's own namespace, so the shared folders are put there as well.
		const listedToo: MockStorage = {
			...rest,
			"": { separator: ".", type: "personal", folders: { ...tree, shared: { folders: { team: holding("x") } } } },
		};
		const { mcp } = await connected(t, listedToo);
		const folders = await call(mcp, "list_folders");
		assert.equal(folders.filter((f) => f.path === "shared.team").length, 1, "once, though in two lists");
		const found = await call(mcp, "search_emails", { all_folders: true });
		assert.ok(found.shared_folders_skipped >= 1, JSON.stringify(found.shared_folders_skipped));
		assert.ok(!found.folders_searched.includes("shared.team"));
	});

	it("a shared folder is never taken for a Trash, Drafts or Sent that the account doesn't have", async (t) => {
		const roles = { Trash: {}, Drafts: {}, Sent: {} };
		const { mcp } = await connected(t, {
			INBOX: inbox(),
			"": { separator: ".", type: "personal", folders: { Projects: {}, shared: { folders: roles } } },
			"shared.": { separator: ".", type: "shared", folders: {} },
		});
		assert.match((await call(mcp, "delete_email", { uid: 1 })).error, /Could not find the trash folder/);
		const draft = await call(mcp, "create_draft", { to: "a@example.com", subject: "x", body: "x" });
		assert.match(draft.error, /Could not find the drafts folder/);
		assert.equal((await call(mcp, "list_emails", {})).total_matches, 31);
	});

	it("a shared Trash that the server flags takes no role from the account's own, also with a name in another language", async (t) => {
		for (const name of ["Trash", "Papierkorb"]) {
			// The mock lists only the account's own namespace, so the shared folders are in it.
			const shared = {
				folders: { Trash: { ...holding("theirs"), "special-use": "\\Trash" }, Sent: { "special-use": "\\Sent" } },
			};
			const { mcp } = await connected(
				t,
				{
					INBOX: inbox(),
					"": { separator: ".", type: "personal", folders: { [name]: holding("old"), Sent: {}, shared } },
					"shared.": { separator: ".", type: "shared", folders: {} },
				},
				["SPECIAL-USE", "UIDPLUS", "MOVE"],
			);
			const folders = await call(mcp, "list_folders");
			const uses = Object.fromEntries(folders.map((f) => [f.path, f.special_use]));
			assert.deepEqual(
				[uses[name], uses.Sent, uses["shared.Trash"], uses["shared.Sent"]],
				["\\Trash", "\\Sent", undefined, undefined],
			);
			for (const shared_folders of [false, true]) {
				const { folders_searched: searched } = await call(mcp, "search_emails", { all_folders: true, shared_folders });
				assert.ok(!searched.includes(name) && !searched.includes("shared.Trash"), searched.join());
			}
			assert.equal((await call(mcp, "delete_email", { uid: 1 })).moved_to, name);
		}
	});

	it("IMAP_TRASH_FOLDER can name a shared folder: deleted emails go there, and it isn't searched", async (t) => {
		for (const storage of [prefixed(), plain()]) {
			const { mcp } = await connected(t, storage, ["UIDPLUS", "MOVE"], { IMAP_TRASH_FOLDER: "shared.team" });
			const found = await call(mcp, "search_emails", { all_folders: true, shared_folders: true });
			assert.ok(found.folders_searched.includes("user.bob") && !found.folders_searched.includes("shared.team"));
			assert.equal((await call(mcp, "delete_email", { uid: 1 })).moved_to, "shared.team");
		}
	});

	it("a namespace that is listed as a folder of its own isn't shown: its name means the account's own", async (t) => {
		const root: MockPlugin = (server) => {
			const list = server.getCommandHandler("LIST") as CommandHandler;
			server.setCommandHandler("LIST", (connection, parsed, data, callback) => {
				if (/"?shared\."? "?\*/.test(data))
					connection.send(
						{ tag: "*", attributes: [{ type: "ATOM", value: "LIST" }, [], ".", "shared"] },
						"LIST",
						parsed,
						data,
					);
				return list(connection, parsed, data, callback);
			});
		};
		const flat: MockStorage = {
			...plain(),
			"": { separator: ".", type: "personal", folders: { ...own(), shared: holding("mine") } },
		};
		for (const [storage, path] of [
			[prefixed({ shared: holding("mine") }), "INBOX.shared"],
			[flat, "shared"],
		] as const) {
			const { mcp } = await connected(t, storage, [root]);
			const folders = await call(mcp, "list_folders");
			assert.deepEqual(sharedOf(folders), SHARED);
			assert.ok(folders.some((f) => f.path === path && !f.owner && f.selectable));
			assert.deepEqual(await subjectsIn(mcp, "shared"), ["mine"]);
			const searched = await call(mcp, "search_emails", { all_folders: true });
			assert.ok(searched.folders_searched.includes(path) && !("folders_failed" in searched));
		}
	});

	it("shared_folders needs all_folders", async (t) => {
		const { mcp } = await connected(t, plain());
		const { error } = await call(mcp, "search_emails", { shared_folders: true });
		assert.match(error, /^Error: shared_folders: true needs all_folders: true/);
	});

	it("a path that is also one of the account's own is refused, and nothing is done", async (t) => {
		const sent: string[] = [];
		const { mcp } = await connected(t, prefixed({ shared: { folders: { team: holding("mine") } } }), [
			recordCommands(RECORDED, sent),
		]);
		const entry = (await call(mcp, "list_folders", { counts: true })).find((f) => f.path === "shared.team");
		assert.deepEqual(entry, { path: "shared.team", selectable: false, owner: "shared" });
		const searched = await call(mcp, "search_emails", { all_folders: true, shared_folders: true });
		assert.ok(!searched.folders_searched.includes("shared.team") && !("folders_failed" in searched));
		sent.length = 0;
		for (const [tool, args] of [
			["list_emails", { folder: "shared.team" }],
			["delete_email", { folder: "shared.team", uid: 1 }],
			["move_email", { uid: 1, target_folder: "shared.team" }],
		] as const) {
			const { error } = await call(mcp, tool, args);
			assert.match(
				error,
				/"shared\.team" could be two folders: this account's own, which "INBOX\.shared\.team" names/,
				tool,
			);
		}
		assert.ok(!sent.some((c) => /UID|"?INBOX\.shared/.test(c) && !/ LIST /.test(c)), sent.join("\n"));
		assert.deepEqual(await subjectsIn(mcp, "INBOX.shared.team"), ["mine"]);
	});

	// B115: a namespace comes as the server writes it, in modified UTF-7. Both ways of listing are in oddfolders.test.ts.
	it("a namespace with an accent is known too when the server has turned UTF-8 names on", () => {
		const client = {
			enabled: new Set(["UTF8=ACCEPT"]),
			capabilities: new Map(),
			namespace: { prefix: "", delimiter: "/" },
			namespaces: { personal: [], other: false, shared: [{ prefix: "&AMk-quipe/", delimiter: "/" }] },
		} as unknown as ImapFlow;
		openSharedFolders(client);
		assert.equal(ownerOf(client, "Équipe/Drafts"), "shared");
		assert.equal(ownerOf(client, "Drafts"), undefined);
	});

	it("a server that only knows IMAP4rev2 has namespaces in UTF-8, which aren't decoded", () => {
		for (const [version, shown] of [
			["IMAP4rev2", "A&-B/Drafts"],
			["IMAP4rev1", "A&B/Drafts"],
		] as const) {
			const client = {
				enabled: new Set(),
				capabilities: new Map([[version, true]]),
				namespace: { prefix: "", delimiter: "/" },
				namespaces: { personal: [], other: false, shared: [{ prefix: "A&-B/", delimiter: "/" }] },
			} as unknown as ImapFlow;
			openSharedFolders(client);
			assert.equal(ownerOf(client, shown), "shared", version);
		}
	});

	it("when the server refuses to say which of two folders is there, neither is opened", async (t) => {
		for (const reference of ["shared.", "INBOX."]) {
			const hidden: MockPlugin = (server) => {
				const list = server.getCommandHandler("LIST") as CommandHandler;
				server.setCommandHandler("LIST", (connection, parsed, data, callback) => {
					const isAsked = / LIST /.test(data) && data.includes(`"${reference}"`) && /team"?\s*$/.test(data);
					if (!isAsked) return list(connection, parsed, data, callback);
					connection.socket.write(`${parsed.tag} NO Access denied\r\n`);
					return callback();
				});
			};
			const { mcp, server } = await connected(
				t,
				prefixed({ shared: { folders: { team: holding("mine") } } }),
				["UIDPLUS", hidden],
				{ ALLOW_PERMANENT_DELETE: "true" },
			);
			const { error } = await call(mcp, "delete_email", { folder: "shared.team", uid: 1, permanent: true });
			assert.match(error, /own folder "INBOX\.shared\.team" or one outside the account.*refused to say.*Access denied/);
			assert.equal(server.getMailbox("INBOX.shared.team")?.messages.length, 1, reference);
			assert.equal(server.getMailbox("shared.team")?.messages.length, 2, reference);
			assert.deepEqual(await subjectsIn(mcp, "INBOX.shared.team"), ["mine"]);
		}
	});

	it("a second own namespace may have no prefix: its folders are listed and opened, and others' aren't among them", async (t) => {
		const storage: MockStorage = {
			INBOX: inbox(),
			"Old/": { separator: "/", type: "personal", folders: { Notes: holding("old") } },
			"": { separator: "/", type: "personal", folders: { Root: holding("root") } },
			"Dept/": { separator: "/", type: "shared", folders: { Team: holding("theirs") } },
		};
		/** The mock lists only the first namespace for a `LIST ""`. A real server lists all that it has without a prefix, and others. */
		const all: MockPlugin = (server) => {
			const list = server.getCommandHandler("LIST") as CommandHandler;
			server.setCommandHandler("LIST", (connection, parsed, data, callback) => {
				if (/ LIST "" "?(\*|Root)"?/.test(data)) connection.socket.write('* LIST () "/" Root\r\n');
				if (/ LIST "" "?\*"?/.test(data)) connection.socket.write('* LIST () "/" Dept/Team\r\n');
				return list(connection, parsed, data, callback);
			});
		};
		const { mcp } = await connected(t, storage, [all]);
		const folders = await call(mcp, "list_folders", { counts: true });
		const rows = folders.filter((f) => f.path !== "INBOX").map((f) => [f.path, f.owner, f.messages]);
		assert.deepEqual(rows.sort(), [
			["Dept/Team", "shared", 1],
			["Old/Notes", undefined, 1],
			["Root", undefined, 1],
		]);
		assert.deepEqual(await subjectsIn(mcp, "Root"), ["root"]);
		assert.deepEqual(await subjectsIn(mcp, "Notes"), ["old"]);
	});

	it("all of the account's own namespaces are its own, also one inside a shared one", async (t) => {
		const more: MockStorage = {
			"Dept/": { separator: "/", type: "shared", folders: { Team: holding("theirs"), Drafts: {} } },
			"Dept/Private/": {
				separator: "/",
				type: "personal",
				folders: { Ideas: holding("idea"), Entwurf: { "special-use": "\\Drafts" } },
			},
		};
		for (const first of ["", "INBOX/"]) {
			const storage: MockStorage = {
				INBOX: inbox(),
				[first]: { separator: "/", type: "personal", folders: { Projects: holding("own project") } },
				...more,
			};
			const { mcp } = await connected(t, storage, ["SPECIAL-USE"]);
			const folders = await call(mcp, "list_folders", { counts: true });
			const rows = folders.map((f) => [f.path, f.owner]).sort();
			assert.deepEqual(
				rows,
				[
					["INBOX", undefined],
					[`${first}Projects`, undefined],
					["Dept/Private/Ideas", undefined],
					["Dept/Private/Entwurf", undefined],
					["Dept/Team", "shared"],
					["Dept/Drafts", "shared"],
				].sort(),
				first,
			);
			assert.deepEqual(await subjectsIn(mcp, "Dept/Private/Ideas"), ["idea"]);
			const draft = await call(mcp, "create_draft", { to: "a@example.com", subject: "s", body: "b" });
			assert.equal(draft.folder, "Dept/Private/Entwurf", JSON.stringify(draft));
		}
	});

	it("a second own namespace that starts with the separator keeps its folders apart from the first's", async (t) => {
		const { mcp } = await connected(t, {
			INBOX: inbox(),
			"": { separator: "/", type: "personal", folders: { old: { folders: { Notes: holding("one") } } } },
			"/old/": { separator: "/", type: "personal", folders: { Notes: holding("two", "three") } },
		});
		const folders = (await call(mcp, "list_folders", { counts: true })).filter((f) => /Notes/.test(f.path));
		assert.deepEqual(folders.map((f) => [f.path, f.messages]).sort(), [
			["/old/Notes", 2],
			["old/Notes", 1],
		]);
		assert.deepEqual(await subjectsIn(mcp, "old/Notes"), ["one"]);
		assert.deepEqual((await subjectsIn(mcp, "/old/Notes")).sort(), ["three", "two"]);
	});

	it("a server that lists only some of the shared folders with the account's own is asked for the rest", async (t) => {
		const some: MockPlugin = (server) => {
			const list = server.getCommandHandler("LIST") as CommandHandler;
			server.setCommandHandler("LIST", (connection, parsed, data, callback) => {
				if (/ LIST "(INBOX\.)?" "?\*"?/.test(data)) connection.socket.write('* LIST () "." shared.team\r\n');
				return list(connection, parsed, data, callback);
			});
		};
		for (const storage of [prefixed(), plain()]) {
			const { mcp } = await connected(t, storage, [some]);
			const shared = (await call(mcp, "list_folders")).filter((f) => f.owner);
			assert.deepEqual(sharedOf(shared), SHARED);
		}
	});

	it("the account's own prefix may have an accent, with others' folders and without", async (t) => {
		for (const more of [{}, others()]) {
			const folders = { ...own(), "Entw&APw-rfe": holding("idea") };
			const storage: MockStorage = {
				INBOX: inbox(),
				"Bo&AO4-te.": { separator: ".", type: "personal", folders },
				...more,
			};
			const { mcp } = await connected(t, storage, ["UIDPLUS", "MOVE"]);
			const paths = (await call(mcp, "list_folders")).filter((f) => !f.owner).map((f) => f.path);
			assert.deepEqual(
				paths.sort(),
				["INBOX", ...["Drafts", "Sent", "Trash", "Projects", "Entwürfe"].map((f) => `Boîte.${f}`)].sort(),
			);
			assert.deepEqual(await subjectsIn(mcp, "Boîte.Entwürfe"), ["idea"]);
			const moved = await call(mcp, "move_email", { uid: 1, source_folder: "Entwürfe", target_folder: "Projects" });
			assert.equal(moved.moved, true, JSON.stringify(moved));
			assert.deepEqual((await subjectsIn(mcp, "Projects")).sort(), ["idea", "own project"]);
		}
	});

	it("a shared folder that can't be opened is meant by its path all the same: no own one is opened or emptied", async (t) => {
		const closed = (more: Record<string, MockFolder>): MockStorage => ({
			...prefixed(more),
			"shared.": {
				separator: ".",
				type: "shared",
				folders: { team: { flags: ["\\Noselect"], folders: { x: holding("theirs") } } },
			},
		});
		for (const [more, message] of [
			[{ shared: { folders: { team: holding("mine") } } }, /"shared\.team" could be two folders/],
			[{}, /"shared\.team"/],
		] as const) {
			const sent: string[] = [];
			const { mcp, server } = await connected(t, closed(more), ["UIDPLUS", recordCommands(RECORDED, sent)], {
				ALLOW_PERMANENT_DELETE: "true",
			});
			const entry = (await call(mcp, "list_folders")).find((f) => f.path === "shared.team");
			assert.deepEqual(entry, { path: "shared.team", selectable: false, owner: "shared" });
			for (const [tool, args] of [
				["get_email", { folder: "shared.team", uid: 1 }],
				["delete_email", { folder: "shared.team", uid: 1, permanent: true }],
			] as const)
				assert.match((await call(mcp, tool, args)).error, message, tool);
			assert.ok(!sent.some((c) => /INBOX\.shared/.test(c) && !/ LIST /.test(c)), sent.join("\n"));
			if ("shared" in more) assert.equal(server.getMailbox("INBOX.shared.team")?.messages.length, 1);
		}
	});

	it("an own folder that can't be opened doesn't stand in the way of the shared one of its short name", async (t) => {
		const mine: MockFolder = { flags: ["\\Noselect"], folders: { x: holding("mine") } };
		const { mcp } = await connected(t, prefixed({ shared: { folders: { team: mine } } }));
		const entry = (await call(mcp, "list_folders")).find((f) => f.path === "shared.team");
		assert.deepEqual(entry, { path: "shared.team", selectable: true, owner: "shared" });
		assert.deepEqual((await subjectsIn(mcp, "shared.team")).sort(), ["team one", "team two"]);
	});

	it("a namespace that starts with the separator: each name opens the folder that is listed under it", async (t) => {
		const listsPublic: MockPlugin = (server) => {
			const list = server.getCommandHandler("LIST") as CommandHandler;
			server.setCommandHandler("LIST", (connection, parsed, data, callback) => {
				if (/ LIST "" "?\*"?/.test(data))
					connection.send(
						{ tag: "*", attributes: [{ type: "ATOM", value: "LIST" }, [], "/", "/public/Team"] },
						"LIST",
						parsed,
						data,
					);
				return list(connection, parsed, data, callback);
			});
		};
		const storage = (): MockStorage => ({
			INBOX: inbox(),
			"": { separator: "/", type: "personal", folders: { ...own(), public: { folders: { Team: holding("mine") } } } },
			"/public/": { separator: "/", type: "shared", folders: { Team: holding("theirs") } },
		});
		for (const plugins of [[], [listsPublic]]) {
			const { mcp } = await connected(t, storage(), plugins);
			const folders = (await call(mcp, "list_folders", { counts: true })).filter((f) => /Team/.test(f.path));
			assert.deepEqual(
				folders.map((f) => [f.path, f.owner, f.selectable, f.messages]),
				[
					["public/Team", undefined, true, 1],
					["/public/Team", "shared", true, 1],
				],
			);
			assert.deepEqual(await subjectsIn(mcp, "public/Team"), ["mine"]);
			assert.deepEqual(await subjectsIn(mcp, "/public/Team"), ["theirs"]);
			const { error } = await call(mcp, "create_folder", { path: "/public/New" });
			assert.match(error, /outside this account's own folders/);
		}
	});

	it("an own prefix that starts with the separator works, with others' folders and without", async (t) => {
		const theirs: MockStorage = {
			"/public/": { separator: "/", type: "shared", folders: { Team: holding("theirs") } },
		};
		for (const more of [{}, theirs]) {
			const storage: MockStorage = {
				INBOX: inbox(),
				"/own/": { separator: "/", type: "personal", folders: own() },
				...more,
			};
			const { mcp } = await connected(t, storage);
			const folders = (await call(mcp, "list_folders", { counts: true })).filter((f) => !f.owner);
			const project = folders.find((f) => f.path === "/own/Projects");
			assert.equal(project?.messages, 1, JSON.stringify(folders));
			for (const folder of ["/own/Projects", "Projects"])
				assert.deepEqual(await subjectsIn(mcp, folder), ["own project"]);
			const draft = await call(mcp, "create_draft", { to: "a@example.com", subject: "s", body: "b" });
			assert.equal(draft.folder, "/own/Drafts", JSON.stringify(draft));
		}
	});

	it("what others' folders are under isn't listed as an own folder, when it can't be opened", async (t) => {
		for (const [name, separator] of [
			["shared", "."],
			["/shared", "/"],
		] as const) {
			const root: MockPlugin = (server) => {
				const list = server.getCommandHandler("LIST") as CommandHandler;
				server.setCommandHandler("LIST", (connection, parsed, data, callback) => {
					if (/ LIST "" "?\*"?/.test(data))
						connection.socket.write(
							`* LIST (\\Noselect \\HasChildren) "${separator}" ${name}\r\n` +
								`* LIST (\\Noselect \\HasChildren) "${separator}" mine\r\n` +
								`* LIST () "${separator}" ${name}${separator}team\r\n`,
						);
					return list(connection, parsed, data, callback);
				});
			};
			const storage: MockStorage = {
				INBOX: inbox(),
				"": { separator, type: "personal", folders: own() },
				[name + separator]: { separator, type: "shared", folders: { team: holding("team") } },
			};
			const { mcp } = await connected(t, storage, [root]);
			const folders = await call(mcp, "list_folders");
			assert.deepEqual(
				folders.filter((f) => f.owner || !f.selectable).map((f) => [f.path, f.owner]),
				[
					["mine", undefined],
					[`${name}${separator}team`, "shared"],
				],
			);
		}
	});

	it("all_folders leaves out a Trash and a Junk that the server marks as something else too", async (t) => {
		const marked = (subject: string, use: string): MockFolder => ({
			...holding(subject),
			flags: ["\\Flagged", use],
		});
		const storage: MockStorage = {
			...plain(),
			"": { separator: ".", type: "personal", folders: { ...own(), Old: marked("own old", "\\Trash") } },
			"shared.": {
				separator: ".",
				type: "shared",
				folders: { team: holding("team"), Old: marked("old", "\\Trash"), Bad: marked("bad", "\\junk") },
			},
		};
		const { mcp } = await connected(t, storage, ["SPECIAL-USE"]);
		const found = await call(mcp, "search_emails", { all_folders: true, shared_folders: true });
		const searched = found.folders_searched as string[];
		assert.ok(searched.includes("shared.team"));
		assert.deepEqual(
			searched.filter((path) => /Old|Bad/.test(path)),
			[],
		);
	});

	it("a reply's original isn't flagged in an own folder when the shared one is gone by then", async (t) => {
		let isGone = false;
		const smtp = await startSmtp({ onMessage: () => (isGone = true) });
		t.after(() => new Promise<void>((resolve) => smtp.server.close(() => resolve())));
		const hides: MockPlugin = (server) => {
			const list = server.getCommandHandler("LIST") as CommandHandler;
			server.setCommandHandler("LIST", (connection, parsed, data, callback) => {
				if (!isGone || !/ LIST "?shared\./.test(data)) return list(connection, parsed, data, callback);
				connection.send({ tag: parsed.tag, command: "OK" }, "LIST", parsed, data);
				return callback();
			});
		};
		// The own one appears only then: with both there, the name is refused.
		const late: MockPlugin = (server) => {
			const list = server.getCommandHandler("LIST") as CommandHandler;
			server.setCommandHandler("LIST", (connection, parsed, data, callback) => {
				if (isGone || !/ LIST "?INBOX\."? "?shared/.test(data)) return list(connection, parsed, data, callback);
				connection.send({ tag: parsed.tag, command: "OK" }, "LIST", parsed, data);
				return callback();
			});
		};
		const sent: string[] = [];
		const { mcp } = await connected(
			t,
			prefixed({ shared: { folders: { team: holding("mine") } } }),
			[hides, late, recordCommands(RECORDED, sent)],
			sendEnv(smtp),
		);
		const reply = { reply_to_uid: 1, reply_to_folder: "shared.team", body: "Hi" };
		const result = await call(mcp, "send_email", reply);
		assert.equal(result.sent, true, JSON.stringify(result));
		assert.equal(result.answered, `failed: "shared.team", where the email was read, isn't there any more`);
		assert.ok(!sent.some((c) => /STORE/.test(c)), sent.join("\n"));
	});

	it("an own folder that only starts like a shared one is still found without the prefix", async (t) => {
		const { mcp } = await connected(t, prefixed({ shared: { folders: { mine: holding("mine") } } }));
		assert.deepEqual(await subjectsIn(mcp, "shared.mine"), ["mine"]);
		assert.match((await call(mcp, "list_emails", { folder: "shared.none" })).error, /shared\.none/);
	});

	it("a move into the same shared folder, spelled in another case, moves nothing", async (t) => {
		for (const [storage, message] of [
			[plain(), /are the same folder on this server/],
			// With a prefix only a path as listed is a shared folder's, so this one is no folder at all.
			[prefixed(), /"shared\.TEAM".*nothing changed/],
		] as const) {
			const { mcp } = await connected(t, storage);
			const args = { uid: 1, source_folder: "shared.team", target_folder: "shared.TEAM" };
			assert.match((await call(mcp, "move_email", args)).error, message);
			assert.equal((await subjectsIn(mcp, "shared.team")).length, 2);
		}
	});

	it("without the right to change them, reading works, and a refused move or delete changes nothing", async (t) => {
		const { mcp } = await connected(t, prefixed(), [
			"UIDPLUS",
			"MOVE",
			...["UID MOVE", "UID COPY", "UID STORE", "UID EXPUNGE"].map((command) =>
				refuse(command, undefined, "[NOPERM] Permission denied"),
			),
		]);
		for (const [tool, args] of [
			["move_email", { target_folder: "Projects", source_folder: "shared.team" }],
			["delete_email", { folder: "shared.team" }],
		] as const) {
			const { error } = await call(mcp, tool, { uid: 1, ...args });
			assert.match(error, /Permission denied/, tool);
		}
		assert.equal((await subjectsIn(mcp, "shared.team")).length, 2);
		assert.deepEqual(await subjectsIn(mcp, "Trash"), []);
	});

	it("a server without other namespaces is sent what it was before", async (t) => {
		for (const plugins of [[], ["SPECIAL-USE"]]) {
			const sent: string[] = [];
			const storage: MockStorage = { INBOX: inbox(), "INBOX.": { separator: ".", type: "personal", folders: own() } };
			const { mcp } = await connected(t, storage, [...plugins, recordCommands(RECORDED, sent)]);
			await call(mcp, "list_folders");
			assert.equal(sent.filter((c) => / LIST /.test(c) && /\*/.test(c)).length, 1, sent.join("\n"));
			sent.length = 0;
			assert.deepEqual(await subjectsIn(mcp, "Projects"), ["own project"]);
			assert.ok(sent.some((c) => /INBOX\.Projects/.test(c)) && !sent.some((c) => / LIST "" "?INBOX\.P/.test(c)));
			assert.ok(!("shared_folders_skipped" in (await call(mcp, "search_emails", { all_folders: true }))));
		}
	});
});
