/**
 * IMAP Email MCP Server (Enterprise Fork): checks an installed copy of this package (B91). mailparser is packed inside it
 * (package.json's `bundleDependencies`), because npm ignores a dependency's `overrides` and would install the `domutils`
 * that has six advisories. This says which `domutils` the installed server loads and which one the packed `htmlparser2` asks
 * for, and fails when the first is older than the fixed one or the second isn't what `npm run package` writes. It asks no
 * registry, so a new advisory about anything doesn't fail it. Usage, in the workflows:
 * `node scripts/check-bundle.js <the installed package's folder>`.
 *
 * @license MIT
 */

import { existsSync, readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * The oldest `domutils` the package may hold: `overrides` asks for it. 4.1.0 fixed the advisories (GHSA-42h4-gpjh-8xhf,
 * GHSA-67qx-9g9r-35qr and four more), and 4.1.2 asks for a fixed `dom-serializer` as well.
 */
export const FIXED_DOMUTILS = "4.1.2";

/** The range that `overrides` has, and that scripts/pack.js writes into the packed `htmlparser2`'s package.json. */
export const PACKED_RANGE = `^${FIXED_DOMUTILS}`;

/** The two ways from the server to `domutils`: each package is looked up from the one before it, as Node does. */
const WAYS = [
	["mailparser", "htmlparser2", "domutils"],
	["mailparser", "html-to-text", "htmlparser2", "domutils"],
];

/**
 * Check whether a `domutils` has the fixes and is in PACKED_RANGE; npm calls an install with any other one broken.
 *
 * @param version Its version.
 * @return True for FIXED_DOMUTILS and the later 4.x, but for no prerelease.
 */
export function isFixed(version) {
	const [major] = FIXED_DOMUTILS.split(".");
	return (
		/^\d+\.\d+\.\d+$/.test(version) &&
		version.startsWith(`${major}.`) &&
		version.localeCompare(FIXED_DOMUTILS, "en", { numeric: true }) >= 0
	);
}

/**
 * Find the copies of `domutils` that an installed package loads.
 *
 * @param folder The installed package's folder.
 * @return One entry per way to it: the package.json and version of the copy, and the package.json of the `htmlparser2` that
 *   loads it, with the range that one asks for. Throws when the folder or a package on the way isn't there.
 */
export function findLoaded(folder) {
	const own = join(resolve(folder), "package.json");
	// The lookup goes on in the folders above, so without this it would find another project's packages.
	if (!existsSync(own)) throw new Error(`There is no package in ${folder}`);
	return WAYS.map((names) => {
		const files = [own];
		for (const name of names) files.push(findPackageJSON(name, pathToFileURL(files.at(-1))));
		const [parser, file] = files.slice(-2);
		const read = (path) => JSON.parse(readFileSync(path, "utf8"));
		return { file, version: read(file).version, parser, range: read(parser).dependencies?.domutils };
	});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const [folder] = process.argv.slice(2);
	if (!folder) throw new Error("Usage: node scripts/check-bundle.js <the installed package's folder>");
	for (const { file, version, parser, range } of findLoaded(folder)) {
		console.log(`domutils ${version}: ${file}`);
		if (!isFixed(version)) {
			console.log(
				`It must be ${FIXED_DOMUTILS} or a later 4.x: is mailparser still in bundleDependencies, and domutils in overrides?`,
			);
			process.exitCode = 1;
		}
		if (range !== PACKED_RANGE) {
			console.log(`${parser} asks for domutils ${range}, not ${PACKED_RANGE}: was it packed with npm run package?`);
			process.exitCode = 1;
		}
	}
}
