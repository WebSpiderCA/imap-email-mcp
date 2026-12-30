/**
 * IMAP Email MCP Server (Enterprise Fork): a Markdown body as a message's two parts (B68): the HTML markdown-it makes,
 * and as plain text the source itself, each link as "text (url)".
 *
 * The source may hold text copied from a stranger's mail. So raw HTML is shown as text, a link goes only to http:, https:
 * or mailto:, an image becomes a link (opening the mail loads nothing), and the HTML has no style, class or script.
 *
 * @license MIT
 */

import MarkdownIt from "markdown-it";
import type { RendererRule, StateInline, Token } from "markdown-it";

import { InputError } from "./errors.ts";
import { shortText } from "./format.ts";

/** A rendered body: the plain text and the HTML. */
type RenderedMarkdown = { text: string; html: string };

/** One of markdown-it's inline rules: whether it matches at the state's position. `silent` only asks. */
type InlineRule = (state: StateInline, silent: boolean) => boolean;

/** Where a link stands in its inline token's content: the whole of it, and its label. */
type LinkPlace = { start: number; labelStart: number; labelEnd: number; end: number };

/** From `start` in an inline token's content on, a character's place in the source is `shift` further. */
type SourceShift = { start: number; shift: number };

/** The source's characters from `start` up to `end` become `text`. */
type SourceEdit = { start: number; end: number; text: string };

/** The longest Markdown body, in UTF-16 code units: the server answers no other call while it renders one. */
export const MAX_MARKDOWN_CHARS = 1_000_000;

/** How deep markdown-it reads: what a list item or a quote holds at this depth, it leaves out, so one level less is taken. */
const MAX_NESTING = 100;

/**
 * The most characters the links' addresses and titles come to. Only a body that uses one long reference many times gets
 * there: a few hundred KB could otherwise become gigabytes.
 */
const MAX_LINK_CHARS = 10_000_000;

/**
 * How long markdown-it may read a body, in milliseconds. Any ordinary body of MAX_MARKDOWN_CHARS takes far less, but
 * markdown-it reads some sources in quadratic time (a quote that ends early, over and over: ">-\nb\n"), for minutes.
 */
const MAX_PARSE_MS = 5_000;

/** The most characters (code points) of a table row's lost text that an error quotes. */
const MAX_QUOTED_CELL = 100;

/** The addresses a link may have. */
const LINK_ADDRESS = /^(?:https?|mailto):/i;

/** The "()" of a link without an address, which markdown-it takes without asking validateLink. */
const NO_ADDRESS = /\([ \t\n]*\)/y;

/** Each link's place, by its link_open token. */
const linkPlaces = new WeakMap<Token, LinkPlace>();

/** A token's attribute as text; "" when it has none. */
const attrOf = (token: Token, name: string): string => String(token.attrGet(name) ?? "");

/** One of markdown-it's own inline rules, by its name. */
function inlineRule(name: string): InlineRule {
	const { ruler } = new MarkdownIt().inline;
	ruler.enableOnly(name);
	return ruler.getRules("")[0] as InlineRule;
}

/** markdown-it's rule for `[text](url)` and `[text][reference]`. */
const parseLink = inlineRule("link");

/** markdown-it's rule for `<https://...>` and `<name@example.com>`. */
const parseAutolink = inlineRule("autolink");

/**
 * Note where the link stands that a rule has just read. A link inside another's text is hidden, since an <a> can't hold
 * another: its text stays. Throws InputError when the addresses and titles come to over MAX_LINK_CHARS.
 *
 * @param state The inline state, right after the rule.
 * @param tokenCount How many tokens the state had before it.
 * @param place The link's start and its label.
 */
function recordLink(state: StateInline, tokenCount: number, place: Omit<LinkPlace, "end">): void {
	// The text before the link may have become a token of its own first.
	const open = state.tokens.slice(tokenCount, tokenCount + 2).find((token) => token.type === "link_open") as Token;
	const close = state.tokens.at(-1) as Token;
	linkPlaces.set(open, { ...place, end: state.pos });
	open.hidden = close.hidden = state.linkLevel > 0;
	const chars = Number(state.env.linkChars ?? 0) + attrOf(open, "href").length + attrOf(open, "title").length;
	state.env.linkChars = chars;
	if (chars > MAX_LINK_CHARS) {
		throw new InputError(
			`body's links have over ${MAX_LINK_CHARS} characters of addresses and titles in all: one long reference is used too often. ` +
				"Nothing was saved or sent.",
		);
	}
}

/**
 * The inline rule for a link, or for an image, which becomes a link with its alt text.
 *
 * @param state The inline state.
 * @param silent Whether to only ask.
 * @param start Where the link starts: at its "[", or at the "!" before it.
 * @return Whether there is a link at the state's position (its "[").
 */
function readLink(state: StateInline, silent: boolean, start: number = state.pos): boolean {
	const bracket = state.pos;
	const labelEnd = state.md.helpers.parseLinkLabel(state, bracket, true);
	NO_ADDRESS.lastIndex = labelEnd + 1;
	if (labelEnd < 0 || NO_ADDRESS.test(state.src)) return false;
	const tokenCount = state.tokens.length;
	// markdown-it's own limit (15.2) leaves later references as typed, without a word: recordLink's refuses the body instead.
	state.env.referenceBudget = Infinity;
	if (!parseLink(state, silent)) return false;
	if (!silent) recordLink(state, tokenCount, { start, labelStart: bracket + 1, labelEnd });
	return true;
}

/**
 * The inline rule for an image: never an <img>, which would tell its host that the mail was opened. An image whose alt text
 * holds a link stays as typed around that link.
 *
 * @param state The inline state.
 * @param silent Whether to only ask.
 * @return Whether there is an image at the state's position.
 */
function readImage(state: StateInline, silent: boolean): boolean {
	const start = state.pos;
	if (!state.src.startsWith("![", start)) return false;
	state.pos++;
	if (readLink(state, silent, start)) return true;
	state.pos = start;
	return false;
}

/**
 * The inline rule for an address in angle brackets.
 *
 * @param state The inline state.
 * @param silent Whether to only ask.
 * @return Whether there is one at the state's position.
 */
function readAutolink(state: StateInline, silent: boolean): boolean {
	const start = state.pos;
	const tokenCount = state.tokens.length;
	if (!parseAutolink(state, silent)) return false;
	if (!silent) recordLink(state, tokenCount, { start, labelStart: start + 1, labelEnd: state.pos - 1 });
	return true;
}

/**
 * A rule that matches nothing: markdown-it asks it at every block, line and inline token it reads, which is where a source
 * that takes too long is stopped.
 *
 * @param state The block or inline state; its env has the `deadline` (performance.now()'s clock).
 * @return false. Throws InputError past the deadline.
 */
function checkDeadline({ env }: { env: StateInline["env"] }): false {
	if (performance.now() <= Number(env.deadline)) return false;
	throw new InputError(
		`body takes over ${MAX_PARSE_MS / 1000} seconds to read as Markdown: shorten it, or send it as "text". ` +
			"Nothing was saved or sent.",
	);
}

/**
 * Whether a link shows no text (an image without alt text, say), so its address must be shown instead.
 *
 * @param tokens The inline tokens.
 * @param index The link_open token's index.
 * @return true when nothing that shows comes before the link's end: only blanks, line breaks, marks and hidden links.
 */
function isBlankLink(tokens: Token[], index: number): boolean {
	for (let next = index + 1; next < tokens.length; next++) {
		const { hidden, type, content } = tokens[next] as Token;
		if (!hidden && type === "link_close") return true;
		if (!hidden && content.trim()) return false;
	}
	return false;
}

/** A link's start: with its address after it when the link shows no text. */
const renderLinkOpen: RendererRule = (tokens, index, options, _env, renderer) => {
	const token = tokens[index] as Token;
	const isShown = !token.hidden && isBlankLink(tokens, index);
	return (
		renderer.renderToken(tokens, index, options) + (isShown ? markdown.utils.escapeHtml(attrOf(token, "href")) : "")
	);
};

/** A table cell's start: its alignment as `align`, where markdown-it writes a style. */
const renderCellOpen: RendererRule = (tokens, index, options, _env, renderer) => {
	const token = tokens[index] as Token;
	const align = attrOf(token, "style").replace("text-align:", "");
	token.attrs = align ? [["align", align]] : null;
	return renderer.renderToken(tokens, index, options);
};

/**
 * The renderer. `html: false` shows raw HTML as text; no typographer and no linkify, so the user's own characters and bare
 * words such as "readme.md" stay as they are. `breaks` keeps each line break, as the plain text has it.
 */
const markdown = new MarkdownIt({
	html: false,
	linkify: false,
	typographer: false,
	breaks: true,
	maxNesting: MAX_NESTING,
});
/** Whether a link may have this address (LINK_ADDRESS), instead of markdown-it's own check. */
markdown.validateLink = (url: string): boolean => LINK_ADDRESS.test(url);
markdown.inline.ruler.at("link", (state, silent) => readLink(state, silent));
markdown.inline.ruler.at("image", readImage);
markdown.inline.ruler.at("autolink", readAutolink);
markdown.inline.ruler.before("text", "deadline", checkDeadline);
// `alt`: also asked at each line that may end one of these.
markdown.block.ruler.before("table", "deadline", checkDeadline, {
	alt: ["paragraph", "reference", "blockquote", "list"],
});
Object.assign(markdown.renderer.rules, {
	link_open: renderLinkOpen,
	th_open: renderCellOpen,
	td_open: renderCellOpen,
	// Without the class that names the language.
	fence: markdown.renderer.rules.code_block,
});

/**
 * Where the lines of a paragraph's or a heading's content are in the source: markdown-it takes the list's and the
 * quote's marks and the indent off each line, and a heading's closing "#"s.
 *
 * @param content The inline token's content.
 * @param firstLine The source line its first line comes from.
 * @param lines The source's lines.
 * @param lineStarts Where each of them starts.
 * @return One shift per line of the content.
 */
function lineShifts(content: string, firstLine: number, lines: string[], lineStarts: number[]): SourceShift[] {
	let start = 0;
	return content.split("\n").map((line, i) => {
		const inLine = (lines[firstLine + i] ?? "").lastIndexOf(line.trim()) - (line.length - line.trimStart().length);
		const shift = { start, shift: (lineStarts[firstLine + i] ?? 0) + inLine - start };
		start += line.length + 1;
		return shift;
	});
}

/**
 * Where a table cell's content is in the source, which has a backslash before each "|" of it.
 *
 * @param content The cell's content as markdown-it gives it, without those backslashes.
 * @param position Where the cell is in the source.
 * @return A shift for its start and one for each "|".
 */
function cellShifts(content: string, position: number): SourceShift[] {
	const pipes = [...content.matchAll(/\|/g)].map(({ index }, i) => ({ start: index, shift: position + i + 1 }));
	return [{ start: 0, shift: position }, ...pipes];
}

/** Where a character of an inline token's content is in the source; `shifts` in order, the first from 0. */
function sourcePosition(shifts: SourceShift[], position: number): number {
	let low = 0;
	let high = shifts.length - 1;
	while (low < high) {
		const middle = Math.ceil((low + high) / 2);
		if ((shifts[middle] as SourceShift).start <= position) low = middle;
		else high = middle - 1;
	}
	return position + (shifts[low] as SourceShift).shift;
}

/**
 * The edits that write an inline token's links as "text (url)" in the source: the marks around the text go, and the
 * address and title, as the HTML has them, follow it. An address that is the text itself isn't written twice.
 *
 * @param token The inline token.
 * @param shifts Where its content is in the source.
 * @return Two edits per link.
 */
function linkEdits(token: Token, shifts: SourceShift[]): SourceEdit[] {
	const tokens = token.children ?? [];
	return tokens.flatMap((open, i) => {
		const place = linkPlaces.get(open);
		if (!place) return [];
		const start = sourcePosition(shifts, place.start);
		const marks = { start, end: start + place.labelStart - place.start, text: "" };
		const end = { start: sourcePosition(shifts, place.labelEnd), end: sourcePosition(shifts, place.end - 1) + 1 };
		// A link inside another's text isn't one in the HTML either.
		if (open.hidden) return [marks, { ...end, text: "" }];
		const href = attrOf(open, "href");
		const label = token.content.slice(place.labelStart, place.labelEnd);
		const isShown = label !== "" && [href, href.replace(/^mailto:/i, "")].includes(label);
		const title = attrOf(open, "title").replace(/\s+/g, " ");
		const target = [isShown ? "" : href, title && `"${title}"`].filter(Boolean).join(" ");
		return [marks, { ...end, text: target && (isBlankLink(tokens, i) ? target : ` (${target})`) }];
	});
}

/**
 * Refuse a table row with text in more cells than the table's header has: the HTML would leave that text out, unseen by
 * the sender. Blank cells too many lose nothing.
 *
 * @param line The row's line of the source.
 * @param end Where its last cell that is in the HTML ends in the line; 0 when they are all blank. Throws InputError when
 *   text follows in a further cell.
 */
function checkRow(line: string, end: number): void {
	const rest = line.slice(end);
	const lost = rest
		.slice(rest.indexOf("|"))
		.replace(/^[|\s]+/, "")
		.trimEnd();
	if (!rest.includes("|") || !lost) return;
	throw new InputError(
		`body has a table row with more cells than the table's header, so ${JSON.stringify(shortText(lost, MAX_QUOTED_CELL))} would ` +
			"be left out of the HTML. Give the header as many cells, or write \\| for a | in a cell. Nothing was saved or sent.",
	);
}

/**
 * The source with its links as "text (url)". Everything else stays as typed, the lines that define a reference included.
 *
 * @param source The source, its line breaks LF.
 * @param tokens markdown-it's tokens of it.
 * @return The plain text. Throws InputError as checkRow does.
 */
function sourceText(source: string, tokens: Token[]): string {
	const lines = source.split("\n");
	const lineStarts: number[] = [];
	for (let i = 0, start = 0; i < lines.length; i++) {
		lineStarts.push(start);
		start += (lines[i] as string).length + 1;
	}
	const edits: SourceEdit[][] = [];
	let rowLine = 0;
	let cellEnd = 0;
	for (const token of tokens) {
		if (token.type === "tr_open") {
			rowLine = token.map?.[0] ?? 0;
			cellEnd = lineStarts[rowLine] ?? 0;
		}
		if (token.type === "tr_close") {
			const lineStart = lineStarts[rowLine] ?? 0;
			checkRow(lines[rowLine] ?? "", cellEnd - lineStart);
		}
		if (token.type !== "inline") continue;
		if (token.map) {
			if (token.children?.some((child) => linkPlaces.has(child))) {
				edits.push(linkEdits(token, lineShifts(token.content, token.map[0], lines, lineStarts)));
			}
			continue;
		}
		// Only a table's cells have no line of their own: they are found one after the other in their row.
		const position = source.indexOf(token.content.replaceAll("|", "\\|"), cellEnd);
		const shifts = cellShifts(token.content, position);
		edits.push(linkEdits(token, shifts));
		cellEnd = sourcePosition(shifts, token.content.length);
	}
	const parts: string[] = [];
	let done = 0;
	for (const { start, end, text } of edits.flat().sort((a, b) => a.start - b.start)) {
		parts.push(source.slice(done, start), text);
		done = end;
	}
	return parts.join("") + source.slice(done);
}

/**
 * Render a Markdown body. Nothing is fetched. The elements the HTML may have: headings, p, br, hr, lists, blockquote,
 * pre, code, em, strong, s, tables and a; the attributes: a's href and title, an ol's start, a cell's align.
 *
 * @param source The Markdown (untrusted).
 * @return The source with its links as "text (url)", and the HTML ("" for a blank source). Throws InputError when the
 *   source is longer than MAX_MARKDOWN_CHARS, nests lists and quotes deeper than markdown-it reads, has a table row with
 *   more cells than its header, has links over MAX_LINK_CHARS, or takes markdown-it longer than MAX_PARSE_MS.
 */
export function renderMarkdown(source: string): RenderedMarkdown {
	if (source.length > MAX_MARKDOWN_CHARS) {
		throw new InputError(
			`body has ${source.length} characters of Markdown; at most ${MAX_MARKDOWN_CHARS} are taken. Nothing was saved or sent.`,
		);
	}
	// As markdown-it reads it, so its tokens can be found in it.
	const lf = source.replace(/\r\n?/g, "\n").replaceAll("\0", "\uFFFD");
	const env = { deadline: performance.now() + MAX_PARSE_MS };
	const tokens = markdown.parse(lf, env);
	const isCut = tokens.some(
		({ type, level }) => level >= MAX_NESTING - 1 && (type === "blockquote_open" || type === "list_item_open"),
	);
	if (isCut) {
		throw new InputError(
			`body nests lists or quotes too deep: Markdown takes at most ${MAX_NESTING - 1} levels (a list is two). ` +
				"Nothing was saved or sent.",
		);
	}
	const text = sourceText(lf, tokens);
	return {
		text: source.includes("\r\n") ? text.replaceAll("\n", "\r\n") : text,
		html: markdown.renderer.render(tokens, markdown.options, env),
	};
}
