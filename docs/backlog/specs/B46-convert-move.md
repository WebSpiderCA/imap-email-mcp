# B46: Convert `move` to TypeScript (D37)

## Goal

Convert `src/lib/move.js` (150 lines) to `src/lib/move.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b46-convert-move` off `b45-convert-smtp-client`,
against `b45-convert-smtp-client`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `./errors`, `./format`, `./imapClient`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/move.js src/lib/move.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./move.js` / `../move.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b45-convert-smtp-client:src/lib/move.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b45-convert-smtp-client`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/move.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B46 Status cell.

## Step 0

Checked against `b45-convert-smtp-client` at c687afa on 2026-12-17 (Windows, Node 22.22.3, TypeScript 6.0.3, imapflow
2.12.4). The spec matches the code: 150 lines (the plan's table says 149); local imports `./errors`, `./format`,
`./imapClient` (all converted), and no package import; six exports (`assertExists`, `moveMany`, `moveOne`,
`partitionExisting`, `removeOne`, `SOURCE_MESSAGES`), used by tools/organise.js (all six), tools/send.js
(`assertExists`, `removeOne`) and tools/drafts.js (`removeOne`); no test imports the module.

**Import form:** `git grep -nE "(^|[^.A-Za-z_])move\.js\b" b45-convert-smtp-client -- src test scripts .github
eslint.config.js .prettierignore package.json tsconfig.json` listed 7 lines before: the 3 static imports (tools/drafts.js,
tools/organise.js, tools/send.js) and 4 comments in types/index.ts. After, it lists nothing: each names `move.ts`. No
dynamic `import()` or `readFileSync` of the source, and no config or script names the file, so the rename commit holds
only the rename. No test changed (`git diff --stat b45-convert-smtp-client -- test/` is empty). README line 822 still
says `move.js`, as it names the modules converted before (README unchanged, as the spec says). `dist/lib/move.js`
imports `./errors.js`, `./format.js` and `./imapClient.js`; `move.d.ts` imports `ImapFlow` from imapflow and
`BulkMoveResult` from `../types/index.js`, and `types/index.d.ts` re-exports `OriginalState` from `../lib/move.js`
(fix-dts-imports: 34 paths in 19 of 31 `.d.ts` files). No `dist/` `.js` or `.d.ts` imports a `.ts` path (CI's grep,
run here); `node dist/index.js` starts.

**From B29: `OriginalState` is derived.** move.ts exports the type `OriginalState = keyof typeof SOURCE_MESSAGES` (a
type export only: the runtime exports are unchanged), and `types/index.ts` re-exports it (`export type { OriginalState }
from "../lib/move.ts"`, as `SaveSent`) in place of the union written out; nothing in `types/index.ts` itself uses it.
`SOURCE_MESSAGES` is unchanged at runtime, with no `as const` and no annotation (only its keys make the type; its values
stay `string`). Shown: a copy of `src/` under `.run/tmp/b46/derive/` with a probe `const added: OriginalState =
"archived"` fails `tsc` (TS2322) as it is; with `archived` added to the copy's SOURCE_MESSAGES the probe passes, and so
does the probe's `const each: Record<OriginalState, string> = SOURCE_MESSAGES`.

**From B44: searchUids' `undefined`.** imapflow's search resolves undefined only when no folder is open; every caller
opens the folder first. `partitionExisting` needs no change: `new Set(...)` takes `Iterable | null | undefined` in its
type, so undefined gives an empty set and the InputError "None of the listed UIDs is in …", as before. `assertExists`
reads `(found as number[]).includes(uid)`: an assertion, not a check, because any check would change what a result
other than a list gives. The JavaScript throws TypeError from `.includes` (undefined and null: "Cannot read properties
of …"; 0 or `{}`: "found.includes is not a function"; a text result is searched as text); `found?.includes(uid)` would
turn the first two into InputError "No message with UID …" (mutant 4 below: 57 differences). The TSDoc says so. For
the owner, B44's note stands: an item could make searchUids reject undefined ("no folder open"), and the assertion
would go.

**No type added to `src/types/index.ts`** (`OriginalState` stays exported there, now derived). Module-private:
`ErrorFields` (`Record<string, unknown>`: a caught moveOne failure's fields read as unknown; unlike imapClient.ts's and
smtpClient.ts's it is not `| null | undefined`, since the catch reads `err.unchanged` without `?.`: a thrown null or
undefined throws TypeError there, as before, and `?.` would turn it into a "state is unknown" failure) and `MoveOutcome`
(`{ newUid: number | null; original: OriginalState }`, moveOne's result, read by organise.js). moveMany returns
`BulkMoveResult` (B29's, unchanged). imapflow's types are used as they are: `ImapFlow` for removeOne, moveOne and
moveMany (hasCap takes the client; they call messageDelete, messageFlagsAdd, messageMove, messageCopy, mailboxOpen and
read `usable`), `Pick<ImapFlow, "fetchOne">` for originalState and `Pick<ImapFlow, "search">` for assertExists and
partitionExisting. UIDs are `number` (parseUid's result), lists `number[]`, folders `string`.

**Narrowing, and every runtime change** (`.run/tmp/b46/codediff.mjs`, B40's: both files through `ts.transpileModule`
with comments removed, then Prettier): moveMany's catch gains `const failure = err;` (the assertion to ErrorFields,
erased) and reads `failure.unchanged` and `failure.message` where it read `err.*`: the same fields in the same order.
Nothing else. **Assertions, exactly** (`.run/tmp/b46/assertions.mjs`, a TypeScript AST count): three. `err as
ErrorFields` (a caught value is unknown); `failure.message as string` (only moveOne's own refusal is marked
`unchanged`, and its message is text; a foreign error marked `unchanged` with a non-text message is stored as it is, as
before: the comparison's `throw-unchanged-nonstring`); `found as number[]` (above). No `!`, no `satisfies`, no `any`,
no `no-explicit-any` warning.

**TSDoc:** every fact of the old JSDoc kept (UIDPLUS and the plain EXPUNGE it avoids, RFC 6851 §3.3, RFC 3501 §6.4.8,
RFC 4315, IMAP4rev2's folded MOVE and UIDPLUS, SOURCE_FLAGGED's dependence on the `flagged-deleted` entry, the bulk
outcomes); added for originalState's, assertExists' and partitionExisting's parameters and results, every parameter and
result, `ErrorFields`, `MoveOutcome` and `OriginalState`. What resolves and rejects, each claim run
(`.run/tmp/b46/claims.mjs`, 16 claims hold): removeOne's states with and without UIDPLUS, its rejection with
imapflow's error; originalState never rejects; moveOne's new UID (null without COPYUID or a map entry), a refused MOVE
that did happen is not copied, a refused COPY rejects marked `unchanged: true` ("move or copy" after a refused MOVE,
"copy" without), and a refused removal after the copy is a state; assertExists' InputError and its TypeError on
undefined; partitionExisting's order and its InputError, also on undefined; moveMany rejects before anything is moved
when the open or the check fails, and with TypeError when moveOne rejects with null or undefined.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b46/probe/probe.ts`, not committed) uses every
export as tools/organise.js (move_email one and bulk, mark_email's partitionExisting, delete_email's renaming of `to`
and its permanent removeOne, SOURCE_FLAGGED through quotedKey), tools/drafts.js (removeOne's result widened with
`not-opened` and `unknown`, indexing its own map) and tools/send.js (assertExists, then removeOne indexing a
`Record<OriginalState, string>`) do, on withImap's client; `tsc` passes, and 14 `@ts-expect-error` lines hold (a UID as
text; a range; no target; a numeric folder; UIDs as text; a UID set string for the bulk move; a client without search;
a search-only client for removeOne; `deleted` as a state; newUid as a number without the null; `deleted_to` on
moveMany's result; `failed` as always set; SOURCE_MESSAGES.unknown; assertExists' result as a boolean). A copy with
the first one removed fails `tsc`.

**Found and left as it is:** no bug. The notes above (searchUids' undefined reaching `.includes`; a foreign error
marked `unchanged` keeping a non-text message) are unreachable today and kept exactly.

**No behaviour change:** `.run/tmp/b46/compare.mjs` imports `git show b45-convert-smtp-client:src/lib/move.js` (its
local imports pointed at the same `src/lib/*.ts`) twice (a run against itself, to show the cases are deterministic),
the new module through Node's type stripping and the built `dist/lib/move.js`, and compares **75,629 results, all
identical** for all three (the value with undefined, -0, NaN, Maps and Sets kept apart, or the error's class, message
and own fields, `unchanged` among them; the client's call log, every call with its arguments and whether the
connection was usable then; the client's `usable` at the end). **Scripted (75,497)**, on a fake ImapFlow that records
every call and flags any MOVE, COPY, STORE, EXPUNGE or FETCH whose set isn't one positive integer with `uid: true`,
any SEARCH whose UID set isn't integers joined by commas, and any messageDelete without UIDPLUS (imapflow would send a
plain EXPUNGE): 7 capability sets (none, UIDPLUS, MOVE, both, IMAP4rev2 enabled, rev2 only, no capabilities map);
removeOne for 7 delete × 7 STORE × 9 FETCH outcomes × 2 UIDs (1, 4294967295); moveOne for 21 MOVE × 5 FETCH × 21
COPY × 7 removal outcomes (COPYUID hit, missing, 0, a text key, no map, a map that isn't one, a `get` that isn't a
function, `true`, false, undefined, null; throws of an Error, one marked `unchanged`, `{ unchanged, message: 42 }`, null,
undefined, a string, an object without message; a drop then false, a throw or success); assertExists for 3 UIDs × 3
folder names × 17 search results (the UID, none, others, text UIDs, undefined, null, 0, false, text, `{}`, a Set,
rejections); partitionExisting for 7 lists (one, three, shuffled, duplicates, the largest UIDs, 200 and 5,000 UIDs)
× 2 folders × the same 17; moveMany for 4 lists × 7 capability sets × every outcome repeated, 9 failures before the
loop (the open or the search failing, none found, the connection gone at the open or the search, some missing) × 7,
a connection lost at each of 6 UIDs × 8 steps (MOVE false or throwing, the FETCH, COPY false or throwing, the
removal refused or throwing, after a success) × 7, and 4,000 seeded random scripts of 1 to 8 UIDs drawing each call's
outcome from all of the above. **Mock servers (132, the real imapflow, the tests' hoodiecrow on 127.0.0.1)**: the
gmail layout (UIDPLUS, MOVE), plain (neither), plain with UIDPLUS, plain with MOVE; gmail with UID MOVE refused, with
UID MOVE and COPY refused, with UID MOVE and UID EXPUNGE refused; plain with UID STORE refused, with UID COPY refused;
the connection dropped at the 2nd UID's COPY (plain), at its MOVE (gmail), at the 1st UID's EXPUNGE (gmail) × 11
operations (removeOne, moveOne, assertExists found, missing and with no folder open, partitionExisting with a
duplicate, with none found and with no folder open, moveMany, moveMany with none found, moveMany from a missing
folder), each on a fresh server with a message another client had flagged \Deleted in INBOX, recording every UID
STORE/MOVE/COPY/EXPUNGE, STORE/MOVE/COPY/EXPUNGE, UID SEARCH and UID FETCH the server got and both folders afterwards.
**Not one forbidden form** in any module's run (scripted or on the servers), and the other \Deleted message survived
in all 132 server cases. Of the reference results 4,340 are TypeErrors, 276 InputErrors, 8,529 carry `unchanged`,
2,539 have `not_attempted` and 364 `partial_uids`. The exported names, each function's name and length, and
SOURCE_MESSAGES' entries are identical (`.run/tmp/b46/exports.mjs`, also for `dist/`). Mutants show the script sees a
change: removeOne expunging without the UIDPLUS check, 4,649 differences, 7,941 forbidden forms scripted and 9 plain
EXPUNGEs on the servers; a refusal counted as "nothing changed" after a lost connection, 285; `?? null` for the new
UID, 315; `found?.includes`, 57; partitionExisting searching a `min:max` range, 5,259 and 5,211 forbidden forms.

## Review

### B46 review (PR #58), step 1

omp (DeepSeek V4.1 Flash) on f7fdb03, 2026-12-17 04:07:50 to 04:13:20; 57,169 input, 17,237 output and 1,259,648
cache-read tokens; $0.0144; 22 turns, every command within its allowlist (one flagged call, the review file's own
write; no probe script, no connection other than the test suite's own local servers). **Verdict: APPROVED** (no
defect, no minor, no nit). It found `b8d0523` a pure rename, the only runtime difference `const failure = err;` in
`moveMany`'s catch (reading `failure.unchanged` and `failure.message` where it read `err.*`), every importer naming
`move.ts`, `OriginalState = keyof typeof SOURCE_MESSAGES` re-exported by `types/index.ts` (the type-only cycle erased
at runtime) and the TSDoc keeping the UIDPLUS/EXPUNGE and RFC facts. Its checks: `tsc --noEmit`, `format:check`,
`lint`, `build` (fix-dts-imports: 34 paths in 19 of 31 files; no built file imports a `.ts` path), `node --check` on
the three changed `.js` files and `dist/lib/move.js`, `test/organise.test.js` filtered to move/delete (50 pass) and
`npm test` (766: 762 pass, 4 skipped), all clean.

| Finding | Outcome |
| --- | --- |
| 1. `assertExists` still reaches `.includes` on `searchUids`' `undefined` (no folder open), throwing TypeError as before (observation, already in Step 0) | By design (behaviour preserved); recorded for after B58 with searchUids (D37); no change |
| 2. A foreign error marked `unchanged` with a non-text `message` is stored as is (observation, already in Step 0) | Recorded for after B58 (D37); no change |

No step 2 code change or fix check was needed.


**From B29 (PR #41):** `src/types/index.ts` holds unions written out by hand from this module's values (see B29's Step 0). Derive each one from the real values here instead (for example `(typeof X)[number]` or `keyof typeof X`), make `types/index.ts` re-export or use the derived type, and show that a value added to the source would change the type.


**From B44 (PR #56):** `searchUids` (imapClient.ts) now returns `Promise<number[] | undefined>`: imapflow gives `undefined` when no folder is open, which no caller hits today. Narrow it where this module calls it in a way that keeps today's behaviour exactly (what the JavaScript did with `undefined`), shown in the comparison; don't change searchUids.
