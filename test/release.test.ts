// B71: what a pushed tag publishes. The two scripts release.yml runs, on made-up changelogs and in small git repositories,
// and the workflow file itself: its guards, its permissions, and its publish and release steps run under bash with
// stand-ins for npm, curl, git and gh. Its SBOM is written by npm itself, from the lock file. Nothing here reaches a network.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findSection, formatNotes, joinWrapped, parsePullRequests, pinLinks } from "../scripts/changelog-section.js";
import { findProblems, getTarballName, goesToNpm, needsApproval } from "../scripts/release-check.js";
import { BASH } from "./support/bash.ts";

/** package.json, as far as the release check reads it. */
type PackageManifest = {
	name: string;
	version: string;
	private?: boolean;
	publishConfig?: { access: string } | undefined;
	repository: { type?: string; url: string };
};

/** What release.yml's expressions read of GitHub's `github`. */
type GithubContext = { event_name: string; ref_type: string; ref?: string; ref_name?: string };

/** What they read of a job that they need: its result, and check's answer to whether npm gets the package. */
type NeededJob = { result: string; outputs: { publish?: string } };

/** What they read of the run besides `github`. */
type RunState = { needs?: Record<"check" | "build" | "publish", NeededJob>; isCancelled?: boolean };

/** What a step's script did (runStep). */
type StepResult = { status: number | null; output: string; calls: string[]; outputs: string[] };

const readProjectFile = (path: string): string =>
	readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const URL_BASE = "https://github.com/Owner/some-pkg";

/** A folder of the test's own, removed after the file's tests. */
const folder = mkdtempSync(join(tmpdir(), "release-test-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const makeFolder = (): string => mkdtempSync(join(folder, "t-"));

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

	it("gives a version that has no date yet without one, and its text says so", () => {
		const section = findSection(CHANGELOG, "0.9.0");
		assert.deepEqual(section, { date: null, text: "No date.", previous: null });
		const release = { url: URL_BASE, version: "0.9.0", commit: "0123456789abcdef", pullRequests: [] };
		assert.equal(formatNotes(section, release), "No date.\n\nNot released yet; made from `01234567`.\n");
	});

	it("refuses a version that is missing, is there twice, or says nothing", () => {
		const odd = CHANGELOG.replace("## [0.9.0]", "## [0.9.0] - soon");
		assert.throws(() => findSection(odd, "0.9.0"), /has 0 headings/);
		for (const version of ["2.0.0", "Unreleased", "1.1", ".*"]) {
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

	it("keeps a heading underlined with a single -, or with spaces after its line", () => {
		assert.equal(joinWrapped("One\n-\na\nb\n\nTwo\n==  \nc\nd"), "One\n-\na b\n\nTwo\n==  \nc d");
	});

	it("pins a link whose title is in single quotes or parentheses", () => {
		assert.equal(pinLinks("[a](a.md 'A \"b\"') [c](c.md (C))", "x/"), "[a](x/a.md 'A \"b\"') [c](x/c.md (C))");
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

const MANIFEST: PackageManifest = {
	name: "@owner/some-pkg",
	version: "1.1.0",
	publishConfig: { access: "public" },
	repository: { type: "git", url: "git+https://github.com/Owner/some-pkg.git" },
};

describe("release-check: what stops a release (B71)", () => {
	const good = {
		manifest: MANIFEST,
		date: "2026-02-03" as string | null,
		tag: "v1.1.0",
		repository: "Owner/some-pkg",
		isOnMain: true,
		isApprovalNeeded: true,
	};

	it("lets the right tag through", () => assert.deepEqual(findProblems(good), []));

	const withManifest = (changes: Partial<PackageManifest>): { manifest: PackageManifest } => ({
		manifest: { ...MANIFEST, ...changes },
	});
	const refused: [string, Partial<typeof good>, RegExp][] = [
		["another version's tag", { tag: "v1.1.1" }, /^The tag is "v1\.1\.1"/],
		["a tag without its v", { tag: "1.1.0" }, /^The tag is/],
		["a tag with shell characters", { tag: "v1.1.0$(id)" }, /^The tag is "v1\.1\.0\$\(id\)"/],
		["no tag", { tag: "" }, /^The tag is ""/],
		["a version without a date", { date: null }, /^CHANGELOG\.md gives 1\.1\.0 no date/],
		["a commit that isn't on main", { isOnMain: false }, /not on main/],
		["the name without its scope", withManifest({ name: "some-pkg" }), /not "@owner\/some-pkg"/],
		["another scope", withManifest({ name: "@other/some-pkg" }), /not "@owner\/some-pkg"/],
		["no publishConfig", withManifest({ publishConfig: undefined }), /publishConfig/],
		["restricted access", withManifest({ publishConfig: { access: "restricted" } }), /publishConfig/],
		["another repository", withManifest({ repository: { url: "git+https://github.com/x/y.git" } }), /repository\.url/],
		["an environment that asks nobody", { isApprovalNeeded: false }, /environment npm/],
	];
	for (const [what, change, reason] of refused) {
		it(`refuses ${what}`, () => {
			const problems = findProblems({ ...good, ...change });
			assert.equal(problems.length, 1, problems.join("\n"));
			assert.match(problems[0] ?? "", reason);
		});
	}

	it("wants no approval for a private package, which npm doesn't get, and refuses it for every other reason (R3.0c)", () => {
		const isPrivate = { ...good, ...withManifest({ private: true }) };
		assert.deepEqual([goesToNpm(MANIFEST), goesToNpm(isPrivate.manifest)], [true, false]);
		assert.deepEqual(findProblems({ ...isPrivate, isApprovalNeeded: false }), []);
		for (const [what, change, reason] of refused.filter(([, { isApprovalNeeded }]) => isApprovalNeeded === undefined)) {
			const manifest = { ...good.manifest, ...change.manifest, private: true };
			const problems = findProblems({ ...good, ...change, manifest, isApprovalNeeded: false });
			assert.equal(problems.length, 1, `${what}: ${problems.join("\n")}`);
			assert.match(problems[0] ?? "", reason);
		}
	});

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
function git(cwd: string, ...args: string[]): string {
	const identity = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"];
	const env = { ...process.env, GIT_CONFIG_GLOBAL: join(folder, "none"), GIT_CONFIG_NOSYSTEM: "1" };
	return execFileSync("git", [...identity, ...args], { cwd, env, encoding: "utf8" }).trim();
}

/** Runs a script of scripts/ in a folder; `outputs` is what it wrote to GITHUB_OUTPUT (null: nothing). */
function runScript(
	cwd: string,
	name: string,
	args: string[],
	env: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string; outputs: string | null } {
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
		const files =
			"tarball=owner-some-pkg-1.1.0.tgz\nsbom=owner-some-pkg-1.1.0.spdx.json\ninstaller=imap-email-mcp-1.1.0.mcpb\n";
		assert.equal(outputs, `name=@owner/some-pkg\nversion=1.1.0\ncommit=${merged}\npublish=true\n${files}`);
		assert.match(stdout, /a release on npm and GitHub\./);
	});

	it("release-check lets a private package's tag through with no environment, and says that npm gets nothing", (t) => {
		t.after(() => writeFileSync(join(cwd, "package.json"), JSON.stringify(MANIFEST)));
		writeFileSync(join(cwd, "package.json"), JSON.stringify({ ...MANIFEST, private: true }));
		const { status, outputs, stdout } = runScript(cwd, "release-check.js", [], { ...release, ENVIRONMENTS_FILE: "" });
		assert.equal(status, 0, stdout);
		assert.match(outputs ?? "", /^publish=false$/m);
		assert.match(stdout, /a release on GitHub only \(package\.json says private\)\.\n$/);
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
		assert.match(dry.outputs ?? "", /^version=1\.1\.0$/m);
	});

	it("release-check refuses a tag whose version has no date; a dry run there only says so", (t) => {
		t.after(() => writeFileSync(join(cwd, "CHANGELOG.md"), CHANGELOG));
		writeFileSync(join(cwd, "CHANGELOG.md"), CHANGELOG.replace("## [1.1.0] - 2026-02-03", "## [1.1.0]"));
		const refused = runScript(cwd, "release-check.js", [], release);
		assert.deepEqual([refused.status, refused.outputs], [1, null]);
		assert.match(
			refused.stdout,
			/1\.1\.0, without a date: a release on npm and GitHub\.[^]*- CHANGELOG\.md gives 1\.1\.0 no date\./,
		);
		const dry = runScript(cwd, "release-check.js", [], env);
		assert.equal(dry.status, 0);
		assert.match(dry.stdout, /a dry run[^]*- CHANGELOG\.md gives 1\.1\.0 no date\./);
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
const JOBS = new Map<string | undefined, string>(
	WORKFLOW.slice(WORKFLOW.indexOf("\njobs:\n"))
		.split(/\n(?= {2}[a-z]+:\n)/)
		.slice(1)
		.map((text) => [text.trim().split(":")[0], text]),
);

/** A job's text; throws when the workflow has no such job. */
function jobText(job: string): string {
	const text = JOBS.get(job);
	assert.ok(text, `release.yml has a job "${job}"`);
	return text;
}

/** A pattern's first group in a text that matches it. */
const groupOf = (text: string, pattern: RegExp): string => (text.match(pattern) as RegExpMatchArray)[1] as string;

/** The shell scripts of a text's `run: |` blocks. */
const scriptsOf = (text: string): string[] =>
	[...text.matchAll(/^( +)run: \|\n((?:\1 {2}.*\n|\n)+)/gm)].map(([, indent, script]) =>
		(script as string).replaceAll(new RegExp(`^${indent} {2}`, "gm"), ""),
	);

/** A named step's shell script, in a job's text. */
function scriptOfStep(text: string, name: string): string {
	const step = text.split(/\n(?= {6}- )/).find((text) => text.includes(`- name: ${name}\n`));
	assert.ok(step, `a step "${name}"`);
	return scriptsOf(`${step}\n`)[0] as string;
}

/** A named step's shell script, of a job of release.yml. */
const stepScript = (job: string, name: string): string => scriptOfStep(jobText(job), name);

/** A job's permissions, as `key: value` lines. */
const permissionsOf = (job: string): string[] =>
	groupOf(jobText(job), /\n {4}permissions:\n((?: {6}.*\n)+)/)
		.trim()
		.split("\n")
		.map((line) => line.replace(/#.*/, "").trim());

/** A job that worked, in a run that publishes on npm. */
const WORKED: NeededJob = { result: "success", outputs: { publish: "true" } };

/**
 * A GitHub expression as a function of `github`, the jobs before it and whether the run was cancelled: ==, !, &&, || and
 * startsWith mean the same in JavaScript for these strings.
 */
function evaluator(expression: string): (github: GithubContext, run?: RunState) => unknown {
	const evaluate = new Function("github", "needs", "cancelled", "startsWith", `return (${expression})`);
	return (github, { needs = { check: WORKED, build: WORKED, publish: WORKED }, isCancelled = false } = {}): unknown =>
		evaluate(
			github,
			needs,
			() => isCancelled,
			(text: string, start: string) => text.startsWith(start),
		);
}

/** A job's condition, which release.yml writes over several lines. */
const conditionOf = (job: string): string => groupOf(jobText(job), /\n {4}if: >-\n((?: {6}.*\n)+)/);

/** A pushed tag that starts with v, as GitHub gives it. */
const PUSHED_TAG: GithubContext = { event_name: "push", ref_type: "tag", ref: "refs/tags/v1.1.0", ref_name: "v1.1.0" };

describe("release.yml (B71)", () => {
	it("starts a dry run when its own file, one of its scripts, a file of the installer or package.json changes", () => {
		const paths = groupOf(WORKFLOW, /\n {4}paths:\n((?: {6}- .*\n)+)/)
			.trim()
			.split(/\s*- /)
			.filter(Boolean);
		const scripts = new Set(WORKFLOW.match(/(?<=node )scripts\/[\w-]+\.js/g));
		assert.deepEqual(
			paths.sort(),
			[".github/workflows/release.yml", "installer/**", "package.json", ...scripts].sort(),
		);
	});

	it("gives each job only what it needs, and a dry run's jobs nothing to write with", () => {
		assert.deepEqual([...JOBS.keys()], ["check", "build", "publish", "release"]);
		assert.match(WORKFLOW, /\npermissions: \{\}\n/);
		assert.deepEqual(permissionsOf("check"), ["contents: read", "actions: read"]);
		assert.deepEqual(permissionsOf("build"), ["contents: read"]);
		assert.deepEqual(permissionsOf("publish"), ["id-token: write"]);
		assert.deepEqual(permissionsOf("release"), ["contents: write", "id-token: write", "attestations: write"]);
	});

	it("publishes and releases only for a pushed tag that starts with v", () => {
		for (const job of ["publish", "release"]) {
			const evaluate = evaluator(conditionOf(job));
			assert.equal(evaluate(PUSHED_TAG), true, job);
			for (const change of [
				{ event_name: "workflow_dispatch" },
				{ event_name: "pull_request", ref_type: "branch", ref: "refs/pull/1/merge" },
				{ ref_type: "branch", ref: "refs/heads/v1.1.0" },
				{ ref_type: "branch", ref: "refs/heads/main" },
				{ ref: "refs/tags/x1.1.0" },
			]) {
				assert.equal(evaluate({ ...PUSHED_TAG, ...change }), false, `${job}: ${JSON.stringify(change)}`);
			}
		}
	});

	it("publishes only when check says so, and never releases after a job that had to work and didn't (R3.0c)", () => {
		assert.match(jobText("check"), /\n {6}publish: \$\{\{ steps\.check\.outputs\.publish \}\}/);
		assert.match(jobText("release"), /\n {4}needs: \[check, build, publish\]\n/);
		const [publishes, releases] = ["publish", "release"].map((job) => evaluator(conditionOf(job)));
		const results = ["success", "failure", "cancelled", "skipped"];
		const allowed: string[] = [];
		for (const answer of ["true", "false", ""]) {
			for (const check of results) {
				for (const build of results) {
					for (const publish of results) {
						for (const isCancelled of [false, true]) {
							const job = (result: string): NeededJob => ({ result, outputs: { publish: answer } });
							const needs = { check: job(check), build: job(build), publish: job(publish) };
							assert.equal(publishes?.(PUSHED_TAG, { needs }), answer === "true");
							if (releases?.(PUSHED_TAG, { needs, isCancelled }))
								allowed.push([answer, check, build, publish, isCancelled].join());
						}
					}
				}
			}
		}
		assert.deepEqual(allowed, ["true,success,success,success,false", "false,success,success,skipped,false"]);
	});

	it("takes a tag's name, and the npm environment, only for a pushed tag", () => {
		const tag = evaluator(groupOf(WORKFLOW, /RELEASE_TAG: \$\{\{ (.*) \}\}/));
		assert.equal(tag(PUSHED_TAG), "v1.1.0");
		assert.equal(tag({ ...PUSHED_TAG, event_name: "workflow_dispatch" }), "");
		assert.equal(tag({ ...PUSHED_TAG, ref_type: "branch" }), "");
		const environment = evaluator(groupOf(jobText("publish"), /\n {4}environment: >-\n {6}\$\{\{ ([^}]*) \}\}\n/));
		const isPrivate = { ...WORKED, outputs: { publish: "false" } };
		const needs = { check: WORKED, build: WORKED, publish: WORKED };
		assert.equal(environment(PUSHED_TAG, { needs }), "npm");
		for (const change of [{ ref_type: "branch" }, { event_name: "workflow_dispatch" }, { ref: "refs/tags/x1.1.0" }])
			assert.equal(environment({ ...PUSHED_TAG, ...change }, { needs }), "", JSON.stringify(change));
		assert.equal(environment(PUSHED_TAG, { needs: { ...needs, check: isPrivate } }), "");
		for (const result of ["failure", "cancelled", "skipped"])
			assert.equal(environment(PUSHED_TAG, { needs: { ...needs, build: { ...WORKED, result } } }), "", result);
	});

	it("puts no expression into a shell script, and pins every action to a commit", () => {
		const scripts = scriptsOf(WORKFLOW);
		assert.ok(scripts.length >= 7);
		for (const script of scripts) assert.doesNotMatch(script, /\$\{\{/);
		for (const [line] of WORKFLOW.matchAll(/run: [^|].*/g)) assert.doesNotMatch(line, /\$\{\{/);
		const uses = [...WORKFLOW.matchAll(/uses: (.*)/g)].map((match) => match[1]);
		assert.ok(uses.length >= 10);
		for (const action of uses) assert.match(action ?? "", /^actions\/[a-z-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
	});

	it("has no checkout, install, cache or project script in the jobs that can publish", () => {
		for (const job of ["publish", "release"]) {
			assert.doesNotMatch(jobText(job), /checkout@|npm (?:ci|install|run|pack)|npx|scripts\/|cache: npm/, job);
		}
		assert.doesNotMatch(WORKFLOW, /cache: npm/);
	});
});

const TARBALL = "owner-some-pkg-1.1.0.tgz";
const SBOM = "owner-some-pkg-1.1.0.spdx.json";
const INSTALLER = "imap-email-mcp-1.1.0.mcpb";
const hash = (algorithm: string, text: string, encoding: "hex" | "base64"): string =>
	createHash(algorithm).update(text).digest(encoding);

/** This process's environment without npm's settings, with bash's and Node's folders first on PATH. */
function bashEnv(bash: string): Record<string, string | undefined> {
	const inherited = Object.fromEntries(
		Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH" && !/^npm_config_/i.test(key)),
	);
	return { ...inherited, PATH: [dirname(bash), dirname(process.execPath), process.env.PATH].join(delimiter) };
}

/**
 * Runs a step's script as GitHub does, in a folder whose release/ holds `files`, with stand-ins for npm, curl, git and gh:
 * each call of npm and gh goes to calls.txt, gh answers from GH_DRAFTS (one line per release of the tag, or "broken"), curl
 * only for the version's own address, and git gives the annotated tag's two lines, the second from TAGGED.
 */
function runStep(
	script: string,
	env: Record<string, string> = {},
	files: string[] = [TARBALL, INSTALLER, SBOM, "notes.md"],
): StepResult {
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
	// Every test that gets here is skipped when there is no bash.
	const bash = BASH as string;
	const { status, stdout, stderr } = spawnSync(bash, ["--noprofile", "--norc", "-eo", "pipefail", "step.sh"], {
		cwd,
		env: {
			...bashEnv(bash),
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
			INSTALLER,
			INSTALLER_SHA256: hash("sha256", `the ${INSTALLER}`, "hex"),
			SBOM_SHA256: hash("sha256", `the ${SBOM}`, "hex"),
			NOTES_SHA256: hash("sha256", "the notes.md", "hex"),
			...env,
		},
		encoding: "utf8",
		timeout: 60000,
		windowsHide: true,
	});
	const read = (file: string): string[] =>
		existsSync(join(cwd, file)) ? readFileSync(join(cwd, file), "utf8").trim().split("\n") : [];
	return { status, output: stdout + stderr, calls: read("calls.txt"), outputs: read("outputs.txt") };
}

/** package-lock.json, as far as the SBOM's test reads it. */
type LockFile = { packages: Record<string, { version: string; dev?: boolean }> };

/** An SPDX SBOM, as far as its test reads it. The first package is this one. */
type Sbom = { packages: { name: string; versionInfo: string }[] };

/** Runs the commands of release.yml that write and check the SBOM, with this project's package.json and the lock file given. */
function writeSbom(lock: LockFile): { status: number | null; output: string; sbom: Sbom } {
	const cwd = makeFolder();
	const script = stepScript("check", "write the SBOM and the release's text");
	const [commands = "", ...rest] = script.split("node scripts/changelog-section.js");
	assert.equal(rest.length, 1);
	writeFileSync(join(cwd, "step.sh"), commands);
	writeFileSync(join(cwd, "package.json"), readProjectFile("package.json"));
	writeFileSync(join(cwd, "package-lock.json"), JSON.stringify(lock));
	mkdirSync(join(cwd, "temp"));
	mkdirSync(join(cwd, "scripts"));
	writeFileSync(join(cwd, "scripts", "check-sbom.js"), readProjectFile("scripts/check-sbom.js"));
	const bash = BASH as string;
	const { status, stdout, stderr } = spawnSync(bash, ["--noprofile", "--norc", "-eo", "pipefail", "step.sh"], {
		cwd,
		env: {
			...bashEnv(bash),
			RUNNER_TEMP: join(cwd, "temp").replaceAll("\\", "/"),
			SBOM,
			npm_config_userconfig: join(cwd, "none"),
		},
		encoding: "utf8",
		timeout: 60000,
		windowsHide: true,
	});
	const file = join(cwd, "release-text", SBOM);
	const sbom = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Sbom) : { packages: [] };
	return { status, output: stdout + stderr, sbom };
}

describe("release.yml's SBOM (B91)", { skip: !BASH }, () => {
	const lock = JSON.parse(readProjectFile("package-lock.json")) as LockFile;

	it("names every package an install brings, also one that a development package needs too, and no other", () => {
		const { status, output, sbom } = writeSbom(lock);
		assert.equal(status, 0, output);
		const installed = Object.entries(lock.packages)
			.filter(([path, { dev }]) => path && !dev)
			.map(([path, { version }]) => `${path.split("node_modules/").at(-1)}@${version}`);
		const listed = sbom.packages.slice(1).map(({ name, versionInfo }) => `${name}@${versionInfo}`);
		assert.deepEqual([...new Set(listed)].sort(), [...new Set(installed)].sort());
		assert.ok(listed.some((id) => id.startsWith("nodemailer@")));
		assert.equal(sbom.packages[0]?.name, "@webspiderca/imap-email-mcp");
	});

	it("stops the release when the list isn't the lock file's", () => {
		// With their marks for a development package swapped, npm still lists imapflow, which the server needs, and not typescript.
		const [needed, notNeeded] = ["node_modules/imapflow", "node_modules/typescript"];
		const [imapflow, typescript] = [lock.packages[needed], lock.packages[notNeeded]];
		assert.ok(imapflow && typescript?.dev);
		const swapped = { [needed]: { ...imapflow, dev: true }, [notNeeded]: { ...typescript, dev: false } };
		const { status, output } = writeSbom({ ...lock, packages: { ...lock.packages, ...swapped } });
		assert.equal(status, 1, output);
		assert.match(output, /Missing: typescript@[\d.]+\. Too many: imapflow@[\d.]+\./);
	});
});

describe("ci.yml's npm audit", { skip: !BASH && "no bash found" }, () => {
	const script = scriptOfStep(
		readProjectFile(".github/workflows/ci.yml"),
		"npm audit --omit=dev, asked again when the registry gives no answer",
	);

	/** What npm prints for each answer. It exits with 1 for a finding and for no answer alike. */
	const ANSWERS = {
		clean: "found 0 vulnerabilities",
		finding: "1 high severity vulnerability",
		silent: "npm error audit endpoint returned an error",
	};

	/** The step's exit code and what it printed, with an npm that gives each of `answers` in turn. */
	const audit = (answers: (keyof typeof ANSWERS)[]): [number | null, string[]] => {
		// The step calls npm in a subshell, so the calls are counted by the pauses between them.
		const standIns = `
			tries=0
			sleep() { tries=$((tries + 1)); }
			answers=(${answers.map((answer) => `"${ANSWERS[answer]}"`).join(" ")})
			npm() {
				echo "npm $*: ${"$"}{answers[tries]}" >&2
				[[ "${"$"}{answers[tries]}" == "${ANSWERS.clean}" ]]
			}
		`;
		const bash = BASH as string;
		const { status, stdout } = spawnSync(bash, ["--noprofile", "--norc", "-eo", "pipefail", "-c", standIns + script], {
			env: bashEnv(bash),
			encoding: "utf8",
			timeout: 60000,
			windowsHide: true,
		});
		return [status, stdout.trim().split("\n")];
	};
	const [clean, finding, silent] = Object.values(ANSWERS).map((text) => `npm audit --omit=dev: ${text}`);

	it("passes at the first answer without a finding, also after a registry that didn't answer", () => {
		assert.deepEqual(audit(["clean"]), [0, [clean]]);
		assert.deepEqual(audit(["silent", "clean"]), [0, [silent, clean]]);
		assert.deepEqual(audit(["silent", "silent", "clean"]), [0, [silent, silent, clean]]);
	});

	it("fails at once for a finding, also after a registry that didn't answer", () => {
		assert.deepEqual(audit(["finding", "clean"]), [1, [finding]]);
		assert.deepEqual(audit(["silent", "finding", "clean"]), [1, [silent, finding]]);
	});

	it("fails when the registry never answers", () => {
		assert.deepEqual(audit(["silent", "silent", "silent"]), [1, [silent, silent, silent]]);
	});
});

/** Runs that aren't the pushed tag v1.1.0. */
const OTHER_RUNS: Record<string, string>[] = [
	{ GITHUB_EVENT_NAME: "workflow_dispatch" },
	{ GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: "refs/pull/1/merge" },
	{ GITHUB_REF: "refs/heads/v1.1.0" },
	{ GITHUB_REF: "refs/tags/v1.1.1" },
];

describe("release.yml's steps, with stand-ins for its programs (B71)", { skip: !BASH && "no bash found" }, () => {
	const publish = stepScript("publish", "publish the tarball, unless npm has it already");
	const check = stepScript("release", "check the files, the tag, and whether the release exists");
	const make = stepScript("release", "make the GitHub Release, or finish it");
	const runPublish = (env: Record<string, string>, files: string[] = [TARBALL]): StepResult =>
		runStep(publish, env, files);
	const integrity = (text: string): string =>
		JSON.stringify({ dist: { integrity: `sha512-${hash("sha512", text, "base64")}` } });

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
		const answers: [string, string][] = [
			["", "none"],
			["true", "true"],
			["false", "false"],
			["true\nfalse", "false"],
		];
		for (const [drafts, draft] of answers) {
			const { status, output, outputs, calls } = runStep(check, { GH_DRAFTS: drafts });
			assert.equal(status, 0, output);
			assert.deepEqual(outputs, [`draft=${draft}`]);
			assert.match(calls.join(), /repos\/Owner\/some-pkg\/releases.*\.tag_name == "v1\.1\.0"/);
		}
		const wrong = [
			...OTHER_RUNS,
			{ SBOM_SHA256: "0" },
			{ INSTALLER_SHA256: hash("sha256", "another", "hex") },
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
		assert.deepEqual(none.calls, [`gh release create v1.1.0 ${TARBALL} ${INSTALLER} ${SBOM} ${text}`]);
		const draft = runStep(make, { DRAFT: "true" });
		assert.equal(draft.status, 0, draft.output);
		assert.deepEqual(draft.calls, [
			`gh release upload v1.1.0 ${TARBALL} ${INSTALLER} ${SBOM} --clobber`,
			`gh release edit v1.1.0 ${text} --draft=false`,
		]);
		const [tarball, installer] = [TARBALL, INSTALLER].map((f) => `sha256:${hash("sha256", `the ${f}`, "hex")} ${f}`);
		const done = runStep(make, { DRAFT: "false", ASSETS: `sha256:0 ${SBOM}\n${installer}\n${tarball}` });
		assert.equal(done.status, 0, done.output);
		const other = runStep(make, { DRAFT: "false", ASSETS: `sha256:0 ${TARBALL}\n${installer}` });
		assert.equal(other.status, 1);
		const without = runStep(make, { DRAFT: "false", ASSETS: `${tarball}` });
		assert.equal(without.status, 1);
		assert.match(without.output, /without this run's imap-email-mcp-1\.1\.0\.mcpb/);
		assert.equal(runStep(make, { DRAFT: "" }).status, 1);
		for (const { calls } of [done, other]) assert.ok(calls.length === 1 && calls[0]?.startsWith("gh release view"));
	});
});

describe("the npm package", () => {
	it("holds the built server and the password scripts, and nothing that needs the sources (3.0's audit)", () => {
		const root = fileURLToPath(new URL("..", import.meta.url));
		// Without scripts, so nothing is built here: what is in dist/ depends on the checkout.
		const packed = spawnSync("npm pack --dry-run --json --ignore-scripts", {
			cwd: root,
			encoding: "utf8",
			shell: true,
			timeout: 60_000,
		});
		const [{ files }] = JSON.parse(packed.stdout) as [{ files: { path: string }[] }];
		const paths = files.map(({ path }) => path).filter((path) => !path.startsWith("dist/"));
		assert.deepEqual(paths.sort(), [
			".env.example",
			"CHANGELOG.md",
			"LICENSE",
			"README.md",
			"package.json",
			"scripts/save-password.ps1",
			"scripts/save-password.sh",
		]);
		assert.deepEqual(
			files.filter(({ path }) => path.endsWith(".map")),
			[],
			"a map leads to src/, which isn't in the package",
		);
	});

	it("CI runs the tests on the oldest Node.js that package.json allows", () => {
		const { engines } = JSON.parse(readProjectFile("package.json")) as { engines: { node: string } };
		assert.ok(readProjectFile(".github/workflows/ci.yml").includes(`node: ${engines.node.replace(">=", "")}\n`));
	});
});
