/**
 * IMAP Email MCP Server (Enterprise Fork): the text of a GitHub Release (B71). Prints one version's section of
 * CHANGELOG.md in the form the releases on GitHub have: each wrapped paragraph on one line (GitHub shows every line
 * break of a release's text), links into the repository pinned to the version's tag, the release's date and commit, and
 * the pull requests merged since the version before. Reads package.json, CHANGELOG.md and git's history in the current
 * directory; no network. Usage: `node scripts/changelog-section.js <version> [commit]` (default commit: HEAD).
 *
 * @license MIT
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** A version's heading, `## [2.3.0] - 2026-12-14`: the version, and its date, which one not released yet can lack. */
const RELEASE_HEADING = /^## \[(\d+\.\d+\.\d+)\](?: - (\d{4}-\d{2}-\d{2}))?\s*$/;

/** What ends a section: the next `## ` heading, or the link definitions at the end of the file (`[2.3.0]: https://…`). */
const SECTION_END = /^(?:## |\[[^\]]+\]: )/;

/** The line that opens or closes a fenced code block: its marker, and what follows it. */
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;

/** The section's first paragraph when it only names its pull requests and tag, which the release's text gives itself. */
const PULL_REQUEST_LINE = /^PRs? \[?#\d+/;

/** A line that starts a block of its own, so it isn't the rest of the line before: a list item, heading, quote or table row. */
const BLOCK_START = /^\s*(?:[-*+] |\d+[.)] |#{1,6} |>|\|)/;

/** A heading or a table row: nothing after it continues it. */
const SINGLE_LINE = /^\s*(?:#{1,6} |\|)/;

/** A line of its own that draws a rule, or makes the line above it a heading: `---`, `* * *`, `===`, `-`. */
const RULE = /^\s*(?:=+\s*|-+\s*|(?:[-*_]\s*){3,})$/;

/**
 * A Markdown link's target that isn't a full address, and its title, in any of Markdown's three quotes:
 * `](README.md#quick-start)`, `](a.md "A title")`. A target in angle brackets isn't found.
 */
const RELATIVE_LINK = /\]\((?![a-z][a-z0-9+.-]*:|\/\/)(?:\.\/)?([^)\s<]+)(\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\)/gi;

/** The subject GitHub gives a merged pull request's merge commit. */
const MERGE_SUBJECT = /^Merge pull request #(\d+) from /;

/** The most of git's output that is read: 64 MiB, far more than the merge commits between two versions. */
const MAX_GIT_OUTPUT = 64 * 1024 * 1024;

/**
 * Give each line with whether it belongs to a fenced code block (its fences included).
 *
 * @param lines The lines of a Markdown text.
 * @return One `{ line, isCode }` per line.
 */
function markCode(lines) {
	let open = "";
	return lines.map((line) => {
		const [, marker = "", rest = ""] = FENCE.exec(line) ?? [];
		const isCode = open !== "" || marker !== "";
		if (!open) open = marker;
		else if (marker.startsWith(open) && !rest.trim()) open = ""; // the same marker, at least as long
		return { line, isCode };
	});
}

/**
 * Find a version's section in the changelog.
 *
 * @param changelog CHANGELOG.md's text.
 * @param version The version, `3.0.0`.
 * @return Its date (null when its heading has none yet), its text without the heading, and the version listed next
 *   (null for the oldest). Throws when the version has no heading, has two, or its section is empty.
 */
export function findSection(changelog, version) {
	const lines = markCode(changelog.replaceAll("\r\n", "\n").split("\n"));
	const releases = lines.flatMap(({ line, isCode }, index) => {
		const match = isCode ? null : RELEASE_HEADING.exec(line);
		return match ? [{ index, version: match[1], date: match[2] ?? null }] : [];
	});
	const found = releases.filter((release) => release.version === version);
	if (found.length !== 1) {
		throw new Error(
			`CHANGELOG.md has ${found.length} headings "## [${version}] - YYYY-MM-DD" (or without the date); it needs exactly one.`,
		);
	}
	const [{ index, date }] = found;
	const rest = lines.slice(index + 1);
	const end = rest.findIndex(({ line, isCode }) => !isCode && SECTION_END.test(line));
	const text = (end < 0 ? rest : rest.slice(0, end))
		.map(({ line }) => line)
		.join("\n")
		.trim();
	if (!text) throw new Error(`CHANGELOG.md's section for ${version} is empty.`);
	return { date, text, previous: releases[releases.indexOf(found[0]) + 1]?.version ?? null };
}

/**
 * Put each wrapped paragraph and list item on one line. Code blocks, tables and headings are left as they are.
 *
 * @param text A Markdown text.
 * @return The text with its wrapped lines joined.
 */
export function joinWrapped(text) {
	const joined = [];
	let canContinue = false;
	for (const { line, isCode } of markCode(text.split("\n"))) {
		if (canContinue && !isCode && line.trim() && !BLOCK_START.test(line) && !RULE.test(line)) {
			joined.push(`${joined.pop()} ${line.trim()}`);
			continue;
		}
		joined.push(line);
		canContinue = !isCode && line.trim() !== "" && !SINGLE_LINE.test(line) && !RULE.test(line);
	}
	return joined.join("\n");
}

/**
 * Point the links into the repository at its files as a tag has them, since a release's page isn't beside them.
 *
 * @param text A Markdown text from CHANGELOG.md.
 * @param base The address of the repository's files at the tag, ending in `/`.
 * @return The text with every relative link outside code blocks made a full address; `#part` is one of CHANGELOG.md's own.
 */
export function pinLinks(text, base) {
	return markCode(text.split("\n"))
		.map(({ line, isCode }) =>
			isCode
				? line
				: line.replace(
						RELATIVE_LINK,
						(_, target, title = "") => `](${base}${target.startsWith("#") ? "CHANGELOG.md" : ""}${target}${title})`,
					),
		)
		.join("\n");
}

/**
 * Read the pull requests out of merge commits' messages: GitHub writes the number in the subject and the title below it.
 *
 * @param messages The merge commits' whole messages.
 * @return Each pull request's number and title ("" when the message has none), by number.
 */
export function parsePullRequests(messages) {
	const found = new Map();
	for (const message of messages) {
		const [subject, ...body] = message.trim().split("\n");
		const number = MERGE_SUBJECT.exec(subject)?.[1];
		if (number) found.set(Number(number), body.find((line) => line.trim())?.trim() ?? "");
	}
	return [...found].map(([number, title]) => ({ number, title })).sort((a, b) => a.number - b.number);
}

/**
 * Write a release's text.
 *
 * @param section The version's section, as findSection gives it.
 * @param release The repository's address (`url`), the version, the commit's hash and the pull requests (none: no list).
 * @return The text, ending in a line break.
 */
export function formatNotes(section, { url, version, commit, pullRequests }) {
	const [first, ...others] = section.text.split(/\n{2,}/);
	const text = PULL_REQUEST_LINE.test(first) && others.length ? others.join("\n\n") : section.text;
	const parts = [
		pinLinks(joinWrapped(text), `${url}/blob/v${version}/`),
		`${section.date ? `Released ${section.date} on` : "Not released yet; made from"} \`${commit.slice(0, 8)}\`.`,
	];
	if (pullRequests.length) {
		const list = pullRequests.map(({ number, title }) => `- #${number} ${title}`.trimEnd());
		parts.push(`## Pull requests (${pullRequests.length})`, list.join("\n"));
	}
	return `${parts.join("\n\n")}\n`;
}

/**
 * Run git in the current directory.
 *
 * @param args Its arguments.
 * @return What it printed. Throws when it fails.
 */
function git(...args) {
	return execFileSync("git", args, { encoding: "utf8", maxBuffer: MAX_GIT_OUTPUT });
}

/**
 * List the pull requests merged after the version before, up to a commit, from git's history alone.
 *
 * @param previous The version before, or null when there is none.
 * @param commit The commit's hash.
 * @return The pull requests, by number. None, with a line on stderr, when there is no version before or its tag isn't in
 *   this clone.
 */
function listPullRequests(previous, commit) {
	if (!previous || !git("tag", "--list", `v${previous}`).trim()) {
		console.error("changelog-section: no tag of the version before, so the pull requests are not listed");
		return [];
	}
	return parsePullRequests(git("log", "--merges", "-z", "--format=%B", `v${previous}..${commit}`).split("\0"));
}

/**
 * Print a version's release text on stdout.
 *
 * @param version The version, `3.0.0`.
 * @param revision The released commit, as git names it.
 */
function printNotes(version, revision) {
	const section = findSection(readFileSync("CHANGELOG.md", "utf8"), version);
	const { repository } = JSON.parse(readFileSync("package.json", "utf8"));
	const url = repository.url.replace(/^git\+/, "").replace(/\.git$/, "");
	const commit = git("rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`).trim();
	const pullRequests = listPullRequests(section.previous, commit);
	process.stdout.write(formatNotes(section, { url, version, commit, pullRequests }));
}

// Run as a script (not when a test or release-check.js imports it): any error exits non-zero.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	const [version, revision = "HEAD"] = process.argv.slice(2);
	try {
		if (!version) throw new Error("no version given. Usage: node scripts/changelog-section.js <version> [commit]");
		printNotes(version, revision);
	} catch (err) {
		console.error(`changelog-section: ${err instanceof Error ? err.message : String(err)}`);
		process.exitCode = 1;
	}
}
