/**
 * IMAP Email MCP Server (Enterprise Fork): checks an installed copy of this package (B91). mailparser is packed inside it
 * (package.json's `bundleDependencies`), because npm ignores a dependency's `overrides` and would install the `domutils`
 * that has six advisories. This says which `domutils` the installed server loads and fails when it is older than the fixed
 * one. It asks no registry, so a new advisory about anything doesn't fail it. Usage, in the workflows:
 * `node scripts/check-bundle.js <the installed package's folder>`.
 *
 * @license MIT
 */

import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * The oldest `domutils` the package may hold: `overrides` asks for it. 4.1.0 fixed the advisories (GHSA-42h4-gpjh-8xhf,
 * GHSA-67qx-9g9r-35qr and four more), and 4.1.2 asks for a fixed `dom-serializer` as well.
 */
export const FIXED_DOMUTILS = "4.1.2";

/** The two ways from the server to `domutils`: each package is looked up from the one before it, as Node does. */
const WAYS = [
	["mailparser", "htmlparser2", "domutils"],
	["mailparser", "html-to-text", "htmlparser2", "domutils"],
];

/**
 * Check whether a `domutils` has the fixes.
 *
 * @param version Its version.
 * @return True for FIXED_DOMUTILS and later.
 */
export function isFixed(version) {
	return version.localeCompare(FIXED_DOMUTILS, "en", { numeric: true }) >= 0;
}

/**
 * Find the copies of `domutils` that an installed package loads.
 *
 * @param folder The installed package's folder.
 * @return Each copy's package.json and version, one per way to it. Throws when a package on the way isn't there.
 */
export function findLoaded(folder) {
	return WAYS.map((names) => {
		let file = join(resolve(folder), "package.json");
		for (const name of names) file = findPackageJSON(name, pathToFileURL(file));
		return { file, version: JSON.parse(readFileSync(file, "utf8")).version };
	});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const [folder] = process.argv.slice(2);
	if (!folder) throw new Error("Usage: node scripts/check-bundle.js <the installed package's folder>");
	for (const { file, version } of findLoaded(folder)) {
		console.log(`domutils ${version}: ${file}`);
		if (!isFixed(version)) {
			console.log(
				`It must be ${FIXED_DOMUTILS} or later: is mailparser still in bundleDependencies, and domutils in overrides?`,
			);
			process.exitCode = 1;
		}
	}
}
