# B42: Convert `checkState` to TypeScript (D37)

## Goal

Convert `src/lib/checkState.js` (336 lines) to `src/lib/checkState.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b42-convert-check-state` off `b41-convert-attachments`,
against `b41-convert-attachments`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `./accounts`, `./errors`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/checkState.js src/lib/checkState.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./checkState.js` / `../checkState.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b41-convert-attachments:src/lib/checkState.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b41-convert-attachments`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/checkState.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B42 Status cell.

## Step 0

Checked against `b41-convert-attachments` at 9875941 on 2026-12-17 (Windows, Node 22.22.3, TypeScript 6.0.3). The
spec matches the code: 336 lines (the plan's table says 322); local imports `./accounts` and `./errors` (both
converted), plus `node:crypto`, `node:fs` and `node:path`; seven exports (`MAX_STATE_BYTES`, `MAX_STATE_FOLDERS`,
`STATE_FILE`, `markChecked`, `readState`, `serverId`, `stateDirProblem`).

**Import form:** `git grep -n "checkState\.js\b" -- . ':!docs/backlog'` listed 6 lines before: 3 importers
(`config.js` through `./checkState.js`, `tools/read.js` through `../checkState.js`, `test/newsince.test.js` through
`../src/lib/checkState.js`) and 3 comments naming this module (two in `accounts.ts`, one in `src/types/index.ts`).
After, it lists nothing: each importer names `checkState.ts`, and so does each comment (as B39 and B41 did). The test's
change is its import line only. **No config names the file** (not `eslint.config.js`, `.prettierignore`,
`package.json`, `tsconfig.json`, the workflows, `scripts/`, README), so the rename commit holds only the rename.
`dist/lib/checkState.js` imports `node:crypto`, `node:fs`, `node:path`, `./accounts.js` and `./errors.js`;
`checkState.d.ts` imports `othersMayWrite` from `./accounts.js` (for `typeof`) and a type from `../types/index.js`;
`fix-dts-imports` rewrites 16 paths in 11 of 31 `.d.ts` files (14 in 10 on the base). No `dist/` `.js` or `.d.ts`
imports a `.ts` path.

**No type added to `src/types/index.ts`.** The state's shapes are this module's file format; its importers are
JavaScript until B43 (config) and B54 (tools/read), and each can derive what it needs (`ReturnType<typeof
readState>`, `Parameters<typeof markChecked>[1]`) or move a shape there when it is converted. Derived rather than
written again: `StateDirOptions` (`Parameters<typeof othersMayWrite>[1]`: accounts.ts keeps its options type
module-private, and stateDirProblem passes the value on as it is) and `ServerIdConfig` (`{ imap: Pick<AccountConfig["imap"],
"host" | "port" | "user"> }`, the three fields serverId reads).

**Module-private types** at the top of `checkState.ts`: `StateDirOptions`, `ServerIdConfig`, `FolderState`
(`uidvalidity: string; last_uid: number; checked_at: string`), `AccountState` (`server`, `folders: Map<string,
FolderState>`), `StateAccounts` (`Map<string, AccountState>`), `StoredState` (readState's result: `accounts` and
`warning?: string`, present only for a corrupt file, as the code returns it), `ParsedState` (a union: `{ accounts }`
or `{ problem }`), `SerializedAccount` (the file's account object), `MarkCheckedOptions` (`account`, `server`,
`folder`, `uidvalidity` as `string`, `uid: number`, `now?: Date | undefined`), `ValueKind` and `JsonObject`
(`Record<string, unknown>`, as accounts.ts). markChecked's `folder`, `uidvalidity` and `uid` are typed as what is
stored: tools/read.js reaches the call only after its `after` callback has set `key` (a string) and `uidvalidity`
(`String(box.uidValidity)`), and the runtime checks for a value the file can't hold (an empty or 1001-character name,
NaN for a missing UID) stay as they are; the typed callers' proof is the probe below.

**Narrowing, and every runtime change** (a code-only diff, `.run/tmp/b42/codediff.mjs`: both files through
`ts.transpileModule` with comments removed, then Prettier; nothing else differs, declarations in the same order):
- The state file is read as `unknown` (`let json: unknown = JSON.parse(text)`) and narrowed one level at a time by
  `isPlainObject`, now a type guard to `JsonObject` (accounts.ts's pattern); `isFolderKey`, `isUidValidity` and
  `isLastUid` are type guards too (`folder is string`, `v is string`, `n is number`), so each field is typed only after
  its check. They are one-way guards (true means the type; false is also returned for strings and numbers that fail
  the rule), used only in checks whose false branch returns or throws.
- `isLastUid` is `Number.isSafeInteger(n) && typeof n === "number" && n >= 0`: Number.isSafeInteger is false for
  every non-number (a bigint, numeric text, an object with valueOf), so the typeof adds no case; it types `n` for the
  compare. The same calls first, with no coercion or getter between.
- A module-private `getErrorField(err, "code" | "message")` (credentials.ts's getErrorField body, as attachments.ts's
  getField and accounts.ts's errorField: none is exported, and sharing one is a refactor for after B58) replaces every
  `err.code`, `err?.code` and `err?.message` of a caught value (`Reflect.get` on an object or function: own, inherited
  and getter fields alike; undefined for null, undefined and primitives). Each read stays where it was (readState's
  ENOENT/ENOTDIR test still reads `code` once or twice). markChecked's `failed` gives the same for every value. The one
  difference: a caught null or undefined made the old code throw TypeError ("Cannot read properties of null (reading
  'code')") in stateDirProblem's stat catch, readState's two catches and keepCorrupt's claim loop; the new code reads
  undefined, so it says "can't be checked (error)", "can't be read (error)", rethrows the value, or (through
  markChecked's `failed`) "could not be written (error)". Only Node's fs functions throw there, and none throws null
  or undefined.
- readState's `parsed.problem ? corrupt(parsed.problem) : parsed` is `"problem" in parsed ? …`: parseState's problem
  is always a non-empty phrase, so the result is the same for everything it returns; the union needs `in` to narrow.
- `serialize`'s two `Object.create(null)` objects are given their types by annotation (`const out:
  Record<string, SerializedAccount> = Object.create(null)`): the one place a library `any` meets a type; no `any` is
  written.
- **Assertions, exactly** (`.run/tmp/b42/assertions.mjs`, a TypeScript AST count): no `as` (the one in the imports
  is the `constants as fsConstants` rename), no non-null `!`, no `satisfies`, no `any`, no `no-explicit-any` warning.
  Four type predicates: `isFolderKey`, `isUidValidity`, `isLastUid`, `isPlainObject`.

**TSDoc:** every fact of the old JSDoc kept (B23, D33, D41; the file holds no password, content, subject or address;
corrupt files kept, never trusted in part; the 2.3 audit's ST8 and ST2; the Maps and `__proto__`; ENOTDIR vs ENOENT;
the exclusive claim and its -1, -2 names; the merge rules; the caps), with each parameter and result, and what throws:
stateDirProblem Node's TypeError for a non-text `dir` and othersMayWrite's TypeError for null `options`; serverId
TypeError for a null or undefined config or `imap`; readState its two Errors and Node's TypeError; markChecked
InputError (nothing made: the name, UID or UIDVALIDITY; nothing written: the three caps), its "could not be written"
Error, readState's Errors as they are, RangeError for an invalid `now`, TypeError for null or undefined options. The
order is stated as it is: the name and values are checked before IMAP_STATE_DIR is made; the caps after it is made and
the file re-read, before anything is written. TSDoc added for the four predicates, `kindOf`, `isPlainObject`,
`extraKeys`, `parseState`, `serialize`, `writeAtomically`, `getErrorField`; MAX_UID's comment says where the value
comes from (RFC 3501's UIDs are 32-bit); the read loop's and the write loop's bounds are stated.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b42/probe.ts`, not committed) calls every
export as config.js (stateDirProblem on a truthy `stateDir`), tools/read.js's listNew (serverId on an AccountConfig,
readState's entry and folder read after narrowing, `stored.last_uid`, `state.warning`, markChecked's result) and
newsince.test.js (the POSIX stand-in options, `platform: "win32"`, a fixed `now`, iteration over the Maps) do; `tsc`
passes, and 23 `@ts-expect-error` lines hold (a numeric IMAP_STATE_DIR; null options; an unknown option; platform
"plan9"; a text uid; the result unnarrowed from null; serverId without `imap`; a text port; readState with no folder;
the accounts read as an object; an entry unnarrowed from undefined; a last_uid as a string; the warning unnarrowed; a
`problem` field on the stored state; markChecked without options; a text UID; a numeric UIDVALIDITY; a folder that
may be undefined; no account; a text `now`; an unknown option; the result as a string; writing STATE_FILE). A copy
with the first one removed fails `tsc`.

**Found and left as they are (notes, not defects; D50):** (1) Two processes sharing one IMAP_STATE_DIR can lose a
mark: nothing locks the file between markChecked's re-read and its rename, so when both mark at the same moment the
later rename wins and the other's entry is dropped (or its UID moves back). Within one process two marks never
interleave (markChecked is synchronous), which the compare's two-marks-in-a-row sequences show. A lock file or a
compare-and-retry would close it. (2) keepCorrupt's claim loop has no bound of its own: it ends at the first name not
taken, and passes only names that exist (a file system that answered EEXIST for every name would keep it going).
For the owner to decide whether either is an item.

**No behaviour change:** `.run/tmp/b42/compare.mjs` imports `git show b41-convert-attachments:src/lib/checkState.js`
(its two local imports pointed at the same `src/lib/*.ts`, so both share one `errors.ts`) and the new module through
Node's type stripping, and compares **2,143 results** (the value, with Maps written out, or the error's class, `code`
and message; with the case folder's whole tree afterwards: each file's name, size, mode and text or hash, a temporary
file's random part masked). The exported names and values (each function's name and length, each constant's JSON)
are the same. **2,113 are identical; the 30 that differ are all the one kind above** (the script checks each: the old
threw "Cannot read properties of null|undefined (reading 'code')"). The cases, each on its own real folder under
`.run/tmp/b42/fs` (deleted afterwards): stateDirProblem 693 (17 path forms: relative, `./`, empty, missing, deep
missing, a folder, a file, under a file, a junction, a trailing separator, forward slashes, upper case, `..`, a NUL,
drive-relative, `\\?\`, the root; × 5 option sets including win32 and null; 7 non-text paths; 540 POSIX owner/mode
cases through the options (linux and darwin × 6 folder modes, sticky included × 3 folders above × 5 modes × 3
owners); othersMayWrite's stat and realpath failing with each of 14 thrown values; its own statSync failing with each;
18 odd uid and platform sets); serverId 25 (case, text and NaN ports, a bigint, null and missing fields, symbols,
100,000-character hosts, quotes, null configs); readState 177 (106 files: empty, white space, BOMs, invalid JSON,
trailing text, non-objects, Latin-1, invalid UTF-8, an encoded surrogate, every version and top-level key form,
duplicate keys at each level and escaped, look-alikes in strings, bad, reserved, 32/33-character and `__proto__`
account names, every server, folders, entry and field form wrong, 12 UIDVALIDITYs, 12 last_uids (1e21, -0, 2^53,
1E3), 12 checked_ats (64 and 65 characters, the largest Date and one past it), folder keys empty, with CR, LF, NUL,
1000/1001 characters and 500/501 astral characters, 20 and 21 accounts, 500 and 501 folders, 20 × 100, exactly 1 MiB,
1 MiB + 1, 3 MiB, 5,000-deep arrays and 3,000-deep objects; no folder, an empty one, the folder a file, state.json a
folder or a junction, the folder a junction, a read-only file, leftover `.tmp` and `.corrupt-` files; 6 bad `dir`
values; open, fstat, read and close failing with each of 14 thrown values; reads of one byte at a time);
markChecked 1,247 (19 folder names, 16 UIDs (0, 2^32 - 1 and one more, -0, 1.5, NaN, Infinity, text, a bigint,
2^53 - 1, an object with valueOf), 12 UIDVALIDITYs, 7 accounts, 4 servers, 7 `now`s (omitted, invalid, text, null,
the extremes), null, missing and empty options, 6 bad `dir`s and a relative one; sequences: higher then lower, lower
then higher, the same twice, a UIDVALIDITY change downward, the same UIDVALIDITY with a leading zero, another server,
two accounts × two folders, unconfigured accounts kept, `__proto__` names, a leftover temporary file; 6 kinds of
corrupt file each marked twice (kept once), taken `.corrupt-` names (a file, a file, a folder: -3 claimed), three
corrupt files at the same `now` (-1, -2); 19 and 20 accounts (a new one refused, an existing one and one on another
server allowed), 499 and 500 folders likewise, a file 1,393 bytes under 1 MiB with a new 1000-character two-byte folder
(refused), a small mark and an existing folder at 2^32 - 1 (allowed); the folder a file, under a file, state.json a
folder, state.json read-only (EPERM on the rename, Windows), a read-only corrupt state.json (kept, then a fresh one
written), a read-only folder, the folder a junction, a deep missing folder; mkdir, open, fstat, read, close, rename,
unlink, write and fsync each failing at its 1st, 2nd and 3rd call with each of 14 thrown values, with no file, a
good file and a corrupt one (1,134 cases); writes of one byte at a time). The built `dist/lib/checkState.js` gives the
same 2,143 (the same 30 of the same kind). Mutants show the script sees a change: `.run/tmp/b42/mutant.ts` (the
folder cap with `>`, a kept file's colons as `_`, UIDVALIDITY to 19 digits, the merge with Math.min) 525 differences
outside that kind; `mutant2.ts` (getErrorField skipping functions, ENOTDIR no longer "no state", checked_at to 65
characters) 31. **Not run here:** real POSIX owners and modes (on Windows the mode bits show only read-only), ENOTDIR
(Windows says ENOENT), a FIFO named state.json, and two processes marking at once. CI's Linux jobs (ubuntu-latest,
Node 22, 24 and 26) run newsince.test.js's POSIX-only cases on the converted module with real files: "owner-only
modes: state.json 0600 and its folder 0700" (skipped on Windows), the startup check's real 0777 folder (`if
(process.platform !== "win32")`) and "IMAP_STATE_DIR can't be checked (ENOTDIR)" for a path through a file; the
`dist` job runs the startup tests against `dist/index.js`. stateDirProblem's POSIX branches run on Windows only
through its options, as above and as the test's own stand-ins do on every platform.

## Review

### B42 review (PR #54), step 1

omp (B42-review-1) reviewed de7805f: 2026-12-17 01:27:17 to 01:32:16 (5 min); 23 turns, 148,948 input, 20,313
output and 1,095,680 cache-read tokens (15,516 reasoning), $0.0238. Verdict: no blocking findings, two minor notes. It
compared the base's checkState.js with checkState.ts line by line and found only the narrowings Step 0 records
(getErrorField, the extra `typeof` in isLastUid, `"problem" in parsed`). Its gate in its worktree: tsc, lint,
format:check and build clean; no dist file names a `.ts` path; `node --check dist/lib/checkState.js` clean;
newsince.test.js alone: 28 tests, 27 pass, 1 skipped (it did not rerun the full `npm test`). Every call on its
allowlist (read-only git and text tools and the checks; writes only under `.run/logs/`, `dist/` and its review file;
no probe, no tmpdir or IMAP_STATE_DIR path outside the worktree). It named the two pre-existing cases Step 0 records
(the cross-process lost mark, planned as B66; keepCorrupt's unbounded claim loop, a refactor after B58) as left for
the owner, not defects.

### B42 review (PR #54), step 2

| Finding | Outcome |
| --- | --- |
| N1 (nit) writeAtomically's TSDoc says the temporary file "is then closed and removed", keepCorrupt's that the empty claim "is then removed"; both removals are best-effort, and a failing close in writeAtomically's catch throws before the removal | Fixed: keepCorrupt's claim is "removed if it can be; a failure to remove it is ignored"; writeAtomically's file is "closed if still open (a failing close throws its own error instead, and the file is left) and removed if it can be (a failure to remove it is ignored)" |
| N2 (nit) a blank line splits the `../types/index.ts` import from the `./accounts.ts`/`./errors.ts` imports, where AGENTS.md has one local group (as compact.ts and validation.ts) | Fixed: the types import moved to the top of the one local group |

Comments and import order only: no runtime change, so no new test (Step 0's compare stands; the gate reruns).

### B42 review (PR #54), fix check 1

omp on 00c2ff6, 2026-12-17 01:40:04 to 01:40:42 (38 s); 6 turns, 12,780 input, 2,146 output (907 reasoning) and
113,152 cache-read tokens; $0.0022; every command within its allowlist (read-only git and text tools, tsc, lint and
format:check; it wrote only its review file). **Verdict: CONFIRMED**: N1 and N2 fixed; no new finding, no defect and
no failing gate.
