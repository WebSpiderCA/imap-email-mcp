# B58: Convert `index` to TypeScript (D37)

## Goal

Convert `src/index.js` (100 lines) to `src/index.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b58-convert-index` off `b57-convert-server`,
against `b57-convert-server`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `./lib/accounts`, `./lib/config`, `./lib/constants`, `./lib/credentials`, `./lib/server`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/index.js src/index.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./index.js` / `../index.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b57-convert-server:src/index.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b57-convert-server`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/index.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B58 Status cell.

## Step 0

(Filled in by the build stage: the types added to `src/types/index.ts` and who uses them, each library type that
needed narrowing and how, any `no-explicit-any` warning left and why, any bug found and left as it is.)

## Review

(Filled in by the review stage.)


**Last conversion (B58):** also remove `allowJs` from `tsconfig.json` (no `.js` is left in `src/`), rename the `dev` script to `node src/index.ts`, and check `git ls-files 'src/**/*.js'` is empty.

**From B43 (PR #55):** type `toolSelection`'s result as `ReturnType<typeof toolSelection>` (config.ts), not a hand-written copy.
