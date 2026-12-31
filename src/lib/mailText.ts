/**
 * IMAP Email MCP Server (Enterprise Fork): a message's plain text, for every tool that shows or quotes it: mailparser's,
 * with the text of a message that has only HTML made from it, and with HTML that would hold the server up left alone.
 *
 * @license MIT
 */

import { createRequire } from "node:module";
import { Readable } from "node:stream";

import { simpleParser } from "mailparser";
import type { AddressObject, Headers, ParsedMail, SimpleParserOptions } from "mailparser";

import { getErrorMessage, InputError } from "./errors.ts";
import { withoutFinalBreaks } from "./format.ts";

/** What is read here of htmlparser2's Parser, version 10.1.0, which mailparser's types leave out. */
type HtmlParser = {
	/** Where what is being reported starts and ends in the HTML (0-based, the end included). */
	readonly startIndex: number;
	readonly endIndex: number;
	/** Reads the whole HTML, up to a pause. */
	end(html: string): void;
	/** Stops the reading: nothing more is reported. */
	pause(): void;
};

/** What an HtmlParser reports, in the HTML's order. */
type HtmlHandler = {
	onopentag?(name: string): void;
	onclosetag?(name: string, isImplied: boolean): void;
	onattribute?(name: string, value: string, quote?: string | null): void;
	ontext?(text: string): void;
	oncomment?(): void;
};

/**
 * The HTML parser inside mailparser, the one its converter reads with. It has to be that very copy: another version of
 * htmlparser2 reads some markup differently (12 closes an `<a>` at the next one and reads nothing in an `<iframe>`), and an
 * email nested in such markup would pass isNestedTooDeep and still hold the server up. mailparser doesn't document the
 * file, so package.json names one exact version of it. Without the file the server doesn't start, rather than run
 * without the check.
 */
const { HtmlParser } = createRequire(createRequire(import.meta.url).resolve("mailparser"))("../vendor/html.cjs") as {
	HtmlParser: new (handler: HtmlHandler) => HtmlParser;
};

/**
 * The most HTML, in characters over all of a message's HTML parts, that is turned into text. The converter runs without
 * a pause, so nothing else is answered meanwhile. Measured on a desktop computer (2026-12), nothing found within this and
 * MAX_HTML_NESTING took over 2 seconds. An ordinary email's HTML has tens of thousands of characters.
 */
export const MAX_HTML_CHARS = 512 * 1024;

/**
 * The most INDENTING elements inside each other in HTML that is turned into text, since each level is work of its own.
 * A long conversation seldom has 15 levels of quotes.
 */
export const MAX_HTML_NESTING = 25;

/**
 * The elements whose text the converter goes over again at every level: a quote or a list adds to each line in it, a link
 * or a heading changes each word. Measured, no other element does.
 */
const INDENTING: ReadonlySet<string> = new Set(["blockquote", "ul", "ol", "a", "h1", "h2", "h3", "h4", "h5", "h6"]);

/** The most elements of any kind inside each other: mailparser doesn't convert HTML with more. */
const MAX_ELEMENTS_DEEP = 1000;

/**
 * The most lines times the INDENTING elements around each, which is what the converter's work and its text grow with: a
 * line in a list can get 60 characters for each level. Lines are counted as elements and line breaks, so too many rather
 * than too few. That is 40,000 lines inside MAX_HTML_NESTING levels; an ordinary email is far below it.
 */
const MAX_HTML_WORK = 1_000_000;

/** Why a message's HTML wasn't turned into text, as `html_skipped` says it. */
export type HtmlSkipReason =
	"too large to turn into text" | "nested too deeply to turn into text" | "could not be turned into text";

/** readMail's options: `html`, whether `mail.html` is used; `keepCidLinks`, mailparser's own, for that HTML. */
type ReadMailOptions = { html?: boolean; keepCidLinks?: boolean };

/**
 * readMail's result: the message as mailparser parsed it (its `html` as mailparser gives it only with `html: true`,
 * else to be used only as present or not), the text to show, the same text with the bytes of files written into it
 * (`fullText`, for what is saved), why the HTML isn't in that text, when it should be, and the parts of a delivery report that a program can read.
 */
export type MailText = {
	mail: ParsedMail;
	text: string;
	fullText: string;
	htmlSkipped: HtmlSkipReason | undefined;
	reports: string[];
};

/**
 * Whether HTML is nested too deeply to be converted: MAX_HTML_NESTING, MAX_ELEMENTS_DEEP or MAX_HTML_WORK. The
 * converter's own parser counts (HtmlParser), with the same options (none that change how markup is read), so the two
 * can't read the same markup differently.
 *
 * @param html The HTML (untrusted): only counted, in one pass that stops at the first limit.
 * @param message The work (MAX_HTML_WORK) of the message's parts before this one, to which this one's is added unless it
 *   is nested too deeply. Many parts can't do together what one can't.
 * @return True when it is nested too deeply; false otherwise.
 */
export function isNestedTooDeep(html: string, message: { work: number } = { work: 0 }): boolean {
	let elements = 0;
	let indenting = 0;
	let { work } = message;
	let isTooDeep = false;
	/** Stops the reading at the first limit. */
	const check = (): void => {
		if (indenting <= MAX_HTML_NESTING && elements <= MAX_ELEMENTS_DEEP && work <= MAX_HTML_WORK) return;
		isTooDeep = true;
		parser.pause();
	};
	const parser = new HtmlParser({
		/** Counts an element, and the line that it can start. */
		onopentag(name) {
			elements++;
			if (INDENTING.has(name)) indenting++;
			work += indenting;
			check();
		},
		/** Counts the lines of a text. */
		ontext(text) {
			if (indenting) work += indenting * text.split("\n").length;
			check();
		},
		/** Counts an element that ends. */
		onclosetag(name) {
			elements--;
			if (INDENTING.has(name)) indenting--;
		},
	});
	parser.end(html);
	if (!isTooDeep) message.work = work;
	return isTooDeep;
}

/**
 * Make the plain text of HTML that a call gives, with readMail's limits. It is saved in a draft, so nothing is left out of it.
 *
 * @param html What the call gives as html.
 * @return A promise of the text without its last line breaks, "" when the HTML has none; and `htmlSkipped` when it wasn't
 *   turned into text.
 */
export async function textOfHtml(html: string): Promise<Pick<MailText, "text" | "htmlSkipped">> {
	const { fullText, htmlSkipped } = await readMail(
		Buffer.from(`Content-Type: text/html; charset=utf-8\r\n\r\n${html}`),
	);
	return { text: withoutFinalBreaks(fullText), htmlSkipped };
}

/** The elements of which the converter reads nothing. */
const HIDDEN: ReadonlySet<string> = new Set(["style", "script"]);

/**
 * The bytes of a file written into an attribute as a `data:` address: in quotes they can be folded into lines, without
 * quotes a space ends them.
 */
const EMBEDDED_BYTES = /(\bdata:[^:,<>"'\s]{0,200};base64,)[\w+/=%-]+/gi;
const QUOTED_BYTES = /(\bdata:[^:,<>"'\s]{0,200};base64,)[\w+/=%\s-]+/gi;

/**
 * The bytes of a file written into a text as a `data:` address: 60 characters or more, also folded into lines, of which only the
 * first can be shorter, as a short line can be the text after it. Fewer do no harm. A repeat with a count (`{60,}`) isn't used for
 * the rest: over megabytes it runs out of stack.
 */
const BYTES_IN_TEXT =
	/(\bdata:[^:,<>"'\s]{0,200};base64,)(?:[\w+/=%-]{60}[\w+/=%-]*|[\w+/=%-]{0,59}(?=\r?\n[ \t]{0,20}[\w+/=%-]{60}))(?:\r?\n[ \t]{0,20}(?=[\w+/=%-]{60})[\w+/=%-]+)*/gi;

/**
 * A text without the bytes of the files written into it as `data:` addresses: a picture in it can be tens of thousands of
 * characters, and the words after it are then past what a tool shows.
 *
 * @param text A message's text, HTML or preview, as shown (untrusted).
 * @return The text with `[left out]` in the place of such bytes.
 */
export const withoutEmbeddedBytes = (text: string): string => text.replace(BYTES_IN_TEXT, "$1[left out]");

/**
 * HTML of over MAX_HTML_CHARS without what makes it long and adds no word to its text: its comments, what is in its style
 * sheets and scripts, and the bytes of the pictures written into its tags. An email with a few pasted pictures is then
 * still read. The converter's own parser finds them, and the markup stays, so all else is read as it would have been.
 *
 * @param html The HTML (untrusted).
 * @return The HTML without them; as soon as more than MAX_HTML_CHARS is left, or it is too deep to be converted, the rest
 *   as it is.
 */
function withoutBulk(html: string): string {
	const kept: string[] = [];
	let length = 0;
	let from = 0;
	let elements = 0;
	/** The HIDDEN element being read: the index after its start tag, and how many elements are open with it. */
	let hidden: { from: number; elements: number } | undefined;
	/** Keeps the HTML up to `to`, then `instead` for what stands there up to `next`. */
	const replace = (to: number, instead: string, next: number): void => {
		kept.push(html.slice(from, to), instead);
		length += to - from + instead.length;
		from = next;
	};
	/** Stops the reading when it can't help any more. */
	const check = (): void => {
		const isLong = !hidden && length + parser.startIndex - from > MAX_HTML_CHARS;
		if (isLong || elements > MAX_ELEMENTS_DEEP) parser.pause();
	};
	const parser = new HtmlParser({
		ontext: check,
		/** Shortens an attribute with a picture in it. An alt text stays: its words are shown. */
		onattribute(name, value, quote) {
			if (!hidden && name !== "alt" && value.length > 100) {
				const attribute = html.slice(parser.startIndex, parser.endIndex);
				// As withoutEmbeddedBytes says it. Without quotes a plain blank would end the attribute.
				const short = quote
					? attribute.replace(QUOTED_BYTES, "$1[left out]")
					: attribute.replace(EMBEDDED_BYTES, "$1[left&#32;out]");
				if (short !== attribute) replace(parser.startIndex, short, parser.endIndex);
			}
			check();
		},
		/** Empties a comment. */
		oncomment() {
			if (!hidden) replace(parser.startIndex, "<!---->", parser.endIndex + 1);
			check();
		},
		/** Notes the start of a HIDDEN element. What follows a `<style/>` is read as markup, so it stays. */
		onopentag(name) {
			elements++;
			const end = parser.endIndex + 1;
			if (!hidden && HIDDEN.has(name) && !html.endsWith("/>", end)) hidden = { from: end, elements };
			check();
		},
		/** Leaves out what is in the HIDDEN element that ends here. */
		onclosetag() {
			if (hidden?.elements === elements) {
				if (parser.startIndex > hidden.from) replace(hidden.from, "", parser.startIndex);
				hidden = undefined;
			}
			elements--;
		},
	});
	parser.end(html);
	kept.push(html.slice(from));
	return kept.join("");
}

/**
 * HTML with its tables written so that the converter, to which a table is nothing, keeps what stands in them apart: each
 * row becomes a line (a <main>, an element that is only a block, and that emails don't use), and each cell ends with a
 * space. Otherwise the cells 12 and 34 are read as 1234.
 *
 * @param html The HTML (untrusted), short and shallow enough to be converted (isNestedTooDeep). No element gets deeper.
 * @return The HTML with them; all else is as it was.
 */
function withTableBreaks(html: string): string {
	const kept: string[] = [];
	let from = 0;
	/** Keeps the HTML up to `to`, then `instead` for what stands there up to `next`. */
	const replace = (to: number, instead: string, next: number): void => {
		kept.push(html.slice(from, to), instead);
		from = next;
	};
	/** Where the last piece of text ends. */
	let textEnd = 0;
	/** The index after the first `>` from `at` on, or the HTML's end. */
	const afterTag = (at: number): number => html.indexOf(">", at) + 1 || html.length;
	/**
	 * Where the tag starts that is being read. After an end tag with more than its name (`</td >`) the parser's own index is in
	 * that tag.
	 *
	 * @return The index of its `<`.
	 */
	const tagStart = (): number => {
		const at = parser.startIndex;
		return at === 0 || at === textEnd || html[at - 1] === ">" ? at : afterTag(at);
	};
	const parser = new HtmlParser({
		/** Notes where a text ends. */
		ontext() {
			textEnd = parser.endIndex + 1;
		},
		/** Starts a row's block. */
		onopentag(name) {
			if (name !== "tr") return;
			const at = tagStart() + 1;
			replace(at, "main", at + name.length);
		},
		/** Ends a cell or a row, also one that ends without an end tag. */
		onclosetag(name, isImplied) {
			const at = tagStart();
			if (name === "td" || name === "th") replace(at, " ", at);
			if (name === "tr") replace(at, "</main>", isImplied ? at : afterTag(parser.endIndex));
		},
	});
	parser.end(html);
	kept.push(html.slice(from));
	return kept.join("");
}

/** mailparser's errors for a message with too many parts, or a part with too long a header, which it doesn't read. */
const TOO_BIG_TO_PARSE = /^Max (?:allowed child nodes|header size for a MIME node) exceeded/i;

/** One part of a message in mailparser's tree of it, which its types leave out: what textEntries reads. */
type ParsedPart = {
	contentType?: string;
	textContent?: string;
	/** Whether it is the inside of a message in the message, whose headers the text then shows. */
	showMeta?: boolean;
	headers: Headers;
	children?: ParsedPart[];
};

/** A message's source as a stream for simpleParser, which keeps the parser it is piped to, for the parser's tree. */
class Source extends Readable {
	public parser: { tree?: ParsedPart } = {};
	private readonly bytes: Buffer;

	/**
	 * Create it.
	 *
	 * @param bytes The message's source.
	 */
	public constructor(bytes: Buffer) {
		super();
		this.bytes = bytes;
	}

	/** Gives the whole source at once. */
	public override _read(): void {
		this.push(this.bytes);
		this.push(null);
	}

	/**
	 * Pipes as any stream does.
	 *
	 * @param parser Where to: simpleParser's own parser.
	 * @return The parser.
	 */
	public override pipe<T extends NodeJS.WritableStream>(parser: T): T {
		this.parser = parser as { tree?: ParsedPart };
		return super.pipe(parser);
	}
}

/**
 * mailparser's simpleParser, with an error that says what to do for a message it refuses to read.
 *
 * @param source The message's source (untrusted).
 * @param options mailparser's options.
 * @return A promise of the parsed message. Rejects with InputError for a message with too many parts or too long a
 *   header, and with mailparser's error otherwise.
 */
export async function parse(source: Buffer | Source, options?: SimpleParserOptions): Promise<ParsedMail> {
	try {
		return await simpleParser(source, options);
	} catch (err) {
		const message = String(getErrorMessage(err));
		if (!TOO_BIG_TO_PARSE.test(message)) throw err;
		throw new InputError(
			`This email has too many parts, or too long a header, to be read (${message}). list_emails and search_emails ` +
				"still show its sender, subject and preview, and download_attachment still saves its attachments.",
			{ cause: err },
		);
	}
}

/** A piece of a message's text: plain text, or HTML that is still to be turned into text. */
type TextEntry = { text: string; isHtml: boolean };

/**
 * The headers that mailparser's text shows above a message in the message.
 *
 * @param headers The inner message's headers.
 * @return The lines, as mailparser writes them.
 */
export function innerHeaders(headers: Headers): string {
	const lines = ["From", "Subject", "Date", "To", "Cc", "Bcc"].flatMap((name) => {
		const header = [headers.get(name.toLowerCase()) ?? []].flat().at(-1) as AddressObject | Date | string | undefined;
		if (!header) return [];
		if (header instanceof Date) return [`${name}: ${header.toUTCString()}`];
		return [`${name}: ${typeof header === "string" ? header : header.text}`];
	});
	return `\n${lines.join("\n")}\n`;
}

/**
 * The pieces that mailparser joins a message's text of, in its order.
 *
 * @param part A part of the message, with the parts in it.
 * @param isAll Whether HTML beside a plain text of its own (in a multipart/alternative) is a piece too, which it isn't in
 *   mailparser's text.
 * @return The pieces.
 */
function textEntries(part: ParsedPart, isAll: boolean): TextEntry[] {
	const entries: TextEntry[] = part.showMeta ? [{ text: innerHeaders(part.headers), isHtml: false }] : [];
	const { contentType, textContent } = part;
	if (textContent && ["text/plain", "message/delivery-status", "text/html"].includes(contentType ?? ""))
		entries.push({ text: textContent, isHtml: contentType === "text/html" });
	for (const child of part.children ?? []) entries.push(...textEntries(child, isAll));
	return contentType === "multipart/alternative" && !isAll ? entries.filter((entry) => !entry.isHtml) : entries;
}

/**
 * The parts of a message that report on an email's delivery, which mailparser has in the text and not among the attachments.
 *
 * @param part A part of the message, with the parts in it; undefined for none.
 * @return The parts' texts, in the message's order.
 */
function reportsIn(part: ParsedPart | undefined): string[] {
	const own = part?.contentType === "message/delivery-status" ? [part.textContent ?? ""] : [];
	return [...own, ...(part?.children ?? []).flatMap(reportsIn)];
}

/**
 * Turn the HTML among a message's pieces into text, each piece alone, and only when the converter can do it in time: it
 * gets exactly the text that was measured here.
 *
 * @param entries The pieces, in the message's order.
 * @return A promise of each piece's text, "" for HTML that is left out, and why any was.
 */
async function convertEntries(
	entries: readonly TextEntry[],
): Promise<{ texts: string[]; htmlSkipped: HtmlSkipReason | undefined }> {
	/** The characters of HTML in all pieces: the limit is for the whole message. */
	const htmlChars = (all: readonly TextEntry[]): number => all.reduce((n, e) => n + (e.isHtml ? e.text.length : 0), 0);
	const readable =
		htmlChars(entries) > MAX_HTML_CHARS
			? entries.map((e) => (e.isHtml ? { ...e, text: withoutBulk(e.text) } : e))
			: entries;
	const isTooLarge = htmlChars(readable) > MAX_HTML_CHARS;
	let htmlSkipped: HtmlSkipReason | undefined = isTooLarge ? "too large to turn into text" : undefined;
	const message = { work: 0 };
	const texts: string[] = [];
	for (const { text, isHtml } of readable) {
		if (!isHtml) {
			texts.push(text);
			continue;
		}
		let made = "";
		if (!isTooLarge && isNestedTooDeep(text, message)) htmlSkipped ??= "nested too deeply to turn into text";
		else if (!isTooLarge) {
			// mailparser makes an LF of each CRLF, once more here: with this it stores the text as it is.
			const body = withTableBreaks(text).replaceAll("\r\n", "\r\r\n");
			const source = Buffer.from(`Content-Type: text/html; charset=utf-8\r\n\r\n${body}`);
			const converted = await parse(source, { skipTextToHtml: true, keepCidLinks: true });
			if (converted.textConversionError) htmlSkipped ??= "could not be turned into text";
			made = converted.text || "";
		}
		texts.push(made);
	}
	return { texts, htmlSkipped };
}

/**
 * Read a message's source: its headers and attachments, its text, and its HTML when asked for. The text is the one
 * mailparser makes (the plain text parts, and the HTML ones without a plain text of their own); when that is blank and the
 * message has HTML, it is made from all its HTML, which mailparser leaves out of a multipart message without plain text.
 * HTML of over MAX_HTML_CHARS in all (then tried withoutBulk), or nested deeper than MAX_HTML_NESTING, is never turned
 * into text: the converter could then hold the server up, or end it. So mailparser never converts the source itself: it
 * only takes it apart, and convertEntries does the rest. The message is the sender's, untrusted: parsed as data, never
 * acted on. The text is without the bytes of files written into it (withoutEmbeddedBytes); `mail.text` and
 * `fullText` still have them, so an update of a draft keeps them.
 *
 * @param source The message's source, whole or its start.
 * @param options `html` (default false): `mail.html` is wanted; beside plain text of over MAX_HTML_CHARS it is only the
 *   HTML parts, without that text and with `cid:` links. `keepCidLinks` (default false): it keeps its `cid:`
 *   links, where mailparser otherwise puts each embedded image in it.
 * @return A promise of the message, its text and `fullText` ("" for none) `reports`, and `htmlSkipped`, set only when HTML that belongs in the
 *   text isn't in it. `mail.text` is mailparser's own, without the text made from a multipart message's HTML. Rejects
 *   as `parse` does.
 */
export async function readMail(
	source: Buffer,
	{ html: wantsHtml = false, keepCidLinks = false }: ReadMailOptions = {},
): Promise<MailText> {
	const input = new Source(source);
	// With 0 as its longest HTML mailparser converts none, and textConversionError says that it would have. Images are
	// left out, so the HTML is measured as the sender wrote it.
	const mail = await parse(input, { maxHtmlLengthToParse: 0, skipTextToHtml: true, keepCidLinks: true });
	const plain = mail.text || "";
	const { tree } = input.parser;
	const reports = reportsIn(tree);
	if (!mail.html) return { mail, text: withoutEmbeddedBytes(plain), fullText: plain, htmlSkipped: undefined, reports };
	const isInText = mail.textConversionError !== undefined;
	let text = plain;
	let htmlSkipped: HtmlSkipReason | undefined;
	if (isInText || !plain.trim()) {
		const entries = tree ? textEntries(tree, !isInText) : [];
		// The pieces must be mailparser's own: those of its text are, without the HTML, the text it gave.
		const isKnown = !isInText || entries.map((e) => (e.isHtml ? "" : e.text)).join("\n") === plain;
		if (isKnown && entries.some((e) => e.isHtml)) {
			const made = await convertEntries(entries);
			({ htmlSkipped } = made);
			if (isInText) mail.text = text = made.texts.join("\n");
			// Blank HTML leaves the text as it was.
			else if (made.texts.some((t, i) => entries[i]?.isHtml && t.trim()))
				text = made.texts.filter((t) => t.trim()).join("\n");
		} else if (isInText || !tree) htmlSkipped = "could not be turned into text";
	}
	// mailparser makes HTML of the plain text too, which for a very long one can take all the memory there is.
	const shown = { text: withoutEmbeddedBytes(text), fullText: text, htmlSkipped, reports };
	if (!wantsHtml || plain.length > MAX_HTML_CHARS) return { mail, ...shown };
	const whole = await parse(source, { skipHtmlToText: true, keepCidLinks });
	return { mail: { ...mail, html: whole.html || mail.html }, ...shown };
}
