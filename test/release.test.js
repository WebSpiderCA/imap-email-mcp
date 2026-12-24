// B71: what a pushed tag publishes. The two scripts release.yml runs, on made-up changelogs and in small git repositories,
// and the workflow file itself: its guards, its permissions, and its publish and release steps run under bash with
// stand-ins for npm, curl, git and gh. Nothing here reaches a network.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findSection, formatNotes, joinWrapped, parsePullRequests, pinLinks } from "../scripts/changelog-section.js";
import { findProblems, getTarballName, needsApproval } from "../scripts/release-check.js";
import { BASH } from "./support/bash.ts";

const readProjectFile = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const URL_BASE = "https://github.com/Owner/some-pkg";

/** A folder of the test's own, removed after the file's tests. */
const folder = mkdtempSync(join(tmpdir(), "release-test-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const makeFolder = () => mkdtempSync(join(folder, "t-"));

const CHANGELOG = `# Changelog

## [Unreleased]

- Not out yet.

## [1.1.0] - 2026-02-03

PR [#7](${URL_BASE}/pull/7), merging [#5](${URL_BASE}/pull/5); tag [\`v1.1.0\`](${URL_BASE}/tree/v1.1.0).

**Compatibility:** nothing
is breaking (see [Quick
Start](README.md#quick-start)).

### Added

- One thing, wrapped
  over two lines, with [a file](./docs/guide.md), [a part](#fixed) and [a site](https://example.com/a).
  - A nested item.
- \`\${{ github.token }}\` and <img src=x onerror=alert(1)>.

\`\`\`text
## [1.0.0] - 2026-01-01
[left](as/it.is)
\`\`\`

## [1.0.0] - 2026-01-02

The first one.

## [0.9.0]

No date.

[Unreleased]: ${URL_BASE}/compare/v1.1.0...HEAD
[1.0.0]: ${URL_BASE}/releases/tag/v1.0.0
`;

describe("changelog-section: a release's text (B71)", () => {
	it("joins wrapped lines, pins links to the tag, and ends with the date, the commit and the pull requests", () => {
		const section = findSection(CHANGELOG, "1.1.0");
		assert.equal(section.previous, "1.0.0");
		const pullRequests = [
			{ number: 5, title: "Five" },
			{ number: 7, title: "" },
		];
		const release = { url: URL_BASE, version: "1.1.0", commit: "0123456789abcdef", pullRequests };
		assert.equal(
			formatNotes(section, release),
			`**Compatibility:** nothing is breaking (see [Quick Start](${URL_BASE}/blob/v1.1.0/README.md#quick-start)).

### Added

- One thing, wrapped over two lines, with [a file](${URL_BASE}/blob/v1.1.0/docs/guide.md), [a part](${URL_BASE}/blob/v1.1.0/CHANGELOG.md#fixed) and [a site](https://example.com/a).
  - A nested item.
- \`\${{ github.token }}\` and <img src=x onerror=alert(1)>.

\`\`\`text
## [1.0.0] - 2026-01-01
[left](as/it.is)
\`\`\`

Released 2026-02-03 on \`01234567\`.

## Pull requests (2)

- #5 Five
- #7
`,
		);
		assert.doesNotMatch(formatNotes(section, { ...release, pullRequests: [] }), /Pull requests/);
	});

	it("gives the last version without the link definitions below it, from a file with CRLF too", () => {
		const text = CHANGELOG.replace("## [0.9.0]\n\nNo date.\n\n", "").replaceAll("\n", "\r\n");
		assert.deepEqual(findSection(text, "1.0.0"), { date: "2026-01-02", text: "The first one.", previous: null });
	});

	it("refuses a version that is missing, has no date, is there twice, or says nothing", () => {
		for (const version of ["2.0.0", "0.9.0", "Unreleased", "1.1", ".*"]) {
			assert.throws(() => findSection(CHANGELOG, version), /has 0 headings/, version);
		}
		const twice = `${CHANGELOG}\n## [1.1.0] - 2026-02-04\n\nAgain.\n`;
		assert.throws(() => findSection(twice, "1.1.0"), /has 2 headings/);
		const empty = CHANGELOG.replace("The first one.", "");
		assert.throws(() => findSection(empty, "1.0.0"), /section for 1\.0\.0 is empty/);
	});

	it("leaves tables, headings, quotes, numbered items and code as they are", () => {
		const text = "### A\ntext\nmore\n| a |\n| b |\n> q\n1. one\n   still one\n2. two\n~~~\nx\ny\n~~~\nend\nof it";
		const joined = "### A\ntext more\n| a |\n| b |\n> q\n1. one still one\n2. two\n~~~\nx\ny\n~~~\nend of it";
		assert.equal(joinWrapped(text), joined);
	});

	it("keeps rules, underlined headings and a code block that shows another fence", () => {
		const text = "a\nb\n---\nc\nd\n\nTitle\n===\ne\nf\n* * *\ng\n````md\n```\nx\ny\n````\nh\ni";
		assert.equal(joinWrapped(text), "a b\n---\nc d\n\nTitle\n===\ne f\n* * *\ng\n````md\n```\nx\ny\n````\nh i");
	});

	it("pins a link that has a title, and leaves full addresses alone", () => {
		const text = '[a](a.md "A title") [b](//example.com/b) [c](mailto:c@example.com)';
		assert.equal(pinLinks(text, "x/"), '[a](x/a.md "A title") [b](//example.com/b) [c](mailto:c@example.com)');
	});

	it("reads the pull requests from GitHub's merge commits only, by number", () => {
		const messages = [
			"Merge pull request #12 from o/b\n\nTwelve (#3)\n\nMore.\n",
			"B1: merge b2 (#4)\n\n# Conflicts:",
			"Merge pull request #9 from o/a\n",
			"",
		];
		assert.deepEqual(parsePullRequests(messages), [
			{ number: 9, title: "" },
			{ number: 12, title: "Twelve (#3)" },
		]);
	});

	it("finds every version of this repository's CHANGELOG.md, with no relative link left", () => {
		const changelog = readProjectFile("CHANGELOG.md");
		const versions = [...changelog.matchAll(/^## \[(\d[^\]]*)\]/gm)].map((match) => match[1]);
		assert.ok(versions.length >= 6, versions.join());
		for (const version of versions) {
			const { text } = findSection(changelog, version);
			assert.doesNotMatch(pinLinks(joinWrapped(text), `${URL_BASE}/`), /\]\((?!https:)/, version);
		}
	});
});

const MANIFEST = {
	name: "@owner/some-pkg",
	version: "1.1.0",
	publishConfig: { access: "public" },
	repository: { type: "git", url: "git+https://github.com/Owner/some-pkg.git" },
};

describe("release-check: what stops a release (B71)", () => {
	const good = {
		manifest: MANIFEST,
		tag: "v1.1.0",
		repository: "Owner/some-pkg",
		isOnMain: true,
		isApprovalNeeded: true,
	};

	it("lets the right tag through", () => assert.deepEqual(findProblems(good), []));

	const withManifest = (changes) => ({ manifest: { ...MANIFEST, ...changes } });
	for (const [what, change, reason] of [
		["another version's tag", { tag: "v1.1.1" }, /^The tag is "v1\.1\.1"/],
		["a tag without its v", { tag: "1.1.0" }, /^The tag is/],
		["a tag with shell characters", { tag: "v1.1.0$(id)" }, /^The tag is "v1\.1\.0\$\(id\)"/],
		["no tag", { tag: "" }, /^The tag is ""/],
		["a commit that isn't on main", { isOnMain: false }, /not on main/],
		["the name without its scope", withManifest({ name: "some-pkg" }), /not "@owner\/some-pkg"/],
		["another scope", withManifest({ name: "@other/some-pkg" }), /not "@owner\/some-pkg"/],
		["no publishConfig", withManifest({ publishConfig: undefined }), /publishConfig/],
		["restricted access", withManifest({ publishConfig: { access: "restricted" } }), /publishConfig/],
		["another repository", withManifest({ repository: { url: "git+https://github.com/x/y.git" } }), /repository\.url/],
		["an environment that asks nobody", { isApprovalNeeded: false }, /environment npm/],
	]) {
		it(`refuses ${what}`, () => {
			const problems = findProblems({ ...good, ...change });
			assert.equal(problems.length, 1, problems.join("\n"));
			assert.match(problems[0], reason);
		});
	}

	it("knows that a person is asked only when the npm environment names a reviewer", () => {
		const reviewed = { type: "required_reviewers", reviewers: [{ type: "User", reviewer: { login: "someone" } }] };
		const wait = { type: "wait_timer", wait_timer: 30 };
		assert.equal(needsApproval([{ name: "other" }, { name: "npm", protection_rules: [wait, reviewed] }]), true);
		for (const environments of [
			[],
			[{ name: "npm" }],
			[{ name: "npm", protection_rules: [wait] }],
			[{ name: "npm", protection_rules: [{ ...reviewed, reviewers: [] }] }],
			[
				{ name: "npm", protection_rules: [] },
				{ name: "other", protection_rules: [reviewed] },
			],
		]) {
			assert.equal(needsApproval(environments), false, JSON.stringify(environments));
		}
	});

	it("names the tarball as npm pack does", () => {
		assert.equal(getTarballName(MANIFEST), "owner-some-pkg-1.1.0.tgz");
		assert.equal(getTarballName({ name: "some-pkg", version: "1.1.0" }), "some-pkg-1.1.0.tgz");
	});
});

/** Runs git in a folder, with an identity and without the developer's own settings. */
function git(cwd, ...args) {
	const identity = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"];
	const env = { ...process.env, GIT_CONFIG_GLOBAL: join(folder, "none"), GIT_CONFIG_NOSYSTEM: "1" };
	return execFileSync("git", [...identity, ...args], { cwd, env, encoding: "utf8" }).trim();
}

/** Runs a script of scripts/ in a folder; `outputs` is what it wrote to GITHUB_OUTPUT (null: nothing). */
function runScript(cwd, name, args, env = {}) {
	const outputs = join(makeFolder(), "outputs");
	const script = fileURLToPath(new URL(`../scripts/${name}`, import.meta.url));
	const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], {
		cwd,
		env: { ...process.env, RELEASE_TAG: "", ENVIRONMENTS_FILE: "", GITHUB_OUTPUT: outputs, ...env },
		encoding: "utf8",
		timeout: 60000,
	});
	return { status, stdout, stderr, outputs: existsSync(outputs) ? readFileSync(outputs, "utf8") : null };
}

describe("the release scripts in a repository (B71)", () => {
	const cwd = makeFolder();
	git(cwd, "init", "--quiet", "--initial-branch=main");
	writeFileSync(join(cwd, "package.json"), JSON.stringify(MANIFEST));
	writeFileSync(join(cwd, "CHANGELOG.md"), CHANGELOG);
	git(cwd, "add", ".");
	git(cwd, "commit", "--quiet", "-m", "first");
	git(cwd, "tag", "v1.0.0");
	git(cwd, "switch", "--quiet", "-c", "topic");
	git(cwd, "commit", "--quiet", "--allow-empty", "-m", "work");
	git(cwd, "switch", "--quiet", "main");
	git(cwd, "merge", "--quiet", "--no-ff", "topic", "-m", "Merge pull request #5 from Owner/topic", "-m", "Five");
	const merged = git(cwd, "rev-parse", "HEAD");
	git(cwd, "update-ref", "refs/remotes/origin/main", merged);
	const env = { GITHUB_REPOSITORY: "Owner/some-pkg" };
	const environmentsFile = join(makeFolder(), "environments.json");
	const rules = [{ type: "required_reviewers", reviewers: [{ type: "User" }] }];
	writeFileSync(environmentsFile, JSON.stringify({ environments: [{ name: "npm", protection_rules: rules }] }));
	const release = { ...env, RELEASE_TAG: "v1.1.0", ENVIRONMENTS_FILE: environmentsFile };

	it("changelog-section lists what was merged since the version before, and says when it can't", () => {
		const { status, stdout } = runScript(cwd, "changelog-section.js", ["1.1.0"]);
		assert.equal(status, 0);
		assert.ok(stdout.endsWith(`on \`${merged.slice(0, 8)}\`.\n\n## Pull requests (1)\n\n- #5 Five\n`), stdout);
		const oldest = runScript(cwd, "changelog-section.js", ["1.0.0"]);
		assert.equal(oldest.status, 0);
		assert.doesNotMatch(oldest.stdout, /Pull requests/);
		assert.match(oldest.stderr, /not listed/);
		const missing = runScript(cwd, "changelog-section.js", ["3.0.0"]);
		assert.deepEqual([missing.status, missing.stdout], [1, ""]);
	});

	it("release-check hands on the name, version, commit and files of a tag on main", () => {
		const { status, outputs, stdout } = runScript(cwd, "release-check.js", [], release);
		assert.equal(status, 0, stdout);
		const files = "tarball=owner-some-pkg-1.1.0.tgz\nsbom=owner-some-pkg-1.1.0.spdx.json\n";
		assert.equal(outputs, `name=@owner/some-pkg\nversion=1.1.0\ncommit=${merged}\n${files}`);
	});

	it("release-check refuses a tag while nobody has to approve publishing", () => {
		const { status, outputs, stdout } = runScript(cwd, "release-check.js", [], { ...release, ENVIRONMENTS_FILE: "" });
		assert.deepEqual([status, outputs], [1, null]);
		assert.match(stdout, /refused:\n- The GitHub environment npm[^\n]*\n$/);
	});

	it("release-check refuses a tag on a commit that isn't on main; a dry run there only says so", (t) => {
		git(cwd, "commit", "--quiet", "--allow-empty", "-m", "not on main");
		t.after(() => git(cwd, "reset", "--quiet", "--hard", merged));
		const refused = runScript(cwd, "release-check.js", [], release);
		assert.deepEqual([refused.status, refused.outputs], [1, null]);
		assert.match(refused.stdout, /- The commit is not on main\./);
		const dry = runScript(cwd, "release-check.js", [], env);
		assert.equal(dry.status, 0);
		assert.match(dry.stdout, /a dry run[^]*- The commit is not on main\./);
		assert.match(dry.outputs, /^version=1\.1\.0$/m);
	});

	it("release-check refuses, in a dry run too, a version without a section and a name that isn't one", (t) => {
		t.after(() => writeFileSync(join(cwd, "package.json"), JSON.stringify(MANIFEST)));
		for (const change of [{ version: "3.0.0" }, { version: "1.1.0-rc.1" }, { name: "x\nversion=9.9.9" }]) {
			writeFileSync(join(cwd, "package.json"), JSON.stringify({ ...MANIFEST, ...change }));
			const { status, outputs } = runScript(cwd, "release-check.js", [], env);
			assert.deepEqual([status, outputs], [1, null], JSON.stringify(change));
		}
	});
});

const WORKFLOW = readProjectFile(".github/workflows/release.yml");

/** Each job's text in the workflow, by its id. */
const JOBS = new Map(
	WORKFLOW.slice(WORKFLOW.indexOf("\njobs:\n"))
		.split(/\n(?= {2}[a-z]+:\n)/)
		.slice(1)
		.map((text) => [text.trim().split(":")[0], text]),
);

/** The shell scripts of a text's `run: |` blocks. */
const scriptsOf = (text) =>
	[...text.matchAll(/^( +)run: \|\n((?:\1 {2}.*\n|\n)+)/gm)].map(([, indent, script]) =>
		script.replaceAll(new RegExp(`^${indent} {2}`, "gm"), ""),
	);

/** A named step's shell script. */
function stepScript(job, name) {
	const step = JOBS.get(job)
		.split(/\n(?= {6}- )/)
		.find((text) => text.includes(`- name: ${name}\n`));
	assert.ok(step, `${job} has a step "${name}"`);
	return scriptsOf(`${step}\n`)[0];
}

/** A job's permissions, as `key: value` lines. */
const permissionsOf = (job) =>
	JOBS.get(job)
		.match(/\n {4}permissions:\n((?: {6}.*\n)+)/)[1]
		.trim()
		.split("\n")
		.map((line) => line.replace(/#.*/, "").trim());

/** A GitHub expression as a function of `github`: ==, &&, || and startsWith mean the same in JavaScript for these strings. */
function evaluator(expression) {
	const evaluate = new Function("github", "startsWith", `return ${expression}`);
	return (github) => evaluate(github, (text, start) => text.startsWith(start));
}

describe("release.yml (B71)", () => {
	it("gives each job only what it needs, and a dry run's jobs nothing to write with", () => {
		assert.deepEqual([...JOBS.keys()], ["check", "build", "publish", "release"]);
		assert.match(WORKFLOW, /\npermissions: \{\}\n/);
		assert.deepEqual(permissionsOf("check"), ["contents: read", "actions: read"]);
		assert.deepEqual(permissionsOf("build"), ["contents: read"]);
		assert.deepEqual(permissionsOf("publish"), ["id-token: write"]);
		assert.deepEqual(permissionsOf("release"), ["contents: write", "id-token: write", "attestations: write"]);
	});

	it("publishes and releases only for a pushed tag that starts with v", () => {
		const push = { event_name: "push", ref_type: "tag", ref: "refs/tags/v1.1.0" };
		for (const job of ["publish", "release"]) {
			const evaluate = evaluator(JOBS.get(job).match(/\n {4}if: (.*)\n/)[1]);
			assert.equal(evaluate(push), true, job);
			for (const change of [
				{ event_name: "workflow_dispatch" },
				{ event_name: "pull_request", ref_type: "branch", ref: "refs/pull/1/merge" },
				{ ref_type: "branch", ref: "refs/heads/v1.1.0" },
				{ ref_type: "branch", ref: "refs/heads/main" },
				{ ref: "refs/tags/x1.1.0" },
			]) {
				assert.equal(evaluate({ ...push, ...change }), false, `${job}: ${JSON.stringify(change)}`);
			}
		}
	});

	it("takes a tag's name, and the npm environment, only for a pushed tag", () => {
		const tag = evaluator(WORKFLOW.match(/RELEASE_TAG: \$\{\{ (.*) \}\}/)[1]);
		const push = { event_name: "push", ref_type: "tag", ref_name: "v1.1.0" };
		assert.equal(tag(push), "v1.1.0");
		assert.equal(tag({ ...push, event_name: "workflow_dispatch" }), "");
		assert.equal(tag({ ...push, ref_type: "branch" }), "");
		const environment = evaluator(JOBS.get("publish").match(/\n {4}environment: \$\{\{ (.*) \}\}/)[1]);
		assert.deepEqual([environment(push), environment({ ...push, ref_type: "branch" })], ["npm", ""]);
	});

	it("puts no expression into a shell script, and pins every action to a commit", () => {
		const scripts = scriptsOf(WORKFLOW);
		assert.ok(scripts.length >= 7);
		for (const script of scripts) assert.doesNotMatch(script, /\$\{\{/);
		for (const [line] of WORKFLOW.matchAll(/run: [^|].*/g)) assert.doesNotMatch(line, /\$\{\{/);
		const uses = [...WORKFLOW.matchAll(/uses: (.*)/g)].map((match) => match[1]);
		assert.ok(uses.length >= 10);
		for (const action of uses) assert.match(action, /^actions\/[a-z-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
	});

	it("starts a dry run when a script changes that it runs, or that one of those imports", () => {
		const { scripts } = JSON.parse(readProjectFile("package.json"));
		const named = (text) => [...text.matchAll(/node (scripts\/[\w-]+\.js)/g)].map((match) => match[1]);
		const used = new Set([...named([...scriptsOf(WORKFLOW)].join("\n")), ...named(scripts.package)]);
		for (const [, line] of WORKFLOW.matchAll(/run: (node .*)/g)) named(line).forEach((name) => used.add(name));
		// A Set's loop also reaches what is added while it runs.
		for (const name of used) {
			for (const [, file] of readProjectFile(name).matchAll(/from "\.\/([\w-]+\.js)"/g)) used.add(`scripts/${file}`);
		}
		assert.ok(used.size >= 5, [...used].join());
		const paths = WORKFLOW.match(/\n {4}paths:\n((?: {6}- .*\n)+)/)[1];
		assert.deepEqual([...paths.matchAll(/- (scripts\/.*)/g)].map((match) => match[1]).sort(), [...used].sort());
	});

	it("packs with npm run package, which changes the packed htmlparser2 (B91)", () => {
		assert.match(JOBS.get("build"), /\n {10}npm run package\n/);
		for (const text of [WORKFLOW, readProjectFile(".github/workflows/ci.yml")])
			assert.doesNotMatch(text, /^ *npm pack/m);
	});

	it("has no checkout, install, cache or project script in the jobs that can publish", () => {
		for (const job of ["publish", "release"]) {
			assert.doesNotMatch(JOBS.get(job), /checkout@|npm (?:ci|install|run|pack)|npx|scripts\/|cache: npm/, job);
		}
		assert.doesNotMatch(WORKFLOW, /cache: npm/);
	});
});

describe("write-sbom (B91)", () => {
	const script = fileURLToPath(new URL("../scripts/write-sbom.js", import.meta.url));
	const lock = JSON.parse(readProjectFile("package-lock.json"));

	/** Runs the script in a folder with this project's package.json and the lock file given. */
	function write(lockfile) {
		const cwd = makeFolder();
		writeFileSync(join(cwd, "package.json"), readProjectFile("package.json"));
		writeFileSync(join(cwd, "package-lock.json"), JSON.stringify(lockfile));
		const { status, stderr } = spawnSync(process.execPath, [script, "sbom.json"], {
			cwd,
			encoding: "utf8",
			timeout: 60000,
			windowsHide: true,
		});
		return { status, stderr, file: join(cwd, "sbom.json"), manifest: readFileSync(join(cwd, "package.json"), "utf8") };
	}

	it("names every package an install brings, also one that a development package needs, and says which are packed inside", () => {
		assert.match(JOBS.get("check"), /\n {10}node scripts\/write-sbom\.js "release-text\/\$SBOM"\n/);
		const { status, stderr, file, manifest } = write(lock);
		assert.equal(status, 0, stderr);
		assert.equal(manifest, readProjectFile("package.json"));
		const [own, ...packages] = JSON.parse(readFileSync(file, "utf8")).packages;
		assert.equal(own.name, lock.name);
		const installed = Object.entries(lock.packages).filter(([path, { dev }]) => path && !dev);
		const idOf = ([path, { version }]) => `${path.split("node_modules/").at(-1)}@${version}`;
		const sbomId = ({ name, versionInfo }) => `${name}@${versionInfo}`;
		assert.deepEqual([...new Set(packages.map(sbomId))].sort(), [...new Set(installed.map(idOf))].sort());
		assert.ok(packages.some(({ name }) => name === "nodemailer"));
		assert.deepEqual(
			[...new Set(packages.filter(({ comment }) => comment?.startsWith("Packed inside")).map(sbomId))].sort(),
			[...new Set(installed.filter(([, { inBundle }]) => inBundle).map(idOf))].sort(),
		);
		const changed = packages.filter(({ comment }) => /asks for domutils \^4\.1\.2, not \^3\.2\.2/.test(comment));
		assert.deepEqual(
			changed.map(({ name }) => name),
			["htmlparser2"],
		);
	});

	it("writes none when npm's differs from the lock file", () => {
		// Marked as npm marks a development package, it isn't expected; but the server needs it, so npm lists it.
		const packages = { ...lock.packages };
		packages["node_modules/imapflow"] = { ...packages["node_modules/imapflow"], dev: true };
		const { status, stderr, file } = write({ ...lock, packages });
		assert.equal(status, 1);
		assert.match(stderr, /The SBOM isn't what package-lock\.json installs: with imapflow@/);
		assert.equal(existsSync(file), false);
	});
});

const TARBALL = "owner-some-pkg-1.1.0.tgz";
const SBOM = "owner-some-pkg-1.1.0.spdx.json";
const hash = (algorithm, text, encoding) => createHash(algorithm).update(text).digest(encoding);

/**
 * Runs a step's script as GitHub does, in a folder whose release/ holds `files`, with stand-ins for npm, curl, git and gh:
 * each call of npm and gh goes to calls.txt, gh answers from GH_DRAFTS (one line per release of the tag, or "broken"), curl
 * only for the version's own address, and git gives the annotated tag's two lines, the second from TAGGED.
 */
function runStep(script, env = {}, files = [TARBALL, SBOM, "notes.md"]) {
	const cwd = makeFolder();
	mkdirSync(join(cwd, "release"));
	for (const file of files) writeFileSync(join(cwd, "release", file), `the ${file}`);
	const standIns = `
		npm() { echo "npm $*" >> ../calls.txt; }
		curl() {
			[[ "$*" == *' https://registry.npmjs.org/@owner%2fsome-pkg/1.1.0' ]] || return 9
			while [[ "$1" != --output ]]; do shift; done
			printf '%s' "$REGISTRY_BODY" > "$2"
			printf '%s' "$REGISTRY_STATUS"
		}
		git() {
			[[ "$*" == 'ls-remote https://github.com/Owner/some-pkg refs/tags/v1.1.0 refs/tags/v1.1.0^{}' ]] || return 9
			if [[ -n "$TAGGED" ]]; then printf '%s\\t%s\\n' 123 refs/tags/v1.1.0 "$TAGGED" 'refs/tags/v1.1.0^{}'; fi
		}
		gh() {
			echo "gh $*" >> ../calls.txt
			if [[ "$2" == view ]]; then echo "$ASSETS"; fi
			if [[ "$1" != api ]]; then return; fi
			if [[ "$GH_DRAFTS" == broken ]]; then echo 'HTTP 502' >&2; return 1; fi
			if [[ -n "$GH_DRAFTS" ]]; then echo "$GH_DRAFTS"; fi
		}
	`;
	writeFileSync(join(cwd, "step.sh"), `${standIns}\n${script}`);
	const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"));
	const { status, stdout, stderr } = spawnSync(BASH, ["--noprofile", "--norc", "-eo", "pipefail", "step.sh"], {
		cwd,
		env: {
			...inherited,
			PATH: [dirname(BASH), dirname(process.execPath), process.env.PATH].join(delimiter),
			GITHUB_EVENT_NAME: "push",
			GITHUB_REF: "refs/tags/v1.1.0",
			GITHUB_REPOSITORY: "Owner/some-pkg",
			GITHUB_OUTPUT: "../outputs.txt",
			RUNNER_TEMP: "..",
			NAME: "@owner/some-pkg",
			VERSION: "1.1.0",
			COMMIT: "abc",
			TAGGED: "abc",
			TARBALL,
			SBOM,
			SHA256: hash("sha256", `the ${TARBALL}`, "hex"),
			TARBALL_SHA256: hash("sha256", `the ${TARBALL}`, "hex"),
			SBOM_SHA256: hash("sha256", `the ${SBOM}`, "hex"),
			NOTES_SHA256: hash("sha256", "the notes.md", "hex"),
			...env,
		},
		encoding: "utf8",
		timeout: 60000,
		windowsHide: true,
	});
	const read = (file) => (existsSync(join(cwd, file)) ? readFileSync(join(cwd, file), "utf8").trim().split("\n") : []);
	return { status, output: stdout + stderr, calls: read("calls.txt"), outputs: read("outputs.txt") };
}

/** Runs that aren't the pushed tag v1.1.0. */
const OTHER_RUNS = [
	{ GITHUB_EVENT_NAME: "workflow_dispatch" },
	{ GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: "refs/pull/1/merge" },
	{ GITHUB_REF: "refs/heads/v1.1.0" },
	{ GITHUB_REF: "refs/tags/v1.1.1" },
];

describe("release.yml's steps, with stand-ins for its programs (B71)", { skip: !BASH && "no bash found" }, () => {
	const publish = stepScript("publish", "publish the tarball, unless npm has it already");
	const check = stepScript("release", "check the files, the tag, and whether the release exists");
	const make = stepScript("release", "make the GitHub Release, or finish it");
	const runPublish = (env, files = [TARBALL]) => runStep(publish, env, files);
	const integrity = (text) => JSON.stringify({ dist: { integrity: `sha512-${hash("sha512", text, "base64")}` } });

	it("publishes the tarball when npm doesn't have the version", () => {
		const { status, output, calls } = runPublish({ REGISTRY_STATUS: "404", REGISTRY_BODY: '"Not Found"' });
		assert.equal(status, 0, output);
		assert.deepEqual(calls, [`npm publish ./${TARBALL} --ignore-scripts --loglevel=verbose`]);
	});

	it("publishes nothing outside the pushed tag, when the tarball isn't the one built, or when the tag has moved or gone", () => {
		for (const env of [
			...OTHER_RUNS,
			{ SHA256: hash("sha256", "another", "hex") },
			{ SHA256: "" },
			{ TAGGED: "def" },
			{ TAGGED: "" },
		]) {
			const { status, calls } = runPublish({ REGISTRY_STATUS: "404", ...env });
			assert.notEqual(status, 0, JSON.stringify(env));
			assert.deepEqual(calls, [], JSON.stringify(env));
		}
	});

	it("publishes nothing when the artifact holds another file, such as an .npmrc", () => {
		const { status, output, calls } = runPublish({ REGISTRY_STATUS: "404" }, [TARBALL, ".npmrc"]);
		assert.deepEqual([status, calls], [1, []]);
		assert.match(output, /doesn't hold owner-some-pkg-1\.1\.0\.tgz alone/);
	});

	it("goes on when npm has this tarball, and stops when it has another or doesn't say", () => {
		const same = runPublish({ REGISTRY_STATUS: "200", REGISTRY_BODY: integrity(`the ${TARBALL}`) });
		assert.equal(same.status, 0, same.output);
		assert.match(same.output, /npm already has this tarball/);
		const other = runPublish({ REGISTRY_STATUS: "200", REGISTRY_BODY: integrity("another") });
		assert.match(other.output, /npm has another tarball/);
		const broken = runPublish({ REGISTRY_STATUS: "503" });
		assert.match(broken.output, /answered 503/);
		assert.deepEqual([other.status, broken.status], [1, 1]);
		assert.deepEqual([...same.calls, ...other.calls, ...broken.calls], []);
	});

	it("says whether the release exists, once the files and the tag are right", () => {
		for (const [drafts, draft] of [
			["", "none"],
			["true", "true"],
			["false", "false"],
			["true\nfalse", "false"],
		]) {
			const { status, output, outputs, calls } = runStep(check, { GH_DRAFTS: drafts });
			assert.equal(status, 0, output);
			assert.deepEqual(outputs, [`draft=${draft}`]);
			assert.match(calls.join(), /repos\/Owner\/some-pkg\/releases.*\.tag_name == "v1\.1\.0"/);
		}
		const wrong = [
			...OTHER_RUNS,
			{ SBOM_SHA256: "0" },
			{ NOTES_SHA256: "0".repeat(64) },
			{ TAGGED: "def" },
			{ TAGGED: "" },
		];
		for (const env of [...wrong, { GH_DRAFTS: "broken" }]) {
			const { status, outputs } = runStep(check, env);
			assert.notEqual(status, 0, JSON.stringify(env));
			assert.deepEqual(outputs, [], JSON.stringify(env));
		}
	});

	it("makes the release, finishes a draft, and leaves a finished one alone", () => {
		const text = "--verify-tag --title Version 1.1.0 --notes-file notes.md";
		const none = runStep(make, { DRAFT: "none" });
		assert.equal(none.status, 0, none.output);
		assert.deepEqual(none.calls, [`gh release create v1.1.0 ${TARBALL} ${SBOM} ${text}`]);
		const draft = runStep(make, { DRAFT: "true" });
		assert.equal(draft.status, 0, draft.output);
		assert.deepEqual(draft.calls, [
			`gh release upload v1.1.0 ${TARBALL} ${SBOM} --clobber`,
			`gh release edit v1.1.0 ${text} --draft=false`,
		]);
		const asset = `sha256:${hash("sha256", `the ${TARBALL}`, "hex")} ${TARBALL}`;
		const done = runStep(make, { DRAFT: "false", ASSETS: `sha256:0 ${SBOM}\n${asset}` });
		assert.equal(done.status, 0, done.output);
		const other = runStep(make, { DRAFT: "false", ASSETS: `sha256:0 ${TARBALL}` });
		assert.equal(other.status, 1);
		assert.equal(runStep(make, { DRAFT: "" }).status, 1);
		for (const { calls } of [done, other]) assert.ok(calls.length === 1 && calls[0].startsWith("gh release view"));
	});
});
