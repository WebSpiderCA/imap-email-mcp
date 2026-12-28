// B66: several server processes sharing one IMAP_STATE_DIR. A mark that says it was made is in the file afterwards,
// whatever another process did meanwhile; one that couldn't be made says so. Real processes (support/marker.ts) race for
// the lock, and a hook on node:fs runs a second mark between any two file steps of a first one.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { type ChildProcess, fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs, {
	chmodSync,
	closeSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	truncateSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { hostname, tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { markChecked, readState, STATE_FILE } from "../src/lib/checkState.ts";
import { LOCK_FOLDER } from "../src/lib/stateLock.ts";
import type { MarkerOptions } from "./support/marker.ts";

const MARKER = fileURLToPath(new URL("support/marker.ts", import.meta.url));
const HOST = createHash("sha256").update(hostname()).digest("hex").slice(0, 16);
const MINUTE = 60_000;

const base = mkdtempSync(join(tmpdir(), "imap-mcp-b66-"));
const children = new Set<ChildProcess>();
after(async () => {
	for (const child of children) {
		const ended = once(child, "exit");
		child.kill("SIGKILL");
		await ended;
	}
	rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});

let made = 0;
/** A new, empty state folder. */
function stateFolder(): string {
	const dir = join(base, `s${(made += 1)}`);
	mkdirSync(dir);
	return dir;
}

/** A process that marks (support/marker.ts), ready; it is killed at the end if it still runs. */
async function startMarker(options: MarkerOptions = {}): Promise<ChildProcess> {
	const child = fork(MARKER, [JSON.stringify(options)], { execArgv: [], stdio: ["ignore", "pipe", "inherit", "ipc"] });
	children.add(child);
	child.once("exit", () => children.delete(child));
	await once(child, "message");
	return child;
}

/** What a process answers (support/marker.ts). */
type MarkAnswer = { marked: string[]; errors: string[] };

/** `child` marks `folders` in `dir`: a promise of { marked, errors }. */
async function markIn(child: ChildProcess, dir: string, folders: string[]): Promise<MarkAnswer> {
	const answer = once(child, "message");
	child.send({ dir, folders });
	return (await answer)[0];
}

/** Let a child end by itself. */
async function end(child: ChildProcess): Promise<void> {
	const ended = once(child, "exit");
	child.disconnect();
	await ended;
}

const mark = (dir: string, folder: string, uid: number = 5): Promise<number> =>
	markChecked(dir, { account: "work", server: "0123456789abcdef", folder, uidvalidity: "1", uid });

/** The marked folders and their UIDs, by name; the file must be whole. */
function marks(dir: string): Record<string, number> {
	const { accounts, warning } = readState(dir);
	assert.equal(warning, undefined);
	return Object.fromEntries([...(accounts.get("work")?.folders ?? [])].map(([k, v]) => [k, v.last_uid]).sort());
}

/** A process ID that was a process's and is nobody's now. */
async function endedPid(): Promise<number> {
	const child = await startMarker();
	await end(child);
	// It was started, so it had one.
	return child.pid as number;
}

/** A lock to leave in a state folder (plantLock). */
type PlantedLock = { pid: number; age?: number; folderAge?: number; host?: string; file?: boolean };

/** Put a lock in `dir` as `pid` on `host` would have left it `age` ms ago; its folder's own time is `folderAge` ago. */
function plantLock(dir: string, { pid, age = 0, folderAge = age, host = HOST, file = true }: PlantedLock): string {
	const name = `${pid}.${Date.now() - age}.${host}.${"ab".repeat(12)}`;
	const folder = join(dir, LOCK_FOLDER, name);
	mkdirSync(folder, { recursive: true });
	if (file) writeFileSync(join(folder, `${"cd".repeat(12)}.tmp`), "half a fi");
	const time = new Date(Date.now() - folderAge);
	utimesSync(folder, time, time);
	return folder;
}

const HELD =
	/^IMAP_STATE_DIR: the state could not be written \(state\.lock was held for all of 5 seconds\), so nothing was marked checked$/;

// At once: each test has its own state folders, and none changes anything in this process.
describe("one state folder, several processes (B66)", { concurrency: true }, () => {
	it("four processes marking 25 folders each at once: all 100 are there, and nothing else is left", async () => {
		const dir = stateFolder();
		const markers = await Promise.all([1, 2, 3, 4].map(() => startMarker()));
		const folders = (p: number): string[] => Array.from({ length: 25 }, (_, i) => `p${p}-${i}`);
		const answers = await Promise.all(markers.map((child, p) => markIn(child, dir, folders(p))));
		// On a slow disk one process can wait its 5 seconds out while the others mark without a pause. It is then told so,
		// which loses nothing; those folders are marked again, one process at a time.
		for (const [p, { marked, errors }] of answers.entries()) {
			for (const message of errors) assert.match(message, HELD);
			assert.equal(marked.length + errors.length, 25);
			const stored = Object.keys(marks(dir)).filter((folder) => folder.startsWith(`p${p}-`));
			assert.deepEqual(stored, [...marked].sort(), "exactly those it was told are marked");
		}
		for (const [p, { marked }] of answers.entries()) {
			const refused = folders(p).filter((folder) => !marked.includes(folder));
			assert.deepEqual(await markIn(markers[p] as ChildProcess, dir, refused), { marked: refused, errors: [] });
		}
		assert.deepEqual(Object.keys(marks(dir)), markers.flatMap((_, p) => folders(p)).sort());
		assert.deepEqual(readdirSync(dir), [STATE_FILE]);
		await Promise.all(markers.map(end));
	});

	it("two processes and one stale lock, 50 times: both marks are made", async () => {
		const pid = await endedPid();
		const markers = await Promise.all([startMarker(), startMarker()]);
		for (let i = 0; i < 50; i++) {
			const dir = stateFolder();
			plantLock(dir, { pid });
			const answers = await Promise.all(markers.map((child, p) => markIn(child, dir, [`p${p}`])));
			assert.deepEqual(answers, [
				{ marked: ["p0"], errors: [] },
				{ marked: ["p1"], errors: [] },
			]);
			assert.deepEqual(marks(dir), { p0: 5, p1: 5 }, `round ${i}`);
			assert.deepEqual(readdirSync(dir), [STATE_FILE], `round ${i}`);
		}
		await Promise.all(markers.map(end));
	});

	it("a process killed while it holds the lock: its lock is taken over and its unfinished file removed", async () => {
		const dir = stateFolder();
		await mark(dir, "before");
		// The second rename is the new file's, over state.json; the first put the lock in place.
		const child = await startMarker({ stopAt: ["renameSync", 2], goOn: join(base, "never") });
		child.send({ dir, folders: ["killed"] });
		await once(child.stdout as Readable, "data");
		assert.equal(readdirSync(join(dir, LOCK_FOLDER)).length, 1, "it holds the lock");
		const ended = once(child, "exit");
		child.kill("SIGKILL");
		await ended;
		const start = performance.now();
		assert.equal(await mark(dir, "after"), 5);
		assert.ok(performance.now() - start < 4000, "without waiting for the lock to get old");
		assert.deepEqual(marks(dir), { after: 5, before: 5 });
		assert.deepEqual(readdirSync(dir), [STATE_FILE]);
	});

	it("a process stopped before its write, whose lock got old and was taken over: it marks late, on the new file", async () => {
		const dir = stateFolder();
		const goOn = join(base, "go-on");
		const child = await startMarker({ stopAt: ["renameSync", 2], goOn, clock: -MINUTE });
		const answer = markIn(child, dir, ["stopped"]);
		await once(child.stdout as Readable, "data");
		const [holder] = readdirSync(join(dir, LOCK_FOLDER)) as [string];
		const old = new Date(Date.now() - MINUTE);
		utimesSync(join(dir, LOCK_FOLDER, holder), old, old);
		assert.equal(await mark(dir, "meanwhile"), 5);
		assert.deepEqual(marks(dir), { meanwhile: 5 });
		writeFileSync(goOn, "");
		assert.deepEqual(await answer, { marked: ["stopped"], errors: [] });
		assert.deepEqual(marks(dir), { meanwhile: 5, stopped: 5 });
		assert.deepEqual(readdirSync(dir), [STATE_FILE]);
		await end(child);
	});

	it("a lock that isn't stale is waited for 5 seconds and left alone; the server and reads go on meanwhile", async () => {
		const gone = await endedPid();
		const cases: Record<string, PlantedLock> = {
			"a running process": { pid: process.ppid },
			"this process": { pid: process.pid },
			"old by its name only": { pid: process.ppid, age: MINUTE, folderAge: 0 },
			"old by its folder only": { pid: process.ppid, age: 0, folderAge: MINUTE },
			"another host's, its process ID nobody's here": { pid: gone, host: "0".repeat(16) },
		};
		let ticks = 0;
		const timer = setInterval(() => (ticks += 1), 20);
		try {
			await Promise.all(
				Object.entries(cases).map(async ([name, lock]) => {
					const dir = stateFolder();
					await mark(dir, "before");
					const folder = plantLock(dir, lock);
					const start = performance.now();
					const waiting = assert.rejects(mark(dir, "refused"), { message: HELD }, name);
					assert.deepEqual(marks(dir), { before: 5 }, `${name}: read while it is held`);
					await waiting;
					const waited = performance.now() - start;
					assert.ok(waited > 4900 && waited < 9000, `${name}: ${waited} ms`);
					assert.deepEqual(marks(dir), { before: 5 }, name);
					assert.equal(readdirSync(folder).length, 1, `${name}: the lock is untouched`);
					assert.deepEqual(readdirSync(dir).sort(), [STATE_FILE, LOCK_FOLDER].sort(), name);
				}),
			);
		} finally {
			clearInterval(timer);
		}
		assert.ok(ticks > 50, `the event loop ran (${ticks} timer ticks)`);
	});

	it("a stale lock is taken over: an old one whose process ID is in use, another host's, one from the future, an empty one", async () => {
		const gone = await endedPid();
		for (const [name, lock] of Object.entries<PlantedLock>({
			"its process is gone": { pid: gone },
			"its process ID is another's now": { pid: process.ppid, age: MINUTE },
			"this process's own ID": { pid: process.pid, age: MINUTE },
			"another host's": { pid: gone, age: MINUTE, host: "0".repeat(16) },
			"a clock that was wrong": { pid: process.ppid, age: -60 * MINUTE },
			"nothing written yet": { pid: gone, file: false },
		})) {
			const dir = stateFolder();
			plantLock(dir, lock);
			assert.equal(await mark(dir, "a"), 5, name);
			assert.deepEqual(readdirSync(dir), [STATE_FILE], name);
		}
		const dir = stateFolder();
		mkdirSync(join(dir, LOCK_FOLDER));
		assert.equal(await mark(dir, "a"), 5, "an empty state.lock is no lock");
		assert.deepEqual(readdirSync(dir), [STATE_FILE]);
	});

	it("a state.lock this server didn't make is refused at once, and neither changed nor followed", async () => {
		const gone = await endedPid();
		const outside = join(base, "outside");
		mkdirSync(join(outside, `${gone}.1.${HOST}.${"ab".repeat(12)}`), { recursive: true });
		const listing = (path: string): string[] =>
			readdirSync(path, { recursive: true, withFileTypes: true }).map((e) => `${e.name} ${e.isFile()}`);
		const before = listing(outside);
		const cases: Record<string, (lock: string) => void> = {
			"a file": (lock) => writeFileSync(lock, "garbage"),
			"a link to a folder": (lock) => symlinkSync(outside, lock, "junction"),
			"a folder with something else in it": (lock) => mkdirSync(join(lock, "mine"), { recursive: true }),
			"a file named as a holder": (lock) => {
				mkdirSync(lock);
				writeFileSync(join(lock, `${gone}.1.${HOST}.${"ab".repeat(12)}`), "x");
			},
			"a stale lock with something else in it": (lock) => {
				writeFileSync(join(plantLock(join(lock, ".."), { pid: gone }), "notes.txt"), "mine");
			},
			// One name before the holder's and one after it, in name order.
			"a stale lock with a file before its holder": (lock) => {
				plantLock(join(lock, ".."), { pid: gone });
				writeFileSync(join(lock, ".notes"), "mine");
			},
			"a stale lock with a file after its holder": (lock) => {
				plantLock(join(lock, ".."), { pid: gone });
				writeFileSync(join(lock, "notes.txt"), "mine");
			},
			"a link named as a holder": (lock) => {
				mkdirSync(lock);
				symlinkSync(outside, join(lock, `${gone}.1.${HOST}.${"ab".repeat(12)}`), "junction");
			},
			"a link named as a new file": (lock) => {
				const folder = plantLock(join(lock, ".."), { pid: gone, file: false });
				symlinkSync(outside, join(folder, `${"cd".repeat(12)}.tmp`), "junction");
			},
		};
		for (const [name, make] of Object.entries(cases)) {
			const dir = stateFolder();
			const lock = join(dir, LOCK_FOLDER);
			make(lock);
			const was = [lstatSync(lock).isFile(), lstatSync(lock).isSymbolicLink(), ...listing(dir)];
			const start = performance.now();
			await assert.rejects(
				mark(dir, "a"),
				{
					message:
						"IMAP_STATE_DIR: the state could not be written (state.lock is not a lock this server made; look at it and " +
						"remove it), so nothing was marked checked",
				},
				name,
			);
			assert.ok(performance.now() - start < 2000, `${name}: at once`);
			assert.deepEqual([lstatSync(lock).isFile(), lstatSync(lock).isSymbolicLink(), ...listing(dir)], was, name);
			assert.equal(existsSync(join(dir, STATE_FILE)), false, name);
		}
		assert.deepEqual(listing(outside), before);
	});

	it("locks that a process ended in the middle of making are removed, and one that is still being made is not", async () => {
		const dir = stateFolder();
		const gone = await endedPid();
		/** The folder takeLock makes beside the lock, before it is renamed there; without a `pid` it has no holder. */
		const unfinished = (letter: string, pid?: number, age: number = 0, host: string = HOST): string => {
			const folder = join(dir, `${LOCK_FOLDER}.${letter.repeat(24)}.tmp`);
			mkdirSync(folder);
			if (pid !== undefined) mkdirSync(join(folder, `${pid}.${Date.now() - age}.${host}.${"ab".repeat(12)}`));
			const time = new Date(Date.now() - age);
			utimesSync(folder, time, time);
			return basename(folder);
		};
		const other = "f".repeat(16);
		unfinished("1", gone);
		unfinished("2", 1, MINUTE, other);
		unfinished("3", undefined, MINUTE);
		const kept = [unfinished("4", process.pid), unfinished("5", 1, 0, other), unfinished("6")];
		// Not only this server's own: they stay, with what is in them, and the others, listed after them, are still removed.
		const stale = `1.${Date.now() - MINUTE}.${"f".repeat(16)}.${"ab".repeat(12)}`;
		const old = new Date(Date.now() - MINUTE);
		const foreign = (
			[
				["00", ["mine"]],
				["01", [stale, "mine"]],
				["02", [stale, `${stale}/file`]],
			] as [string, string[]][]
		).map(([letters, folders]) => {
			const name = `${LOCK_FOLDER}.${letters.padStart(24, "0")}.tmp`;
			for (const folder of folders) mkdirSync(join(dir, name, folder), { recursive: true });
			utimesSync(join(dir, name), old, old);
			return { name, folders };
		});
		// A folder is listed in the file system's own order: here it is by name, so that the foreign ones come first.
		await withFs(
			({ readdirSync: list }) => ({ readdirSync: ((path: string) => list(path).sort()) as typeof readdirSync }),
			() => mark(dir, "a"),
		);
		assert.deepEqual(marks(dir), { a: 5 });
		assert.deepEqual(readdirSync(dir).sort(), [STATE_FILE, ...kept, ...foreign.map(({ name }) => name)].sort());
		for (const { name, folders } of foreign)
			for (const folder of folders) assert.ok(existsSync(join(dir, name, folder)), folder);
	});

	it("a state.json too large to be this server's isn't copied: the mark fails and says so", async () => {
		const dir = stateFolder();
		const path = join(dir, STATE_FILE);
		writeFileSync(path, "");
		truncateSync(path, 16 * 1024 * 1024 + 1);
		assert.match(readState(dir).warning ?? "", /; nothing can be marked checked until you look at it and remove it$/);
		await assert.rejects(mark(dir, "a"), {
			message:
				"IMAP_STATE_DIR: the state could not be written (state.json is over 16777216 bytes (16 MiB), too large to be this server's; " +
				"look at it and remove it), so nothing was marked checked",
		});
		assert.deepEqual(readdirSync(dir), [STATE_FILE]);
		truncateSync(path, 2 * 1024 * 1024);
		await mark(dir, "a");
		assert.equal(readdirSync(dir).length, 2, "a smaller one is kept beside the new file");
	});

	it("a corrupt file whose 100 names are all taken fails the mark and stays as it is", async () => {
		const dir = stateFolder();
		writeFileSync(join(dir, STATE_FILE), "not json");
		const now = new Date("2026-12-14T08:00:00.000Z");
		const name = (n: number): string => join(dir, `${STATE_FILE}.corrupt-2026-12-14T08-00-00.000Z${n ? `-${n}` : ""}`);
		const markNow = (): Promise<number> =>
			markChecked(dir, { account: "work", server: "0123456789abcdef", folder: "a", uidvalidity: "1", uid: 5, now });
		for (let n = 0; n < 99; n++) writeFileSync(name(n), "kept");
		assert.equal(await markNow(), 5, "the last free name");
		assert.equal(readFileSync(name(99), "utf8"), "not json");
		writeFileSync(join(dir, STATE_FILE), "not json either");
		await assert.rejects(markNow(), {
			message:
				"IMAP_STATE_DIR: the state could not be written (100 corrupt files of this moment are kept already), so nothing " +
				"was marked checked",
		});
		assert.equal(readFileSync(join(dir, STATE_FILE), "utf8"), "not json either");
		assert.equal(readdirSync(dir).length, 101, "no lock left");
		assert.equal(readFileSync(name(0), "utf8"), "kept");
	});

	it(
		"Windows: a mark waits for a program that has state.json open",
		{ skip: process.platform !== "win32" && "only Windows refuses to rename over an open file" },
		async () => {
			const dir = stateFolder();
			await mark(dir, "a");
			const fd = openSync(join(dir, STATE_FILE), "r");
			const closed = pause(300).then(() => closeSync(fd));
			const marked = await Promise.allSettled([mark(dir, "b"), closed]);
			assert.deepEqual(marked[0], { status: "fulfilled", value: 5 });
			assert.deepEqual(marks(dir), { a: 5, b: 5 });
		},
	);

	it(
		"a folder that can't be written fails the mark at once, with the system's code",
		{ skip: (process.platform === "win32" || process.getuid?.() === 0) && "needs a mode that applies to this user" },
		async () => {
			const dir = stateFolder();
			await mark(dir, "a");
			chmodSync(dir, 0o500);
			try {
				const start = performance.now();
				await assert.rejects(mark(dir, "b"), {
					message: "IMAP_STATE_DIR: the state could not be written (EACCES), so nothing was marked checked",
				});
				assert.ok(performance.now() - start < 2000);
			} finally {
				chmodSync(dir, 0o700);
			}
			assert.deepEqual(marks(dir), { a: 5 });
		},
	);
});

/** The node:fs functions the state's two modules call. */
const FS_CALLS = [
	"closeSync",
	"copyFileSync",
	"fstatSync",
	"fsyncSync",
	"lstatSync",
	"mkdirSync",
	"openSync",
	"readdirSync",
	"readSync",
	"renameSync",
	"rmdirSync",
	"unlinkSync",
	"writeSync",
] as const;

/** Those functions of node:fs. */
type FsCalls = Pick<typeof fs, (typeof FS_CALLS)[number]>;

/** The same, to call or replace by name, whatever each one's arguments are. */
type FsByName = Record<keyof FsCalls, (...args: unknown[]) => unknown>;

/**
 * Run `first()` and, just before its `at`th call of node:fs, `second()`, whose own calls aren't counted. A mark runs up
 * to its first wait before its promise is given back, so a second mark that needn't wait is done when `first` goes on.
 *
 * @return A promise of `ran`, whether `first` made that many calls, and `results`, both promises' outcomes
 *   (Promise.allSettled); only `first`'s when `ran` is false.
 */
async function interleave(
	first: () => Promise<unknown>,
	at: number,
	second: () => Promise<unknown>,
): Promise<{ ran: boolean; results: PromiseSettledResult<unknown>[] }> {
	const originals = Object.fromEntries(FS_CALLS.map((name) => [name, fs[name]])) as FsByName;
	let calls = 0;
	// Set by the functions below, which the compiler doesn't follow.
	let inner = null as Promise<unknown> | null;
	for (const name of FS_CALLS) {
		(fs as unknown as FsByName)[name] = (...args) => {
			if (inner === null) {
				calls += 1;
				if (calls === at) {
					inner = Promise.resolve(); // not counted: second's own calls
					inner = second();
				}
			}
			return originals[name](...args);
		};
	}
	syncBuiltinESMExports();
	try {
		const outer = first();
		const [result] = await Promise.allSettled([outer]);
		return { ran: inner !== null, results: [result, ...(await Promise.allSettled(inner ? [inner] : []))] };
	} finally {
		Object.assign(fs, originals);
		syncBuiltinESMExports();
	}
}

/** Run `fn` with this process's clock a minute ahead: every lock looks stale to it, a live one too. */
function asIfLater<T>(fn: () => T): T {
	const now = Date.now;
	Date.now = () => now() + MINUTE;
	try {
		return fn();
	} finally {
		Date.now = now;
	}
}

/** Run `fn` with some of node:fs's functions replaced: `make` gets the originals and gives the replacements. */
async function withFs<T>(make: (originals: FsCalls) => Partial<FsCalls>, fn: () => Promise<T>): Promise<T> {
	const originals = Object.fromEntries(FS_CALLS.map((name) => [name, fs[name]])) as unknown as FsCalls;
	Object.assign(fs, make(originals));
	syncBuiltinESMExports();
	try {
		return await fn();
	} finally {
		Object.assign(fs, originals);
		syncBuiltinESMExports();
	}
}

/** An error as node:fs throws it. */
const systemError = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code });

describe("file steps that fail, and their order (B66)", () => {
	const corruptFolder = (): string => {
		const dir = stateFolder();
		writeFileSync(join(dir, STATE_FILE), "not json");
		return dir;
	};

	it("the copy of a corrupt file is on the disk before the new file replaces the corrupt one", async () => {
		const dir = corruptFolder();
		const steps: string[] = [];
		const paths = new Map<number, string>();
		await withFs(
			(real) => ({
				openSync: (path, ...rest) => {
					const fd = real.openSync(path, ...rest);
					// The server gives node:fs its paths as strings.
					paths.set(fd, basename(path as string));
					return fd;
				},
				fsyncSync: (fd) => {
					real.fsyncSync(fd);
					steps.push(`fsync ${(paths.get(fd) as string).replace(/corrupt-.*/, "corrupt")}`);
				},
				renameSync: (from, to) => {
					real.renameSync(from, to);
					steps.push(`rename to ${basename(to as string)}`);
				},
			}),
			() => mark(dir, "a"),
		);
		const copied = steps.indexOf(`fsync ${STATE_FILE}.corrupt`);
		assert.ok(copied >= 0 && copied < steps.indexOf(`rename to ${STATE_FILE}`), steps.join(", "));
	});

	it("a copy that can't be put on the disk fails the mark: the corrupt file stays, no copy and no lock do", async () => {
		const dir = corruptFolder();
		const failing = (): Partial<FsCalls> => ({
			fsyncSync: () => {
				throw systemError("EIO");
			},
		});
		await assert.rejects(
			withFs(failing, () => mark(dir, "a")),
			{ message: "IMAP_STATE_DIR: the state could not be written (EIO), so nothing was marked checked" },
		);
		assert.equal(readFileSync(join(dir, STATE_FILE), "utf8"), "not json");
		assert.deepEqual(readdirSync(dir), [STATE_FILE]);
	});

	it("a lock that can't be put in place, nor its folder removed: the error is the first one's", async () => {
		const dir = stateFolder();
		const failing = (): Partial<FsCalls> => ({
			renameSync: () => {
				throw systemError("EXDEV");
			},
			rmdirSync: () => {
				throw systemError("ENOTEMPTY");
			},
		});
		await assert.rejects(
			withFs(failing, () => mark(dir, "a")),
			{ message: "IMAP_STATE_DIR: the state could not be written (EXDEV), so nothing was marked checked" },
		);
		assert.equal(existsSync(join(dir, STATE_FILE)), false);
	});
});

describe("a second mark between any two file steps of a first one (B66)", () => {
	const starts: Record<string, (dir: string, pid: number) => unknown> = {
		"no file yet": () => {},
		"a file": (dir) => mark(dir, "before", 7),
		"a corrupt file": (dir) => writeFileSync(join(dir, STATE_FILE), "not json"),
		"a stale lock": (dir, pid) => plantLock(dir, { pid }),
	};
	for (const [start, prepare] of Object.entries(starts)) {
		for (const stale of start === "a file" || start === "a stale lock" ? [true, false] : [true]) {
			it(`${start}; the second ${stale ? "takes the first's lock for stale" : "waits for the first"}: no mark is lost`, async () => {
				const pid = await endedPid();
				let at = 1;
				// Bounded: a mark makes a few dozen calls, and one more round finds none.
				for (; at < 200; at++) {
					const dir = stateFolder();
					await prepare(dir, pid);
					const second = (): Promise<number> => mark(dir, "second", 6);
					const { ran, results } = await interleave(
						() => mark(dir, "first"),
						at,
						stale ? () => asIfLater(second) : second,
					);
					assert.deepEqual(
						results,
						[5, 6].slice(0, results.length).map((value) => ({ status: "fulfilled", value })),
						`at call ${at}`,
					);
					const before = start === "a file" ? { before: 7 } : {};
					assert.deepEqual(marks(dir), { ...before, first: 5, ...(ran ? { second: 6 } : {}) }, `at call ${at}`);
					const kept = readdirSync(dir).filter((f) => f !== STATE_FILE);
					if (start === "a corrupt file") {
						assert.equal(kept.length, 1, `at call ${at}: ${kept}`);
						assert.equal(readFileSync(join(dir, kept[0] as string), "utf8"), "not json", `at call ${at}`);
					} else assert.deepEqual(kept, [], `at call ${at}`);
					if (!ran) break;
				}
				assert.ok(at > 12 && at < 200, `${at} calls`);
			});
		}
	}

	it("a stale lock another process took over first is left alone, and the mark waits for it", async () => {
		const pid = await endedPid();
		let took = 0;
		for (let at = 1; at < 200; at++) {
			const dir = stateFolder();
			const stale = plantLock(dir, { pid });
			const live = join(dir, LOCK_FOLDER, `${process.ppid}.${Date.now()}.${HOST}.${"ef".repeat(12)}`);
			/** Take the stale lock over, if it is still there, and give it back a moment later. */
			const second = async (): Promise<void> => {
				if (!existsSync(stale)) return;
				took += 1;
				renameSync(stale, live);
				await pause(60);
				assert.deepEqual(readdirSync(join(dir, LOCK_FOLDER)), [basename(live)], `at call ${at}: still its own`);
				assert.equal(readdirSync(live).length, 1, `at call ${at}: with its file`);
				assert.equal(existsSync(join(dir, STATE_FILE)), false, `at call ${at}: nothing written meanwhile`);
				rmSync(join(dir, LOCK_FOLDER), { recursive: true });
			};
			const { ran, results } = await interleave(() => mark(dir, "first"), at, second);
			assert.deepEqual(results[0], { status: "fulfilled", value: 5 }, `at call ${at}`);
			assert.equal((results[1] as PromiseRejectedResult | undefined)?.reason, undefined, `at call ${at}`);
			assert.deepEqual(marks(dir), { first: 5 });
			assert.deepEqual(readdirSync(dir), [STATE_FILE], `at call ${at}`);
			if (!ran) break;
		}
		assert.ok(took > 3, `taken over at ${took} points`);
	});

	it("an old holder's rename that had already begun when its lock was taken over: it is seen, or it fails", async () => {
		const pid = await endedPid();
		let wrote = 0;
		for (let at = 1; at < 200; at++) {
			const dir = stateFolder();
			const lock = join(dir, LOCK_FOLDER);
			await mark(dir, "old");
			const text = readFileSync(join(dir, STATE_FILE));
			rmSync(join(dir, STATE_FILE));
			const file = readdirSync(plantLock(dir, { pid }))[0] as string;
			writeFileSync(join(lock, readdirSync(lock)[0] as string, file), text);
			// The system had found the old holder's folder before it was renamed, so the file is looked for where that is now.
			const second = async (): Promise<boolean> => {
				const from = existsSync(lock) && readdirSync(lock).map((holder) => join(lock, holder, file))[0];
				if (!from || !existsSync(from)) return false;
				renameSync(from, join(dir, STATE_FILE));
				wrote += 1;
				return true;
			};
			const { ran, results } = await interleave(() => mark(dir, "first"), at, second);
			assert.deepEqual(results[0], { status: "fulfilled", value: 5 }, `at call ${at}`);
			assert.deepEqual(
				marks(dir),
				{ first: 5, ...((results[1] as PromiseFulfilledResult<boolean> | undefined)?.value ? { old: 5 } : {}) },
				`at call ${at}`,
			);
			if (!ran) break;
		}
		assert.ok(wrote > 3, `written at ${wrote} points`);
	});

	it("two marks of one folder: the higher UID stays, whichever writes last", async () => {
		for (let at = 1; at < 200; at++) {
			const dir = stateFolder();
			const { ran, results } = await interleave(
				() => mark(dir, "a", 5),
				at,
				() => asIfLater(() => mark(dir, "a", 9)),
			);
			assert.deepEqual(marks(dir), { a: ran ? 9 : 5 }, `at call ${at}`);
			assert.ok(
				results.every((r) => r.status === "fulfilled"),
				`at call ${at}`,
			);
			if (!ran) return;
		}
		assert.fail("the first mark never ended");
	});
});
