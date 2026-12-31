/**
 * IMAP Email MCP Server (Enterprise Fork): an attachment's content in a result, without a file: images (B82) and
 * texts (B83).
 *
 * @license MIT
 */

import type { ImapFlow } from "imapflow";

import { clearlyOver, fetchAttachment } from "./attachments.ts";
import { EncodingMismatch, getErrorMessage, ImapError, InputError } from "./errors.ts";
import { shortFilename } from "./format.ts";
import { ImageResult } from "./imageResult.ts";
import { decodedSize, type messageParts, PART_NUMBER } from "./messageParts.ts";
import { windowed } from "./message.ts";
import { MAX_PDF_BYTES, MAX_PDF_PAGES, PdfReader } from "./pdfReader.ts";
import type { PdfAnswer } from "../types/index.ts";
import type { parseWindow } from "./validation.ts";

/** An attachment of a message's structure (messageParts'). Its name and type are the sender's text. */
type PartAttachment = ReturnType<typeof messageParts>["attachments"][number];

/** What of imapflow is used: one part's download. */
type DownloadClient = Pick<ImapFlow, "download">;

/** What as_text gives: the attachment, its text's window (as get_email's text), and for a PDF its pages and what is missing. */
type AttachmentText = ReturnType<typeof windowed> & {
	index: number;
	filename?: string;
	content_type: string;
	size: number;
	/** A PDF's pages, and those past MAX_PDF_PAGES or the most characters. */
	pages?: number;
	pages_not_read?: number;
	text_incomplete?: string;
	no_text?: string;
};

/** The text of a PDF (PdfAnswer without a problem). */
type PdfText = Exclude<PdfAnswer, { problem: string }>;

/** The most bytes of an image given in a result: 5 MiB. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * The images given, by how their bytes start: a WebP is in a RIFF file, whose size stands between the two words. An SVG is
 * text that can have scripts and links in it, so it is none.
 */
const IMAGE_STARTS: readonly (readonly [type: string, start: string, then?: string])[] = [
	["image/png", "\x89PNG\r\n\x1a\n"],
	["image/jpeg", "\xff\xd8\xff"],
	["image/gif", "GIF87a"],
	["image/gif", "GIF89a"],
	["image/webp", "RIFF", "WEBP"],
];

/** Where the word WEBP stands in a RIFF file. */
const RIFF_TYPE_AT = 8;

/** As many of a file's first bytes as the longest of IMAGE_STARTS needs. */
const SIGNATURE_BYTES = 12;

/** The declared types that can be one of these images: many mail programs send any file as application/octet-stream. */
const MAYBE_IMAGE = /^(?:image\/(?!svg)|application\/octet-stream$)/;

/**
 * One attachment's bytes, for a result: at most `max`, fetched with BODY.PEEK, so nothing is marked read.
 *
 * @param client The connection, with the message's folder open read-only.
 * @param uid The message's UID: one validated UID.
 * @param a The attachment.
 * @param max The most bytes.
 * @param limit What the refusal of a larger one says the most is.
 * @return A promise of the bytes. Rejects with InputError for one over `max` (nothing is fetched when its stored size shows
 *   it), with ImapError when the server doesn't give it or its bytes can't be decoded, and with imapflow's error when the
 *   download fails.
 */
async function readBytes(
	client: DownloadClient,
	uid: number,
	a: PartAttachment,
	max: number,
	limit: string,
): Promise<Buffer> {
	const which = `Attachment ${a.index} of UID ${uid}`;
	if (clearlyOver(a, max)) throw new InputError(`${which} is about ${decodedSize(a)} bytes; ${limit}`);
	if (!PART_NUMBER.test(a.part)) throw new ImapError(`${which} can't be fetched: its part number is ${a.part}`);
	let found: Awaited<ReturnType<typeof fetchAttachment>>;
	try {
		found = await fetchAttachment(client, uid, a, max);
	} catch (err) {
		if (err instanceof EncodingMismatch) throw new ImapError(`${which} can't be read: ${getErrorMessage(err)}`);
		throw err;
	}
	if (!found) throw new ImapError(`The server returned no content for attachment ${a.index} of UID ${uid}`);
	if (found.length > max) throw new InputError(`${which} is over ${max} bytes; ${limit}`);
	return Buffer.concat(found.chunks, found.length);
}

/**
 * An attached image, for the assistant to look at (B82). What it is, is told by its bytes: the declared type only rules out
 * what can't be one. The bytes are passed on as they are, never decoded or changed here.
 *
 * @param client The connection, with the message's folder open read-only.
 * @param uid The message's UID: one validated UID.
 * @param a The attachment.
 * @return A promise of the image, with its index, filename, type and size. Rejects with InputError for an attachment that
 *   isn't one of these images or is over MAX_IMAGE_BYTES, and as readBytes rejects.
 */
export async function readImage(client: DownloadClient, uid: number, a: PartAttachment): Promise<ImageResult> {
	const filename = shortFilename(a.filename);
	/** Why an attachment isn't given. */
	const notImage = (why: string): InputError =>
		new InputError(
			`Attachment ${a.index} of UID ${uid} ${why}: inline: true gives only PNG, JPEG, GIF and WebP images`,
		);
	if (!MAYBE_IMAGE.test(a.content_type)) throw notImage(`is ${a.content_type}`);
	const limit = `the most that inline: true gives is ${MAX_IMAGE_BYTES} bytes`;
	const bytes = await readBytes(client, uid, a, MAX_IMAGE_BYTES, limit);
	const start = bytes.toString("latin1", 0, SIGNATURE_BYTES);
	const mimeType = IMAGE_STARTS.find(
		([, first, then = ""]) => start.startsWith(first) && start.startsWith(then, then ? RIFF_TYPE_AT : 0),
	)?.[0];
	if (!mimeType) throw notImage(`says it is ${a.content_type}, but its bytes are no such image`);
	const data = {
		index: a.index,
		...(filename !== undefined ? { filename } : {}),
		content_type: mimeType,
		size: bytes.length,
		inline: true,
	};
	return new ImageResult(data, { data: bytes.toString("base64"), mimeType });
}

/** The largest text file read: 5 MiB. */
export const MAX_TEXT_FILE_BYTES = 5 * 1024 * 1024;

/** The declared types of the texts given, with the other names that mail programs use for them. */
const TEXT_TYPES: ReadonlySet<string> = new Set([
	"text/plain",
	"text/csv",
	"application/csv",
	"text/comma-separated-values",
	"text/tab-separated-values",
	"text/markdown",
	"text/x-markdown",
]);

/** The declared types of a PDF. */
const PDF_TYPES: ReadonlySet<string> = new Set(["application/pdf", "application/x-pdf"]);

/** The declared types that say nothing: any file's, and the one that Windows with Excel gives a CSV. The name's ending then tells. */
const ANY_TYPES: ReadonlySet<string> = new Set(["application/octet-stream", "application/vnd.ms-excel"]);

/** The endings of a text's name. */
const TEXT_NAME = /\.(?:txt|csv|tsv|md|markdown)$/i;

/** The ending of a PDF's name. */
const PDF_NAME = /\.pdf$/i;

/** What a PDF has near its start, and how near: readers allow something before it. */
const PDF_MARK = "%PDF-";
const PDF_MARK_WITHIN = 1024;

/** The marks at the start of a text that say its charset. */
const BYTE_ORDER_MARKS: readonly (readonly [mark: string, charset: string])[] = [
	["\xef\xbb\xbf", "utf-8"],
	["\xff\xfe", "utf-16le"],
	["\xfe\xff", "utf-16be"],
];

/** The charsets that say no more than none: a mail program's word for a text it didn't look at. */
const NO_CHARSET = /^(?:us-)?ascii$/i;

/** The charset tried when a text names none and isn't UTF-8. */
const OLD_CHARSET = "windows-1252";

/** Reads every account's PDFs, one at a time. */
const pdfReader = new PdfReader();

/** Why a PDF's text can't be given, by PdfAnswer's problem. */
const PDF_PROBLEMS: Record<Extract<PdfAnswer, { problem: string }>["problem"], string> = {
	password: "is protected with a password",
	unreadable: "can't be read: it is damaged, or not a PDF",
	slow: "took too long to read",
};

/**
 * Text of a file in its charset: the one its first bytes say, else the declared one, else UTF-8, or Windows-1252 when it
 * isn't valid UTF-8.
 *
 * @param bytes What the file holds, its transfer encoding undone.
 * @param charset The declared charset (the sender's; messageParts checked its form), or nothing.
 * @return The text, without a byte order mark.
 */
function decodeFile(bytes: Buffer, charset: string | undefined): string {
	const start = bytes.toString("latin1", 0, 3);
	const marked = BYTE_ORDER_MARKS.find(([mark]) => start.startsWith(mark))?.[1];
	const declared = marked ?? (charset && !NO_CHARSET.test(charset) ? charset : undefined);
	if (declared) {
		try {
			return new TextDecoder(declared).decode(bytes);
		} catch {
			// A charset that Node doesn't know: read as if none was named.
		}
	}
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		return new TextDecoder(OLD_CHARSET).decode(bytes);
	}
}

/**
 * What a PDF's text leaves out, for the result.
 *
 * @param pdf The PDF's text.
 * @return `pages`, and when they apply `pages_not_read`, `text_incomplete` and `no_text`.
 */
function pdfNotes(pdf: PdfText): Pick<AttachmentText, "pages" | "pages_not_read" | "text_incomplete" | "no_text"> {
	const left = pdf.pages - pdf.pages_read;
	return {
		pages: pdf.pages,
		...(left > 0 ? { pages_not_read: left } : {}),
		...(pdf.incomplete ? { text_incomplete: "a part of the PDF was too large or couldn't be read" } : {}),
		...(pdf.text.trim() ? {} : { no_text: "the pages read have no text: they may be pictures, as in a scan" }),
	};
}

/**
 * The text of an attached plain text, CSV or Markdown file, or with PDF_TEXT of a PDF (B83). The declared type tells which it is, or
 * the name's ending when the type says nothing; then its bytes are checked.
 *
 * @param client The connection, with the message's folder open read-only.
 * @param uid The message's UID: one validated UID.
 * @param a The attachment.
 * @param hasPdf Whether the account has PDF_TEXT.
 * @param range The window of the text to give (parseWindow).
 * @return A promise of the text's window, with the attachment's index, filename, type and size. Rejects with InputError for
 *   another kind of file, a PDF without PDF_TEXT, one too large, or one whose bytes aren't what it says, and as readBytes and PdfReader's
 *   read reject.
 */
export async function readText(
	client: DownloadClient,
	uid: number,
	a: PartAttachment,
	hasPdf: boolean,
	{ offset, maxChars }: Pick<ReturnType<typeof parseWindow>, "offset" | "maxChars">,
): Promise<AttachmentText> {
	const which = `Attachment ${a.index} of UID ${uid}`;
	const filename = shortFilename(a.filename);
	/** Whether the declared type says nothing, and the name ends as this kind's do. */
	const isNamed = (ending: RegExp): boolean => ANY_TYPES.has(a.content_type) && ending.test(a.filename ?? "");
	const isPdf = PDF_TYPES.has(a.content_type) || isNamed(PDF_NAME);
	if (!isPdf && !TEXT_TYPES.has(a.content_type) && !isNamed(TEXT_NAME)) {
		throw new InputError(
			`${which} is ${a.content_type}: as_text: true gives only plain text, CSV and Markdown${hasPdf ? ", and PDF" : ""}`,
		);
	}
	if (isPdf && !hasPdf) throw new InputError(`${which} is a PDF: as_text: true reads one only with PDF_TEXT=true`);

	const max = isPdf ? MAX_PDF_BYTES : MAX_TEXT_FILE_BYTES;
	const limit = `the most that as_text: true reads is ${max} bytes${isPdf ? " of a PDF" : ""}`;
	const bytes = await readBytes(client, uid, a, max, limit);
	let text: string;
	let notes = {};
	if (isPdf) {
		if (!bytes.toString("latin1", 0, PDF_MARK_WITHIN).includes(PDF_MARK)) {
			throw new InputError(`${which} ${PDF_PROBLEMS.unreadable}`);
		}
		const pdf = await pdfReader.read(bytes);
		if ("problem" in pdf) throw new InputError(`${which} ${PDF_PROBLEMS[pdf.problem]}`);
		({ text } = pdf);
		notes = pdfNotes(pdf);
	} else {
		text = decodeFile(bytes, a.charset);
		if (text.includes("\0")) throw new InputError(`${which} says it is ${a.content_type}, but its bytes are no text`);
	}
	return {
		index: a.index,
		...(filename !== undefined ? { filename } : {}),
		content_type: a.content_type,
		size: bytes.length,
		...notes,
		...windowed(text, offset, maxChars),
	};
}

/** What of a PDF is read at most, for the tool's description. */
export const PDF_LIMITS = `at most ${MAX_PDF_BYTES / (1024 * 1024)} MiB, and its first ${MAX_PDF_PAGES} pages`;
