# B32: Convert `validation` to TypeScript (D37)

## Goal

Convert `src/lib/validation.js` (143 lines) to `src/lib/validation.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b32-convert-validation` off `b31-convert-errors`,
against `b31-convert-errors`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `./errors`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/validation.js src/lib/validation.ts` in a commit of its own (so history follows the file), then the conversion
   in the next commit.
2. **Types, from what the code does today:** every function and method gets explicit parameter and return types
   (`void` and `Promise<void>` included); shared shapes come from `src/types/index.ts` (add a type there only if another
   module will need it, and say which); module-private types stay at the top of the file. `type` only, no `interface`
   or `enum`; string-literal unions for fixed value sets; discriminated unions for results with variants; `unknown`
   narrowed explicitly for external data (imapflow, mailparser, nodemailer results, JSON, the environment); `null` for
   "searched, not found" and `undefined` for "not set", exactly as the code returns them today. **No `any`**: a
   library type that forces one gets a narrowing helper or a local type, and any remaining `no-explicit-any` warning
   has a comment saying why.
3. **TSDoc on every function, constant group and exported type (D29):** what it does, each parameter, the result
   (what `null`/`false` mean), what it throws, and the safety rule it keeps (single validated UIDs, bounded loops,
   validate before side effects, email content untrusted, no secrets in results or logs) where it keeps one. Keep
   every fact the existing JSDoc states; move `{types}` out of the comments into the signatures. Tags as `AGENTS.md`
   writes them: `@param name What it is for` (no hyphen) and `@return` (not `@returns`).
4. **Importers:** every `./validation.js` / `../validation.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b31-convert-errors:src/lib/validation.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b31-convert-errors`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/validation.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B32 Status cell.

## Step 0

Checked against `b31-convert-errors` at be7cbde on 2026-12-16 (Windows, Node 22.22.3). The spec matches the code: 143
lines, one local import (`./errors.ts`, already converted), 18 exports: six constants (`MAX_LIMIT`, `DEFAULT_LIMIT`,
`MAX_BULK`, `MIN_CHARS`, `MAX_CHARS_CEILING`, `MAX_SEARCH_TEXT`) and twelve functions (`parseUid`, `parseUidTarget`,
`parseFolder`, `parseLimit`, `parseWholeNumber`, `parseWindow`, `parseDate`, `oneLine`, `optionalString`, `textArg`,
`optionalBool`, `searchText`); `MAX_OFFSET` is module-private.

**Import form:** `git grep -n "validation\.js" -- src test` listed 11 importers before (`attachments`, `compose`,
`config`, `send`; `tools/attachments`, `tools/common`, `tools/drafts`, `tools/organise`, `tools/read`, `tools/send`
through `../validation.js`; `test/multiread.test.js` through `../src/lib/validation.js`) and none after; each now names
`validation.ts`. `dist/lib/validation.js` imports `./errors.js`. One comment named the file: `ToolArgs`' TSDoc in
`src/types/index.ts` ("checks each value it reads (validation.js)") now says `validation.ts`. README's module list
still says `validation.js`, as it still says `errors.js` and `format.js` after B30 and B31 (README unchanged).

**Every argument the model gives is `unknown`.** The parsers' `value` parameters are `unknown`, and the `args` the
others read are `ToolArgs` (`Record<string, unknown>`, from `src/types/index.ts`), so each runtime check the code
makes stays the only thing that narrows. `parseFolder`'s `fallback` is an optional `string` (the callers pass
`"INBOX"` or `undefined`); `parseWindow`'s `config` is `Pick<AccountConfig, "maxBodyChars">`, the one field it reads.
`optionalString` returns `unknown` (a presence probe: the value as given); `textArg`, `searchText` and `oneLine` return
`string | undefined`, `optionalBool` `boolean | undefined`, `parseDate` `Date | undefined` (undefined: not given).

**No type added to `src/types/index.ts`.** Two module-private types at the top of `validation.ts`:
- `UidTarget`, `{ uid: number; uids?: undefined } | { uid?: undefined; uids: number[] }`: parseUidTarget's result,
  written so `tools/organise.js`'s `const { uid, uids } = parseUidTarget(args); if (uids) …` can destructure both and
  has `uid` as a `number` once `uids` is ruled out (a plain `{ uid } | { uids }` can't be destructured). Only organise
  uses it, through inference, so no other module needs to name it.
- `BodyWindow`, `{ maxChars: number; offset: number; htmlOffset: number }`: parseWindow's result (tools/read.js and
  tools/drafts.js destructure it).

**Narrowing without changing a result** (each is a type-checker aid; the comparison below shows no result changed):
- `isInteger` and `isSafeInteger`, module-private type guards that make the same `Number.isInteger` /
  `Number.isSafeInteger` call as before, so a value that passed reads as a `number` for the range checks in `parseUid`
  and `parseWholeNumber`.
- `parseUidTarget`'s list callback is `(v: unknown, i: number)`: `Array.isArray` narrows `args.uids` to `any[]`, and
  the explicit `unknown` keeps an entry untyped until parseUid has checked it.
- `parseDate`: `+m[1]` became `Number(m[1])` (the same ToNumber conversion; `+` refuses a capture group typed
  `string | undefined` under `noUncheckedIndexedAccess`), and the check became `!m || !d || …`: `d` is null exactly
  when `m` is, so `!m` only tells the type checker so. Both carry a comment saying why.
- `4294967295` stays a literal in `parseUid` (its TSDoc says it is 2^32 - 1, the largest UID IMAP has); naming it is
  `AGENTS.md`'s step 5, a refactor.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b32/probe.ts`, not committed) uses each export
as its callers do today, with the types they hold: organise's destructure-and-narrow of parseUidTarget; `parseUid` on
`args.uid`, `target.uid` (unknown) and `exact[0]` (`string | undefined`); `parseFolder` with `"INBOX"` and with
`undefined`; parseWindow on an `AccountConfig`; `oneLine` on imapflow's `MessageAddressObject` name and on textArg's
result; `textArg(…) ?? ""`; `optionalBool(…) !== false`; searchText into a `Record<string, string>`; config.js's range
check with `MIN_CHARS`/`MAX_CHARS_CEILING`. `tsc` passes, and eleven `@ts-expect-error` lines prove the types refuse
what the code can't take or doesn't give: `uid` used before `uids` is ruled out, a UID read as a string,
`parseUidTarget("1,2")`, a numeric fallback folder, parseWindow without `maxBodyChars`, parseDate and parseWholeNumber
missing an argument, optionalBool's, textArg's and searchText's results used as if always set, and
`optionalString(…).length` unnarrowed. (A copy with one `@ts-expect-error` removed fails `tsc`, so the probe is
checked.)

**No library type needed narrowing, no `any`, no `no-explicit-any` warning.**

**Found and left as it is (not reachable today):** `parseUidTarget({ uids: [, 1] })` returns `{ uids: [undefined,
1] }`: `Array.prototype.map` skips a hole, so a sparse array's missing entry never passes parseUid. Tool arguments
arrive as JSON, and `JSON.parse` never makes a sparse array (`[null, 1]` is refused: `uids[0] must be a single
positive integer UID (got null)`), so no client can send one. Left for its own item if the owner wants the guard (D50:
no fix in a conversion). Also as today: `parseUid(10n)` throws a `TypeError` (`JSON.stringify` can't write a BigInt)
and `parseLimit(Symbol())` a `TypeError` (`Number()` refuses a Symbol); JSON has neither.

**No behaviour change:** the exported names, from a `.run/tmp/b32` script importing `git show
b31-convert-errors:src/lib/validation.js` (its `./errors.ts` import pointed at `src/lib/errors.ts`) and
`validation.ts` through Node's type stripping, are the 18 above before and after, each function with the same `name`
and `length`. The same script compares **2,798 results, all identical** (the value returned, or the error's class,
whether it is an `InputError`, and its message): every parser on 91 hostile values (ranges `1:*`, `1,2`, `1:5`; `*`;
negatives; `-0`; `NaN`; `±Infinity`; 2^32 - 1 and 2^32; 2^53; `1e21`; 20-digit and fullwidth-digit strings; white
space and line breaks; booleans; arrays; `{}`; objects with `toString`, `valueOf` or `toJSON`; a BigInt; a Symbol; a
function; boxed numbers and strings; dates valid, impossible and malformed; folder names with CR, LF or NUL; search
text at and past 1,000 characters and code points), each as a value and inside an args object (`uid`, `uids`, `[v]`,
`[1, v, 1]`, `uid` with `uids`; `max_chars`, `offset`, `html_offset`; `to`, `subject`), and 23 argument objects
(absent, inherited and null keys; both or neither of uid and uids; 200 and 201 UIDs; duplicates; a sparse array; an
array-like; `hasOwnProperty` shadowed; an own `__proto__`). A copy with one message and the UID bound changed shows 100
differences, so the script sees a change. The built `dist/lib/validation.js` gives the same 2,798 results.

**D51: the build rewrites `.ts` paths in dist's declarations.** The PR's first CI run (55018fe) failed the `dist`
job's check for `.ts` paths in `dist/`, which scans `.d.ts` too: `tsc` (6.0.3) rewrites relative `.ts` import paths in
the `.js` it emits (`rewriteRelativeImportExtensions`) but not in `.d.ts`. Two declarations kept one:
`dist/lib/validation.d.ts` (`import type { AccountConfig, ToolArgs } from "../types/index.ts"`: validation.ts is the
first converted module to import the shared types) and `dist/lib/tools/common.d.ts` (`import { MAX_LIMIT } from
"../validation.ts"`: tsc declares common.js's `limitProp` as a namespace with `export { MAX_LIMIT as maximum }` and
copies common.js's own import path; annotating `MAX_LIMIT: number` doesn't change that). The base's declarations have
none (`b31-convert-errors` built in `.run/tmp/b32/base`: 0 matches). The run's coordinator chose (D51, the owner may
change it) a build step rather than a looser check or a `.js` convention for type imports: `build` is now `npm run
lint && npm run clean && tsc && node scripts/fix-dts-imports.js`. The script (ESM; Node built-ins and the `typescript`
devDependency the build's `tsc` already needs, since review step 2) walks `dist/` (bounded: `MAX_ENTRIES` 5000, an
error past it; symbolic links not followed) and parses every `*.d.ts` with TypeScript, rewriting each module path
(`import`/`export … from`, a side-effect `import`, `import("…")`, `import x = require("…")`, `declare module "…"`) that is
relative (`./`, `../`) and ends in `.ts`, not `.d.ts`, to `.js`; comments and string types are left alone; it prints
one summary line on stderr (stdout stays clean: `npm pack --json` runs the build and its stdout is JSON) and exits 1
on any error. It is `scripts/fix-dts-imports.js`, not `.mjs` as first proposed: the package is `"type": "module"`, so a
`.js` file is ESM, and ESLint's rules apply only to `**/*.js` and `**/*.ts` (an `.mjs` file would be linted with no
rules). `test/dtsimports.test.js` (4 tests, new; the second added in review step 2) checks the rewrite (ten forms
rewritten; `.d.ts`, bare, `.mts`, `.js` paths, strings that are no import, string types and comments left alone; an
escaped path an error), the walk (nested `.d.ts` rewritten, a `.js` file and an
unchanged `.d.ts` untouched, the summary on stderr and nothing on stdout), the entry limit and a missing directory's
exit 1; without the script it fails (its import does not resolve). Results: the build prints `fix-dts-imports: 2 .ts
paths rewritten in 2 of 31 .d.ts files`; CI's check passes on `dist/` (`validation.d.ts` imports
`../types/index.js`, `tools/common.d.ts` `../validation.js`). A throwaway consumer (`.run/tmp/b32/consumer`,
`module`/`moduleResolution` NodeNext, no `allowImportingTsExtensions`, `skipLibCheck` false) importing
`dist/lib/validation.js` and `dist/types/index.js` type-checks clean, with two `@ts-expect-error` lines (parseWindow
without `maxBodyChars`, which needs `AccountConfig` resolved; `MAX_LIMIT` as a string) used; one that also imports
`dist/lib/tools/common.js` resolves `limitProp.maximum` to `number` and reports only the two `Cannot find name
'description'` errors at `common.d.ts` lines 125 and 130, which the base's declarations have too (tsc's declaration
for common.js's JSON-schema objects, not an import path). `npm pack --dry-run` lists 132 files: `dist/` (124), the
three `scripts/` (the two password scripts and this one), `.env.example`, `CHANGELOG.md`, `LICENSE`, `README.md`,
`package.json`; no `src/` or `test/`; no packed `.d.ts` holds a `.ts` path. A git install runs `prepare` (`husky && npm
run build`) in the clone, which has `scripts/`: `npm install "git+file:///…/imap-email-mcp#b32-convert-validation"` in
a throwaway project (`.run/tmp/b32/gitinstall`) built the package; its `dist/` holds no `.ts` path in any `.js` or
`.d.ts` (`validation.d.ts` imports `../types/index.js`, `tools/common.d.ts` `../validation.js`), and its
`dist/index.js` starts (it stops at the missing IMAP settings, as it should).

## Review

### B32 review (PR #44), step 1

omp on a87d599, 2026-12-16 17:45:33 to 17:59:18, 42 turns, 75,037 input, 70,817 output and 3,700,352 cache-read
tokens, $0.0391. **Verdict: approved with minor findings**: one minor, three nits, and one pre-existing note. Its gate
in the worktree passed (765 tests: 761 pass, 4 skipped; `tsc --noEmit`, `lint`, `format:check`, `build` clean), and
throwaway probes under `.run/tmp/` exercised the script's rewrite and `parseDate`.

**omp ran commands outside its allowlist** (all inside its worktree): it ran the tracked build step directly
(`timeout 120 node scripts/fix-dts-imports.js`, and in one call by `./`, absolute and lower-case absolute paths,
rewriting `.d.ts` files in its own `dist/` in place), and used the shell builtins `exit` (`…; status=$?; tail -40
.run/logs/build.log; exit $status`, also for `format:check` and `npm test`) and `true` (`git grep … || true`). The
review stage stopped and reported it; **the owner accepted the run** ("Accept and allow"). The reviewer notes now allow
`timeout 120 node scripts/fix-dts-imports.js` and the builtins `exit`/`true`, and forbid the save-password scripts and
any other `scripts/` file by name.

### B32 review (PR #44), step 2

| Finding | Outcome |
|---|---|
| 1. Minor: `fix-dts-imports` matches raw text, so it rewrites `.ts` paths in comments and string literals (changing a declared string type), and misses `import"./x.ts"` (no space) | Fixed: `rewriteSpecifiers` parses the declaration with TypeScript (`ts.createSourceFile`) and rewrites only module-path literals (`import`/`export … from`, side-effect `import`, `import("…")`, `import x = require("…")`, `declare module "…"`); a path written with an escape is an error rather than a silent skip. New test in `test/dtsimports.test.js` (no-space import, `require`, `declare module` rewritten; JSDoc and line comments and two string types left alone; the escape error); it fails against the old script (`.run/tmp/b32/proof.test.mjs`: count 4, expected 3). The build's result is unchanged (2 paths in 2 of 31 files), and the old script finds nothing left to rewrite in the new `dist/` |
| 2. Nit: the regex's capture-group comment names the groups in the wrong order | Fixed by finding 1: the regex and its comment are gone |
| 3. Nit: `parseUid`'s and `parseLimit`'s TSDoc say InputError for anything else, but a BigInt or a Symbol throws TypeError (Step 0 records this) | Fixed: both now say InputError for a JSON value and name the TypeError case. Docs only, so no test |
| 4. Nit: `MAX_ENTRIES` and `fixDeclarations` are exported but used by no other module (AGENTS.md: export only what other modules use) | Fixed: both are module-private; `rewriteSpecifiers` and `listDeclarations` stay exported for the test |
| Pre-existing: `parseDate` maps years 0000–0099 to 1900–1999 (`Date.UTC`), the same in the base's `validation.js` | Pre-existing, recorded for after B58 (D37: a conversion changes no behaviour); in the run's found-bugs list |

Gate on the fix: `npm test` 766 (762 pass, 4 skipped, 0 fail); `IMAP_MCP_ENTRY=dist/index.js` entry test pass;
`format:check`, `lint`, `tsc --noEmit`, `build` clean (no `dist` file imports a `.ts` path); `npm audit --omit=dev` 0;
`node --check` on the changed `.js` files.

### B32 review (PR #44), fix check 1

omp on 2ec4d85, 2026-12-16 18:21:20 to 18:23:51, 13 turns, 21,403 input, 10,226 output and 393,344 cache-read tokens,
$0.0063. **Verdict: CONFIRMED.** All four findings are fixed and `parseDate` stays recorded as pre-existing; no new
finding, no defect, no nit (it notes that a template-literal ``import(`./x.ts`)`` isn't matched, a form tsc doesn't emit
in declarations). Its gate in the worktree passed (766 tests: 762 pass, 4 skipped; `tsc --noEmit`, `lint`,
`format:check`, `build` clean). CI on 2ec4d85 green (push 49949753213, pull_request 49949761757).

**omp ran commands outside its allowlist** (inside its worktree): `git check-ignore -v REVIEW_FINDINGS_PR44.md` (a
read-only git command not then listed) and `rmdir .run/tmp` (scratch cleanup allowed only `rm`). The review stage
stopped and reported it; **the owner accepted the run** ("Accept, widen broadly"). The allowlist now covers every
read-only git command, read-only file inspection (`stat`, `file`, `cmp`, `sha256sum`, `realpath`, `basename`,
`dirname`, `du`), `test`/`[`/`false`, and `rmdir` under `.run/tmp` and `.run/logs`.
