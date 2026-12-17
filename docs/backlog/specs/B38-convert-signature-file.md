# B38: Convert `signatureFile` to TypeScript (D37)

## Goal

Convert `src/lib/signatureFile.js` (96 lines) to `src/lib/signatureFile.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b38-convert-signature-file` off `b37-convert-message`,
against `b37-convert-message`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: nothing local. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/signatureFile.js src/lib/signatureFile.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./signatureFile.js` / `../signatureFile.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b37-convert-message:src/lib/signatureFile.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b37-convert-message`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/signatureFile.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B38 Status cell.

## Step 0

Checked against `b37-convert-message` at 0e002d6 on 2026-12-16 (Windows, Node 22.22.3). The spec matches the code: 96
lines (the plan's table says 90), no local import (only `node:fs` and `node:path`), one export, `readSignature`;
`signatureInAttachmentDir` and the constants `MAX_SIGNATURE_BYTES` and `READ_SIGNATURE` are module-private.

**Import form:** `git grep -n "signatureFile\.js" -- . ':!docs/backlog'` listed 3 importers before (`compose.js` and
`config.js` through `./signatureFile.js`, `test/accounts.test.js` through `../src/lib/signatureFile.js`) and the
`AccountConfig` comment in `src/types/index.ts`; after, it lists nothing: each importer names `signatureFile.ts`, and
so does the comment (as B32 and B36 did for theirs). The test's change is its import line only. **No config names
the file** (not `eslint.config.js`, `.prettierignore`, `package.json`, `tsconfig.json`, the workflows, `scripts/`),
so the rename commit holds only the rename. `dist/lib/signatureFile.js` imports only `node:fs` and `node:path`;
`signatureFile.d.ts` imports `../types/index.js` (`fix-dts-imports` now rewrites 9 paths in 6 of 31 `.d.ts` files; 8
in 5 on the base). No `dist/` `.js` or `.d.ts` names a `.ts` path.

**No type added to `src/types/index.ts`.** Two module-private types at the top of `signatureFile.ts`:
`SignatureConfig` (`Pick<AccountConfig, "signatureFile" | "attachmentDir" | "otherAttachmentDirs">`, the three
fields it reads; compose.js and config.js pass a whole `AccountConfig`, accounts.test.js a copy with another path) and
`ReadSignatureOptions` (`{ showPath?: boolean | undefined }`). The result is `string | null` (null: unset, or nothing
left once the BOM and the trailing line breaks are dropped), as today. The helpers are typed `(file: string, dir:
string): boolean` and `(err: unknown): unknown`.

**Library types:** Node's own (`node:fs`, `node:path`); nothing needed narrowing but the caught error. `catch (err)`
is `unknown`, and the old `err.code` doesn't type-check on it. A module-private `errorCode` gives `typeof err ===
"object" && err !== null && "code" in err ? err.code : undefined`, read once into `code`. Everything thrown in that
`try` is an Error (Node's file system and argument errors, with a `code`; this function's own, without), and for any
Error, with its `code` own or inherited, it gives what `err.code` gave; only a thrown null, undefined or function
would differ, and nothing there throws one. The `${code}` template is unchanged (no `String()`), so a code is written
as before. **No `as`, no `!`, no `any`**, no `no-explicit-any` warning. One comment added: the read loop's bound (each
pass reads at least one byte into the 10 KB + 1 byte buffer, or ends the loop).

**TSDoc:** every fact of the old JSDoc kept (read at every compose, UTF-8, the BOM, line breaks, null, the absolute
path (CR7), not inside ATTACHMENT_DIR (FS10) or another account's (B21), one handle (FS5), at most 10 KB + 1 byte, a
FIFO never blocks, showPath (FS6), an ATTACHMENT_DIR that can't be resolved holds nothing, Windows' case folding);
added: each parameter, the result, and what throws. readSignature throws Error naming SIGNATURE_FILE for a relative
path and a missing, unreadable (the code in brackets), non-file, over-10 KB, in-folder or non-UTF-8 file; TypeError
for a null or undefined `config` or a null `options` (a number or a string destructures); Node's TypeError for a
`signatureFile` that is truthy but isn't a string (a falsy one, 0 or false, is unset: null). The system error codes
named as examples are ENOENT, EACCES and ENOTDIR (not EISDIR: a directory opens, and is "not a file").
signatureInAttachmentDir throws the file system's error when the file's own real path can't be resolved (readSignature
then reports "does not exist" or "can't be read").

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b38/probe.ts`, not committed) calls readSignature
as composeSignature, validateConfig and accounts.test.js do, on the three fields alone, and on a `Config` narrowed to
its account; `tsc` passes, and 13 `@ts-expect-error` lines hold (the result used unnarrowed from null, as a number and
as undefined; no config; null; a `ServerConfig`; an unnarrowed `Config`; `signatureFile: 1`; no `attachmentDir`;
`otherAttachmentDirs` as text; `showPath: "yes"`; null options; an unknown option). A copy with the first one removed
fails `tsc`.

**Found and left as it is (notes, not defects; D50: no change in a conversion):** the in-folder check (FS10) compares
real paths, so (1) a **hard link** outside ATTACHMENT_DIR to a file in it is read as the signature (the compare below
shows it, before and after), and (2) the check resolves the **path** after the read, not the open handle, so a path
re-pointed between the open and the realpath is checked as its new target. Both need someone who can already change
the operator's file system (an email can't make a link: saving an attachment writes a regular file); a
check of the handle's device and file id against the folder's would close both. For the owner to decide whether it
is an item.

**No behaviour change:** a code-only diff (`.run/tmp/b38/codediff.mjs`: both files through `ts.transpileModule` with
comments removed, then Prettier) differs only in `errorCode` and its use above. The exported names, from
`.run/tmp/b38/compare.mjs` importing `git show b37-convert-message:src/lib/signatureFile.js` and `signatureFile.ts`
through Node's type stripping, are the same: `readSignature`, a function of length 1. The script compares **65,872
results, all identical** (the value, or the error's class, `code` and message), on real files it makes under
`.run/tmp/b38/fs` and deletes afterwards. 47 signature paths: 32 on disk or missing (missing, in a missing folder,
empty, CRLF, CR only, a BOM, a BOM only, two BOMs, line breaks only, leading and trailing white space, Latin-1, an
encoded surrogate, an overlong and a truncated sequence, a NUL, bidi and astral text and U+2028, exactly 10,240 bytes
and with a CRLF ending, 10,241 bytes, 1 MiB, a two-byte character across the limit, a directory, ATTACHMENT_DIR
itself, files in it, its outbox/ and a deep folder, in another account's folder, in a folder whose name has
ATTACHMENT_DIR's as a prefix, a junction into ATTACHMENT_DIR and a file through it, a hard link to a file in it) and 15
other values (undefined, null, "", relative, `./`, `~/`, `..` and `.` segments, upper case, a NUL in the path, 0, a
number, `true`, an object, an array); × 14 ATTACHMENT_DIRs (none, "", the folder, with a trailing separator, upper
case, a subfolder, another, missing, relative, a file, the signatures' parent, the junction, the root, a number) × 10
`otherAttachmentDirs` (missing, null, empty, folders that hold or don't hold the file, a missing one, a number, "",
the junction) × 10 option forms (none, undefined, `{}`, showPath true, false, "no", 0, a number, a string, null); 7
configs (null, undefined, `{}`, a number, text, no attachmentDir, a null list) × 10 option forms; no arguments; and a
Proxy config whose reads (which fields, in which order) are the same. Outcomes covered: 26,010 values and each error
(not absolute, does not exist, can't be read (`ERR_INVALID_ARG_VALUE`), not a file, 10,241 and 1,048,576 bytes,
inside ATTACHMENT_DIR, inside another account's folder, not UTF-8, Node's TypeErrors). The built
`dist/lib/signatureFile.js` gives the same 65,872. Mutants show the script sees a change: `.run/tmp/b38/mutant.ts` (the
folder prefix without the separator) 522 differences; `mutant2.ts` (only ENOENT kept as a code, the size test with
`>=`) 3,780. **Not run on Windows:** the four file symlink cases (a link out of the folder into it, a link in it to a
file outside, a dangling link, a link to a directory) fail with EPERM here (no Developer Mode), so the junction (a
directory link, resolved by the same realpath) stands in for them; a FIFO can't be made on Windows, and CI's Linux run
has drafts.test.js's FIFO test (FS5). On Windows a directory opens, so it gives "is not a file" (EISDIR never occurs
here).

## Review

### B38 review (PR #50), step 1

omp (B38-review-1) reviewed 64c1a97: 2026-12-16 22:16:45 to 22:21:01, 30,805 input, 20,479 output and 571,008
cache-read tokens (16,234 reasoning), $0.0107. Verdict APPROVED with two TSDoc nits. Its gate in its worktree: tsc,
lint, format:check and build clean; 766 tests, 762 pass, 4 skipped; audit 0; node --check clean.

**Off-list write, accepted by the owner:** omp's probe (`.run/tmp/b38probe.mjs`, deleted by omp) made its scratch
folder with `mkdtempSync(join(tmpdir(), "b38probe-"))`, so it created a folder and one file in the OS temp folder,
outside the worktree and outside the allowlist (scratch files only under `.run/tmp/` and `.run/logs/`), then removed
them; nothing was left. Every other call was on the allowlist. The owner accepted the run ("Accept"); omp's reviewer
notes now forbid a probe creating anything outside `.run/tmp/`.

### B38 review (PR #50), step 2

| Finding | Outcome |
| --- | --- |
| 1 (nit) readSignature's TSDoc says Node's TypeError when `signatureFile` "is set but isn't a string"; a falsy non-string (0, false) returns null at `if (!file)` | Fixed: "truthy but isn't a string (a falsy one, such as 0 or false, is taken as unset: null)"; Step 0 above says the same |
| 2 (nit) readSignature's TSDoc gives EISDIR as an example code; a directory opens and is rejected as "not a file", so EISDIR doesn't come from this path | Fixed: ENOTDIR in its place, in readSignature's and errorCode's TSDoc (errorCode's listed EISDIR too); Step 0 above names the examples |

Comments only: no runtime change, so no new test (the compare in Step 0 stands).

### B38 review (PR #50), fix check 1

omp on 88d912f, 2026-12-16 23:19:26–23:19:49 (23 s); 6 turns, 9,669 input, 1,645 output (656 reasoning) and 100,096
cache-read tokens; $0.0017; every command within its allowlist (read-only git, cat, sed and its review file), no
flagged call. **Verdict: CONFIRMED**: both nits fixed and accurate against the code, no new finding (a comments-only
commit, so it reran no checks). PR CI on 88d912f green (run 49990929784). No leftover nits.
