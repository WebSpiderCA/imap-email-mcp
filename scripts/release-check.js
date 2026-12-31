/**
 * IMAP Email MCP Server (Enterprise Fork): the release workflow's first check (B71). Reads package.json, CHANGELOG.md
 * and git's history in the current directory and says why a release from here must be refused. For a pushed tag
 * (`RELEASE_TAG` set) any reason fails it; without one (a dry run) the reasons are only printed. Its outputs, for the
 * later jobs, go to `GITHUB_OUTPUT`. Usage, in the workflow: `node scripts/release-check.js`, with `RELEASE_TAG`,
 * `GITHUB_REPOSITORY` and `ENVIRONMENTS_FILE` (GitHub's answer to "list environments").
 *
 * @license MIT
 */

import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getInstallerName } from "./build-installer.js";
import { findSection } from "./changelog-section.js";

/** The versions this workflow releases: no `-rc.1`, which npm would need a tag other than `latest` for. */
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

/** A package name with or without a scope: it goes into the outputs, a file's name and an address. */
const NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

/** The branch a released commit must be on. */
const MAIN = "refs/remotes/origin/main";

/** The environment the publishing job names. */
const ENVIRONMENT = "npm";

/** The rule GitHub gives an environment whose jobs wait for a person's approval. */
const APPROVAL_RULE = "required_reviewers";

/**
 * Check whether a person has to approve a job that names the `npm` environment.
 *
 * @param environments The repository's environments, as GitHub's API lists them.
 * @return True when that environment exists and names at least one reviewer.
 */
export function needsApproval(environments) {
	const rules = environments.find(({ name }) => name === ENVIRONMENT)?.protection_rules ?? [];
	return rules.some(({ type, reviewers }) => type === APPROVAL_RULE && reviewers?.length > 0);
}

/**
 * Check whether a release of this package is published on npm too. npm itself refuses to publish a private one.
 *
 * @param manifest The package's package.json.
 * @return False when it has "private" set: the release is then on GitHub only.
 */
export function goesToNpm(manifest) {
	return !manifest.private;
}

/**
 * List why a release must be refused. What stops a dry run too isn't here: no version, or no CHANGELOG section for it.
 *
 * @param release The package's `manifest` (package.json), its version's `date` in the CHANGELOG (null for none), the
 *   pushed `tag` ("" for none), the `repository` (`owner/name`), whether the commit is on main (`isOnMain`), and
 *   whether a person has to approve publishing (`isApprovalNeeded`; it doesn't matter for a private package).
 * @return One sentence per reason; empty when the release may go ahead.
 */
export function findProblems({ manifest, date, tag, repository, isOnMain, isApprovalNeeded }) {
	const problems = [];
	const expectedName = `@${repository.toLowerCase()}`;
	const expectedUrl = `git+https://github.com/${repository}.git`;
	if (tag !== `v${manifest.version}`) {
		problems.push(`The tag is ${JSON.stringify(tag)}, and package.json's version needs "v${manifest.version}".`);
	}
	if (!date) problems.push(`CHANGELOG.md gives ${manifest.version} no date.`);
	if (!isOnMain) problems.push("The commit is not on main.");
	if (manifest.name !== expectedName) {
		problems.push(`package.json's name is ${JSON.stringify(manifest.name)}, not "${expectedName}".`);
	}
	if (manifest.publishConfig?.access !== "public") {
		problems.push('package.json has no "publishConfig": { "access": "public" }.');
	}
	if (manifest.repository?.url !== expectedUrl) {
		problems.push(`package.json's repository.url is not "${expectedUrl}", which npm compares with this repository.`);
	}
	if (goesToNpm(manifest) && !isApprovalNeeded) {
		problems.push("The GitHub environment npm doesn't exist or has no required reviewer, so nobody would be asked.");
	}
	return problems;
}

/**
 * Name the file `npm pack` writes.
 *
 * @param manifest The package's name and version.
 * @return The name: `@scope/name` 1.2.3 gives `scope-name-1.2.3.tgz`.
 */
export function getTarballName({ name, version }) {
	return `${name.replace(/^@/, "").replace("/", "-")}-${version}.tgz`;
}

/**
 * Check whether HEAD is on main, as the clone has it.
 *
 * @return True when it is, false when it isn't. Throws when git can't tell (no such branch in the clone, say).
 */
function isHeadOnMain() {
	const { status, stderr } = spawnSync("git", ["merge-base", "--is-ancestor", "HEAD", MAIN], { encoding: "utf8" });
	if (status !== 0 && status !== 1) throw new Error(`git can't compare HEAD with main: ${stderr}`);
	return status === 0;
}

/** Check the release this directory holds, print what was found, and write the outputs. Throws when it is refused. */
function runCheck() {
	const { RELEASE_TAG: tag = "", GITHUB_REPOSITORY: repository, GITHUB_OUTPUT, ENVIRONMENTS_FILE } = process.env;
	if (!repository) throw new Error("GITHUB_REPOSITORY is not set.");
	const manifest = JSON.parse(readFileSync("package.json", "utf8"));
	const { name, version } = manifest;
	if (!NAME_PATTERN.test(name)) throw new Error("package.json's name is not a package name.");
	if (!VERSION_PATTERN.test(version)) throw new Error("package.json's version is not of the form 1.2.3.");
	const { date } = findSection(readFileSync("CHANGELOG.md", "utf8"), version);

	const { environments } = ENVIRONMENTS_FILE
		? JSON.parse(readFileSync(ENVIRONMENTS_FILE, "utf8"))
		: { environments: [] };
	const isApprovalNeeded = needsApproval(environments);
	const problems = findProblems({ manifest, date, tag, repository, isOnMain: isHeadOnMain(), isApprovalNeeded });
	const dated = date ? `dated ${date}` : "without a date";
	const where = goesToNpm(manifest) ? "on npm and GitHub" : "on GitHub only (package.json says private)";
	console.log(`${name} ${version}, ${dated}: ${tag ? "a release" : "a dry run of a release"} ${where}.`);
	if (problems.length) {
		console.log(["A release from here is refused:", ...problems.map((problem) => `- ${problem}`)].join("\n"));
		if (tag) throw new Error(`${problems.length} reason(s) to refuse this release; see above.`);
	}

	const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
	const tarball = getTarballName(manifest);
	const sbom = tarball.replace(/\.tgz$/, ".spdx.json");
	const outputs = {
		name,
		version,
		commit,
		publish: goesToNpm(manifest),
		tarball,
		sbom,
		installer: getInstallerName(version),
	};
	const lines = Object.entries(outputs).map(([key, value]) => `${key}=${value}\n`);
	if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, lines.join(""));
}

// Run as a script (not when a test imports it): any error exits non-zero.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	try {
		runCheck();
	} catch (err) {
		console.error(`release-check: ${err instanceof Error ? err.message : String(err)}`);
		process.exitCode = 1;
	}
}
