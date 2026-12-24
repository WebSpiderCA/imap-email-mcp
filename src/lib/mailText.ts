/**
 * IMAP Email MCP Server (Enterprise Fork): a message's plain text, for every tool that shows or quotes it: mailparser's,
 * with the text of a message that has only HTML made from it, and with HTML that would hold the server up left alone.
 *
 * @license MIT
 */

import { simpleParser } from "mailparser";
import type { ParsedMail, SimpleParserOptions } from "mailparser";

import { getErrorMessage, InputError } from "./errors.ts";
import { withoutFinalBreaks } from "./format.ts";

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

/** The elements whose text the converter goes over again at every level: quotes, lists, links and headings. */
const INDENTING: ReadonlySet<string> = new Set(["blockquote", "ul", "ol", "a", "h1", "h2", "h3", "h4", "h5", "h6"]);

/** The elements that have no content (htmlparser2's list, the parser under the converter): they never hold another. */
const VOID_ELEMENTS: ReadonlySet<string> = new Set(
	"area base basefont br col command embed frame hr img input isindex keygen link meta param source track wbr".split(
		" ",
	),
);

/**
 * The elements whose content is only text up to their own end tag, with the pattern that finds that tag. htmlparser2
 * compares without bit 0x20, so two control characters count as `<` and `/` there.
 */
const RAW_TEXT_ENDS: ReadonlyMap<string, RegExp> = new Map(
	["script", "style", "title", "textarea", "xmp"].map((name) => [
		name,
		new RegExp(`[<\\x1c][/\\x0f]${name}(?=[> \\t\\n\\f\\r])`, "gi"),
	]),
);

/** The elements a start tag closes when they are the innermost open one, by the tag's name (htmlparser2's table). */
const IMPLIED_ENDS: ReadonlyMap<string, readonly string[]> = new Map(
	(
		[
			[
				"p h1 h2 h3 h4 h5 h6 address article aside blockquote details div dl fieldset figcaption figure footer form " +
					"header hr main nav ol pre section table ul",
				"p",
			],
			["select input output button datalist textarea", "input option optgroup select button datalist textarea"],
			["tr", "tr th td"],
			["th", "th"],
			["td", "thead th td"],
			["body", "head link script"],
			["li", "li"],
			["option", "option"],
			["optgroup", "optgroup option"],
			["dd dt", "dd dt"],
			["rt rp", "rt rp"],
			["tbody tfoot", "thead tbody"],
		] satisfies [string, string][]
	).flatMap(([tags, closed]) => tags.split(" ").map((tag) => [tag, closed.split(" ")] as const)),
);

/** What follows a `<` that isn't text: a comment, a declaration or instruction, an end tag (named or not), a start tag. */
const MARKUP = /<(?:(!--)|([!?])|\/[ \t\n\f\r]*(?:([a-z][^> \t\n\f\r]*)|[^> \t\n\f\r])|([a-z][^/> \t\n\f\r]*))/gi;

/** White space and slashes between a start tag's attributes. */
const ATTRIBUTE_GAP = /[ \t\n\f\r/]*/y;

/** One attribute of a start tag, with its value: quoted (to the end when the quote never closes), bare, or empty. */
const ATTRIBUTE =
	/[^ \t\n\f\r/>][^= \t\n\f\r/>]*(?:[ \t\n\f\r]*=[ \t\n\f\r]*(?:"[^"]*"?|'[^']*'?|(?=>)|[^ \t\n\f\r"'>][^ \t\n\f\r>]*))?/y;

/** Why a message's HTML wasn't turned into text, as `html_skipped` says it. */
export type HtmlSkipReason =
	"too large to turn into text" | "nested too deeply to turn into text" | "could not be turned into text";

/** readMail's options: `html`, whether `mail.html` is used; `keepCidLinks`, mailparser's own, for that HTML. */
type ReadMailOptions = { html?: boolean; keepCidLinks?: boolean };

/**
 * readMail's result: the message as mailparser parsed it (its `html` as mailparser gives it only with `html: true`,
 * else to be used only as present or not), the text to show, and why the HTML isn't in that text, when it should be.
 */
export type MailText = { mail: ParsedMail; text: string; htmlSkipped: HtmlSkipReason | undefined };

/**
 * Find where a start tag ends, reading its attributes as htmlparser2 does, so a `>` or an end tag inside a quoted value
 * isn't taken for one.
 *
 * @param html The HTML (untrusted).
 * @param from The index just after the tag's name.
 * @return The index after the tag's `>`, and whether the tag closes itself (`/>`); null when it never ends. The loop
 *   moves on by at least one character each time.
 */
function findTagEnd(html: string, from: number): { end: number; selfClosing: boolean } | null {
	let at = from;
	while (at < html.length) {
		ATTRIBUTE_GAP.lastIndex = at;
		const gap = ATTRIBUTE_GAP.exec(html)?.[0] ?? "";
		at += gap.length;
		if (html[at] === ">") return { end: at + 1, selfClosing: gap.trimEnd().endsWith("/") };
		ATTRIBUTE.lastIndex = at;
		at += ATTRIBUTE.exec(html)?.[0].length ?? 1;
	}
	return null;
}

/**
 * Find where a comment, declaration or instruction ends, as htmlparser2 ends it.
 *
 * @param html The HTML (untrusted).
 * @param start The index of its `<`, which `!` or `?` follows.
 * @return The index after its last character; -1 when it never ends.
 */
function findDeclarationEnd(html: string, start: number): number {
	/** The index after the first `end` at or after `from`, or -1. */
	const after = (end: string, from: number): number => {
		const at = html.indexOf(end, from);
		return at === -1 ? -1 : at + end.length;
	};
	if (html[start + 1] === "?") return after(">", start + 2);
	// `<!-->` is a whole comment, so its end may use the same two dashes.
	if (html.startsWith("--", start + 2)) return after("-->", start + 2);
	if (html.startsWith("[CDATA[", start + 2)) return after("]]>", start + 9);
	// The character after `<!`, and the one after `<!-`, is taken without a look: a `>` there ends nothing.
	return after(">", start + (html[start + 2] === "-" ? 4 : 3));
}

/**
 * Whether HTML has more than MAX_HTML_NESTING INDENTING elements inside each other. It reads the markup as htmlparser2
 * does, in one pass, so markup made to look closed here and open there doesn't pass.
 *
 * @param html The HTML (untrusted): only counted.
 * @return True when it is nested deeper; false otherwise.
 */
export function isNestedTooDeep(html: string): boolean {
	const open: string[] = [];
	/** How many of each element are in `open`, so an end tag without one costs nothing. */
	const counts = new Map<string, number>();
	let depth = 0;
	/** Closes the innermost `name` and all in it; nothing when none is open. */
	const close = (name: string): void => {
		if (!counts.get(name)) return;
		let last: string | undefined;
		do {
			last = open.pop() as string;
			counts.set(last, (counts.get(last) ?? 0) - 1);
			if (INDENTING.has(last)) depth--;
		} while (last !== name);
	};
	let at = 0;
	while (at !== -1) {
		MARKUP.lastIndex = at;
		const markup = MARKUP.exec(html);
		if (!markup) return false;
		const [, comment, declaration, endTag, startTag] = markup;
		if (comment || declaration) {
			at = findDeclarationEnd(html, markup.index);
		} else if (startTag === undefined) {
			if (endTag !== undefined) close(endTag.toLowerCase());
			at = html.indexOf(">", MARKUP.lastIndex);
		} else {
			const name = startTag.toLowerCase();
			const tag = findTagEnd(html, MARKUP.lastIndex);
			const closed = IMPLIED_ENDS.get(name);
			while (closed?.includes(open.at(-1) ?? "")) close(open.at(-1) as string);
			if (!VOID_ELEMENTS.has(name)) {
				open.push(name);
				counts.set(name, (counts.get(name) ?? 0) + 1);
				if (INDENTING.has(name) && ++depth > MAX_HTML_NESTING) return true;
			}
			if (!tag) return false;
			at = tag.end;
			const rawEnd = tag.selfClosing ? undefined : RAW_TEXT_ENDS.get(name);
			if (rawEnd) {
				rawEnd.lastIndex = at;
				if (!rawEnd.test(html)) return false;
				close(name);
				at = html.indexOf(">", rawEnd.lastIndex);
			}
		}
	}
	return false;
}

/**
 * Make the plain text of HTML that a call gives, with readMail's limits.
 *
 * @param html What the call gives as html.
 * @return A promise of the text without its last line breaks, "" when the HTML has none; and `htmlSkipped` when it wasn't
 *   turned into text.
 */
export async function textOfHtml(html: string): Promise<Pick<MailText, "text" | "htmlSkipped">> {
	const { text, htmlSkipped } = await readMail(Buffer.from(`Content-Type: text/html; charset=utf-8\r\n\r\n${html}`));
	return { text: withoutFinalBreaks(text), htmlSkipped };
}

/** What mailparser joins a message's HTML parts with. */
const HTML_SEAM = "<br/>\n";

/** A tag that an HTML document has and a fragment of one doesn't. */
const DOCUMENT_TAG = /<(?:html|head|body)\b/i;

/**
 * mailparser's joined HTML of several parts as one document of which the converter reads everything: it reads only the
 * `<body>` elements when there is one, so a part without its own (a mailing list's footer after a whole document) would
 * be lost. Such parts get one: those before the first document, and those after a whole one.
 *
 * @param html The HTML parts as mailparser joins them (HTML_SEAM).
 * @return The HTML with those `<body>` tags; as it is when no part is a document, or it is the only one.
 */
function withBodies(html: string): string {
	const document = html.search(DOCUMENT_TAG);
	if (document === -1) return html;
	const seam = html.lastIndexOf(HTML_SEAM, document);
	const start = seam === -1 ? 0 : seam;
	return (
		(start > 0 ? `<body>${html.slice(0, start)}</body>` : "") +
		html.slice(start).replace(/(<\/html>\s*<br\/>\n)(?!\s*<(?:!doctype|html|head|body)\b)/gi, "$1<body>")
	);
}

/** What can make HTML long without adding a word to its text: comments, style sheets and scripts, to their end or the HTML's. */
const HIDDEN = /<!--[\s\S]*?(?:-->|$)|<(style|script)\b[^<>]*>[\s\S]*?(?:<\/\1[^<>]*>|$)/gi;

/** The bytes of a file written into the HTML as a `data:` address. */
const EMBEDDED_BYTES = /(\bdata:[^:,<>"'\s]{0,200};base64,)[A-Za-z0-9+/=]+/gi;

/**
 * HTML of over MAX_HTML_CHARS without what adds only length: HIDDEN, and the bytes of the pictures written into it. An
 * email with a few pasted pictures is then still read. What comes back is what is measured and converted, so it doesn't
 * matter if the parser would have read some of it another way.
 *
 * @param html The HTML (untrusted).
 * @return The HTML without them.
 */
const withoutBulk = (html: string): string => html.replace(HIDDEN, "").replace(EMBEDDED_BYTES, "$1");

/** mailparser's errors for a message with too many parts, or a part with too long a header, which it doesn't read. */
const TOO_BIG_TO_PARSE = /^Max (?:allowed child nodes|header size for a MIME node) exceeded/i;

/**
 * mailparser's simpleParser, with an error that says what to do for a message it refuses to read.
 *
 * @param source The message's source (untrusted).
 * @param options mailparser's options.
 * @return A promise of the parsed message. Rejects with InputError for a message with too many parts or too long a
 *   header, and with mailparser's error otherwise.
 */
async function parse(source: Buffer, options: SimpleParserOptions): Promise<ParsedMail> {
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

/**
 * Read a message's source: its headers and attachments, its text, and its HTML when asked for. The text is mailparser's
 * (its plain text parts, and the HTML ones it turns into text); when that is blank and the message has HTML, it is made
 * from the HTML, which mailparser leaves out of a multipart message without plain text. HTML over MAX_HTML_CHARS, or
 * nested deeper than MAX_HTML_NESTING, is never turned into text (over the first limit it is tried withoutBulk): the converter could then hold the server up, or end
 * it. So the source is parsed first without converting anything, and again only for what is needed. The message is the
 * sender's, untrusted: parsed as data, never acted on.
 *
 * @param source The message's source, whole or its start.
 * @param options `html` (default false): `mail.html` is wanted. `keepCidLinks` (default false): it keeps its `cid:`
 *   links, where mailparser otherwise puts each embedded image in it.
 * @return A promise of the message, its text ("" for none) and `htmlSkipped`, set only when HTML that belongs in the
 *   text isn't in it. `mail.text` is mailparser's own, without the text made from a multipart message's HTML. Rejects
 *   as `parse` does.
 */
export async function readMail(
	source: Buffer,
	{ html: wantsHtml = false, keepCidLinks = false }: ReadMailOptions = {},
): Promise<MailText> {
	// With 0 as its longest HTML mailparser converts none, and textConversionError says that it would have. Images are
	// left out, so the HTML is measured as the sender wrote it.
	const mail = await parse(source, { maxHtmlLengthToParse: 0, skipTextToHtml: true, keepCidLinks: true });
	const html = mail.html || "";
	if (!html) return { mail, text: mail.text || "", htmlSkipped: undefined };
	const isInText = mail.textConversionError !== undefined;
	let text = mail.text || "";
	let htmlSkipped: HtmlSkipReason | undefined;
	if (isInText || !text.trim()) {
		const readable = html.length > MAX_HTML_CHARS ? withoutBulk(html) : html;
		if (readable.length > MAX_HTML_CHARS) htmlSkipped = "too large to turn into text";
		else if (isNestedTooDeep(readable)) htmlSkipped = "nested too deeply to turn into text";
		else {
			const isWhole = isInText && readable === html;
			const converted = await parse(
				isWhole ? source : Buffer.from(`Content-Type: text/html; charset=utf-8\r\n\r\n${withBodies(readable)}`),
				{ skipTextToHtml: true, keepCidLinks: true },
			);
			if (converted.textConversionError) htmlSkipped = "could not be turned into text";
			// Without the whole source, the plain text parts beside the HTML come first.
			const made = isWhole ? converted.text || "" : [text, converted.text || ""].filter((t) => t.trim()).join("\n");
			if (isInText) mail.text = made;
			// Blank HTML leaves the text as it was.
			if (isInText || made) text = made;
		}
	}
	if (!wantsHtml) return { mail, text, htmlSkipped };
	const whole = await parse(source, { skipHtmlToText: true, keepCidLinks });
	return { mail: { ...mail, html: whole.html || html }, text, htmlSkipped };
}
