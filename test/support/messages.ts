// Test support: the messages the server's source can print, read from the source, to check that the documentation quotes
// them as they are (test/docs.test.ts).
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SRC = fileURLToPath(new URL("../../src", import.meta.url));

/** A part of a quoted message that changes, such as `<path>`. */
const MARKER = /<[^<>]+>/;

/** A value that is only a marker. */
const WHOLE_MARKER = new RegExp(`^${MARKER.source}$`);

/** The same, or a marker in the quotes that the message puts around the value. */
const VALUE = new RegExp(`^(?:${MARKER.source}|"${MARKER.source}")$`);

/**
 * The fewest words that one string of the source must give a quoted message. With fewer, a message could be put together
 * from single words, and a very short one would be found anywhere.
 */
const MIN_WORDS = 2;

/** How many words the source's string has of its own. */
const countWords = ({ texts }) => texts.join(" ").match(/[\p{L}\p{N}_]+/gu)?.length ?? 0;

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
 * and `a${b}c` are both `texts` ["a", "c"] and `gaps` [b]. Null for an expression that isn't a string.
 */
function textsOf(node) {
	if (ts.isParenthesizedExpression(node)) return textsOf(node.expression);
	if (ts.isStringLiteralLike(node)) return { texts: [node.text], gaps: [] };
	if (ts.isTemplateExpression(node)) {
		return {
			texts: [node.head.text, ...node.templateSpans.map((span) => span.literal.text)],
			gaps: node.templateSpans.map((span) => span.expression),
		};
	}
	if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.PlusToken) return null;
	const [left, right] = [textsOf(node.left), textsOf(node.right)];
	if (!left && !right) return null;
	const [a, b] = [left ?? { texts: ["", ""], gaps: [node.left] }, right ?? { texts: ["", ""], gaps: [node.right] }];
	return {
		texts: [...a.texts.slice(0, -1), `${a.texts.at(-1)}${b.texts[0]}`, ...b.texts.slice(1)],
		gaps: [...a.gaps, ...b.gaps],
	};
}

/** The arithmetic a constant is made with. */
const ARITHMETIC = {
	[ts.SyntaxKind.AsteriskToken]: (a, b) => a * b,
	[ts.SyntaxKind.SlashToken]: (a, b) => a / b,
	[ts.SyntaxKind.MinusToken]: (a, b) => a - b,
	[ts.SyntaxKind.PlusToken]: (a, b) => a + b,
};

/** The function, block or file a declaration is in. */
function scopeOf(node) {
	let at = node.parent;
	while (!ts.isFunctionLike(at) && !ts.isBlock(at) && !ts.isSourceFile(at)) at = at.parent;
	return at;
}

/**
 * One source file's messages.
 *
 * @param path The file.
 * @return `texts`, every string and every object's key in it, as textsOf gives them, with the syntax node; `scopes`, by
 *   the syntax node a name is declared in (a function, a block, the file), what each `const` there is, by name, and null
 *   for a parameter or a variable; `names`, by its name here what is
 *   imported from this source, as its file and its name there; `imports`, the files of this source it imports from,
 *   itself first; `top`, the file's own scope of `scopes`.
 */
function readSource(path) {
	const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
	const file = { path, texts: [], scopes: new Map(), names: new Map(), imports: [path] };
	const visit = (node, isInside) => {
		if (ts.isImportDeclaration(node)) {
			if (!node.moduleSpecifier.text.startsWith(".")) return;
			const from = join(dirname(path), node.moduleSpecifier.text);
			file.imports.push(from);
			for (const { name, propertyName } of node.importClause?.namedBindings?.elements ?? []) {
				file.names.set(name.text, { path: from, name: (propertyName ?? name).text });
			}
			return;
		}
		const isVariable = ts.isVariableDeclaration(node);
		if ((isVariable || ts.isParameter(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name)) {
			const scope = scopeOf(node);
			if (!file.scopes.has(scope)) file.scopes.set(scope, new Map());
			const isConst = isVariable && node.initializer && node.parent.flags & ts.NodeFlags.Const;
			file.scopes.get(scope).set(node.name.text, isConst ? node.initializer : null);
		}
		const texts = textsOf(node);
		if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) {
			file.texts.push({ texts: [node.name.text], gaps: [], node, path });
		}
		// A string inside a longer one is only a part of it, unless it is a value put into it.
		if (texts && !isInside) file.texts.push({ ...texts, node, path });
		const isPart = (child) => texts !== null && (ts.isParenthesizedExpression(child) || textsOf(child) !== null);
		ts.forEachChild(node, (child) => visit(child, isPart(child)));
	};
	visit(source, false);
	file.top = file.scopes.get(source) ?? new Map();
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
			const usable = imports.flatMap((name) => files.get(name)?.texts ?? []).filter((item) => !isBlank(item));
			return [
				path,
				{
					fixed: new Map(usable.filter(({ texts }) => texts.length === 1).map((item) => [item.texts[0], item])),
					gapped: usable.filter(({ texts }) => texts.length > 1),
				},
			];
		}),
	);

	/**
	 * What a name stands for where it is used: the expression of its `const`, in this file or the one it is imported from,
	 * with that file's path. Null for anything else, such as a parameter.
	 */
	const constOf = (name, path) => {
		const { scopes, names } = files.get(path);
		for (let at = name.parent; at; at = at.parent) {
			const node = scopes.get(at)?.get(name.text);
			if (node !== undefined) return node && { node, path };
		}
		const from = names.get(name.text);
		const node = from && files.get(from.path)?.top.get(from.name);
		return node ? { node, path: from.path } : null;
	};

	/** The functions valueOf is in at the moment. */
	const opened = new Set();

	/**
	 * What an expression is when only constants make it: a number, or a list of the strings (as textsOf's) it can be, more
	 * than one for a choice. Null when anything else has a part in it, such as a parameter.
	 */
	const valueOf = (node, path) => {
		if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return valueOf(node.expression, path);
		if (ts.isNumericLiteral(node)) return Number(node.text);
		const texts = textsOf(node);
		if (texts) return [{ ...texts, node, path }];
		if (ts.isIdentifier(node)) {
			const found = constOf(node, path);
			return found && valueOf(found.node, found.path);
		}
		// A call of `(path) => `${NAME} "${path}"``: what the function gives.
		if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
			const found = constOf(node.expression, path);
			const body = found && ts.isArrowFunction(found.node) && !ts.isBlock(found.node.body) ? found.node.body : null;
			// One that calls itself has no fixed value.
			if (!body || opened.has(body)) return null;
			opened.add(body);
			const value = valueOf(body, found.path);
			opened.delete(body);
			return value;
		}
		if (ts.isConditionalExpression(node)) {
			const [a, b] = [valueOf(node.whenTrue, path), valueOf(node.whenFalse, path)];
			return Array.isArray(a) && Array.isArray(b) ? [...a, ...b] : null;
		}
		if (!ts.isBinaryExpression(node)) return null;
		const [a, b] = [valueOf(node.left, path), valueOf(node.right, path)];
		// `config.limit ?? MAX_FILES`: the constant is the value there is without the test that lowers it.
		if (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken && typeof b === "number") return a ?? b;
		if (typeof a !== "number" || typeof b !== "number") return null;
		return ARITHMETIC[node.operatorToken.kind]?.(a, b) ?? null;
	};

	/** By file: the numbers among its constants and those of the files it imports from, as text. */
	const numbers = new Map(
		[...files].map(([path, { imports }]) => {
			const values = imports.flatMap((name) =>
				[...(files.get(name)?.top.values() ?? [])].map((node) => node && valueOf(node, name)),
			);
			return [path, new Set(values.filter((value) => typeof value === "number").map(String))];
		}),
	);

	/** fill's results for a gap of any value, by the file and the value: one is looked up in the same files again and again. */
	const filled = new Map();

	/**
	 * The strings that a gap's value is made of: none for a marker or a constant's number, else those of the string that
	 * makes the value (or, with `isCut`, starts with it). Null when there is none.
	 *
	 * A gap that only constants make takes only what they give, so another setting's name or another limit is no match; a
	 * marker only where that differs from case to case. Any other gap takes nothing at all, a marker, or a string or a
	 * constant's number of the file `path` or of one it imports.
	 */
	const fill = (value, gap, path, isCut = false) => {
		const known = valueOf(gap, path);
		if (typeof known === "number") {
			return (isCut ? String(known).startsWith(value) : String(known) === value) ? [] : null;
		}
		if (known) {
			const varies = known.length > 1 || known.some(({ gaps }) => gaps.length > 0);
			if (varies && WHOLE_MARKER.test(value)) return [];
			for (const item of known) {
				const found = matches(value, item, isCut);
				if (found) return found;
			}
			return null;
		}
		if (value === "" || VALUE.test(value) || numbers.get(path).has(value)) return [];
		const key = `${path}\n${isCut}\n${value}`;
		if (!filled.has(key)) {
			// toUpperCase() is how the source makes `DRAFTS` of `drafts`.
			const upper = /^[A-Z]+$/.test(value) ? firstMatch(value.toLowerCase(), path, isCut) : null;
			filled.set(key, firstMatch(value, path, isCut) ?? upper);
		}
		return filled.get(key);
	};

	/** The strings that make `text` out of `item`, a string of the source: itself, then those that fill its gaps. Null when
	 * they don't. With `isCut` the text may stop anywhere. */
	const matches = (text, item, isCut) => {
		const { texts, gaps, path } = item;
		// Only to save time: most strings end here.
		if (!isCut && !(text.endsWith(texts.at(-1)) && texts.every((part) => text.includes(part)))) return null;
		// A gap that holds the whole text says nothing, and would go round for ever.
		const fillGap = (value, i, isLast = false) => (value === text ? null : fill(value, gaps[i], path, isLast));
		const from = (rest, i) => {
			if (isCut && texts[i].startsWith(rest)) return [];
			if (!rest.startsWith(texts[i])) return null;
			const after = rest.slice(texts[i].length);
			if (i === texts.length - 1) return after === "" ? [] : null;
			for (const at of placesOf(texts[i + 1], after, isCut)) {
				const value = fillGap(after.slice(0, at), i);
				const tail = value && from(after.slice(at), i + 1);
				if (tail) return [...value, ...tail];
			}
			// A cut text may stop inside the gap.
			return isCut ? fillGap(after, i, true) : null;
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
