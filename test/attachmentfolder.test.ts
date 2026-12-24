// B95: AttachmentFolder alone, one account's attachment folder on disk: which checks come before a file is written or read,
// in what order, and what each refuses; then saveAttachment's limits on what received/ holds. What the tools make of it,
// over a mail server, is in attachments.test.ts.
import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import {
	AttachmentFolder,
	attachmentFolders,
	ATTACHMENTS_DISABLED,
	checkAttachmentDir,
} from "../src/lib/attachmentFolder.ts";
import { saveAttachment } from "../src/lib/attachments.ts";
import { FolderChanged } from "../src/lib/errors.ts";
import type { AccountConfig } from "../src/types/index.ts";
import { attachmentRoot } from "./support/mocks.ts";

/** node:fs's own object, whose functions a test may replace (syncBuiltinESMExports then gives them to every module). */
const fs = createRequire(import.meta.url)("node:fs") as typeof import("node:fs");

/** The functions of node:fs as they are, to call from a stand-in. */
const real = { ...fs, realpath: fs.realpathSync.native };

/** A function of node:fs, called with whatever the code gave it. */
type AnyCall = (...args: unknown[]) => unknown;

/** Stand-ins for functions of node:fs, by name; `realpath` is realpathSync.native. */
type StandIns = Record<string, (...args: never[]) => unknown>;

/** The account's settings readOutboxFile reads. */
type OutboxConfig = Parameters<AttachmentFolder["readOutboxFile"]>[0];

/** What is changed in a file's stats. */
type Change = { ino?: bigint; dev?: bigint; isFile?: () => boolean };

/** An attachment folder made for one test: the folder above it all, ATTACHMENT_DIR, its subfolders and its object. */
type Made = { base: string; dir: string; outbox: string; received: string; folder: AttachmentFolder };

/** Replaces functions of node:fs until the test ends. */
function replaceFs(t: TestContext, { realpath, ...functions }: StandIns): void {
	const originals = Object.fromEntries(Object.keys(functions).map((name) => [name, real[name as keyof typeof fs]]));
	Object.assign(fs, functions);
	if (realpath) fs.realpathSync.native = realpath as unknown as typeof real.realpath;
	syncBuiltinESMExports();
	t.after(() => {
		Object.assign(fs, originals);
		fs.realpathSync.native = real.realpath;
		syncBuiltinESMExports();
	});
}

/** A system error with a code. */
const systemError = (code: string): Error => Object.assign(new Error(`${code}: simulated`), { code });

/** The stats of a path, some of them changed; as they are without `change`. */
function lstat(path: string, options: object | undefined, change?: Change): object {
	const stats = real.lstatSync(path, options) as object;
	return change ? Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, change) : stats;
}

/** A folder to be ATTACHMENT_DIR, with nothing in it, removed when the test ends. */
function emptyRoot(t: TestContext): { base: string; dir: string } {
	const root = attachmentRoot();
	t.after(() => rmSync(root.base, { recursive: true, force: true }));
	return root;
}

/** An attachment folder prepared as at startup, `files` in its outbox/. */
function make(t: TestContext, files: Record<string, string> = {}): Made {
	const { base, dir } = emptyRoot(t);
	const folder = attachmentFolders({ attachmentDir: dir });
	const outbox = join(dir, "outbox");
	for (const [name, content] of Object.entries(files)) writeFileSync(join(outbox, name), content);
	return { base, dir, outbox, received: join(dir, "received"), folder };
}

const save = (folder: AttachmentFolder, name = "x.pdf", hook?: AccountConfig["receivedHook"]): string | null =>
	folder.writeReceived(name, [Buffer.from("DA"), Buffer.from("TA")], hook);

const attach = (
	folder: AttachmentFolder,
	name = "doc.txt",
	config: OutboxConfig = {},
): ReturnType<AttachmentFolder["readOutboxFile"]> =>
	folder.readOutboxFile(config, name, 100, "the most is 100 bytes", new Map());

/** The error for a file of outbox/ that is refused. */
const refused = (why: string, name = "doc.txt"): { name: string; message: string } => ({
	name: "InputError",
	message: `outbox/${name} ${why}; nothing was saved or sent`,
});

/** The reason FolderChanged gives when the file at a saved file's name isn't the one created. */
const NOT_CREATED = "(the file at its name in it is not the file the server created)";

/**
 * Records every call made on a file or folder under `base` until the test ends, as "<function> <path>", and the arguments
 * each open was given after its path. A path as configured goes through link/, its real path through real/.
 */
function record(t: TestContext, base: string): { calls: string[]; opened: unknown[][] } {
	const calls: string[] = [];
	const opened: unknown[][] = [];
	const files = new Map<unknown, string>();
	const label = (path: string): string => {
		const root = [real.realpath(base), base].find((prefix) => path.startsWith(prefix)) ?? "";
		return path.slice(root.length + 1).replaceAll("\\", "/");
	};
	const byPath =
		(name: "lstatSync" | "readdirSync" | "realpath"): AnyCall =>
		(path, ...rest) => {
			calls.push(`${name.replace("Sync", "")} ${label(String(path))}`);
			return (real[name] as AnyCall)(path, ...rest);
		};
	const byHandle =
		(name: "fstatSync" | "readSync" | "writeSync" | "closeSync"): AnyCall =>
		(fd, ...rest) => {
			if (files.has(fd)) calls.push(`${name.replace("Sync", "")} ${files.get(fd)}`);
			return (real[name] as AnyCall)(fd, ...rest);
		};
	replaceFs(t, {
		lstatSync: byPath("lstatSync"),
		readdirSync: byPath("readdirSync"),
		realpath: byPath("realpath"),
		openSync: (path: string, ...rest: unknown[]) => {
			calls.push(`open ${label(path)}`);
			opened.push(rest);
			const fd = (real.openSync as AnyCall)(path, ...rest);
			files.set(fd, basename(path));
			return fd;
		},
		fstatSync: byHandle("fstatSync"),
		readSync: byHandle("readSync"),
		writeSync: byHandle("writeSync"),
		closeSync: byHandle("closeSync"),
	});
	return { calls, opened };
}

/** An attachment folder under link/, a link to real/ that was there at startup. */
function makeThroughLink(t: TestContext): { base: string; folder: AttachmentFolder } {
	const { base } = emptyRoot(t);
	mkdirSync(join(base, "real", "att", "outbox"), { recursive: true });
	writeFileSync(join(base, "real", "att", "outbox", "doc.txt"), "DOC");
	symlinkSync(join(base, "real"), join(base, "link"), "junction");
	return { base, folder: attachmentFolders({ attachmentDir: join(base, "link", "att") }) };
}

/** The calls of a check of `sub`, which come before every use. */
const checkCalls = (sub: string): string[] => [
	"lstat link/att",
	"realpath link/att",
	`lstat link/att/${sub}`,
	`realpath link/att/${sub}`,
];

describe("ATTACHMENT_DIR at startup (B95)", () => {
	it("a subfolder that resolves to somewhere else is refused, whether it is only checked or prepared", (t) => {
		const { base, dir } = emptyRoot(t);
		mkdirSync(join(dir, "outbox"));
		// A real folder by its lstat, but not by where it resolves to.
		replaceFs(t, {
			realpath: (path: string) => (path === join(dir, "outbox") ? join(base, "outbox") : real.realpath(path)),
		});
		const error = {
			name: "ConfigError",
			message: `ATTACHMENT_DIR "${dir}": outbox does not resolve to a folder inside ATTACHMENT_DIR`,
		};
		assert.throws(() => checkAttachmentDir(dir, { subfolders: true }), error);
		assert.throws(() => attachmentFolders({ attachmentDir: dir }), error);
	});

	it("a subfolder that became a link since it was checked is refused when the folders are prepared", (t) => {
		const { base, dir } = emptyRoot(t);
		mkdirSync(join(base, "elsewhere"));
		symlinkSync(join(base, "elsewhere"), join(dir, "received"), "junction");
		assert.throws(() => attachmentFolders({ attachmentDir: dir }), {
			name: "ConfigError",
			message: `ATTACHMENT_DIR "${dir}": received is a symbolic link or junction; it must be a real folder`,
		});
	});

	it("a subfolder that can't be made is told, by the error's code", (t) => {
		const { dir } = emptyRoot(t);
		replaceFs(t, {
			mkdirSync: () => {
				throw systemError("EACCES");
			},
		});
		assert.throws(() => attachmentFolders({ attachmentDir: dir }), {
			name: "ConfigError",
			message: `ATTACHMENT_DIR "${dir}": outbox can't be created (EACCES)`,
		});
	});

	it("a config has one folder, found once; without ATTACHMENT_DIR it has none", (t) => {
		const config = { attachmentDir: emptyRoot(t).dir };
		assert.equal(attachmentFolders(config), attachmentFolders(config));
		assert.throws(() => attachmentFolders({ attachmentDir: null }), {
			name: "InputError",
			message: ATTACHMENTS_DISABLED,
		});
	});
});

describe("AttachmentFolder (B95)", () => {
	it("a save: the folder is checked, then the file created, then what was created is checked, then it is written", (t) => {
		const { base, folder } = makeThroughLink(t);
		const { calls, opened } = record(t, base);
		assert.equal(
			save(folder, "x.pdf", (stage) => calls.push(`hook ${stage}`)),
			"x.pdf",
		);
		assert.deepEqual(calls, [
			...checkCalls("received"),
			"open real/att/received/x.pdf",
			"hook created",
			"realpath real/att/received/x.pdf",
			"fstat x.pdf",
			"lstat real/att/received/x.pdf",
			"write x.pdf",
			"write x.pdf",
			"close x.pdf",
		]);
		const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW = 0 } = fs.constants;
		assert.deepEqual(
			opened,
			[[O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600]],
			"new only, no link, the owner's only",
		);
	});

	it("a file attached: the folder is checked, then the name, then the handle, then the real path, then it is read", (t) => {
		const { base, folder } = makeThroughLink(t);
		const { calls, opened } = record(t, base);
		const file = attach(folder, "doc.txt", { outboxHook: (stage) => calls.push(`hook ${stage}`) });
		assert.equal(file.content.toString(), "DOC");
		assert.deepEqual(calls, [
			...checkCalls("outbox"),
			"hook start",
			"lstat real/att/outbox/doc.txt",
			"hook checked",
			"open real/att/outbox/doc.txt",
			"fstat doc.txt",
			"hook resolving",
			"realpath real/att/outbox/doc.txt",
			"lstat real/att/outbox/doc.txt",
			"hook opened",
			"read doc.txt",
			"read doc.txt",
			"close doc.txt",
		]);
		const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
		assert.deepEqual(opened, [[O_RDONLY | O_NOFOLLOW | O_NONBLOCK]], "no link followed, no wait on a FIFO");
	});

	it("a list, and the count of received/: the folder is checked, then read at its real path", (t) => {
		const { base, folder } = makeThroughLink(t);
		assert.equal(save(folder), "x.pdf");
		const { calls } = record(t, base);
		assert.deepEqual(
			folder.listFiles("outbox").files.map((f) => f.name),
			["doc.txt"],
		);
		assert.deepEqual(folder.receivedUsage(), { files: 1, bytes: 4 });
		assert.deepEqual(calls, [
			...checkCalls("outbox"),
			"readdir real/att/outbox",
			"lstat real/att/outbox/doc.txt",
			...checkCalls("received"),
			"readdir real/att/received",
			"lstat real/att/received/x.pdf",
		]);
	});

	it("nothing is done when a real path isn't the one found at startup", (t) => {
		const { base, dir, outbox, received } = make(t, { "doc.txt": "DOC" });
		const root = realpathSync.native(dir);
		const paths = {
			rootPath: dir,
			root,
			outboxPath: outbox,
			outbox: join(root, "outbox"),
			receivedPath: received,
			received: join(root, "received"),
		};
		const uses: ["outbox" | "received", (folder: AttachmentFolder) => unknown][] = [
			["outbox", (folder) => folder.listFiles("outbox")],
			["outbox", (folder) => attach(folder)],
			["received", (folder) => folder.listFiles("received")],
			["received", (folder) => folder.receivedUsage()],
			["received", (folder) => save(folder)],
		];
		for (const [sub, use] of uses) {
			use(new AttachmentFolder(paths));
			rmSync(join(received, "x.pdf"), { force: true });
			for (const [name, given] of [
				[sub, { ...paths, [sub]: join(base, sub) }],
				["ATTACHMENT_DIR", { ...paths, root: base }],
			] as const) {
				assert.throws(
					() => use(new AttachmentFolder(given)),
					(err) =>
						err instanceof FolderChanged &&
						err.message.includes(`(${name}'s real path is not the one found at startup)`),
				);
			}
		}
		assert.deepEqual(readdirSync(received), []);
	});

	it("a name that leads out of its folder is refused before anything is opened", (t) => {
		const { base, dir, folder } = make(t);
		writeFileSync(join(dir, "doc.txt"), "OUTSIDE");
		const { opened } = record(t, base);
		assert.throws(() => save(folder, "../x.pdf"), { name: "EmailMcpError", message: "unsafe file name" });
		assert.throws(() => attach(folder, "../doc.txt"), { name: "InputError", message: "unsafe file name" });
		assert.throws(() => folder.markReceived("../doc.txt", { platform: "win32" }), {
			name: "EmailMcpError",
			message: "unsafe file name",
		});
		assert.deepEqual(opened, []);
		assert.ok(!existsSync(join(dir, "x.pdf")));
	});

	it("a save: a name in use gets a number whatever the error says; another failure is told", (t) => {
		const { received, folder } = make(t);
		writeFileSync(join(received, "x.pdf"), "MINE");
		replaceFs(t, {
			openSync: (path: string, ...rest: unknown[]) => {
				if (["x.pdf", "y.pdf"].includes(basename(path))) throw systemError("EACCES");
				return (real.openSync as AnyCall)(path, ...rest);
			},
		});
		assert.equal(save(folder), "x (2).pdf");
		assert.equal(readFileSync(join(received, "x.pdf"), "utf8"), "MINE");
		assert.throws(() => save(folder, "y.pdf"), { message: "could not create received/y.pdf (EACCES)" });
		assert.deepEqual(readdirSync(received).sort(), ["x (2).pdf", "x.pdf"]);
	});

	// What sets another file apart from the one the handle holds: any one of these is enough.
	const others: [what: string, change: Change][] = [
		["another file id", { ino: 1n }],
		["another device", { dev: 1n }],
		["not a regular file", { isFile: () => false }],
	];
	for (const [what, change] of others) {
		it(`a save: ${what} at the file's name: nothing is written, and it isn't removed`, (t) => {
			const { received, folder } = make(t);
			replaceFs(t, {
				lstatSync: (path: string, options?: object) =>
					lstat(path, options, basename(path) === "x.pdf" ? change : undefined),
			});
			assert.throws(
				() => save(folder),
				(err) =>
					err instanceof FolderChanged &&
					err.message.includes(NOT_CREATED) &&
					err.message.endsWith(" received/x.pdf was left: it is no longer the file the server created."),
			);
			assert.equal(readFileSync(join(received, "x.pdf"), "utf8"), "");
		});

		it(`a save that fails: ${what} at the file's name by then isn't removed`, (t) => {
			const { received, folder } = make(t);
			let hasFailed = false;
			replaceFs(t, {
				lstatSync: (path: string, options?: object) =>
					lstat(path, options, hasFailed && basename(path) === "x.pdf" ? change : undefined),
				writeSync: () => {
					hasFailed = true;
					throw systemError("ENOSPC");
				},
			});
			assert.throws(() => save(folder), {
				message:
					"could not write received/x.pdf (ENOSPC). received/x.pdf was left: it is no longer the file the server created.",
			});
			assert.ok(existsSync(join(received, "x.pdf")));
		});

		it(`a file attached: ${what} at its real path is refused`, (t) => {
			const { folder } = make(t, { "doc.txt": "DOC" });
			let isResolving = false;
			replaceFs(t, {
				lstatSync: (path: string, options?: object) =>
					lstat(path, options, isResolving && basename(path) === "doc.txt" ? change : undefined),
			});
			const config: OutboxConfig = { outboxHook: (stage) => void (isResolving ||= stage === "resolving") };
			assert.throws(() => attach(folder, "doc.txt", config), refused("changed while it was being checked"));
		});
	}

	it("a save: a file gone from its name before the write is not written", (t) => {
		const { received, folder } = make(t);
		let isGone = false;
		replaceFs(t, {
			lstatSync: (path: string, options?: object) => {
				if (isGone && basename(path) === "x.pdf") throw systemError("ENOENT");
				return lstat(path, options);
			},
		});
		assert.throws(
			() => save(folder, "x.pdf", () => void (isGone = true)),
			(err) => err instanceof FolderChanged && err.message.includes(NOT_CREATED),
		);
		assert.equal(readFileSync(join(received, "x.pdf"), "utf8"), "");
	});

	it("a save: a name that resolves to another file of received/ is not written", (t) => {
		const { received, folder } = make(t);
		writeFileSync(join(received, "other.pdf"), "MINE");
		replaceFs(t, {
			realpath: (path: string) => real.realpath(basename(path) === "x.pdf" ? join(received, "other.pdf") : path),
		});
		assert.throws(
			() => save(folder),
			(err) => err instanceof FolderChanged && err.message.includes(NOT_CREATED),
		);
		assert.equal(readFileSync(join(received, "other.pdf"), "utf8"), "MINE");
		assert.deepEqual(readdirSync(received), ["other.pdf"], "the file created is removed");
	});

	it("a file attached: the handle must hold the file that was checked, and a regular file with an id", (t) => {
		const { folder } = make(t, { "doc.txt": "DOC" });
		let byName: Change | undefined;
		let byHandle: Change | undefined;
		let isOpened = false;
		replaceFs(t, {
			// Only the first look at the name: the last one, at the real path, is as it is.
			lstatSync: (path: string, options?: object) =>
				lstat(path, options, !isOpened && basename(path) === "doc.txt" ? byName : undefined),
			openSync: (...args: unknown[]) => {
				isOpened = true;
				return (real.openSync as AnyCall)(...args);
			},
			fstatSync: (fd: number, options: object) => {
				const stats = (real.fstatSync as AnyCall)(fd, options) as object;
				return byHandle ? Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, byHandle) : stats;
			},
		});
		const noFile: Change = { isFile: () => false };
		const cases: [name: Change | undefined, handle: Change | undefined, why: string, isOpened: boolean][] = [
			[{ dev: 1n }, undefined, "changed while it was being checked", true],
			[{ ino: 1n }, undefined, "changed while it was being checked", true],
			[undefined, noFile, "is not a regular file", true],
			[{ ino: 0n }, { ino: 0n }, "is on a file system that gives no file ids, so it can't be checked", true],
			[noFile, undefined, "is not a regular file", false],
		];
		for (const [name, handle, why, isOpenedThen] of cases) {
			byName = name;
			byHandle = handle;
			isOpened = false;
			assert.throws(() => attach(folder), refused(why));
			assert.equal(isOpened, isOpenedThen, `${why}: opened`);
		}
	});

	it("a file attached: the checked file moved out of outbox/, its name leading there, is refused", (t) => {
		const { base, outbox, folder } = make(t, { "doc.txt": "DOC" });
		const moved = join(base, "doc.txt");
		let isMoved = false;
		// As a link put at the name would resolve; making one needs a privilege on Windows.
		replaceFs(t, {
			realpath: (path: string) => real.realpath(isMoved && basename(path) === "doc.txt" ? moved : path),
		});
		const outboxHook: OutboxConfig["outboxHook"] = (stage) => {
			if (stage !== "resolving") return;
			renameSync(join(outbox, "doc.txt"), moved);
			isMoved = true;
		};
		assert.throws(() => attach(folder, "doc.txt", { outboxHook }), refused("resolves to a file outside outbox/"));
	});

	it("a file attached: never the file IMAP_ACCOUNTS_FILE leads to now, though it isn't the one read at startup", (t) => {
		const { base, outbox, folder } = make(t, { "accounts.json": "{}", "doc.txt": "DOC" });
		symlinkSync(outbox, join(base, "config"), "junction");
		const config: OutboxConfig = { accountsFile: join(base, "config", "accounts.json"), accountsFileId: {} };
		assert.throws(
			() => attach(folder, "accounts.json", config),
			refused("is the accounts file (IMAP_ACCOUNTS_FILE), which is never attached", "accounts.json"),
		);
		assert.equal(attach(folder, "doc.txt", config).content.toString(), "DOC");
	});

	it("a list: only regular files, by name when they are as old, and in received/ whatever their names", (t) => {
		const { base, outbox, received, folder } = make(t, { "b.txt": "B", "a.txt": "A", "c.txt": "C" });
		const time = new Date("2026-01-02T03:04:05Z");
		for (const name of ["a.txt", "b.txt", "c.txt"]) utimesSync(join(outbox, name), time, time);
		writeFileSync(join(received, ".hidden"), "H");
		mkdirSync(join(outbox, "folder"));
		// A link to a file, which needs a privilege on Windows to be made.
		const target = join(base, "target.txt");
		writeFileSync(target, "TARGET");
		const isLink = (path: string): boolean => basename(path) === "link.txt";
		const names = ["link.txt", "folder", "c.txt", "b.txt", "a.txt"];
		replaceFs(t, {
			readdirSync: (path: string) => (basename(path) === "outbox" ? names : real.readdirSync(path)),
			lstatSync: (path: string, options?: object) =>
				isLink(path) ? lstat(target, options, { isFile: () => false }) : lstat(path, options),
			statSync: (path: string, options?: object) => (real.statSync as AnyCall)(isLink(path) ? target : path, options),
		});
		const modified = time.toISOString();
		assert.deepEqual(folder.listFiles("outbox"), {
			total: 3,
			skipped: 0,
			files: ["a.txt", "b.txt", "c.txt"].map((name) => ({ name, size: 1, modified })),
		});
		const { total, skipped, files } = folder.listFiles("received");
		assert.deepEqual([total, skipped, files.map((f) => f.name)], [1, 0, [".hidden"]]);
	});
});

describe("saveAttachment: what received/ and one call may take (B95)", () => {
	/** saveAttachment's result without the index and the filename. */
	type Outcome = Record<string, unknown>;

	/** One download_attachment call: `saveNext` saves the next part, whose size the structure may not give. */
	function startCall(
		t: TestContext,
		limits: { maxReceivedFiles?: number; maxReceivedBytes?: number } = {},
	): Made & { fetched: string[]; saveNext: (content: string, size?: number) => Promise<Outcome> } {
		const made = make(t);
		const fetched: string[] = [];
		const call = { saved: 0, max: 100 };
		const config = {
			maxAttachmentBytes: 50,
			maxReceivedBytes: 1000,
			markOptions: { platform: "linux" as const },
			...limits,
		};
		let count = 0;
		const saveNext = async (content: string, size?: number): Promise<Outcome> => {
			const client = {
				download: async (_uid: string, part: string) => {
					fetched.push(part);
					return { meta: {}, content: Readable.from([Buffer.from(content)]) };
				},
			} as unknown as Parameters<typeof saveAttachment>[0];
			const part = {
				index: count++,
				filename: "x.txt",
				content_type: "text/plain",
				part: `${count}`,
				encoding: "7bit",
			};
			const given = { ...part, size } as Parameters<typeof saveAttachment>[4];
			const { index, filename, ...outcome } = await saveAttachment(client, config, made.folder, 1, given, call);
			return outcome;
		};
		return { ...made, fetched, saveNext };
	}

	it("received/'s bytes: up to the limit; a part over it by its size in the structure isn't fetched", async (t) => {
		const { received, fetched, saveNext } = startCall(t, { maxReceivedBytes: 10 });
		writeFileSync(join(received, "there.txt"), "1234");
		assert.deepEqual(await saveNext("1234567", 7), {
			refused:
				"received/ holds 4 bytes and this is 7; the most it holds is 10 bytes (MAX_RECEIVED_BYTES): remove files from received/ first",
		});
		assert.deepEqual(fetched, []);
		assert.deepEqual(await saveNext("123456", 6), { saved_as: "received/x.txt", size: 6 });
		assert.deepEqual(fetched, ["2"]);
	});

	it("received/'s bytes: a part whose size the structure doesn't give is measured before it is written", async (t) => {
		const { received, fetched, saveNext } = startCall(t, { maxReceivedBytes: 10 });
		assert.match(String((await saveNext("12345678901")).refused), /^received\/ holds 0 bytes and this is 11;/);
		assert.deepEqual([fetched, readdirSync(received)], [["1"], []]);
	});

	it("received/'s files: only regular files count, those of this call too", async (t) => {
		const { base, received, saveNext } = startCall(t, { maxReceivedFiles: 2 });
		writeFileSync(join(received, "there.txt"), "1234");
		mkdirSync(join(received, "folder"));
		symlinkSync(base, join(received, "link"), "junction");
		assert.deepEqual(await saveNext("1", 1), { saved_as: "received/x.txt", size: 1 });
		assert.deepEqual(await saveNext("1", 1), {
			refused: "received/ holds 2 files; the most is 2: remove some first",
		});
	});

	it("one call's bytes: up to its limit", async (t) => {
		const { saveNext } = startCall(t);
		for (const name of ["x.txt", "x (2).txt"])
			assert.deepEqual(await saveNext("5".repeat(50), 50), { saved_as: `received/${name}`, size: 50 });
		assert.match(String((await saveNext("1", 1)).refused), /^this call saved 100 bytes already;/);
	});

	it("a received/ that can't be counted stops the call: nothing is fetched", async (t) => {
		const { fetched, saveNext } = startCall(t);
		replaceFs(t, {
			readdirSync: () => {
				throw systemError("EACCES");
			},
		});
		await assert.rejects(saveNext("1", 1), FolderChanged);
		assert.deepEqual(fetched, []);
	});
});
