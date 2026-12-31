/**
 * IMAP Email MCP Server (Enterprise Fork): builds the installer for Claude Desktop (B110), a .mcpb file: a zip with
 * installer/manifest.json, installer/start.js, the server as `npm pack` packed it, and the packages it needs, from node_modules,
 * at the versions of package-lock.json. The same input gives the same bytes. Usage, after `npm ci` and `npm pack`:
 * `node scripts/build-installer.js <the tarball>`, which writes `imap-email-mcp-<version>.mcpb` beside it.
 *
 * @license MIT
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

/** The repository's own folder. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** What of the packed server goes in: the rest is for people who read the package. */
const SERVER_FILES = ["dist", "package.json", "LICENSE"];

/** Files that Node.js never runs: types, their sources (it takes no .ts below node_modules) and source maps. */
const NOT_RUN = /\.(?:[cm]?ts|map)$/;

/** The most files and bytes that a zip without its 64-bit parts can have. */
const MAX_FILES = 0xffff;
const MAX_BYTES = 0xffffffff;

/** 1 January 1980, the first date that a zip knows, for every file: so the date of the build changes nothing. */
const ZIP_DATE = 0x0021;

/** A zip's flag for names in UTF-8. */
const UTF8_NAMES = 0x0800;

/** The method "deflate", and the version of the format that has it. */
const DEFLATE = 8;
const ZIP_VERSION = 20;

/** A plain file that its owner can write and everyone can read, as Unix writes it, and "made on Unix". */
const FILE_MODE = 0o100644 * 0x10000;
const MADE_ON_UNIX = 3 << 8;

/**
 * Name the installer's file.
 *
 * @param version The server's version.
 * @return `imap-email-mcp-1.2.3.mcpb`.
 */
export function getInstallerName(version) {
	return `imap-email-mcp-${version}.mcpb`;
}

/**
 * List the files below a folder that belong in the installer.
 *
 * @param folder The folder.
 * @return Their paths in it, with `/`; without a node_modules folder in it, whose packages the lock file lists by themselves.
 */
function listFiles(folder) {
	return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
		if (entry.isDirectory()) {
			if (entry.name === "node_modules") return [];
			return listFiles(join(folder, entry.name)).map((path) => `${entry.name}/${path}`);
		}
		return entry.isFile() && !NOT_RUN.test(entry.name) ? [entry.name] : [];
	});
}

/**
 * Collect the installer's files.
 *
 * @param packed The folder with the packed server: dist/, package.json and LICENSE.
 * @param root The folder with node_modules, package-lock.json and installer/.
 * @return Each file's path in the installer, and its content. Throws when a package isn't installed at the version of the
 *   lock file.
 */
export function collectFiles(packed, root = ROOT) {
	const read = (...path) => readFileSync(join(...path));
	const readJson = (...path) => JSON.parse(read(...path).toString("utf8"));
	const { version } = readJson(packed, "package.json");
	const { $schema: _schema, ...manifest } = readJson(root, "installer", "manifest.json");
	const files = new Map([
		["manifest.json", Buffer.from(`${JSON.stringify({ ...manifest, version }, null, "\t")}\n`)],
		["server/start.js", read(root, "installer", "start.js")],
	]);
	for (const name of SERVER_FILES) {
		const paths = name === "dist" ? listFiles(join(packed, name)).map((path) => `${name}/${path}`) : [name];
		for (const path of paths) files.set(`server/${path}`, read(packed, path));
	}
	for (const [path, { dev, optional, version: locked }] of Object.entries(
		readJson(root, "package-lock.json").packages,
	)) {
		if (!path || dev) continue;
		const folder = join(root, path);
		// One for another system: npm leaves it out here, and so would the other system's own.
		if (optional && !existsSync(folder)) continue;
		const installed = readJson(folder, "package.json").version;
		if (installed !== locked)
			throw new Error(`${path} is ${installed}, not ${locked} as in package-lock.json: run npm ci.`);
		for (const file of listFiles(folder)) files.set(`server/${path}/${file}`, read(folder, file));
	}
	return files;
}

/**
 * Write files into a zip.
 *
 * @param files Each file's path in the zip, and its content.
 * @return The zip, with the files in the order of their paths. Throws when it would need the format's 64-bit parts.
 */
export function createZip(files) {
	const parts = [];
	const directory = [];
	let offset = 0;
	for (const path of [...files.keys()].sort()) {
		const content = files.get(path);
		const packed = deflateRawSync(content, { level: 9 });
		const name = Buffer.from(path, "utf8");
		// What the file's own header and its line in the directory have in common, from the version to the lengths of the name and
		// of the extra field.
		const facts = Buffer.alloc(26);
		facts.writeUInt16LE(ZIP_VERSION, 0);
		facts.writeUInt16LE(UTF8_NAMES, 2);
		facts.writeUInt16LE(DEFLATE, 4);
		facts.writeUInt16LE(ZIP_DATE, 8);
		facts.writeUInt32LE(crc32(content), 10);
		facts.writeUInt32LE(packed.length, 14);
		facts.writeUInt32LE(content.length, 18);
		facts.writeUInt16LE(name.length, 22);
		const line = Buffer.alloc(46);
		line.write("PK\x01\x02", "latin1");
		line.writeUInt16LE(MADE_ON_UNIX | ZIP_VERSION, 4);
		facts.copy(line, 6);
		line.writeUInt32LE(FILE_MODE, 38);
		line.writeUInt32LE(offset, 42);
		directory.push(line, name);
		const file = [Buffer.from("PK\x03\x04", "latin1"), facts, name, packed];
		parts.push(...file);
		offset += file.reduce((sum, part) => sum + part.length, 0);
	}
	const lines = Buffer.concat(directory);
	if (files.size > MAX_FILES || offset + lines.length > MAX_BYTES) throw new Error("Too much for a zip of this kind.");
	const end = Buffer.alloc(22);
	end.write("PK\x05\x06", "latin1");
	end.writeUInt16LE(files.size, 8);
	end.writeUInt16LE(files.size, 10);
	end.writeUInt32LE(lines.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...parts, lines, end]);
}

/**
 * Build the installer from a tarball, beside it.
 *
 * @param tarball The path of `npm pack`'s file.
 * @return The installer's path.
 */
function buildInstaller(tarball) {
	const folder = mkdtempSync(join(tmpdir(), "imap-installer-"));
	try {
		// By its name, in its own folder: some versions of tar read the C: of a Windows path as a computer's name.
		const from = dirname(resolve(tarball));
		writeFileSync(join(folder, "server.tgz"), readFileSync(join(from, basename(tarball))));
		execFileSync("tar", ["-xzf", "server.tgz"], { cwd: folder });
		const packed = join(folder, "package");
		const { version } = JSON.parse(readFileSync(join(packed, "package.json"), "utf8"));
		const files = collectFiles(packed);
		const zip = createZip(files);
		const path = join(from, getInstallerName(version));
		writeFileSync(path, zip);
		console.log(`${basename(path)}: ${files.size} files, ${(zip.length / 1e6).toFixed(1)} MB`);
		return path;
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
}

// Run as a script (not when a test imports it): any error exits non-zero.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	const [tarball] = process.argv.slice(2);
	if (!tarball) throw new Error("Usage: node scripts/build-installer.js <the tarball that npm pack wrote>");
	buildInstaller(tarball);
}
