/**
 * IMAP Email MCP Server (Enterprise Fork): a PDF's text, read by a process of its own (pdfChild.ts; B83).
 *
 * @license MIT
 */

import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { PdfAnswer } from "../types/index.ts";
import { ConfigError } from "./errors.ts";

/** The largest PDF read: 20 MiB. */
export const MAX_PDF_BYTES = 20 * 1024 * 1024;

/** The most pages of a PDF read. */
export const MAX_PDF_PAGES = 200;

/** The most characters of a PDF's text kept: a call gives far fewer, in windows. */
const MAX_PDF_CHARS = 2_000_000;

/** How long reading one PDF may take, in milliseconds. */
const PDF_TIMEOUT_MS = 20_000;

/** The most memory for the process's own objects, in MiB (Node's --max-old-space-size). pdfChild.ts limits the blocks of bytes. */
const MAX_HEAP_MIB = 512;

/** The most bytes taken of the process's output: MAX_PDF_CHARS characters, each at most six bytes in JSON, and the rest. */
const MAX_OUTPUT_BYTES = MAX_PDF_CHARS * 6 + 1024;

/** Where this file is: in src/lib/, or in dist/lib/ once built. */
const HERE = fileURLToPath(import.meta.url);

/** The answer when the process ends without one: the PDF broke the library, or needed more memory than it may have. */
const UNREADABLE: PdfAnswer = { problem: "unreadable" };

/**
 * The variables of this process that the reading process is given. Windows' own functions need it; no other is passed on, since
 * they can hold passwords. Windows adds some of its own, such as the user's name: pdfChild.ts removes them.
 */
const PASSED_ON = ["SystemRoot"];

/**
 * The reading process's arguments. It may read its own code and the library's, and nothing else: no other file, and no other
 * program can be started. Node 25 and later refuse it the network too.
 *
 * @param module The library's file.
 * @return Node's flags, the program and its arguments. Throws ConfigError when a folder on the way to that code has a star in its
 *   name: Node takes a star anywhere for any text, so the process could read the same places in other folders.
 */
function childArgs(module: string): string[] {
	const own = realpathSync(HERE);
	const library = realpathSync(module);
	// The library's code is in its dist/, and Node reads its package.json too.
	const readable = [
		join(dirname(own), "*"),
		join(dirname(own), "..", "..", "package.json"),
		join(dirname(library), "..", "*"),
	];
	if (`${own}${library}`.includes("*")) {
		throw new ConfigError(
			"A PDF can't be read: a folder that this server is installed in has a * in its name. Install it in another folder",
		);
	}
	return [
		"--permission",
		...readable.map((path) => `--allow-fs-read=${path}`),
		"--disallow-code-generation-from-strings",
		`--max-old-space-size=${MAX_HEAP_MIB}`,
		join(dirname(own), `pdfChild${extname(own)}`),
		pathToFileURL(library).href,
		String(MAX_PDF_PAGES),
		String(MAX_PDF_CHARS),
	];
}

/**
 * The reading process's answer. What it wrote isn't trusted: a PDF may have taken the process over.
 *
 * @param output What it wrote.
 * @return The answer, with the fields and types of a PdfAnswer and no others; UNREADABLE when it isn't one.
 */
function parseAnswer(output: string): PdfAnswer {
	let given: Record<string, unknown> | null;
	try {
		given = JSON.parse(output) as Record<string, unknown> | null;
	} catch {
		return UNREADABLE;
	}
	const { problem, pages, pages_read, text, incomplete } = given ?? {};
	if (problem === "password") return { problem };
	const isAnswer =
		Number.isSafeInteger(pages) &&
		Number.isSafeInteger(pages_read) &&
		typeof text === "string" &&
		typeof incomplete === "boolean";
	if (problem !== undefined || !isAnswer) return UNREADABLE;
	return { pages: pages as number, pages_read: pages_read as number, text, incomplete };
}

/** PdfReader: reads the text of PDFs, one at a time, each in a process of its own that is stopped when it takes too long. */
export class PdfReader {
	private timeoutMs: number;
	private module: string;
	private last: Promise<unknown>;

	/**
	 * Keeps the time limit and the library's place.
	 *
	 * @param timeoutMs How long one PDF may take, in milliseconds; tests give less.
	 * @param module The library's file; tests give one that tries what a hostile PDF would.
	 */
	constructor(timeoutMs: number = PDF_TIMEOUT_MS, module: string = fileURLToPath(import.meta.resolve("unpdf"))) {
		this.timeoutMs = timeoutMs;
		this.module = module;
		this.last = Promise.resolve();
	}

	/**
	 * Read a PDF's text, after the ones asked for before it.
	 *
	 * @param data The PDF, of at most MAX_PDF_BYTES.
	 * @return A promise of the text, or of the problem: `password`, `unreadable`, or `slow` when the time was up. It rejects when the
	 *   process can't be started.
	 */
	public read(data: Buffer): Promise<PdfAnswer> {
		const answer = this.last.then(() => this.runChild(data));
		this.last = answer.catch(() => {
			/* the caller gets it; the next PDF is read all the same */
		});
		return answer;
	}

	/**
	 * Run the reading process on one PDF.
	 *
	 * @param data The file's bytes.
	 * @return As read's.
	 */
	private runChild(data: Buffer): Promise<PdfAnswer> {
		return new Promise((resolve, reject) => {
			const env = Object.fromEntries(PASSED_ON.map((name) => [name, process.env[name]]));
			// Without a console window on Windows. In an app built on Electron, execPath is the app: the variable makes it Node.
			const child = spawn(process.execPath, childArgs(this.module), {
				env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
				stdio: ["pipe", "pipe", "ignore"],
				windowsHide: true,
			});
			const chunks: Buffer[] = [];
			let length = 0;
			let isSlow = false;
			const timer = setTimeout(() => {
				isSlow = true;
				child.kill("SIGKILL");
			}, this.timeoutMs);
			child.stdout.on("data", (chunk: Buffer) => {
				length += chunk.length;
				// Defensive: pdfChild.ts writes no more than this.
				if (length > MAX_OUTPUT_BYTES) child.kill("SIGKILL");
				else chunks.push(chunk);
			});
			child.stdin.on("error", () => {
				/* it ended before it had read everything: close says so */
			});
			child.on("error", (err) => {
				clearTimeout(timer);
				reject(err);
			});
			child.on("close", (code) => {
				clearTimeout(timer);
				if (isSlow) resolve({ problem: "slow" });
				else if (code !== 0) resolve(UNREADABLE);
				else resolve(parseAnswer(Buffer.concat(chunks).toString("utf8")));
			});
			child.stdin.end(data);
		});
	}
}
