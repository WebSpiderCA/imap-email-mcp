# B39: Convert `accounts` to TypeScript (D37)

## Goal

Convert `src/lib/accounts.js` (516 lines) to `src/lib/accounts.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b39-convert-accounts` off `b38-convert-signature-file`,
against `b38-convert-signature-file`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: nothing local. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/accounts.js src/lib/accounts.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./accounts.js` / `../accounts.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b38-convert-signature-file:src/lib/accounts.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b38-convert-signature-file`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/accounts.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B39 Status cell.

## Step 0

Checked against `b38-convert-signature-file` at 117df2f on 2026-12-16 (Windows, Node 22.22.3, TypeScript 6.0.3). The
spec matches the code: 516 lines (the plan's table says 492), no local import (only `node:fs` and `node:path`), eleven
exports (`ACCOUNT_NAME`, `ACCOUNT_SETTINGS`, `MAX_ACCOUNTS`, `OWNER_ONLY_ADVICE`, `SERVER_WIDE_SETTINGS`,
`accountProblem`, `accountsFileProblems`, `crossAccountProblems`, `duplicateKey`, `findAccounts`, `othersMayWrite`).

**Import form:** `git grep -n "accounts\.js\b" -- . ':!docs/backlog'` listed 5 importers before (`index.js`,
`checkState.js`, `config.js`, `server.js` through `./accounts.js` or `./lib/accounts.js`, `test/accounts.test.js`
through `../src/lib/accounts.js`), three comments in `config.js` and seven in `src/types/index.ts`; after, it lists
nothing: each importer names `accounts.ts`, and so does each comment (as B32, B36 and B38 did). The test's change is
its import line only. **No config names the file** (not `eslint.config.js`, `.prettierignore`, `package.json`,
`tsconfig.json`, the workflows, `scripts/`; `.env.example` names `accounts.json`), so the rename commit holds only the
rename. `dist/lib/accounts.js` imports only `node:fs` and `node:path`; `accounts.d.ts` imports `node:fs`'s `Stats` and
`../types/index.js`, and `types/index.d.ts` now imports `../lib/accounts.js` (type only); `fix-dts-imports` rewrites 11
paths in 8 of 31 `.d.ts` files (9 in 6 on the base). No `dist/` `.js` or `.d.ts` names a `.ts` path.

**From B29: `AccountSettingName` is derived.** `src/types/index.ts` now has `export type AccountSettingName = keyof
typeof ACCOUNT_SETTINGS` (an `import type` of `ACCOUNT_SETTINGS` from `../lib/accounts.ts`, so the file is still types
only and empty at runtime) in place of the 31 names written out; `AccountSettings`, `FoundAccount` and
`FindAccountsResult` use it as before. `ACCOUNT_SETTINGS` gets `as const` (no runtime change: the object isn't frozen,
only read-only to the compiler), so a module-private `SettingType` (`(typeof ACCOUNT_SETTINGS)[AccountSettingName]`,
`"string" | "number" | "boolean" | "password"`) is derived from its values too. Shown: a copy of `accounts.ts` and
`types/index.ts` under `.run/tmp/b39/derive/` with a probe `const added: AccountSettingName = "IMAP_NEW_SETTING"`
fails `tsc` (TS2322) as it is and passes once `IMAP_NEW_SETTING: "string"` is added to the copy's `ACCOUNT_SETTINGS`.
No other union in `types/index.ts` comes from this module: `FindAccountsResult`'s `way` values stay written out there,
and findAccounts' declared return type (`FindAccountsResult`, with `Extract<…>` for the numbered and file helpers) makes
`tsc` check every `way` the code returns against it. `FileId` stays as it is (attachments.js reads it too: B41).

**The accounts file's JSON (B29 left it module-private here):** the file is read as `unknown` and narrowed one level
at a time by `isPlainObject`, now a type guard to a module-private `JsonObject` (`Record<string, unknown>`): the file,
its `accounts`, each account's settings. An all-optional typed shape (`{ accounts?: { [name]: { IMAP_HOST?: string;
… } } }`) would describe values before the code has checked them (as B29 kept `saveSent` a `string`); every value
stays `unknown` until its check, and what it resolves into is the shared `AccountSettings`. The format is in
readAccountsFile's TSDoc. **No type added to `src/types/index.ts`.**

**Module-private types** at the top of `accounts.ts`: `SettingType`, `TypeofResult` and `ValueKind` (kindOf's
result), `JsonObject`, `NumberedResult` and `FileResult` (`Extract`s of `FindAccountsResult`), `NumberedEntry`,
`StatLike` (`Pick<Stats, "uid" | "mode" | "isDirectory">`, what othersMayWrite reads, so the tests' stand-in stats
fit), `OthersMayWriteOptions` (`platform?: NodeJS.Platform`, `uid?: number | undefined`, `realpath?`, `stat?`),
`WriteProblem` (`{ problem; at: string | null }`), `LabelledAccount` (`Pick<AccountConfig, "label" | "prefix">`: an
AccountConfig or a FoundAccount), `AttachmentAccount` (`Pick<AccountConfig, "label" | "attachmentDir">`) and
`AccountWithDir`. `env` is `NodeJS.ProcessEnv` (loadConfig passes `process.env`), `file` `string | undefined`.

**Narrowing, and every runtime change** (a code-only diff, `.run/tmp/b39/codediff.mjs`: both files through
`ts.transpileModule` with comments removed, then Prettier; nothing else differs):
- A module-private `errorField(err, "code" | "message")` reads a caught `unknown` as `err?.code` / `err?.message` did
  (`Reflect.get` on an object or function, so own, inherited and getter fields alike; undefined for null, undefined and
  primitives). othersMayWrite's two `err?.code || "error"` and the JSON.parse catch's `String(err?.message)` give the
  same for every value; readSmallFile's `err.code` the same for every value but a thrown null or undefined (the old
  threw TypeError, the new rethrows it), and nothing there throws one; readAccountsFile's `fail(err.message)` is
  `fail(String(errorField(err, "message")))`, the same for anything with a string message, which is all readSmallFile
  throws (its own Errors and Node's).
- `isSettingName` (`key is AccountSettingName`, `Object.hasOwn` as before) types the file's keys; SUFFIXES' keys go
  through `.filter(isSettingName)`, which keeps every one (they are ACCOUNT_SETTINGS' own keys), so its Map is
  `Map<string, AccountSettingName>`.
- numberedAccounts: `NUMBERED.exec(key)`'s groups read with `?.[1]`/`?.[2]` and a Defensive skip when undefined (findAccounts
  lists only keys NUMBERED matches; the old destructuring threw TypeError on a null match); `env[key]` read once into
  `value` just before the entry is made (the same read, in the same order: the compare's Proxy environment logs the same
  reads) with a Defensive skip for undefined (the key was listed only for a value that isn't blank); a Defensive skip when
  `byNumber.get(num)` is undefined in the second loop (num is one of its keys).
- readAccountsFile: the size message's `value > MAX_SAFE_INTEGER` is `typeof value === "number" && …` (its kind is the
  setting's, a number, so always true there); the settings are gathered in a `Record<string, string>`, since only a key
  that passed every check (an account setting) gets a value.
- accountsFileProblems and crossAccountProblems: the ATTACHMENT_DIR filter is a type predicate (`a is AccountWithDir`),
  so `a.attachmentDir && …` is `!!a.attachmentDir && …` (the same truthiness); crossAccountProblems' pair gets a
  Defensive skip when `withDir[i]` or `withDir[j]` is undefined (both are below its length, and filter leaves no holes).
- duplicateKey's `JSON.parse` of one key is given the type `string` (`const key: string = JSON.parse(…)`: the slice is
  one JSON string, quote to closing quote), the one place a library `any` meets a type; no `any` is written.
- **Assertions, exactly:** one `as const` (ACCOUNT_SETTINGS) and one non-null `!` (`byNumber.get(num)!`, right after its
  `has()`/`set()`, as `AGENTS.md` allows); no other `as` (the three in the imports are renames), no `any`, no
  `no-explicit-any` warning. Type predicates: `isSettingName`, `isPlainObject` and the two ATTACHMENT_DIR filters.

**TSDoc:** every fact of the old JSDoc kept (B21, D34, D41; nothing reads a password; the file's format, types, no
passwords, all or nothing; OpenSSH's check, AC4, ST8, the sticky bit, the symlink steps of the 2.3 review, null on
Windows and for a missing path, options for the tests; one handle, 1 MiB, FIFO; AC3; the setting-name rewriting rules),
with each parameter and result, and what throws: findAccounts TypeError for a null or undefined `env` or a value that
can't be made text; othersMayWrite TypeError for null `options`; accountProblem TypeError for a null or undefined
account; readSmallFile its Errors starting with `where`; readAccountsFile nothing (every failure is a problem). Added
comments: the read loop's bound, the Defensive checks, why `typeof` is there for the compiler.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b39/probe.ts`, not committed) calls every export
as config.js (findAccounts on `process.env` and the way's fields, accountProblem, crossAccountProblems,
accountsFileProblems on a ServerConfig's accounts), index.js (accountProblem on an AccountConfig), checkState.js
(othersMayWrite with options undefined or the tests' stand-ins, duplicateKey, ACCOUNT_NAME, MAX_ACCOUNTS,
OWNER_ONLY_ADVICE), server.js and the tests do; `tsc` passes, and 20 `@ts-expect-error` lines hold (no environment; a
non-text file; `accounts` on `single`; `file` on `numbered`; an unknown way; a non-text message; a null account; a
numeric label; a Config for the accounts; null for the file; a numeric ATTACHMENT_DIR; platform "plan9"; a text uid; a
stat without isDirectory; null options; the result unnarrowed from null; duplicateKey on an object; MAX_BODY_CHARS as
an AccountSettingName; writing ACCOUNT_SETTINGS; a setting type outside the four). A copy with the first one removed
fails `tsc`.

**Found and left as it is (a note, not a defect; D50):** duplicateKey's scan assumes a valid JSON text: on an
unterminated string (`{"a`) its inner `while` never ends. Both callers (readAccountsFile, checkState.js's parseState)
call it only after JSON.parse has accepted the text, so it can't happen there; the TSDoc now states the precondition.
A bound on `j` (stop at `text.length`) would make it safe for any caller; for the owner to decide whether it is an item.

**No behaviour change:** the exported names and values, from `.run/tmp/b39/compare.mjs` importing `git show
b38-convert-signature-file:src/lib/accounts.js` and `accounts.ts` through Node's type stripping, are the same: the
eleven above (each function's name and length, each constant's JSON, ACCOUNT_NAME's source and flags). The script
compares **6,626 results, all identical** (the value, with bigint file ids, or the error's class, `code` and message; 396 of them the order of othersMayWrite's stat calls, one the environment's reads, one the names):
findAccounts on 68 paths under `.run/tmp/b39/fs` (deleted afterwards), 64 of them files it writes: good, a BOM and two BOMs,
empty, white space, Latin-1, an encoded surrogate, four kinds of invalid JSON (with and without a line and column),
trailing text, an array, null, a number, a string, an extra key (and a 60-character one), no `accounts`, `accounts`
as an array, null, text or `{}`, 20 and 21 accounts, bad and reserved names, settings of every kind, IMAP_PASSWORD and
SMTP_PASSWORD, unknown keys, every server-wide key, `__proto__`, `toString` and `constructor` keys and a `__proto__`
account, every setting right and each wrong (text, number, boolean, null, array, object), twelve numbers (1e21, -1e21,
1.5, -1.5, MAX_SAFE_INTEGER and one more, -1, 0, -0, 1e400, 1E3, 60 digits), duplicate keys (top level, an account, a
setting, an escaped one, a 70-character one, nested in a second account) and look-alikes in strings and arrays, exactly
1 MiB, 1 MiB + 1, a large valid file; and a folder, missing, in a missing folder, through a junction; plus 9 path forms
(padded, relative, `./`, "", blank, `..` segments, a NUL, upper case); each alone, with the server-wide variables, and
in conflict with the single-account and numbered ways; 11 non-text `file` values; 52 environments (single, blank,
null, 0 and false values, every single setting, conflicts, more than five names, IMAP_2_, gaps, lower and mixed case,
leading zeros, 0, 21, 99 and 100, unknown and IMAP_-prefixed suffixes, every setting's numbered name, server-wide names
per account, no NAME, blank, padded, upper-case, reserved, 32-, 33- and 80-character and quoted names, duplicates,
non-text values, 20 and 21 accounts, malformed names, a full-width digit, a `__proto__` key), each with no, a blank and
a real file; 7 non-environments and no arguments; and a Proxy environment whose reads (which keys, in which order)
are the same. duplicateKey on 29 valid JSON texts (escapes, nested and array objects, look-alikes in strings, 200
levels deep, astral keys) and 5 non-texts. othersMayWrite through its options (the injectable `platform`, `uid`,
`realpath`, `stat`): 3,024 owner/mode grids (file owner and mode × the folder at fault × its owner and mode, sticky
included, on linux and darwin), 396 symlink-step cases (11 links × 6 folder stats × 6 places, each with the order of its stat calls compared too), 66 failing
stat and realpath cases (with a code, an empty or numeric code, none, a thrown null, undefined, string, plain object,
function and inherited code), and 85 odd option sets (win32, no or non-numeric uid, other platforms, a stat giving
nothing, null and non-object options) on 5 paths; the defaults on a real file and a missing one. accountProblem on 13
accounts × 11 messages (quoted values, IMAP_PASSWORD beside IMAP_PASSWORD_CREDENTIAL, word edges, `$` patterns) and 4
bad calls; accountsFileProblems and crossAccountProblems on 14 folder forms × 14 (same, trailing separator, nested,
a name with another's as a prefix, upper case, missing, a junction, relative, "", null, undefined, the root) × 9 file
forms, and bad lists. Outcomes covered: every way and nearly every message (each listed in the script's tally), the
three othersMayWrite problems, null and TypeErrors. The built `dist/lib/accounts.js` gives the same 6,626. Mutants
show the script sees a change: `.run/tmp/b39/mutant.ts` (names to 31 characters, the sticky bit as 0o2000) 239
differences; `mutant2.ts` (the size test with `>=`, every string taken as a key, the prefix's number cut one short)
34. **Not run here:** a FIFO and a file that grows past 1 MiB between the fstat and the read (no message differs in
code there: the diff shows those lines unchanged), and real POSIX owners and modes: othersMayWrite's POSIX branches
run on Windows only through its options, as above and as accounts.test.js's own option test does on every platform.
CI's Linux jobs (ubuntu-latest, each Node version) also run them on real files: accounts.test.js's "on Linux and
macOS, an accounts file writable by group or others, or in such a folder, is refused at startup" (the file 0620, its
folder 0777, a symlink in a folder made 0777) and newsince.test.js's IMAP_STATE_DIR owner-only test, both skipped on
Windows.

## Review

### B39 review (PR #51), step 1

omp (DeepSeek V4.1 Flash) on 1da5273, 2026-12-16 23:47:20 to 23:51:39; 48,381 input, 16,185 output and 991,360
cache-read tokens; $0.0124; 19 turns, every command within its allowlist (no flagged call). **Verdict: APPROVED**
(no findings: no defect, no minor, no nit). It found the rename commit a pure rename and every runtime difference in
the conversion one that Step 0 records; `AccountSettingName` derived via a type-only import matches the 31 names
written out before, and `dist/types/index.js` stays `export {};`. Its checks: `tsc --noEmit`, `lint`,
`format:check`, `build` (fix-dts-imports: 11 paths in 8 of 31 files; no built file imports a `.ts` path) and
`test/accounts.test.js` (49 tests: 48 pass, 1 skipped), all clean. Its notes (not findings): `duplicateKey`'s
unterminated-string loop (D50, recorded for after B58) and the `numberedAccounts` Defensive skips (reachable only
through a stateful Proxy `env`). No step 2 or fix check was needed.


**From B29 (PR #41):** `src/types/index.ts` holds unions written out by hand from this module's values (see B29's Step 0). Derive each one from the real values here instead (for example `(typeof X)[number]` or `keyof typeof X`), make `types/index.ts` re-export or use the derived type, and show that a value added to the source would change the type.
