/**
 * IMAP Email MCP Server: the build's last step (D51). `tsc` rewrites a relative `.ts` import path to `.js` in the
 * JavaScript it emits (`rewriteRelativeImportExtensions`), but not in the declarations: a type-only import of
 * `../types/index.ts`, or a declaration that re-exports an importer's binding, keeps its `.ts` path. This rewrites
 * those paths in every `.d.ts` under `dist/` to `.js`, so the published declarations don't rely on a consumer's
 * TypeScript resolving `.ts`. Usage: `node scripts/fix-dts-imports.js [dir]` (default: the package's `dist/`).
 *
 * @license MIT
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The most directory entries the walk reads: `dist/` holds a few hundred; reaching this means a wrong directory. */
export const MAX_ENTRIES = 5000;

/**
 * A relative module path ending in `.ts` (not `.d.ts`), after `from`, `import(` or a side-effect `import`: group 1 is
 * what comes before the path (keyword, white space and quote), group 2 the path without `.ts`, group 3 the quote.
 */
const TS_SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"'\r\n]*?)(?<!\.d)\.ts\2/g;

/**
 * Rewrite each relative `.ts` module path in declaration text to `.js`.
 *
 * @param text The text of a `.d.ts` file.
 * @return The text with each such path ending in `.js`, and how many were rewritten (0: the text is unchanged).
 */
export function rewriteSpecifiers(text) {
	let count = 0;
	const out = text.replace(TS_SPECIFIER, (_match, before, quote, path) => {
		count++;
		return `${before}${quote}${path}.js${quote}`;
	});
	return { text: out, count };
}

/**
 * List every `.d.ts` file under a directory, depth first. Symbolic links are not followed. Bounded: throws once more
 * than `max` entries have been read.
 *
 * @param dir The directory to walk.
 * @param max The most directory entries to read.
 * @return The `.d.ts` files' paths.
 */
export function listDeclarations(dir, max = MAX_ENTRIES) {
	const found = [];
	const pending = [dir];
	let seen = 0;
	while (pending.length) {
		const current = pending.pop();
		for (const entry of readdirSync(current, { withFileTypes: true })) {
			if (++seen > max) throw new Error(`more than ${max} entries under ${dir}: not a build output directory?`);
			const path = join(current, entry.name);
			if (entry.isDirectory()) pending.push(path);
			else if (entry.isFile() && entry.name.endsWith(".d.ts")) found.push(path);
		}
	}
	return found;
}

/**
 * Rewrite the `.ts` module paths in every `.d.ts` under a directory, writing only the files that change.
 *
 * @param dir The directory (the build's `dist/`).
 * @return How many `.d.ts` files were read, how many changed, and how many paths were rewritten.
 */
export function fixDeclarations(dir) {
	const files = listDeclarations(dir);
	let changed = 0;
	let rewritten = 0;
	for (const file of files) {
		const { text, count } = rewriteSpecifiers(readFileSync(file, "utf8"));
		if (!count) continue;
		writeFileSync(file, text);
		changed++;
		rewritten += count;
	}
	return { files: files.length, changed, rewritten };
}

// Run as a script (not when a test imports it): one summary line on stderr, as every log line in this project (stdout
// stays clean for `npm pack --json` and `npm publish --json`, which run the build); any error exits non-zero.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	const dir = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL("../dist/", import.meta.url));
	try {
		const { files, changed, rewritten } = fixDeclarations(dir);
		console.error(`fix-dts-imports: ${rewritten} .ts paths rewritten in ${changed} of ${files} .d.ts files`);
	} catch (err) {
		console.error(`fix-dts-imports: ${err instanceof Error ? err.message : String(err)}`);
		process.exitCode = 1;
	}
}
