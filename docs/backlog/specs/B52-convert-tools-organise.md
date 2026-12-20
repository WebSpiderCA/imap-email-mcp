# B52: Convert `tools/organise` to TypeScript (D37)

## Goal

Convert `src/lib/tools/organise.js` (287 lines) to `src/lib/tools/organise.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b52-convert-tools-organise` off `b51-convert-tools-common`,
against `b51-convert-tools-common`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `../errors`, `../imapClient`, `../move`, `../validation`, `./common`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/tools/organise.js src/lib/tools/organise.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./organise.js` / `../organise.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b51-convert-tools-common:src/lib/tools/organise.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b51-convert-tools-common`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/tools/organise.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B52 Status cell.

## Step 0

Checked against `b51-convert-tools-common` at c111f2a on 2026-12-17 (Windows, Node 22.22.3, TypeScript 6.0.3,
imapflow 2.12.4). The spec matches the code: 287 lines (the plan's table says 274); five local imports (`../errors`,
`../imapClient`, `../move`, `../validation`, `./common`, all converted) and no third-party one; two exports
(`organiseTools`, `organiseHandlers`, its methods `move_email`, `mark_email`, `delete_email`), used only by
`src/lib/server.js`; no test imports it.

**Import form:** `git grep -nE "(^|[^.A-Za-z_-])organise\.js\b" b51-convert-tools-common -- src test scripts .github
eslint.config.js .prettierignore package.json tsconfig.json` listed 5 lines before: server.js's static import
(`./tools/organise.js`) and 4 comment lines naming the module (validation.ts:13, types/index.ts:33, :54 and :352);
all 5 now name `organise.ts`, and the same grep lists nothing after. No dynamic `import()`, no `readFileSync` of the
source, and no config or script names it, so the rename commit (100% similarity) holds only the rename and no test
changed (`git diff --stat b51-convert-tools-common -- test/` is empty). README line 822 still says `organise.js`
(README unchanged, as the spec says; recorded for after B58). `dist/lib/tools/organise.js` imports `../errors.js`,
`../imapClient.js`, `../move.js`, `../validation.js` and `./common.js`; `organise.d.ts` imports its types from
`../../types/index.js`. fix-dts-imports: 69 paths in 22 of 31 `.d.ts` files, 60 in 22 on the base (built from `git
archive` of the base under `.run/tmp/b52/base`): the 9 more are all in `server.d.ts`, whose declarations tsc generates
from server.js now name `ToolDefinition` and the handlers' `AccountConfig` and `ToolArgs` (`import("../types/index.js")`)
from organise.ts's signatures instead of spelling the tool objects out. No `dist/` `.js` or `.d.ts` imports a `.ts`
path (CI's grep, run here); every `dist/` `.js` passes `node --check`.

**No type added to `src/types/index.ts`.** Module-private types at the top of `organise.ts`: `OrganiseConfig`
(`Pick<ToolConfig, "allowPermanentDelete">`, B51's form for what a tool list reads), `UidsProp` (the JSON-schema list,
literal `type`s), `MarkFlag` (`"\\Seen" | "\\Flagged"`, mark_email's fixed set), and the results: `MoveOneResult`,
`MoveResult` (`BulkMoveResult | MoveOneResult`), `MarkManyResult`, `MarkOneResult`, `MarkResult`, `DeleteManyResult`
(`Omit<BulkMoveResult, "to"> & { deleted_to: string }`, as types/index.ts's BulkMoveResult TSDoc already writes it),
`DeletedForGood`, `NotDeletedForGood`, `DeletedToTrash` and `DeleteResult`. The permanent results are discriminated
by literal `deleted` and `permanent`; `moved` and `deleted` after a move stay `boolean` with `partial?: true`, as
BulkMoveResult's `partial?: true`, because the code computes `moved: !partial` (literal variants would need a
restructure). organiseTools returns `ToolDefinition[]`; each handler is `(config: AccountConfig, args: ToolArgs) =>
Promise<its result>`, and `organiseHandlers` is not annotated, so each method keeps its own result type (the probe
shows the object fits server.js's `Record<string, ToolHandler>`). The withImap callbacks have explicit `(client:
ImapFlow): Promise<…>` types and `same` has `(): InputError`. **SOURCE_FLAGGED** (B51's note) is a labelled tuple by
annotation, `[field: string, key: string, original: string]`, rather than `as const`: it spreads into flaggedHint's
three fixed parameters with no assertion, and stays a plain mutable array as before.

**Narrowing:** parseUidTarget's `{ uid: number; uids?: undefined } | { uid?: undefined; uids: number[] }` narrows
through the destructuring (`uids?: undefined` makes `uids` a discriminant), so after `if (uids) return …` `uid` is a
number, inside the withImap callbacks too: no `!` or `as` for it. One library type: imapflow's fetchOne gives
`FetchMessageObject | false`, and `msg?.flags` doesn't type-check on `false`, so mark_email's read-back is now `msg &&
msg.flags ? [...msg.flags] : []` with a comment: the same result for every value (false, null, undefined, 0 and ""
give `[]`; an object's `flags` is read twice, as before). The code-only diff (`.run/tmp/b52/codediff.mjs`, B40's: both
files through `ts.transpileModule` with comments removed, then Prettier) shows it as the only runtime change, and
mutant 24 (back to `?.`) gives no difference. messageFlagsAdd and messageFlagsRemove are `Promise<boolean>`, so
`let added: boolean; let removed: boolean;` (definitely assigned: the catch breaks). **Assertions: none**
(`.run/tmp/b48/assertions.mjs`: no `as`, `!`, `satisfies` or `any`); no `no-explicit-any` warning. searchUids isn't
called here (assertExists and partitionExisting call it in move.ts), so the From-B44 rule doesn't apply.

**TSDoc:** every function, method, constant and type; organiseTools, the handler object and each handler, which had
none, have one, stating in order which inputs throw which error and which come before connecting or before anything
is opened; uidsProp's keeps its line and adds its parameter, result and key order; every fact of the old comments is
kept (B16, R2.2, DG1, DG3, DG6, D20, B7's loop, the UIDPLUS reasoning). Every claim is run (`.run/tmp/b52/claims.mjs`,
59 claims on the scripted client, each holding for the base's file, src and dist): the tool list's order, `permanent`
for every truthy and none for every falsy ALLOW_PERMANENT_DELETE, a new list and new objects each call, uidsProp's key
order and bounds, SOURCE_FLAGGED's quote in both descriptions; for each handler the order of its refusals (the UID
before the folders, source_folder before target_folder, folder before seen/flagged), each refusal before connecting,
connect's, LIST's and SELECT's errors passed on, a same-folder move refused by four spellings before anything is
opened and case twins both listed taken as two folders, moveMany's result, "None of the listed UIDs", "No message
with UID" with no STORE, a refused copy's `unchanged: true`, partial when copied but still there, new_uid null without
COPYUID; mark_email's only-boolean switches, \Seen before \Flagged, a refused STORE not_updated with both changes
tried, a rejecting STORE stopping the run (not_updated, then not_attempted), a connection found lost (not_attempted,
untouched), duplicates one STORE each, the single form's refused STORE shown only by the flags and `[]` for a fetch
giving false, null, undefined or no flags, a rejecting STORE or fetch; delete_email's uids-with-permanent refusal for
both settings before connecting, no Trash, Trash by four spellings refused before anything is opened, deleted_to in
place of to (key order), permanent only for the boolean true, the setting's refusal before connecting, no UIDPLUS
refused with no change (and IMAP4rev2 counting as UIDPLUS), each removeOne outcome's result, removeOne's rejection,
the in-Trash refusal's advice for each setting, permanent from Trash allowed, a refused copy to Trash and a partial.

**Found and left as it is:** no bug. One gap for its own item if wanted: mark_email with one uid ignores a refused
STORE (imapflow's false); its result is the flags read back, which show the change missing, but nothing says it was
refused (uids report it as not_updated).

**No behaviour change:** the exported names (`.run/tmp/b52/exports.mjs`: each export's kind, each function's and
method's name, length and kind, async included) are identical for the base's file, `src/lib/tools/organise.ts`
through Node's type stripping and the built `dist/lib/tools/organise.js`. Two scripts load `git show
b51-convert-tools-common:src/lib/tools/organise.js` (its local imports pointed at the same `src/lib/*.ts`) twice (two
instances, to show the cases are deterministic), the new module and the built one, and compare each result or error
(class, message and own fields, `unchanged` included; B47's snapshot) together with every call the module made:
- **Scripted, `.run/tmp/b52/compare.mjs`: 81,902 cases, 327,608 results, all identical.** withImap's own client is a
  scripted imapflow (`fake-imapflow.mjs`, put in place by a resolve hook, `hooks.mjs`, for src's and dist's
  imapClient), so the real withImap, sameFolder, requireSpecialFolder, hasCap and move.ts run; every call is recorded
  in order with its arguments, with every `usable` read, any other client property read, and every folder's UIDs and
  flags after the call. The tool list as JSON (key order included) and as a snapshot for 12 ALLOW_PERMANENT_DELETE
  values (true, false, none, null, 0, 1, "", "yes", "false", NaN, {}, []), 5 account configs and a ToolView, no
  config and null, with a new list and new objects each call; then each handler on 5 servers (gmail-like with UIDPLUS
  and MOVE, plain "INBOX." without either, with UIDPLUS only, MOVE only, and IMAP4rev2 on a case-sensitive server with
  case twins and no Trash) × 79 targets (33 uid forms: 0, -1, -0, 1.5, "1:5", "*", "1,2", "1:*", " 4 ", "05", 2^32,
  2^53, 1e21, NaN, Infinity, true, [2], {}, "0x10", CR/LF, a full-width digit…; 26 uids forms: empty, 200, 201,
  duplicates, mixed text, ranges and `*` inside, nested lists, a text list; both, neither, null) and × 30 folder forms
  (each pair for move_email: INBOX in any case, with and without the namespace prefix, Trash by four spellings, CR, LF,
  NUL, numbers, objects, lists, `*`, `%`), every seen/flagged pair of 6 values, permanent in 6 forms, 5 configs
  (ALLOW_PERMANENT_DELETE on and off, a Trash override, Trash as INBOX, a missing one); then 36,000 drawn calls on
  drawn hostile servers: every MOVE, COPY, EXPUNGE, STORE and FETCH outcome per UID (refused, false after moving,
  rejected, the connection lost, no or an empty COPYUID map, a 0 UID, a truthy non-boolean, flagged \Deleted while
  refused; a fetch giving false, null, undefined, no flags, a list or text), the connection dropping after 0 to 5
  changes, connect, LIST, SELECT, SEARCH (false, undefined, rejected) and LOGOUT refused, SEARCH answers reversed; and
  null arguments and the arguments each handler reads, in order. Each result shape of each handler is reached.
  **Not one rule broken** in any module's run (`world.mjs`'s check, written from the rules, not the code): no STORE,
  MOVE, COPY, EXPUNGE or FETCH of anything but one validated, listed UID with `{ uid: true }`; none before its existence
  check found it; a SEARCH only of the listed UIDs; no EXPUNGE without UIDPLUS; no EXPUNGE or \Deleted STORE except
  after a COPY of that UID or a permitted permanent delete; mark_email storing only the flags asked for; no move or copy
  within one folder; a delete only into Trash; no folder opened for a same-folder move or a bulk delete from Trash; no
  call before connecting; no other client property read.
- **Mock server, `.run/tmp/b52/server.mjs` (the real imapflow through withImap's own connection, the tests'
  hoodiecrow on 127.0.0.1, a fresh server per case per module): 969 cases, 3,876 results, all identical**, each with
  every command the server got (LOGIN not recorded) and every folder's UIDs and flags after the call. 17 servers: the
  gmail layout plain and refusing UID MOVE, UID MOVE and UID COPY, UID EXPUNGE, a \Deleted STORE, any STORE of UID 5,
  a \Seen STORE of UID 3; the plain layout with NAMESPACE alone, with UIDPLUS, MOVE, both, neither NAMESPACE nor
  anything, refusing a \Deleted STORE, UID EXPUNGE under UIDPLUS, a COPY of UID 4; and case twins (`INBOX.Archive`,
  `INBOX.archive`) with and without UIDPLUS and MOVE; × 14 move_email, 13 mark_email and 2 × 15 delete_email calls
  (ALLOW_PERMANENT_DELETE off and on). **No forbidden command:** every STORE, COPY, MOVE and EXPUNGE was `UID <cmd>
  <one number>` (no range, `*` or list; no EXPUNGE without a UID set; no plain form), no CLOSE, APPEND, CREATE, DELETE
  or RENAME, every UID EXPUNGE and \Deleted STORE after a UID COPY of that UID or in a permitted permanent delete (with UIDPLUS), and
  no SELECT for a same-folder move or a bulk delete from Trash (computed from sameFolder's rule written out); the
  reference's run sent 11,237 commands (CAPABILITY, NAMESPACE, LIST, LSUB, SELECT, UID SEARCH, UID FETCH, UID STORE
  1,864, UID COPY 1,035, UID MOVE 1,143, UID EXPUNGE 361, LOGOUT).

Mutants show the scripts see a change (`.run/tmp/b52/mutants.mjs`, each one change to `src/lib/tools/organise.ts`,
against the base; scripted differences / rules broken, then server differences / forbidden commands): move_email's
sameFolder check removed, 769 / 948, 47 / 45; D20's refusal of uids with permanent removed, 3,380 / 0, 34 / 0; a bulk
delete from Trash not refused, 832 / 1,874, 62 / 62; permanent without the UIDPLUS check, 184 / 184, 12 / 12;
permanent without ALLOW_PERMANENT_DELETE's check, 1,171 / 180, 51 / 42; permanent read as any truthy value, 4,181 /
283, 34 / 21; a refused STORE counted as updated, 188 / 0, 5 / 0; mark_email storing the whole list in one STORE, 706
/ 5,211, 44 / 574; mark_email (one uid) without its existence check, 2,775 / 3,063, 55 / 0; move_email's partial
from the wrong state, 93 / 0, 11 / 0; a bulk delete's result naming `to`, 2,012 / 0, 102 / 0; the same-text check
removed, 1,383 / 0, 0 / 0 (sameFolder still refuses, after connecting); a flagged-not-removed permanent delete reported
as deleted, 14 / 0, 4 / 0; its text changed, 14 / 0, 4 / 0; uids' maxItems one more, uidsProp's keys reordered, 36 / 0
each; permanent listed without the setting, 16 / 0; mark_email's UID in flight also listed in not_attempted, 312 / 0;
mark_email without the usable check, 2,084 / 0; the in-Trash advice ignoring the setting, 359 / 0, 2 / 0;
delete_email (one uid) to Trash without the in-Trash check, 408 / 412, 4 / 0; \Seen and \Flagged swapped on remove,
1,060 / 1,555, 17 / 0; target_folder defaulting to INBOX, 1,830 / 0. The control (the read-back with `?.` again)
gives 0 / 0 and 0 / 0, as expected. The tool-list, connection-loss and refusal-ordering mutants show in the scripted
run only (the server run drives no lost connection and no tool list). A first server run on Windows hit EADDRINUSE
(port exhaustion with other runs alongside); server.mjs now runs such a case again on a fresh server (0 needed in the
final comparison, at most 2 per mutant run). The server check also first allowed a \Deleted STORE in any permitted
permanent delete; it now allows it only with UIDPLUS, which is how it sees the UIDPLUS mutant.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b52/probe/probe.ts`, not committed) uses the
exports as server.js does (organiseTools on a ToolView, an AccountConfig and a ToolConfig into `ToolDefinition[]`; the
handlers spread into `Record<string, ToolHandler>`, one assigned to `ToolHandler`) and reads each result as a later
TypeScript caller would, narrowing each union; `tsc` passes and 16 `@ts-expect-error` lines hold (new_uid as always a
number, partial as false, a bulk result's uid, not_attempted as always set, a \Deleted pushed into flags_removed, the
single flags as a Set, a bulk delete's `to`, a removed permanent delete's source_message, the tool list without or with
a text ALLOW_PERMANENT_DELETE, the list as names, a handler given the ToolView or text arguments, its result used
without await, a handler that doesn't exist). A copy with the first removed fails `tsc`. A consumer of the built
declarations (`.run/tmp/b52/consumer`, as B32's: NodeNext, no `allowImportingTsExtensions`, `skipLibCheck` false)
importing `dist/lib/tools/organise.js` and `dist/types/index.js` type-checks clean; its `@ts-expect-error` lines are
used, and a copy without one fails.

`npm test`: 766 tests, 762 pass, 4 skipped, as on the base; the startup tests against `dist/index.js`: 207, 204 pass,
3 skipped.

## Review

### B52 review (PR #64), step 1

omp (DeepSeek V4.1 Flash) on ba17f48, 2026-12-17 12:32:38 to 12:40:06; 88,611 input, 36,605 output (32,796
reasoning) and 1,642,112 cache-read tokens; $0.0243; 28 turns, 41 tool calls (35 bash, 6 read), every command within
its allowlist (no flagged call; read-only git and text tools, the checks, logs under `.run/logs/`; no probe script, no
connection other than the test suite's own local servers). **Verdict: APPROVED** (no blocking or non-blocking
finding). It found `4ebddeb` a pure rename (100% similarity) and the only runtime change `msg?.flags` → `msg &&
msg.flags`, the same result for every value fetchOne can give (`false`, `null`, `undefined`, an object with or without
`flags`); the types match the runtime shapes (OrganiseConfig, the per-handler unions, DeleteManyResult as
BulkMoveResult with `to` renamed `deleted_to`), with no assertion, `any`, new shared type, test change or dependency;
no importer still names `organise.js` (README deferred by the spec). Its checks: `tsc --noEmit`, `lint`,
`format:check`, `build` (fix-dts-imports: 69 paths in 22 of 31 files; no built file imports a `.ts` path), `node
--check src/lib/server.js`, `test/organise.test.js` (52 pass) and `npm test` (766: 762 pass, 4 skipped), all clean; it
did not run `npm audit --omit=dev` (no dependency changed; the review stage's run reports 0 vulnerabilities).

The review stage checked too: with the types removed, organise.ts is the base's organise.js token for token but the
one read-back line, and `&&` binds before `?:`, so the ternary picks `[]` for every falsy fetchOne result and
`msg.flags` for every object, as before. So the order of the checks is unchanged: parseUidTarget first in every
handler (one validated UID or up to MAX_BULK), each STORE/MOVE/COPY/EXPUNGE naming one UID; sameFolder before any
mailboxOpen; bulk delete's `permanent` refusal before ALLOW_PERMANENT_DELETE is read; the bulk Trash refusal before
anything is opened, naming no other way to delete; permanent deletion needing the setting and UIDPLUS, for one uid,
with removeOne's outcomes; bulk mark_email counting a refused STORE as not_updated; the tool list's code unchanged.

| Finding | Outcome |
| --- | --- |
| None (omp found no defect, minor or nit) | No change |
| `npm audit --omit=dev` not run by omp (note) | No change: no dependency changed; 0 vulnerabilities in the review stage's run |

No step 2 code change or fix check was needed. Known gaps left as the build recorded them, for after B58: the
single-uid mark_email ignores a refused STORE (only the flags read back show it), and README:822 names organise.js.
