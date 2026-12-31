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

/**
 * Refuse any larger block of bytes from here on, before the library is loaded. Node's own unpacking has no such limit, so it is taken away: the library then
 * uses its own.
 *
 * @return Whether a block was refused since the last time this was asked: the library goes on without what it couldn't unpack, and
 *   says nothing.
 */
function limitMemory(): () => boolean {
	let wasRefused = false;
	const limited: Uint8ArrayConstructor = new Proxy(Uint8Array, {
		/** As the constructor does, but for a block over the limit. */
		construct(target, args: unknown[], newTarget): object {
			if (typeof args[0] === "number" && args[0] > MAX_BLOCK_BYTES) {
				wasRefused = true;
				throw new RangeError("the PDF unpacks to too much");
			}
			return Reflect.construct(target, args, newTarget === limited ? target : newTarget) as object;
		},
	});
	Object.assign(globalThis, { Uint8Array: limited });
	Reflect.deleteProperty(globalThis, "DecompressionStream");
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
	const wasRefused = limitMemory();
	const library = (await import(address)) as PdfLibrary;
	const data = new Uint8Array(Buffer.concat(chunks));
	const answer = await readPdf(library, data, Number(maxPages), Number(maxChars), wasRefused);
	process.stdout.write(JSON.stringify(answer));
}

main(process.argv.slice(2)).catch(() => {
	// pdfReader.ts says that the PDF couldn't be read: what went wrong can hold the sender's text.
	process.exitCode = 1;
});
