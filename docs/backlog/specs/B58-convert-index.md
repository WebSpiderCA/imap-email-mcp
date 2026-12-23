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

Checked against `b57-convert-server` at c0d34cd on 2026-12-23 (Windows, Node 22.22.3, TypeScript 6.0.3). The spec matches
the code: five local imports, all converted; no exports (importing the file starts the server), so there are no exported
names to compare.

**The running code is the same.** With types and comments removed, `src/index.ts` and the base's `src/index.js` give
identical text, and so do the two built `dist/index.js` files.

**Types.** None added to `src/types/index.ts`; `AccountConfig` and `ToolName` are used from it. One private type,
`AccountSwitch`, a switch's value, name and tools: a misspelt tool there is now a type error. `switchState` takes only the
three switches it reads. `toolSelection`'s result is inferred (B43). One `as`: `(err as Error).message` in the password step.
resolvePasswords rejects only with an Error, and the cast reads `message` as before for anything else. One `satisfies`.
No `any`, no `!`, no directive.

**No `.js` is left in `src/`** (`git ls-files 'src/**/*.js' 'src/*.js'` is empty):
- `allowJs` and `checkJs` are out of `tsconfig.json`; the type check, lint and build pass.
- `eslint.config.js` had no exception for `src/*.js`. Its `**/*.js` stays for the tests, `scripts/` and itself; its comment
  says so.
- `npm run dev` runs `src/index.ts`. The published entry is still `dist/index.js`: its first line is the shebang, and
  `npm pack --dry-run` lists the same 132 files with the same modes as the base.
- `test/support/mcp.js` starts `src/index.ts` (the one code line changed in `test/`). Comments in `src/` and `test/` name
  `index.ts`. Nine test titles still say `index.js`, so the tests keep their names.
- `src/types/index.ts`'s header no longer speaks of modules still to be converted.
- README line 7 told a user to point the client at `src/index.js`, which no longer exists: it now says `dist/index.js`, as
  Quick Start does. The rest of README is unchanged.

**No behaviour change** (`.run/tmp/b58/compare.mjs`). The base's entry, `src/index.ts` and `dist/index.js` were started as
child processes with the same explicit environment, nothing of the machine's own settings in it. Exit code, stdout, stderr
and the files made were compared: **883 cases, 2,649 starts, no difference.** No start opened a connection (but for the
waiting call below) and none printed the password.
- Settings, 87: none, each required one missing or blank, odd or wrong values for 30 settings, several wrong at once, two ways of
  naming accounts.
- Folders, 25: ATTACHMENT_DIR missing, relative, a file, or with a file in a subfolder's place; folders that can't be made;
  two accounts. A startup that fails on its settings or a password makes no folder.
- Credentials, 32: one that isn't in the store, for IMAP, SMTP, one account, two, and an accounts file; one that a stand-in
  store gives, so the server starts; accounts files with one account, two (each of the eight switch settings) and wrong ones.
- Switches, 563: every combination of the three, for one account (single and numbered) with 15 forms of IMAP_TOOLS and for
  two accounts with five; then three, 20 and 21 accounts.
- Stdin, 26: closed at once, not there, closed when running, after tools/list, after refused calls and after broken input;
  and closed while a call waits on a silent mail server, which still exits 0 at once.
- Thrown, 150: 25 values (Errors, null, undefined, text, objects, a Symbol) thrown by loadConfig, the password step (first
  and second account), connecting (thrown and rejected) and what follows it.

**Broken copies:** 28 of 28 are caught (`mutants.mjs`), among them the folders made before the passwords, the exit on close
left out and each tool left out of a switch's list. Five type mistakes put into a copy are all refused by tsc.

**Found, left as it is:** no bug. For B61: AGENTS.md prefers `process.exitCode` to `process.exit()`; this file calls
`process.exit(1)` for a failed startup and `process.exit(0)` when the client closes the pipe (D37: unchanged here).

**For the README and CHANGELOG work after B58:** README lines 814 (still speaks of JavaScript not yet converted), 818, 820
and 822 name `.js` files in `src/`; CHANGELOG's Unreleased says no module is converted yet.

## Review

### B58 review (PR #71), step 1

omp (DeepSeek V4.1 Flash) on cb3677f, 2026-12-23, 09:10 to 09:13: no defect, three minor observations. 35,089 tokens in,
10,442 out, 471,552 from the cache, $0.0079. The last row is the review stage's own.

| Finding | Outcome |
|---|---|
| README lines 814 to 822 and CHANGELOG's Unreleased still speak of JavaScript in `src/` | Left, as Step 0 records: for the README and CHANGELOG work at the 3.0 close |
| `test/credentials.test.js:2`, a line this PR changed, still names `credentials.js` | Fixed: `credentials.ts` |
| `(err as Error).message` is not `AGENTS.md`'s `instanceof` form | By design (Step 0): it reads `message` as before for anything thrown |
| `test/attachments.test.js:754`'s comment names `src/lib/attachments.js`, which no longer exists | Fixed: `attachments.ts`. No other comment in `src/` or `test/` names a converted module's `.js`; test titles keep theirs |

### B58 review (PR #71), step 3: fix check 1

omp on 4c8f99f, 2026-12-23, 09:14 to 09:15: **confirmed**, no defect, no nit. 11,315 tokens in, 3,807 out, 135,552 from
the cache, $0.0026.


**Last conversion (B58):** also remove `allowJs` from `tsconfig.json` (no `.js` is left in `src/`), rename the `dev` script to `node src/index.ts`, and check `git ls-files 'src/**/*.js'` is empty.

**From B43 (PR #55):** type `toolSelection`'s result as `ReturnType<typeof toolSelection>` (config.ts), not a hand-written copy.
