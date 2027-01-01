// B80: create_folder makes a folder with CREATE, and nothing else changes.
import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { MockFolder, MockPlugin, MockStorage } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor } from "./support/mcp.ts";
import { hoodiecrow, inbox, recordCommands, refuse } from "./support/mocks.ts";

/** What could change a mailbox's folders. */
const RECORDED = ["CREATE", "DELETE", "RENAME", "SUBSCRIBE", "UNSUBSCRIBE", "SELECT", "EXAMINE"];

/** The account's folders on every server here. */
const own = (): Record<string, MockFolder> => ({ Trash: { "special-use": "\\Trash" }, Projects: {} });

/** A server without a prefix, whose separator is a slash. */
const slashed = (): MockStorage => ({ INBOX: inbox(), "": { separator: "/", folders: own() } });

/** One that keeps the account's folders under "INBOX.", and has folders that others share. */
const prefixed = (): MockStorage => ({
	INBOX: inbox(),
	"INBOX.": { separator: ".", type: "personal", folders: own() },
	"shared.": { separator: ".", type: "shared", folders: { team: {} } },
});

/** Connects a client to a mock with these folders; `sent` gets the commands that touch a folder. */
async function connected(
	t: TestContext,
	storage: MockStorage,
	plugins: (string | MockPlugin)[] = [],
	env: Record<string, string> = {},
): Promise<{ mcp: Client; sent: string[] }> {
	const sent: string[] = [];
	const spaces = "INBOX." in storage ? ["NAMESPACE"] : [];
	const server = hoodiecrow({
		storage,
		plugins: ["SPECIAL-USE", ...spaces, ...plugins, recordCommands(RECORDED, sent)],
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const mcp = await connectMcp(envFor(server.address().port, env));
	t.after(async () => {
		await mcp.close();
		await new Promise<void>((resolve) => server.close(resolve));
	});
	return { mcp, sent };
}

/** The commands without their tags. */
const untagged = (sent: string[]): string[] => sent.map((line) => line.trim().replace(/^\S+ /, ""));

describe("create_folder (B80)", () => {
	it("makes a folder, one inside another, and one with letters outside ASCII, and list_folders has them", async (t) => {
		const { mcp, sent } = await connected(t, slashed());
		assert.deepEqual(await call(mcp, "create_folder", { path: "Projects/Year 2026" }), {
			path: "Projects/Year 2026",
			created: true,
			separator: "/",
		});
		assert.equal((await call(mcp, "create_folder", { path: "Büro & v1.0" })).created, true);
		assert.equal((await call(mcp, "create_folder", { path: "New/Inner" })).created, true);
		const paths = (await call(mcp, "list_folders")).map(({ path }) => path);
		for (const path of ["Projects/Year 2026", "Büro & v1.0", "New", "New/Inner"]) assert.ok(paths.includes(path), path);
		assert.deepEqual(untagged(sent).slice(0, 2), ['CREATE "Projects/Year 2026"', 'SUBSCRIBE "Projects/Year 2026"']);
		assert.ok(untagged(sent).every((line) => /^(CREATE|SUBSCRIBE) /.test(line)));
	});

	it("on a server with a prefix the short and the whole path make the same folder", async (t) => {
		const { mcp, sent } = await connected(t, prefixed());
		const made = { path: "INBOX.Projects.X", created: true, separator: "." };
		assert.deepEqual(await call(mcp, "create_folder", { path: "Projects.X" }), made);
		const again = { ...made, created: false, already_existed: true };
		assert.deepEqual(await call(mcp, "create_folder", { path: "INBOX.Projects.X" }), again);
		assert.equal(untagged(sent).filter((line) => line.startsWith("CREATE")).length, 1);
	});

	it("the folders in a path that are there may be in any letter case: no second one is made beside them", async (t) => {
		const { mcp } = await connected(t, prefixed());
		assert.equal((await call(mcp, "create_folder", { path: "inbox.projects" })).path, "INBOX.Projects");
		for (const [path, made] of [
			["inbox.projects.A", "INBOX.Projects.A"],
			["projects.a.B", "INBOX.Projects.A.B"],
			["Inbox.New", "INBOX.New"],
			["INBOX.new.x", "INBOX.New.x"],
		] as const)
			assert.deepEqual(await call(mcp, "create_folder", { path }), { path: made, created: true, separator: "." });
		assert.match((await call(mcp, "create_folder", { path: "inbox.trash.x" })).error, /is inside Trash/);
		assert.match(
			(await call(mcp, "create_folder", { path: "Shared.Team.x" })).error,
			/outside this account's own folders/,
		);
		const plain = await connected(t, slashed());
		assert.equal((await call(plain.mcp, "create_folder", { path: "projects/x" })).path, "Projects/x");
	});

	it("a folder that is there is no error, in any letter case, and nothing is sent", async (t) => {
		const { mcp, sent } = await connected(t, slashed());
		for (const [path, found] of [
			["Projects", "Projects"],
			["projects", "Projects"],
			["inbox", "INBOX"],
			["Trash", "Trash"],
		]) {
			assert.deepEqual(await call(mcp, "create_folder", { path }), {
				path: found,
				created: false,
				already_existed: true,
				separator: "/",
			});
		}
		assert.deepEqual(sent, []);
	});

	it("bad paths are refused before any connection", async (t) => {
		const mcp = await connectMcp(envFor(1));
		t.after(() => mcp.close());
		for (const path of ["a*", "%", "a\tb", "a\u0085b", "Notes\ud800"]) {
			const { error } = await call(mcp, "create_folder", { path });
			assert.equal(
				error,
				"Error: path can't have *, %, a control character or half of a character in it",
				JSON.stringify(path),
			);
		}
		assert.equal(
			(await call(mcp, "create_folder", { path: "a\r\nb" })).error,
			"Error: path must be a folder name without line breaks",
		);
		assert.equal((await call(mcp, "create_folder", { path: "" })).error, "Error: path is required");
	});

	it("a path that would make another folder than was meant is refused, and nothing is sent", async (t) => {
		const { mcp, sent } = await connected(t, slashed());
		for (const path of ["/a", "a/", "a//b", "a/ b", " a", " "]) {
			assert.match(
				(await call(mcp, "create_folder", { path })).error,
				/has a part that is empty or that starts or ends/,
				path,
			);
		}
		const dotted = await connected(t, prefixed());
		assert.equal(
			(await call(dotted.mcp, "create_folder", { path: "Projects/X" })).error,
			'Error: This mail server puts "." between folders, not "/": give path as "Projects.X". Nothing was made',
		);
		for (const path of ["/Projects", "Projects/", "a//b", "/"])
			assert.match(
				(await call(dotted.mcp, "create_folder", { path })).error,
				/puts "\." between folders, not "\/"\. Nothing was made$/,
				path,
			);
		assert.deepEqual([...sent, ...dotted.sent], []);
	});

	it("nothing is made inside Trash, found or set, by any spelling of it", async (t) => {
		const { mcp, sent } = await connected(t, prefixed());
		for (const path of ["Trash.x", "INBOX.Trash.x.y", "trash.x"]) {
			assert.match((await call(mcp, "create_folder", { path })).error, /is inside Trash \("INBOX\.Trash"\)/, path);
		}
		const old = slashed();
		(old[""]?.folders?.Trash as MockFolder).folders = { Old: {} };
		const there = await connected(t, old);
		assert.match((await call(there.mcp, "create_folder", { path: "Trash/Old" })).error, /is inside Trash \("Trash"\)/);
		const set = await connected(t, prefixed(), [], { IMAP_TRASH_FOLDER: "Projects" });
		assert.match(
			(await call(set.mcp, "create_folder", { path: "Projects.x" })).error,
			/is inside Trash \("Projects"\)/,
		);
		assert.match(
			(await call(set.mcp, "create_folder", { path: "Trash.x" })).error,
			/is inside Trash \("INBOX\.Trash"\)/,
		);
		assert.equal((await call(set.mcp, "create_folder", { path: "Projects2" })).created, true);
		assert.deepEqual(sent, []);
	});

	it("nor inside a second Trash: another that is flagged so, or is called so", async (t) => {
		const folders = { Bin: { "special-use": "\\Trash" }, Old: { flags: ["\\Trash"] }, Trash: {}, Projects: {} };
		const { mcp, sent } = await connected(t, { INBOX: inbox(), "": { separator: "/", folders } });
		for (const trash of ["Bin", "Old", "Trash"]) {
			const { error } = await call(mcp, "create_folder", { path: `${trash}/x` });
			assert.ok(error.includes(`is inside Trash ("${trash}")`), error);
		}
		assert.deepEqual(sent, []);
	});

	it("nor inside a Trash that is in Spam, while one can be made in Spam", async (t) => {
		const folders = { Spam: { "special-use": "\\Junk", folders: { Bin: { "special-use": "\\Trash" } } } };
		const { mcp } = await connected(t, { INBOX: inbox(), "": { separator: "/", folders } });
		const { error } = await call(mcp, "create_folder", { path: "Spam/Bin/new" });
		assert.match(error, /is inside Trash \("Spam\/Bin"\)/);
		assert.equal((await call(mcp, "create_folder", { path: "Spam/new" })).created, true);
	});

	it("another own namespace is found in any letter case, and a folder of that name in the first makes it unclear", async (t) => {
		const two = (first: Record<string, MockFolder> = {}): MockStorage => ({
			INBOX: inbox(),
			"INBOX/": { separator: "/", type: "personal", folders: { ...own(), ...first } },
			"Archive.": { separator: ".", type: "personal", folders: { Notes: {} } },
		});
		const { mcp } = await connected(t, two(), ["NAMESPACE"]);
		assert.equal((await call(mcp, "create_folder", { path: "archive.Notes.new" })).path, "Archive.Notes.new");
		const same = await connected(t, two({ archive: {} }), ["NAMESPACE"]);
		const { path } = await call(same.mcp, "create_folder", { path: "archive/Notes" });
		assert.equal(path, "INBOX/archive/Notes");
		for (const given of ["archive.Notes.new", "ARCHIVE.Notes.new"]) {
			const { error } = await call(same.mcp, "create_folder", { path: given });
			assert.match(
				error,
				/could be in two places: as "INBOX\/archive\/Notes\/new", or as "Archive\.Notes\.new" beside it/,
			);
		}
		// Letter for letter it is the second one's.
		assert.equal((await call(same.mcp, "create_folder", { path: "Archive.Notes.new" })).path, "Archive.Notes.new");
	});

	it("each of the account's own namespaces has its own separator", async (t) => {
		const two: MockStorage = {
			"": { separator: ".", type: "personal", folders: own() },
			"Old/": { separator: "/", type: "personal", folders: { Notes: {} } },
			"shared/": { separator: "/", type: "shared", folders: { team: {} } },
			INBOX: { ...inbox(), separator: "/" },
		};
		const { mcp } = await connected(t, two, ["NAMESPACE"]);
		assert.match((await call(mcp, "create_folder", { path: "Trash.x" })).error, /is inside Trash/);
		const made = await call(mcp, "create_folder", { path: "Projects.x" });
		assert.deepEqual(made, { path: "Projects.x", created: true, separator: "." });
		const old = await call(mcp, "create_folder", { path: "Old/Notes/v1.0" });
		assert.deepEqual(old, { path: "Old/Notes/v1.0", created: true, separator: "/" });
	});

	it("a path under a second own namespace is a whole path, unless the first has that folder too", async (t) => {
		const two = (more: Record<string, MockFolder> = {}): MockStorage => ({
			INBOX: inbox(),
			"INBOX.": { separator: ".", type: "personal", folders: { ...own(), ...more } },
			"Archive.": { separator: ".", type: "personal", folders: { Old: {} } },
		});
		const { mcp } = await connected(t, two());
		const made = await call(mcp, "create_folder", { path: "Archive.Notes" });
		assert.deepEqual(made, { path: "Archive.Notes", created: true, separator: "." });
		const paths = (await call(mcp, "list_folders")).map(({ path }) => path);
		assert.ok(paths.includes("Archive.Notes") && !paths.includes("INBOX.Archive.Notes"), paths.join());
		const both = await connected(t, two({ Archive: {} }));
		const { error } = await call(both.mcp, "create_folder", { path: "Archive.Notes" });
		assert.match(error, /could be in two places: as "INBOX\.Archive\.Notes", or as "Archive\.Notes" beside it/);
		assert.deepEqual(both.sent, []);
		assert.equal((await call(both.mcp, "create_folder", { path: "INBOX.Archive.Notes" })).created, true);
	});

	it("names the first place with its own separator, and doesn't refuse a path that can't be there, or that is there already", async (t) => {
		const { mcp, sent } = await connected(
			t,
			{
				INBOX: inbox(),
				"INBOX.": { separator: ".", type: "personal", folders: { ...own(), Old: {} } },
				"Old/": { separator: "/", type: "personal", folders: { Notes: {} } },
			},
			["NAMESPACE"],
		);
		const { error } = await call(mcp, "create_folder", { path: "Old/New" });
		assert.match(error, /as "INBOX\.Old\.New", or as "Old\/New" beside it/);
		assert.deepEqual(sent, []);
		assert.equal((await call(mcp, "create_folder", { path: "INBOX.Old.New" })).path, "INBOX.Old.New");
		assert.equal((await call(mcp, "create_folder", { path: "Old/v1.0" })).path, "Old/v1.0");
		assert.equal((await call(mcp, "create_folder", { path: "Old/Notes" })).already_existed, true);
	});

	it("a name that starts with a backslash is sent in quotes, and can be opened", async (t) => {
		const { mcp, sent } = await connected(t, slashed());
		const path = "\\Archive";
		assert.deepEqual(await call(mcp, "create_folder", { path }), { path, created: true, separator: "/" });
		assert.deepEqual(untagged(sent), ['CREATE "\\\\Archive"', 'SUBSCRIBE "\\\\Archive"']);
		assert.equal((await call(mcp, "list_emails", { folder: path })).total_matches, 0);
		assert.equal((await call(mcp, "move_email", { uid: 1, target_folder: path })).moved, true);
		assert.equal((await call(mcp, "list_emails", { folder: path })).total_matches, 1);
	});

	it("nothing is made in a folder that others share, nor beside it as one of the account's own", async (t) => {
		const { mcp, sent } = await connected(t, prefixed());
		assert.match(
			(await call(mcp, "create_folder", { path: "shared.team.x" })).error,
			/outside this account's own folders/,
		);
		assert.match(
			(await call(mcp, "create_folder", { path: "shared.team" })).error,
			/outside this account's own folders/,
			"also when it is there",
		);
		assert.deepEqual(sent, []);
		assert.equal((await call(mcp, "create_folder", { path: "INBOX.shared" })).created, true);
	});

	it("an own folder whose name differs only in case doesn't take a shared one's place", async (t) => {
		const { mcp, sent } = await connected(
			t,
			{
				INBOX: inbox(),
				"": { separator: "/", type: "personal", folders: { ...own(), Shared: {} } },
				"shared/": { separator: "/", type: "shared", folders: { team: {} } },
			},
			["NAMESPACE"],
		);
		for (const path of ["shared/team", "shared/new"])
			assert.match((await call(mcp, "create_folder", { path })).error, /outside this account's own folders/, path);
		assert.deepEqual(sent, []);
		assert.equal((await call(mcp, "create_folder", { path: "Shared/x" })).path, "Shared/x");
	});

	it("a refusal has the server's words, and a folder made at that moment by another program is no error", async (t) => {
		const refused = await connected(t, slashed(), [refuse("CREATE", undefined, "Quota: too many folders")]);
		assert.equal(
			(await call(refused.mcp, "create_folder", { path: "New" })).error,
			'Error: Could not create the folder "New": the mail server refused (the server said "Quota: too many folders")',
		);
		/** Says that the folder is there. */
		const exists: MockPlugin = (server) =>
			server.setCommandHandler("CREATE", (connection, parsed, data, callback) => {
				connection.socket.write(`${parsed.tag} NO [ALREADYEXISTS] It is there\r\n`);
				return callback();
			});
		const { mcp } = await connected(t, slashed(), [exists]);
		assert.deepEqual(await call(mcp, "create_folder", { path: "New" }), {
			path: "New",
			created: false,
			already_existed: true,
			separator: "/",
		});
	});
});
