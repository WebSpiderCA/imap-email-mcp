// Test support: the messages the server's source can print, read from the source, to check that the documentation quotes
// them as they are (test/docs.test.js).
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SRC = fileURLToPath(new URL("../../src", import.meta.url));

/** A part of a quoted message that changes, such as `<path>`. */
const MARKER = /<[^<>]+>/;

/** What a marker may stand for besides a whole value: a value the message puts in quotes. */
const VALUE = new RegExp(`^(?:${MARKER.source}|"${MARKER.source}")$`);

/**
 * The fewest words that one string of the source must give a quoted message. With fewer, a message could be put together
 * from single words, and a very short one would be found anywhere.
 */
const MIN_WORDS = 2;

/** How many words the source's string has of its own. */
const countWords = ({ texts }) => texts.join(" ").match(/[\p{L}\p{N}_]+/gu)?.length ?? 0;

/** What a message may divide a constant by: nothing, milliseconds in a second, bytes in a MiB. */
const UNITS = [1, 1000, 1024 * 1024];

/** Whether a string of the source (textsOf's) has no text of its own but spaces. */
const isBlank = ({ texts }) => texts.join("").trim() === "";

/**
 * Every place in `text` where `part` starts, first to last. With `isCut`, also where only its beginning is there and
 * the text then ends.
 */
function* placesOf(part, text, isCut) {
	for (let at = text.indexOf(part); at >= 0; at = at < text.length ? text.indexOf(part, at + 1) : -1) yield at;
	if (!isCut) return;
	for (let at = Math.max(0, text.length - part.length + 1); at <= text.length; at++) {
		if (part.startsWith(text.slice(at))) yield at;
	}
}

/**
 * A string expression as its fixed texts, with one gap (a value put in at run time) between each two: `"a" + b + "c"`
 * and `a${b}c` are both ["a", "c"]. Null for an expression that isn't a string.
 */
function textsOf(node) {
	if (ts.isParenthesizedExpression(node)) return textsOf(node.expression);
	if (ts.isStringLiteralLike(node)) return [node.text];
	if (ts.isTemplateExpression(node)) return [node.head.text, ...node.templateSpans.map((span) => span.literal.text)];
	if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.PlusToken) return null;
	const [left, right] = [textsOf(node.left), textsOf(node.right)];
	if (!left && !right) return null;
	const [a, b] = [left ?? ["", ""], right ?? ["", ""]];
	return [...a.slice(0, -1), `${a.at(-1)}${b[0]}`, ...b.slice(1)];
}

/** The value of a constant's whole number (`10 * 1024`), or null for any other expression. */
function numberOf(node) {
	if (ts.isNumericLiteral(node)) return Number(node.text);
	if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.AsteriskToken) return null;
	const [left, right] = [numberOf(node.left), numberOf(node.right)];
	return left === null || right === null ? null : left * right;
}

/**
 * One source file's messages.
 *
 * @param path The file.
 * @return `texts`, every string and every object's key in it, as textsOf gives them, with the syntax node; `numbers`, its
 *   constants' values as text, in seconds and MiB too where they are whole numbers of them; `imports`, the files of this source it imports from, itself first.
 */
function readSource(path) {
	const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
	const file = { path, texts: [], numbers: new Set(), imports: [path] };
	const visit = (node, isInside) => {
		if (ts.isImportDeclaration(node)) {
			if (node.moduleSpecifier.text.startsWith(".")) file.imports.push(join(dirname(path), node.moduleSpecifier.text));
			return;
		}
		if (ts.isVariableDeclaration(node) && node.initializer) {
			const value = numberOf(node.initializer);
			for (const unit of value === null ? [] : UNITS) file.numbers.add(String(value / unit));
		}
		const texts = textsOf(node);
		if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) {
			file.texts.push({ texts: [node.name.text], node, path });
		}
		// A string inside a longer one is only a part of it, unless it is a value put into it.
		if (texts && !isInside) file.texts.push({ texts, node, path });
		const isPart = (child) => texts !== null && (ts.isParenthesizedExpression(child) || textsOf(child) !== null);
		ts.forEachChild(node, (child) => visit(child, isPart(child)));
	};
	visit(source, false);
	return file;
}

/**
 * The source's messages, and whether a quoted one is among them.
 *
 * @param dir The source folder.
 * @return `find(quote)`: a Set of the strings of the source that make the quoted message, wherever it is made (the
 *   message's own and those put into it); empty when there is none. And `files`, readSource's result by path.
 */
export function readMessages(dir = SRC) {
	const files = new Map(
		readdirSync(dir, { recursive: true })
			.filter((name) => name.endsWith(".ts"))
			.map((name) => join(dir, name))
			.map((path) => [path, readSource(path)]),
	);

	/** By file: what can fill a gap of its strings. Fixed strings are found by their text, those with gaps one by one. */
	const near = new Map(
		[...files].map(([path, { imports }]) => {
			const from = imports.flatMap((name) => files.get(name) ?? []);
			const usable = from.flatMap((file) => file.texts).filter((item) => !isBlank(item));
			return [
				path,
				{
					numbers: new Set(from.flatMap((file) => [...file.numbers])),
					fixed: new Map(usable.filter(({ texts }) => texts.length === 1).map((item) => [item.texts[0], item])),
					gapped: usable.filter(({ texts }) => texts.length > 1),
				},
			];
		}),
	);

	/** fill's results, by the file and the value: a value is looked up in the same files again and again. */
	const filled = new Map();

	/**
	 * The strings a gap's value is made of: none for nothing, a marker or a constant's number; else those of a string of
	 * the file `path`, or of one it imports, that makes the value (or, with `isCut`, starts with it). Null when there is
	 * none.
	 */
	const fill = (value, path, isCut = false) => {
		if (value === "" || VALUE.test(value)) return [];
		const key = `${path}\n${isCut}\n${value}`;
		if (!filled.has(key)) {
			// toUpperCase() is how the source makes `DRAFTS` of `drafts`.
			const upper = /^[A-Z]+$/.test(value) ? firstMatch(value.toLowerCase(), path, isCut) : null;
			filled.set(key, near.get(path).numbers.has(value) ? [] : (firstMatch(value, path, isCut) ?? upper));
		}
		return filled.get(key);
	};

	/** The strings that make `text` out of `item`, a string of the source: itself, then those that fill its gaps. Null when
	 * they don't. With `isCut` the text may stop anywhere. */
	const matches = (text, item, isCut) => {
		const { texts, path } = item;
		// Only to save time: most strings end here.
		if (!isCut && !(text.endsWith(texts.at(-1)) && texts.every((part) => text.includes(part)))) return null;
		// A gap that holds the whole text says nothing, and would go round for ever.
		const fillGap = (value, isLast = false) => (value === text ? null : fill(value, path, isLast));
		const from = (rest, i) => {
			if (isCut && texts[i].startsWith(rest)) return [];
			if (!rest.startsWith(texts[i])) return null;
			const after = rest.slice(texts[i].length);
			if (i === texts.length - 1) return after === "" ? [] : null;
			for (const at of placesOf(texts[i + 1], after, isCut)) {
				const value = fillGap(after.slice(0, at));
				const tail = value && from(after.slice(at), i + 1);
				if (tail) return [...value, ...tail];
			}
			// A cut text may stop inside the gap.
			return isCut ? fillGap(after, true) : null;
		};
		const found = from(text, 0);
		return found && [item, ...found];
	};

	/**
	 * The first match for a gap's value among the strings that can fill it. Those with no text of their own but spaces
	 * are not among them: they make anything.
	 */
	const firstMatch = (value, path, isCut) => {
		const { fixed, gapped } = near.get(path);
		if (!isCut && fixed.has(value)) return [fixed.get(value)];
		for (const item of isCut ? [...fixed.values(), ...gapped] : gapped) {
			const found = matches(value, item, isCut);
			if (found) return found;
		}
		return null;
	};

	const find = (quote) => {
		const isCut = quote.endsWith(" …");
		const text = isCut ? quote.slice(0, -2) : quote;
		const found = [...files.values()]
			.flatMap((file) => file.texts)
			.map((item) => matches(text, item, isCut) ?? [])
			.filter((items) => items.some((item) => countWords(item) >= MIN_WORDS));
		return new Set(found.flat());
	};
	return { files, find };
}
