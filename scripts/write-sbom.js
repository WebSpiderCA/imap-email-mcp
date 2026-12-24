/**
 * IMAP Email MCP Server (Enterprise Fork): writes the release's SBOM (B71, B91), in SPDX, from the package.json and
 * package-lock.json in the current directory: every package an install brings, and which of them are packed inside this one.
 * Usage, in the release workflow: `node scripts/write-sbom.js <file to write>`.
 *
 * `npm sbom` gets this package wrong in two ways, so it reads a copy without `bundleDependencies` and `devDependencies`:
 * - npm 10 and 11 call a package invalid that is both bundled and overridden (`domutils`), and then write nothing.
 * - `--omit=dev` leaves out each package that a development dependency needs as well, `nodemailer` among them.
 *
 * @license MIT
 */

import { execSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PACKED_RANGE } from "./check-bundle.js";
import { NPM_RANGE } from "./pack.js";

/** What the SBOM says of a package that is inside this one, and of the one that is changed there. */
const PACKED = "Packed inside the npm package.";
const CHANGED = `${PACKED} Its package.json there asks for domutils ${PACKED_RANGE}, not ${NPM_RANGE}; all else is as npm has it.`;

const [target] = process.argv.slice(2);
if (!target) throw new Error("Usage: node scripts/write-sbom.js <file to write>");

const folder = mkdtempSync(join(tmpdir(), "sbom-"));
let sbom;
try {
	for (const file of ["package.json", "package-lock.json"]) copyFileSync(file, join(folder, file));
	const npm = (command) =>
		execSync(`npm ${command}`, { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
	npm("pkg delete bundleDependencies devDependencies");
	npm("prune --package-lock-only --ignore-scripts --no-audit --no-fund");
	sbom = JSON.parse(npm("sbom --package-lock-only --sbom-format=spdx"));
} finally {
	rmSync(folder, { recursive: true, force: true });
}

const locked = Object.entries(JSON.parse(readFileSync("package-lock.json", "utf8")).packages)
	.filter(([path, { dev }]) => path && !dev)
	.map(([path, { version, inBundle }]) => ({ id: `${path.split("node_modules/").at(-1)}@${version}`, inBundle }));
const described = sbom.documentDescribes;
const listed = sbom.packages.filter(({ SPDXID }) => !described.includes(SPDXID));
const ids = listed.map(({ name, versionInfo }) => `${name}@${versionInfo}`);
const wrong = [
	...locked.filter(({ id }) => !ids.includes(id)).map(({ id }) => `without ${id}`),
	...ids.filter((id) => !locked.some((entry) => entry.id === id)).map((id) => `with ${id}`),
];
if (wrong.length) throw new Error(`The SBOM isn't what package-lock.json installs: ${wrong.join(", ")}`);

const packed = new Set(locked.filter(({ inBundle }) => inBundle).map(({ id }) => id));
for (const [index, entry] of listed.entries()) {
	if (packed.has(ids[index])) entry.comment = entry.name === "htmlparser2" ? CHANGED : PACKED;
}
writeFileSync(target, `${JSON.stringify(sbom, null, 2)}\n`);
