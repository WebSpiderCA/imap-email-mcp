// Every test file is run (B62). node --test says nothing of a file that its pattern doesn't match, so a test with another
// ending, or in another folder, would be left out unseen.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { globSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

/** A path as the patterns write it, on Windows too. */
const slashed = (path: string): string => path.replaceAll("\\", "/");

const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<string, string> };

/** The pattern of test files in one of package.json's scripts: its last argument, in quotes. */
function patternOf(script: string): string {
	const pattern = /"([^"]+)"$/.exec(scripts[script] ?? "")?.[1];
	assert.ok(pattern, `"${script}" ends with a pattern in quotes`);
	return pattern;
}

describe("the test files (B62)", () => {
	it("npm test and npm run test:integration run every file in test/ that is named as a test", () => {
		const patterns = [patternOf("test"), patternOf("test:integration")];
		const run = globSync(patterns, { cwd: root }).map(slashed);
		const named = readdirSync(new URL(".", import.meta.url), { recursive: true, encoding: "utf8" })
			.filter((path) => /\.test\.\w+$/.test(path))
			.map((path) => `test/${slashed(path)}`);
		assert.deepEqual(run.sort(), named.sort());
	});

	it("CI's coverage job runs the files npm test does", () => {
		assert.ok(read(".github/workflows/ci.yml").includes(` '${patternOf("test")}' |`));
	});
});
