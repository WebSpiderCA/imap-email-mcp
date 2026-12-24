/**
 * IMAP Email MCP Server (Enterprise Fork): packs the npm package (B91). mailparser is packed inside it, with a newer
 * `domutils` than the packed `htmlparser2` asks for, and npm then calls that install broken: `npm ci` stops in every project
 * that has the package. So one line of one file is packed differently from npm's copy: the `domutils` range in `htmlparser2`'s
 * package.json. In node_modules the line is changed only while npm packs, and put back whether or not that works.
 *
 * Usage: `npm run package`, with npm pack's options after `--`. package.json's `prepack` runs `node scripts/pack.js --check`, so
 * that a plain `npm pack` or `npm publish` here is refused instead of packing npm's line.
 *
 * @license MIT
 */

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { FIXED_DOMUTILS, PACKED_RANGE, findLoaded, isFixed } from "./check-bundle.js";

/** The `htmlparser2` this was written for. Another one may no longer need the change, or use `domutils` in another way. */
export const PARSER_VERSION = "10.1.0";

/** The `domutils` range in npm's copy of it. */
export const NPM_RANGE = "^3.2.2";

/**
 * Work out both texts of the packed `htmlparser2`'s package.json. Throws when anything isn't as this script expects.
 *
 * @param folder This package's folder, with its node_modules.
 * @return The file, its text as npm has it and as it is packed, and the range it has now: PACKED_RANGE while this script packs,
 *   or after it was killed.
 */
export function readParser(folder) {
	const ways = findLoaded(folder);
	const [{ parser: file, range }] = ways;
	const refuse = (reason) => {
		throw new Error(`${reason}: see "bundleDependencies" in CONTRIBUTING.md, then change scripts/pack.js. ${file}`);
	};
	if (ways.some(({ parser }) => parser !== file)) refuse("mailparser and html-to-text load two copies of htmlparser2");
	for (const { version } of ways) {
		if (!isFixed(version)) refuse(`domutils is ${version}, not ${FIXED_DOMUTILS} or a later 4.x`);
	}
	const text = readFileSync(file, "utf8");
	const { version } = JSON.parse(text);
	if (version !== PARSER_VERSION) refuse(`htmlparser2 is ${version}, not ${PARSER_VERSION}`);
	if (range !== NPM_RANGE && range !== PACKED_RANGE) refuse(`htmlparser2 asks for domutils ${range}, not ${NPM_RANGE}`);
	const parts = text.split(`"domutils": "${range}"`);
	if (parts.length !== 2)
		refuse(`htmlparser2's package.json has its domutils line ${parts.length - 1} times, not once`);
	const [npm, packed] = [NPM_RANGE, PACKED_RANGE].map((other) => parts.join(`"domutils": "${other}"`));
	return { file, npm, packed, range };
}

/**
 * Run `npm pack` with the changed line in place, and put npm's line back.
 *
 * @param folder This package's folder.
 * @param options What follows `npm pack`.
 * @return npm's exit code.
 */
function pack(folder, options) {
	// npm says where it is to a script it runs. On Windows `npm` itself is a .cmd file, which Node starts only through a shell.
	const npm = process.env.npm_execpath;
	if (!npm) throw new Error("Run it as: npm run package");
	const { file, npm: original, packed } = readParser(folder);
	// Ctrl+C then stops npm but not this script, which still has to put the line back.
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => {});
	try {
		writeFileSync(file, packed);
		const { status, error } = spawnSync(process.execPath, [npm, "pack", ...options], { cwd: folder, stdio: "inherit" });
		if (error) throw error;
		return status ?? 1;
	} finally {
		writeFileSync(file, original);
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const options = process.argv.slice(2);
	if (options[0] !== "--check") process.exitCode = pack(process.cwd(), options);
	else if (readParser(process.cwd()).range !== PACKED_RANGE) {
		console.error(
			"Pack with `npm run package`: it changes one line of the htmlparser2 that is packed (scripts/pack.js).",
		);
		process.exitCode = 1;
	}
}
