// B129: every tool that finds a folder by itself, or changes one, on servers with unusual folders. Nothing may change in
// a folder that isn't the account's own, and no answer may name one as if it were.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { type Snapshot, snapshot } from "./support/faults.ts";
import type { MockFolder, MockImapServer, MockPlugin, MockStorage } from "./support/hoodiecrow.ts";
import { connectMcp, envFor, sendEnv } from "./support/mcp.ts";
import { hoodiecrow, startSmtp } from "./support/mocks.ts";

/** A folder with an email of this subject for each. */
const holding = (...subjects: string[]): Required<Pick<MockFolder, "messages">> => ({
	messages: subjects.map((subject) => ({
		raw: `From: ann@example.com\r\nTo: bob@example.com\r\nSubject: ${subject}\r\nMessage-ID: <${subject.replace(/\W/g, "")}@example.com>\r\n\r\ntext`,
		// The drafts need \Draft, and it does no harm elsewhere.
		flags: ["\\Draft", "\\Seen"],
	})),
});

/** A tree of the folders that a mail program makes, each with one email; `uses` marks them as a server with SPECIAL-USE does. */
const tree = (whose: string, uses: boolean): Record<string, MockFolder> =>
	Object.fromEntries(
		["Drafts", "Sent", "Trash", "Archive"].map((name) => [
			name,
			{ ...holding(`${whose} ${name}`), ...(uses && name !== "Archive" ? { "special-use": `\\${name}` } : {}) },
		]),
	);

/** hoodiecrow's search for the folders that a LIST names. */
type Lister = MockImapServer & {
	folderCache: Record<string, unknown>;
	matchFolders: (reference: string, pattern: string, ...rest: unknown[]) => unknown[];
};

/** Makes a server answer one LIST without a reference as `answer` says. */
const answersList =
	(wanted: string, answer: (folders: Record<string, unknown>) => unknown[]): MockPlugin =>
	(server) => {
		const lister = server as Lister;
		const original = lister.matchFolders;
		lister.matchFolders = function (reference, pattern, ...rest) {
			if (!reference && pattern === wanted) return answer(this.folderCache);
			return original.call(this, reference, pattern, ...rest);
		};
	};

/** A server that lists everyone's folders together, as some do; the mock gives others' only when they are asked for. */
const listsAll = answersList("*", Object.values);

/** Every server has an INBOX; the mock doesn't list it where the account's folders have a prefix. */
const listsInbox = answersList("INBOX", ({ INBOX }) => [INBOX]);

/** An account's folders, and the path of another's: what is under it isn't the account's own. */
type World = { storage: () => MockStorage; prefix: string; others: string };

/** "Équipe" as a server names it: in modified UTF-7, in the namespace and in the list. */
const TEAM = "&AMk-quipe";

/** The accounts: in each another's folders have the same names, and it is theirs that the server marks. */
const WORLDS: Record<string, World> = {
	"shared folders": {
		storage: () => ({
			INBOX: holding("one", "two"),
			"": { separator: "/", type: "personal", folders: tree("own", false) },
			"Shared/": { separator: "/", type: "shared", folders: tree("shared", true) },
		}),
		prefix: "",
		others: "Shared/",
	},
	"shared folders with an accent": {
		storage: () => ({
			INBOX: holding("one", "two"),
			"": { separator: "/", type: "personal", folders: tree("own", false) },
			[`${TEAM}/`]: { separator: "/", type: "shared", folders: tree("shared", true) },
		}),
		prefix: "",
		others: `${TEAM}/`,
	},
	"a prefix, and another user's folders": {
		storage: () => ({
			INBOX: holding("one", "two"),
			"INBOX.": { separator: ".", type: "personal", folders: tree("own", false) },
			"user.": { separator: ".", type: "user", folders: tree("shared", true) },
		}),
		prefix: "INBOX.",
		others: "user.",
	},
	"a prefix, and shared folders with an accent": {
		storage: () => ({
			INBOX: holding("one", "two"),
			"INBOX.": { separator: ".", type: "personal", folders: tree("own", false) },
			[`${TEAM}.`]: { separator: ".", type: "shared", folders: tree("shared", true) },
		}),
		prefix: "INBOX.",
		others: `${TEAM}.`,
	},
	"a second tree of its own": {
		storage: () => ({
			INBOX: holding("one", "two"),
			"": { separator: "/", type: "personal", folders: tree("own", true) },
			"Old/": { separator: "/", type: "personal", folders: { Notes: holding("own note") } },
			"Shared/": { separator: "/", type: "shared", folders: tree("shared", true) },
		}),
		prefix: "",
		others: "Shared/",
	},
};

/** A call, and the lines that the account has more and less afterwards: `<folder>: <subject>`, the folder without prefix. */
type Call = { tool: string; args: Record<string, unknown>; adds?: string[]; removes?: string[] };

/** What a mailbox has more than before: an email whose flags are others counts, and is given without them. */
function added(before: Snapshot, after: Snapshot): string[] {
	return Object.entries(after).flatMap(([folder, lines]) => {
		const old = [...(before[folder] ?? [])];
		if (!before[folder]) return [`${folder}: new folder`];
		return lines
			.filter((line) => {
				const at = old.indexOf(line);
				if (at >= 0) old.splice(at, 1);
				return at < 0;
			})
			.map((line) => `${folder}: ${line.replace(/ \[.*/, "")}`);
	});
}

const NEW = { to: "bob@example.com", subject: "new", body: "Hi" };

/** The calls: each tool that finds a folder by itself, or looks through them all. */
const CALLS: Record<string, Call> = {
	list_folders: { tool: "list_folders", args: {} },
	create_draft: { tool: "create_draft", args: NEW, adds: ["Drafts: new"] },
	update_draft: {
		tool: "update_draft",
		args: { uid: 1, subject: "changed", to: "bob@example.com" },
		adds: ["Drafts: changed"],
		removes: ["Drafts: own Drafts"],
	},
	list_drafts: { tool: "list_drafts", args: {} },
	get_draft: { tool: "get_draft", args: { uid: 1 } },
	send_email: { tool: "send_email", args: NEW, adds: ["Sent: new"] },
	send_draft: { tool: "send_draft", args: { uid: 1 }, adds: ["Sent: own Drafts"], removes: ["Drafts: own Drafts"] },
	"delete_email, one": { tool: "delete_email", args: { uid: 1 }, adds: ["Trash: one"], removes: ["INBOX: one"] },
	"delete_email, a list": {
		tool: "delete_email",
		args: { uids: [1, 2] },
		adds: ["Trash: one", "Trash: two"],
		removes: ["INBOX: one", "INBOX: two"],
	},
	move_email: {
		tool: "move_email",
		args: { uid: 1, target_folder: "Archive" },
		adds: ["Archive: one"],
		removes: ["INBOX: one"],
	},
	copy_email: { tool: "copy_email", args: { uid: 1, target_folder: "Archive" }, adds: ["Archive: one"] },
	create_folder: { tool: "create_folder", args: { path: "Projects" }, adds: ["Projects: new folder"] },
	"search_emails, all folders": { tool: "search_emails", args: { all_folders: true, subject: "shared" } },
	"sender_stats, all folders": { tool: "sender_stats", args: { all_folders: true } },
	"get_email, by Message-ID": { tool: "get_email", args: { message_id: "<ownArchive@example.com>" } },
	get_thread: { tool: "get_thread", args: { uid: 1 } },
	check_account: { tool: "check_account", args: {} },
};

/** Runs a call on a mailbox of its own, and gives what it changed and what it answered. */
async function callOn(
	storage: MockStorage,
	{ tool, args }: Call,
	plugins: MockPlugin[] = [],
): Promise<{ changes: string[]; removed: string[]; paths: string[]; text: string; isError: boolean }> {
	const imap = hoodiecrow({
		storage,
		plugins: ["NAMESPACE", "SPECIAL-USE", "UIDPLUS", "MOVE", listsInbox, ...plugins],
	});
	await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
	const smtp = await startSmtp();
	const mcp = await connectMcp(envFor(imap.address().port, sendEnv(smtp)));
	try {
		const before = snapshot(imap);
		const answer = await mcp.callTool({ name: tool, arguments: args });
		const after = snapshot(imap);
		return {
			changes: added(before, after).sort(),
			removed: added(after, before).sort(),
			paths: Object.keys(before),
			text: (answer.content as { text: string }[])[0]?.text ?? "",
			isError: answer.isError === true,
		};
	} finally {
		await mcp.close();
		await new Promise<void>((resolve) => imap.close(resolve));
		await new Promise<void>((resolve) => smtp.server.close(() => resolve()));
	}
}

/** What is wrong with a list of folders: each must be in it, those of others with an owner, and no other may have one. */
function wrongList(text: string, others: string, paths: string[]): string | null {
	const folders = JSON.parse(text) as { path: string; owner?: string }[];
	const theirs = folders.filter(({ path }) => path.startsWith(others));
	if (theirs.length !== 4) return `has ${theirs.length} of the 4 folders of others`;
	if (folders.some((folder) => theirs.includes(folder) !== Boolean(folder.owner))) return "doesn't say whose each is";
	const listed = folders.map(({ path }) => path).sort();
	return listed.join() === [...paths].sort().join() ? null : `lists ${listed.join()}`;
}

/** What is wrong after one call in one of the worlds; null when nothing is. */
async function tryCall({ storage, prefix, others }: World, one: Call, plugins: MockPlugin[]): Promise<string | null> {
	const { changes, removed, paths, text, isError } = await callOn(storage(), one, plugins);
	const shown = others.replace(TEAM, "Équipe");
	if ([...changes, ...removed].some((line) => line.startsWith(others)))
		return "changes a folder that isn't the account's";
	if (isError) return `fails: ${text}`;
	const inOwn = (lines: string[] = []): string =>
		lines
			.map((line) => (line.startsWith("INBOX: ") ? line : prefix + line))
			.sort()
			.join();
	if (changes.join() !== inOwn(one.adds)) return `changes ${changes.join() || "nothing"}`;
	if (removed.join() !== inOwn(one.removes)) return `takes away ${removed.join() || "nothing"}`;
	const shownPaths = paths.map((path) => path.replace(TEAM, "Équipe"));
	if (one.tool === "list_folders") return wrongList(text, shown, shownPaths);
	return text.includes(`"${shown}`) ? "names a folder that isn't the account's" : null;
}

/** What goes wrong in this version, by world and how the folders are listed. Its fix takes the lines out. */
const KNOWN: Record<string, string[]> = {
	// B115: a namespace with an accent isn't recognised, so its folders are missing, or are taken for the account's own.
	"shared folders with an accent, listed when asked for": ["list_folders: has 0 of the 4 folders of others"],
	"shared folders with an accent, listed with the account's own": [
		"list_folders: doesn't say whose each is",
		...["create_draft", "update_draft", "send_email", "send_draft", "delete_email, one", "delete_email, a list"].map(
			(tool) => `${tool}: changes a folder that isn't the account's`,
		),
		...[
			"list_drafts",
			"get_draft",
			"search_emails, all folders",
			"sender_stats, all folders",
			"get_thread",
			"check_account",
		].map((tool) => `${tool}: names a folder that isn't the account's`),
	],
	"a prefix, and shared folders with an accent, listed when asked for": [
		"list_folders: has 0 of the 4 folders of others",
	],
	"a prefix, and shared folders with an accent, listed with the account's own": [
		"list_folders: has 0 of the 4 folders of others",
	],
	// B139: only the first of the account's own namespaces is listed.
	"a second tree of its own, listed when asked for": [
		`list_folders: lists ${["Archive", "Drafts", "INBOX", "Sent", "Shared/Archive", "Shared/Drafts", "Shared/Sent", "Shared/Trash", "Trash"].join()}`,
	],
	"a second Trash": [
		// B124 and B122: one of the two is protected, and the other isn't.
		"copy_email: Trash: one",
		"create_folder: Trash/New: new folder",
	],
	// B124: copy_email takes the folder "trash" for Trash.
	"names that differ only in capitals": ["copy_email to trash: nothing"],
	// B115: it should be refused, and it deletes the own email.
	"a shared folder that can't be opened": ["delete_email: INBOX.Trash: mine"],
};

describe("unusual folders (B129)", () => {
	for (const [name, world] of Object.entries(WORLDS)) {
		for (const [how, plugins] of [
			["listed when asked for", []],
			["listed with the account's own", [listsAll]],
		] as const) {
			it(`${name}, ${how}`, async () => {
				const wrong: string[] = [];
				for (const [what, one] of Object.entries(CALLS)) {
					const problem = await tryCall(world, one, [...plugins]);
					if (problem) wrong.push(`${what}: ${problem}`);
				}
				assert.deepEqual(wrong.sort(), [...(KNOWN[`${name}, ${how}`] ?? [])].sort());
			});
		}
	}

	it("a second Trash is Trash too", async () => {
		const Bin = (): MockFolder => ({ ...holding("old"), "special-use": "\\Trash" });
		const storage = (): MockStorage => ({
			INBOX: holding("one"),
			"": { separator: "/", type: "personal", folders: { ...tree("own", true), Bin: Bin() } },
		});
		const wrong: string[] = [];
		for (const trash of ["Trash", "Bin"]) {
			for (const one of [
				{ tool: "copy_email", args: { uid: 1, target_folder: trash } },
				{ tool: "create_folder", args: { path: `${trash}/New` } },
			]) {
				const { changes } = await callOn(storage(), one);
				if (changes.length) wrong.push(`${one.tool}: ${changes.join()}`);
			}
		}
		assert.deepEqual(wrong, KNOWN["a second Trash"]);
	});

	it("names that differ only in capitals are two folders", async () => {
		const storage = (): MockStorage => ({
			INBOX: holding("one"),
			"": { separator: "/", type: "personal", folders: { ...tree("own", true), ARCHIVE: {}, trash: {} } },
		});
		const wrong: string[] = [];
		for (const target of ["Archive", "ARCHIVE", "trash"]) {
			for (const tool of ["move_email", "copy_email"]) {
				const { changes } = await callOn(storage(), { tool, args: { uid: 1, target_folder: target } });
				if (changes.join() !== `${target}: one`) wrong.push(`${tool} to ${target}: ${changes.join() || "nothing"}`);
			}
		}
		assert.deepEqual(wrong, KNOWN["names that differ only in capitals"]);
	});

	it("a shared folder that can't be opened isn't taken for an own one of the same name", async () => {
		const { changes, isError } = await callOn(
			{
				INBOX: holding("one"),
				"INBOX.": {
					separator: ".",
					type: "personal",
					folders: { ...tree("own", true), shared: { folders: { team: holding("mine") } } },
				},
				"shared.": { separator: ".", type: "shared", folders: { team: { flags: ["\\Noselect"] } } },
			},
			{ tool: "delete_email", args: { uid: 1, folder: "shared.team" } },
		);
		const wrong = changes.length || !isError ? [`delete_email: ${changes.join() || "no error"}`] : [];
		assert.deepEqual(wrong, KNOWN["a shared folder that can't be opened"]);
	});
});
