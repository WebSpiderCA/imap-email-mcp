// B91: mailparser is packed inside the package, with the domutils that package.json's overrides choose. What npm pack would
// put in the tarball, read from its own list, and scripts/check-bundle.js, which CI and the release run on an installed copy.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import {
	copyFileSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FIXED_DOMUTILS, isFixed } from "../scripts/check-bundle.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const readJson = (...path) => JSON.parse(readFileSync(join(...path), "utf8"));

/** Copies a folder by hard links, leaving out a copy an earlier run left in it. */
function linkFolder(from, to, prefix) {
	mkdirSync(to);
	for (const entry of readdirSync(from, { withFileTypes: true })) {
		const [source, target] = [join(from, entry.name), join(to, entry.name)];
		if (entry.name.startsWith(prefix)) continue;
		if (entry.isDirectory()) linkFolder(source, target, prefix);
		// .bin's entries are symlinks on Linux and macOS, and no package needs them here.
		else if (entry.isFile()) linkSync(source, target);
	}
}

/** The lock file's packages that mailparser needs, itself included, each found as Node looks a package up. */
function mailparserTree(packages) {
	const found = new Set();
	const add = (path) => {
		if (found.has(path)) return;
		found.add(path);
		for (const name of Object.keys(packages[path].dependencies ?? {})) {
			let folder = `${path}/`;
			while (!packages[`${folder}node_modules/${name}`]) {
				assert.notEqual(folder, "", `${name}, which ${path} needs, is in the lock file`);
				folder = folder.slice(0, folder.lastIndexOf("node_modules/", folder.length - 2));
			}
			add(`${folder}node_modules/${name}`);
		}
	};
	add("node_modules/mailparser");
	return [...found].sort();
}

describe("the packed tarball (B91)", () => {
	// npm 10 runs `prepare` in `npm pack` even with --ignore-scripts, and the build would empty dist/ under the other tests.
	// So a copy without scripts is packed. It is in node_modules, on the same disk, for the hard links.
	const prefix = ".bundle-test-";
	let folder;
	let files;
	let bundled;

	before(() => {
		folder = mkdtempSync(join(ROOT, "node_modules", prefix));
		linkFolder(join(ROOT, "node_modules"), join(folder, "node_modules"), prefix);
		writeFileSync(join(folder, "package.json"), JSON.stringify({ ...readJson(ROOT, "package.json"), scripts: {} }));
		copyFileSync(join(ROOT, "README.md"), join(folder, "README.md"));
		const output = execSync("npm pack --dry-run --json --offline", {
			cwd: folder,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: 60000,
		});
		// npm 10 and 11 print a list of packages, npm 12 an object by name.
		[{ files }] = Object.values(JSON.parse(output));
		files = files.map(({ path }) => path);
		bundled = files.filter((path) => /(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/.test(path));
		bundled = bundled.map((path) => path.slice(0, -"/package.json".length)).sort();
	});
	after(() => rmSync(folder, { recursive: true, force: true }));

	it("holds one domutils, with the fixes", () => {
		const copies = bundled.filter((path) => basename(path) === "domutils");
		assert.equal(copies.length, 1, copies.join());
		const { version } = readJson(folder, copies[0], "package.json");
		assert.ok(isFixed(version), `domutils ${version}, not ${FIXED_DOMUTILS} or later`);
	});

	it("holds mailparser and what it needs, and no other package", () => {
		assert.deepEqual(bundled, mailparserTree(readJson(ROOT, "package-lock.json").packages));
		// npm leaves a package that is only in devDependencies out of the tarball without a word.
		assert.deepEqual(readJson(ROOT, "package.json").bundleDependencies, ["mailparser"]);
	});

	it("holds the licence of each package in it", () => {
		const licences = files.filter((path) => /^licen[cs]e/i.test(basename(path)));
		const without = bundled.filter((path) => !licences.some((file) => file.slice(0, file.lastIndexOf("/")) === path));
		assert.deepEqual(without, []);
	});
});

describe("check-bundle: the domutils an installed copy loads (B91)", () => {
	const folder = mkdtempSync(join(tmpdir(), "bundle-test-"));
	after(() => rmSync(folder, { recursive: true, force: true }));

	/** Runs the script on a made-up install: `packages` maps a folder to the version in its package.json. */
	function check(packages) {
		const root = mkdtempSync(join(folder, "t-"));
		for (const [path, version] of Object.entries({ "node_modules/ours": "1.0.0", ...packages })) {
			mkdirSync(join(root, path), { recursive: true });
			writeFileSync(join(root, path, "package.json"), JSON.stringify({ name: basename(path), version }));
		}
		const script = join(ROOT, "scripts", "check-bundle.js");
		const { status, stdout, stderr } = spawnSync(process.execPath, [script, join(root, "node_modules", "ours")], {
			encoding: "utf8",
			timeout: 60000,
		});
		return { status, output: stdout + stderr };
	}
	const own = (name) => `node_modules/ours/node_modules/${name}`;
	const parser = { [own("mailparser")]: "3.0.0", [own("html-to-text")]: "10.0.0", [own("htmlparser2")]: "10.0.0" };

	it("takes the fixed one, whatever other copies there are that the server doesn't load", () => {
		const others = { "node_modules/domutils": "3.2.2", [`${own("mailparser")}/node_modules/domutils`]: "3.2.2" };
		const { status, output } = check({ ...parser, ...others, [own("domutils")]: FIXED_DOMUTILS });
		assert.equal(status, 0, output);
	});

	it("refuses an old one, packed, installed beside the package, or on one of the two ways only", () => {
		for (const packages of [
			{ [own("domutils")]: "4.0.2" },
			{ "node_modules/domutils": "3.2.2" },
			{
				[own("domutils")]: FIXED_DOMUTILS,
				[`${own("html-to-text")}/node_modules/htmlparser2`]: "10.0.0",
				[`${own("html-to-text")}/node_modules/domutils`]: "3.2.2",
			},
		]) {
			const { status, output } = check({ ...parser, ...packages });
			assert.equal(status, 1, output);
			assert.match(output, /It must be 4\.1\.2 or later/);
		}
	});

	it("fails when a package on the way isn't there", () => {
		const { status, output } = check(parser);
		assert.equal(status, 1);
		assert.match(output, /Cannot find package 'domutils'/);
	});

	it("compares versions by number", () => {
		for (const version of [FIXED_DOMUTILS, "4.1.10", "4.10.0", "10.0.0"]) assert.ok(isFixed(version), version);
		for (const version of ["4.1.1", "4.0.12", "3.10.0"]) assert.ok(!isFixed(version), version);
	});
});
