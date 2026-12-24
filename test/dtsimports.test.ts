// D51 (B32): the build's last step rewrites the relative `.ts` module paths tsc leaves in dist/'s declarations to `.js`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { listDeclarations, rewriteSpecifiers } from "../scripts/fix-dts-imports.js";

const SCRIPT = fileURLToPath(new URL("../scripts/fix-dts-imports.js", import.meta.url));

describe("fix-dts-imports", () => {
	it("rewrites relative .ts paths after from, import( and a side-effect import, and nothing else", () => {
		const input = [
			'import type { AccountConfig, ToolArgs } from "../types/index.ts";',
			"import { MAX_LIMIT } from '../validation.ts';",
			'export { x } from "./x.ts";',
			'export * from"./y.ts";',
			'type T = import("./t.ts").T;',
			'type U = import ( "../u.ts" ).U;',
			'import "./side.ts";',
			'import { a } from "./a.d.ts";',
			'import { b } from "pkg.ts";',
			'import { c } from "./c.mts";',
			'import { d } from "./d.js";',
			'const s = "./not-an-import.ts";',
		].join("\n");
		const { text, count } = rewriteSpecifiers(input);
		assert.equal(count, 7);
		assert.equal(
			text,
			[
				'import type { AccountConfig, ToolArgs } from "../types/index.js";',
				"import { MAX_LIMIT } from '../validation.js';",
				'export { x } from "./x.js";',
				'export * from"./y.js";',
				'type T = import("./t.js").T;',
				'type U = import ( "../u.js" ).U;',
				'import "./side.js";',
				'import { a } from "./a.d.ts";',
				'import { b } from "pkg.ts";',
				'import { c } from "./c.mts";',
				'import { d } from "./d.js";',
				'const s = "./not-an-import.ts";',
			].join("\n"),
		);
		assert.deepEqual(rewriteSpecifiers('import { d } from "./d.js";'), {
			text: 'import { d } from "./d.js";',
			count: 0,
		});
	});

	it("rewrites module paths only: not in comments or string types; no-space import, require and declare module too", () => {
		const input = [
			'import"./side.ts";',
			'import r = require("./r.ts");',
			'declare module "./m.ts" {}',
			'/** Example: import { x } from "./x.ts"; */',
			'// export * from "./y.ts";',
			"export declare const s = \"from './s.ts'\";",
			"export type T = \"import('./t.ts')\";",
		].join("\n");
		const { text, count } = rewriteSpecifiers(input);
		assert.equal(count, 3);
		assert.equal(
			text,
			[
				'import"./side.js";',
				'import r = require("./r.js");',
				'declare module "./m.js" {}',
				'/** Example: import { x } from "./x.ts"; */',
				'// export * from "./y.ts";',
				"export declare const s = \"from './s.ts'\";",
				"export type T = \"import('./t.ts')\";",
			].join("\n"),
		);
		assert.throws(() => rewriteSpecifiers('import { e } from "./e\\u002ets";'), /module path written with an escape/);
	});

	it("rewrites every .d.ts under the directory, leaves other files alone, and prints a summary on stderr", () => {
		const dir = mkdtempSync(join(tmpdir(), "dts-"));
		try {
			mkdirSync(join(dir, "lib", "tools"), { recursive: true });
			writeFileSync(join(dir, "lib", "a.d.ts"), 'import type { T } from "../types/index.ts";\n');
			writeFileSync(join(dir, "lib", "tools", "b.d.ts"), 'import { M } from "../a.ts";\nexport { M as m };\n');
			writeFileSync(join(dir, "lib", "c.d.ts"), 'export declare const c = "./c.ts";\n');
			writeFileSync(join(dir, "lib", "a.js"), 'import { x } from "./x.ts";\n');
			const run = spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8" });
			assert.equal(run.status, 0);
			assert.equal(run.stdout, "");
			assert.equal(run.stderr, "fix-dts-imports: 2 .ts paths rewritten in 2 of 3 .d.ts files\n");
			assert.equal(readFileSync(join(dir, "lib", "a.d.ts"), "utf8"), 'import type { T } from "../types/index.js";\n');
			assert.equal(
				readFileSync(join(dir, "lib", "tools", "b.d.ts"), "utf8"),
				'import { M } from "../a.js";\nexport { M as m };\n',
			);
			assert.equal(readFileSync(join(dir, "lib", "c.d.ts"), "utf8"), 'export declare const c = "./c.ts";\n');
			assert.equal(readFileSync(join(dir, "lib", "a.js"), "utf8"), 'import { x } from "./x.ts";\n');
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("stops with an error past its entry limit, and exits non-zero on a missing directory", () => {
		const dir = mkdtempSync(join(tmpdir(), "dts-"));
		try {
			for (const name of ["a.d.ts", "b.d.ts", "c.d.ts"]) writeFileSync(join(dir, name), "");
			assert.equal(listDeclarations(dir, 3).length, 3);
			assert.throws(() => listDeclarations(dir, 2), /more than 2 entries under/);
			const run = spawnSync(process.execPath, [SCRIPT, join(dir, "missing")], { encoding: "utf8" });
			assert.equal(run.status, 1);
			assert.match(run.stderr, /^fix-dts-imports: ENOENT/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
