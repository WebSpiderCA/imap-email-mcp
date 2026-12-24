// B91: mailparser is packed inside the package, with the domutils that package.json's overrides choose, and with that range in
// the packed htmlparser2 (scripts/pack.js). The tarball that `npm run package` makes, and scripts/check-bundle.js, which CI
// and the release run on an installed copy.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FIXED_DOMUTILS, PACKED_RANGE, isFixed } from "../scripts/check-bundle.js";
import { NPM_RANGE } from "../scripts/pack.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const readJson = (...path) => JSON.parse(readFileSync(join(...path), "utf8"));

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

describe("npm run package (B91)", () => {
	// npm 10 runs `prepare` in `npm pack` even with --ignore-scripts, and the build would empty dist/ under the other tests.
	// So a copy is packed, with the packing scripts only. No hard links: on Windows npm's tar takes some for the same file.
	const script = join(ROOT, "scripts", "pack.js");
	const { packages } = readJson(ROOT, "package-lock.json");
	const tarball = "webspiderca-imap-email-mcp-" + readJson(ROOT, "package.json").version + ".tgz";
	let folder;
	let parser;
	let original;
	let files;
	let bundled;

	/** Runs an npm command in the copy. */
	function npm(command) {
		const { status, stdout, stderr } = spawnSync(`npm ${command}`, {
			cwd: folder,
			encoding: "utf8",
			shell: true,
			timeout: 60000,
			windowsHide: true,
		});
		return { status, output: stdout + stderr };
	}
	/** Packs the copy into a new folder of it, and gives the tarball's path. */
	function packInto(name) {
		mkdirSync(join(folder, name));
		const { status, output } = npm(`run package -- --pack-destination ${name}`);
		assert.equal(status, 0, output);
		return join(folder, name, tarball);
	}
	/** Runs `check` with another text in htmlparser2's package.json, or in the file given, and puts the text back. */
	function withText(text, check, file = parser) {
		const before = readFileSync(file, "utf8");
		writeFileSync(file, text);
		try {
			check();
		} finally {
			writeFileSync(file, before);
		}
	}

	before(() => {
		folder = mkdtempSync(join(tmpdir(), "bundle-test-"));
		for (const [path, { dev }] of Object.entries(packages)) {
			// The nested packages come with the one they are in.
			if (dev || !path || path.lastIndexOf("node_modules/") > 0 || !existsSync(join(ROOT, path))) continue;
			cpSync(join(ROOT, path), join(folder, path), { recursive: true });
		}
		const scripts = { package: `node "${script}"`, prepack: `node "${script}" --check` };
		writeFileSync(join(folder, "package.json"), JSON.stringify({ ...readJson(ROOT, "package.json"), scripts }));
		copyFileSync(join(ROOT, "README.md"), join(folder, "README.md"));
		parser = join(folder, "node_modules", "htmlparser2", "package.json");
		original = readFileSync(parser, "utf8");
		packInto("first");
		const { status, stderr } = spawnSync("tar", ["-xzf", tarball], { cwd: join(folder, "first"), encoding: "utf8" });
		assert.equal(status, 0, stderr);
		files = readdirSync(join(folder, "first", "package"), { recursive: true }).map((path) =>
			path.replaceAll("\\", "/"),
		);
		bundled = files.filter((path) => /(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/.test(path));
		bundled = bundled.map((path) => path.slice(0, -"/package.json".length)).sort();
	});
	after(() => rmSync(folder, { recursive: true, force: true }));

	it("packs one domutils, with the fixes", () => {
		const copies = bundled.filter((path) => basename(path) === "domutils");
		assert.equal(copies.length, 1, copies.join());
		const { version } = readJson(folder, "first", "package", copies[0], "package.json");
		assert.ok(isFixed(version), `domutils ${version}, not ${FIXED_DOMUTILS} or later`);
	});

	it("packs mailparser and what it needs, and no other package", () => {
		assert.deepEqual(bundled, mailparserTree(packages));
		// npm leaves a package that is only in devDependencies out of the tarball without a word.
		assert.deepEqual(readJson(ROOT, "package.json").bundleDependencies, ["mailparser"]);
	});

	it("packs the licence of each package in it", () => {
		const licences = files.filter((path) => /^licen[cs]e/i.test(basename(path)));
		const without = bundled.filter((path) => !licences.some((file) => file.slice(0, file.lastIndexOf("/")) === path));
		assert.deepEqual(without, []);
	});

	it("packs the range of overrides in htmlparser2, and every other byte of a bundled package as npm has it", () => {
		assert.equal(readJson(ROOT, "package.json").overrides.htmlparser2.domutils, PACKED_RANGE);
		const changed = files.filter((path) => {
			if (!path.startsWith("node_modules/")) return false;
			const [ours, theirs] = [join(folder, "first", "package", path), join(ROOT, path)];
			return statSync(ours).isFile() && !readFileSync(ours).equals(readFileSync(theirs));
		});
		assert.deepEqual(changed, ["node_modules/htmlparser2/package.json"]);
		assert.equal(
			readFileSync(join(folder, "first", "package", changed[0]), "utf8"),
			original.replace(`"domutils": "${NPM_RANGE}"`, `"domutils": "${PACKED_RANGE}"`),
		);
	});

	it("puts npm's text back, also when packing fails or an earlier run was killed, and packs the same bytes", () => {
		assert.equal(readFileSync(parser, "utf8"), original);
		const failed = npm("run package -- --pack-destination not-there");
		assert.notEqual(failed.status, 0, failed.output);
		assert.match(failed.output, /ENOENT/);
		assert.equal(readFileSync(parser, "utf8"), original);
		writeFileSync(
			parser,
			readFileSync(join(folder, "first", "package", "node_modules", "htmlparser2", "package.json")),
		);
		const second = packInto("second");
		assert.equal(readFileSync(parser, "utf8"), original);
		assert.ok(readFileSync(second).equals(readFileSync(join(folder, "first", tarball))));
	});

	it("refuses npm pack by itself, which would pack npm's range", () => {
		const { status, output } = npm("pack --dry-run");
		assert.notEqual(status, 0, output);
		assert.match(output, /Pack with `npm run package`/);
	});

	it("packs nothing, and changes nothing, when htmlparser2 or domutils isn't the one it knows", () => {
		const { dependencies, ...rest } = JSON.parse(original);
		const line = `"domutils": "${NPM_RANGE}"`;
		const utils = join(folder, "node_modules", "domutils", "package.json");
		for (const [text, reason, file] of [
			[JSON.stringify({ ...rest, dependencies, version: "12.0.0" }), /htmlparser2 is 12\.0\.0, not/],
			[original.replace(line, '"domutils": "^3.9.9"'), /asks for domutils \^3\.9\.9, not/],
			[JSON.stringify({ ...rest, dependencies: {} }), /asks for domutils undefined, not/],
			[JSON.stringify({ ...rest, dependencies }), /has its domutils line 0 times/],
			[original.replace(line, `${line}, ${line}`), /has its domutils line 2 times/],
			[JSON.stringify({ name: "domutils", version: "4.1.1" }), /domutils is 4\.1\.1, not/, utils],
		]) {
			withText(
				text,
				() => {
					mkdirSync(join(folder, "none"), { recursive: true });
					const env = { ...process.env, npm_execpath: "not-reached.js" };
					const options = { cwd: folder, env, encoding: "utf8", timeout: 60000 };
					const { status, stderr } = spawnSync(process.execPath, [script, "--pack-destination", "none"], options);
					assert.equal(status, 1, stderr);
					assert.match(stderr, reason);
					assert.deepEqual(readdirSync(join(folder, "none")), []);
					assert.equal(readFileSync(file ?? parser, "utf8"), text);
				},
				file,
			);
		}
	});
});

describe("check-bundle: the domutils an installed copy loads (B91)", () => {
	const folder = mkdtempSync(join(tmpdir(), "bundle-test-"));
	after(() => rmSync(folder, { recursive: true, force: true }));

	/** Runs the script on a made-up install: `packages` maps a folder to the version in its package.json, `range` is htmlparser2's. */
	function check(packages, range = PACKED_RANGE, installed = "ours") {
		const root = mkdtempSync(join(folder, "t-"));
		for (const [path, version] of Object.entries({ "node_modules/ours": "1.0.0", ...packages })) {
			mkdirSync(join(root, path), { recursive: true });
			const manifest = { name: basename(path), version, dependencies: { domutils: range } };
			writeFileSync(join(root, path, "package.json"), JSON.stringify(manifest));
		}
		const script = join(ROOT, "scripts", "check-bundle.js");
		const { status, stdout, stderr } = spawnSync(process.execPath, [script, join(root, "node_modules", installed)], {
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
			assert.match(output, /It must be 4\.1\.2 or a later 4\.x/);
		}
	});

	it("refuses an htmlparser2 that asks for npm's range, with which npm ci fails", () => {
		const { status, output } = check({ ...parser, [own("domutils")]: FIXED_DOMUTILS }, NPM_RANGE);
		assert.equal(status, 1, output);
		assert.match(output, /asks for domutils \^3\.2\.2, not \^4\.1\.2/);
	});

	it("refuses a folder without a package, though a folder above it has the packages", () => {
		const above = { "node_modules/mailparser": "3.0.0", "node_modules/html-to-text": "10.0.0" };
		const packages = { ...above, "node_modules/htmlparser2": "10.0.0", "node_modules/domutils": FIXED_DOMUTILS };
		assert.equal(check(packages).status, 0);
		const { status, output } = check(packages, PACKED_RANGE, "not-there");
		assert.equal(status, 1, output);
		assert.match(output, /There is no package in/);
	});

	it("fails when a package on the way isn't there", () => {
		const { status, output } = check(parser);
		assert.equal(status, 1);
		assert.match(output, /Cannot find package 'domutils'/);
	});

	it("compares versions by number, and takes no prerelease and no other major version", () => {
		for (const version of [FIXED_DOMUTILS, "4.1.10", "4.10.0"]) assert.ok(isFixed(version), version);
		for (const version of ["4.1.1", "4.0.12", "3.10.0", "4.1.2-beta.1", "4.2.0-rc.1", "5.0.0", "40.0.0"])
			assert.ok(!isFixed(version), version);
	});
});
