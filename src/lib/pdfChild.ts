/**
 * IMAP Email MCP Server (Enterprise Fork): the program that reads a PDF's text (B83), run by pdfReader.ts as a process of
 * its own that may read no file but its code, and is given no password. A PDF comes from whoever sent the email, so what
 * reads it is kept apart from the server.
 *
 * Its arguments: the PDF library's address, the most pages, the most characters. The PDF is its input, and its output is one
 * PdfAnswer as JSON.
 *
 * @license MIT
 */

import type { PdfAnswer } from "../types/index.ts";

/** What of the library is used. */
type PdfLibrary = Pick<typeof import("unpdf"), "getDocumentProxy">;

/**
 * The most bytes of one block of memory. A stream of a small PDF can unpack to gigabytes: the library's own unpacking asks
 * for larger and larger blocks, so a limit on each stops it. No page's text is near this.
 */
const MAX_BLOCK_BYTES = 64 * 1024 * 1024;

/** What stands between two pages. */
const PAGE_BREAK = "\n\n";

/** The most bytes of all blocks at once. A block of less than MIN_COUNTED_BYTES isn't worth the counting. */
const MAX_ALL_BLOCKS_BYTES = 512 * 1024 * 1024;

/** The least block for which all blocks are counted. */
const MIN_COUNTED_BYTES = 1024 * 1024;

/** The kinds of blocks of bytes, by their names as globals. */
const BLOCKS = [
	"ArrayBuffer",
	"SharedArrayBuffer",
	"Uint8Array",
	"Uint8ClampedArray",
	"Int8Array",
	"Uint16Array",
	"Int16Array",
	"Uint32Array",
	"Int32Array",
	"BigUint64Array",
	"BigInt64Array",
	"Float32Array",
	"Float64Array",
] as const;

/** What could get memory, or unpack, past the limits, and isn't needed for a PDF's text. */
const TAKEN_AWAY = ["Buffer", "DecompressionStream", "WebAssembly"] as const;

/** A constructor of blocks: its own size for each of its elements, when it has elements. */
type BlockConstructor = (new (...args: unknown[]) => object) & { BYTES_PER_ELEMENT?: number; prototype: object };

/**
 * How many bytes a new block would take.
 *
 * @param args The constructor's arguments.
 * @param perElement The bytes of one element.
 * @return The bytes; 0 for a view on a block that is there already.
 */
function bytesAsked([first, second]: unknown[], perElement: number): number {
	if (first instanceof ArrayBuffer || first instanceof SharedArrayBuffer) return 0;
	if (typeof first !== "object" || first === null) {
		// A block that can grow states the most it may have.
		const { maxByteLength } = (second ?? {}) as { maxByteLength?: unknown };
		return Math.max(Number(first) || 0, Number(maxByteLength) || 0) * perElement;
	}
	return (Number((first as { length?: unknown }).length) || 0) * perElement;
}

/**
 * Refuse any larger block of bytes from here on, before the library is loaded, and any that would take all of them over their
 * limit. Node's own unpacking has no such limit, so it is taken away: the library then uses its own.
 *
 * @return Whether a block was refused since the last time this was asked: the library goes on without what it couldn't unpack, and
 *   says nothing.
 */
function limitMemory(): () => boolean {
	let wasRefused = false;
	const globals = globalThis as unknown as Record<string, BlockConstructor>;
	const { memoryUsage } = process;
	for (const name of BLOCKS) {
		const original = globals[name] as BlockConstructor;
		const perElement = original.BYTES_PER_ELEMENT ?? 1;
		const limited: BlockConstructor = new Proxy(original, {
			/** As the constructor does, but for a block over a limit. */
			construct(target, args: unknown[], newTarget): object {
				const bytes = bytesAsked(args, perElement);
				const isTooMuch =
					bytes > MAX_BLOCK_BYTES ||
					(bytes >= MIN_COUNTED_BYTES && memoryUsage().arrayBuffers + bytes > MAX_ALL_BLOCKS_BYTES);
				if (isTooMuch) {
					wasRefused = true;
					throw new RangeError("the PDF unpacks to too much");
				}
				return Reflect.construct(target, args, newTarget === limited ? target : newTarget) as object;
			},
		});
		Object.defineProperty(original.prototype, "constructor", { value: limited });
		globals[name] = limited;
	}
	for (const name of TAKEN_AWAY) Reflect.deleteProperty(globalThis, name);
	// Node's own modules can unpack too. The library asks for some, but not for a text.
	Object.assign(process, { getBuiltinModule: undefined });
	return () => {
		const was = wasRefused;
		wasRefused = false;
		return was;
	};
}

/**
 * Read the text of a PDF's first pages.
 *
 * @param library What reads PDFs, loaded after limitMemory.
 * @param data The file's bytes.
 * @param maxPages The most pages read.
 * @param maxChars The most characters: the page that goes over it is cut there, and no more are read.
 * @param wasRefused limitMemory's answer.
 * @return A promise of the answer. It never rejects: a PDF that can't be opened is the answer's `problem`, and a page that can't be read
 *   makes it incomplete.
 */
async function readPdf(
	library: PdfLibrary,
	data: Uint8Array,
	maxPages: number,
	maxChars: number,
	wasRefused: () => boolean,
): Promise<PdfAnswer> {
	let pdf: Awaited<ReturnType<PdfLibrary["getDocumentProxy"]>>;
	try {
		pdf = await library.getDocumentProxy(data);
	} catch (err) {
		return { problem: err instanceof Error && err.name === "PasswordException" ? "password" : "unreadable" };
	}
	let text = "";
	let pagesRead = 0;
	let isIncomplete = wasRefused();
	const last = Math.min(pdf.numPages, maxPages);
	for (let n = 1; n <= last && text.length < maxChars; n++) {
		try {
			const page = await pdf.getPage(n);
			const { items } = await page.getTextContent();
			const own = items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : "")).join("");
			page.cleanup();
			text += (text && own ? PAGE_BREAK : "") + own;
		} catch {
			// One page the library can't read: the others may be fine.
			isIncomplete = true;
		}
		if (wasRefused()) isIncomplete = true;
		pagesRead = n;
	}
	if (text.length > maxChars) isIncomplete = true;
	return { pages: pdf.numPages, pages_read: pagesRead, text: text.slice(0, maxChars), incomplete: isIncomplete };
}

/**
 * Read the PDF from the input and write the answer.
 *
 * @param args The program's arguments: the library's address, the most pages and the most characters.
 * @return A promise that resolves when the answer is written. It rejects when the library can't be loaded.
 */
async function main([address = "", maxPages, maxChars]: string[]): Promise<void> {
	const chunks: Buffer[] = [];
	// Bounded: pdfReader.ts sends at most MAX_PDF_BYTES.
	for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
	const data = new Uint8Array(Buffer.concat(chunks));
	// Windows gives a process some of the system's variables, such as the user's name, whatever it is started with.
	for (const name of Object.keys(process.env)) Reflect.deleteProperty(process.env, name);
	// Only the answer goes to the output: the library's notes would break it.
	/** Writes nothing. */
	const drop = (): void => {};
	Object.assign(console, { log: drop, info: drop, debug: drop, warn: drop, error: drop });
	const wasRefused = limitMemory();
	const library = (await import(address)) as PdfLibrary;
	const answer = await readPdf(library, data, Number(maxPages), Number(maxChars), wasRefused);
	process.stdout.write(JSON.stringify(answer));
}

main(process.argv.slice(2)).catch(() => {
	// pdfReader.ts says that the PDF couldn't be read: what went wrong can hold the sender's text.
	process.exitCode = 1;
});
