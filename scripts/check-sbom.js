/**
 * IMAP Email MCP Server (Enterprise Fork): checks that the release's SBOM names every package an install brings, and no
 * other (B91): those of the package-lock.json in the current directory that aren't for development only. `npm sbom` has
 * left packages out. Usage, in the release workflow: `node scripts/check-sbom.js <the SBOM, in SPDX>`.
 *
 * @license MIT
 */

import { readFileSync } from "node:fs";

const [file] = process.argv.slice(2);
if (!file) throw new Error("Usage: node scripts/check-sbom.js <the SBOM, in SPDX>");
const read = (path) => JSON.parse(readFileSync(path, "utf8"));

const locked = Object.entries(read("package-lock.json").packages)
	.filter(([path, { dev }]) => path && !dev)
	.map(([path, { version }]) => `${path.split("node_modules/").at(-1)}@${version}`);
// npm lists this package itself first.
const listed = read(file)
	.packages.slice(1)
	.map(({ name, versionInfo }) => `${name}@${versionInfo}`);

const missing = locked.filter((id) => !listed.includes(id));
const extra = listed.filter((id) => !locked.includes(id));
if (missing.length || extra.length) {
	throw new Error(
		`The SBOM isn't package-lock.json's list. Missing: ${missing.join(", ")}. Too many: ${extra.join(", ")}.`,
	);
}
console.log(`The SBOM names all ${new Set(locked).size} packages that an install brings.`);
