# B54: Convert `tools/read` to TypeScript (D37)

## Goal

Convert `src/lib/tools/read.js` (585 lines) to `src/lib/tools/read.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b54-convert-tools-read` off `b53-convert-tools-attachments`,
against `b53-convert-tools-attachments`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `../checkState`, `../config`, `../errors`, `../imapClient`, `../message`, `../compact`, `../search`, `../thread`, `../validation`, `../trim`, `./common`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/tools/read.js src/lib/tools/read.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./read.js` / `../read.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b53-convert-tools-attachments:src/lib/tools/read.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b53-convert-tools-attachments`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/tools/read.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B54 Status cell.

## Step 0

Checked against `b53-convert-tools-attachments` at 0265fc0 on 2026-12-22 (Windows, Node 22.22.3, TypeScript 6.0.3,
imapflow 2.12.4). The spec matches the code: 585 lines (the plan's table says 544); eleven local imports, all converted,
and no third-party one; three exports (`readTools`; `accountReads`, its methods `list_folders`, `list_emails`,
`search_emails`; `readHandlers`, its methods those three, `get_email` and `get_thread`), used only by
`src/lib/server.js`; no test imports it.

**Import form:** `git grep -nE "tools/read\.js\b|/read\.js\b" b53-convert-tools-attachments -- src test scripts .github
eslint.config.js .prettierignore package.json tsconfig.json` listed 6 lines before: server.js's static import
(`./tools/read.js`) and 5 comment lines naming the module (search.ts:113 and :163, types/index.ts:46, :310 and :340);
all 6 now name `read.ts`, and the same grep lists nothing after. No dynamic `import()`, no `readFileSync` of the source,
and no config or script names it, so the rename commit (100% similarity) holds only the rename and no test changed
(`git diff --stat b53-convert-tools-attachments -- test/` is empty). README line 822 still says `read.js` (README
unchanged, as the spec says; recorded for after B58). fix-dts-imports: 79 paths in 23 of 31 `.d.ts` files (B53: 74 in
23). No `dist/` `.js` or `.d.ts` imports a `.ts` path (CI's grep, run here); every `dist/` `.js` passes `node --check`.
The imports are now in the converted modules' order (compact before config, trim before validation); the modules have
no side effects on each other at load, and nothing else moved.

**No type added to `src/types/index.ts`; two of its types used:** `ToolConfig` for the definitions' config, and
`AccountRead` for accountReads' entries. Module-private types at the top of `read.ts`: `HidingHintConfig` (`ignoreSenders`
and `anyIgnoreSenders`, one of which each side of ToolConfig names as never set), `BodyCharsConfig` and
`ReadToolsConfig` (`Pick`s of ToolConfig); `BooleanProp` (previewsProp's) and `FormatProp`; `HidingOptions` (hidingRules'
options, both keys always given), `ListingOptions`, `OwnAddressConfig` (unansweredQuery's), `AttachmentScan` (listMessages'
`scan`), `ThreadText` (readThread's `text`) and `AfterListing` (listMessagesAfter's result), each derived from search.ts's
and thread.ts's own functions; `NewestReason`, `NewOptions`, `ReportedFolder` and `FolderCheck` for listNew; the results
`FolderEntry`, `FolderMessages`, `NewMessages`, `EmailsResult` (told apart by `new_only`), `SearchResult` (by
`folders_searched`), `EmailResult` and `ThreadResult`; and `CheckedRead<T>` and `AccountReads`: AccountRead's shape with
the result known. The queries are imapflow's `SearchObject`. accountReads is annotated with `AccountReads`, so its
`list_folders()`, which has no parameter, can still be called with the arguments as readHandlers does (its `length` stays
0), and each entry is checked in the probe to be an `AccountRead`. readHandlers is not annotated, so each method keeps its
own result type (B52's form).

**Narrowing, and the runtime edits** (the code-only diff, `.run/tmp/b52/codediff.mjs`, shows these and the import order
as the only changes; each gives the same result for every input):
- listNew's `reason`, `uidvalidity` and `key`, set inside the `after` callback, are the fields of one object, `opened`
  (tsc took the `let`s as never set). They start as `null`, `""` and `""` where the last two were undefined:
  listMessagesAfter always calls `after` before it resolves, so no start value is ever read, and markChecked refuses `""`
  as it refuses undefined, with the same message.
- `after` returns `stored.last_uid` from the `else` branch, and null after either reason, in place of `return reason ?
  null : stored.last_uid`.
- The mark's UID is chosen by `listing.stored === null`, not `reason`: `after` returns null exactly when it sets a reason
  (a stored last_uid is always a number: parseState), and listMessagesAfter gives that value back as `stored`.
- `stored_uid` is spread in when `listing.stored !== null` and the reason's key when there is a reason: exactly one of the
  two, in the same place, as the one conditional gave.
- `marked_checked_uid` is spread in when `marked !== undefined`: markChecked returns a number, so exactly with `mark`.
- search_emails' read tests `folder === undefined`, not `allFolders`: parseFolder with a fallback always returns text.

No runtime change was needed for the rest: `after`'s parameter is typed `ReportedFolder | null | undefined` (`uidValidity`
and `path` unknown), wider than imapflow's MailboxObject, so `box?.` and the tests for undefined, null and false (which
imapflow's `bigint` would refuse) all stay; `filters` keeps `.filter(Boolean)`, since only its `length` and `join` are
used. **Assertions: three `as`, no `!`** (`.run/tmp/b48/assertions.mjs`), no `satisfies`, `any` or `no-explicit-any`
warning:
- `config.stateDir as string` in listNew: list_emails refuses new_only unless the server's config has IMAP_STATE_DIR, and
  the setting is server-wide, so each account's config has it. A check would change what a config without it gives
  (Node's TypeError from readState, which the comparison runs).
- `listing.highest as number`: listMessagesAfter gives it whenever `baseline` is asked for and `stored` is null, which is
  this branch. Undefined would still be refused by markChecked, as before.
- `["subject", "from", "to", "body", "text"] as const`: a const assertion, so `query[key]` names a text criterion.

The reason's computed key (`{ [reason]: true }`) isn't checked by tsc against `NewMessages`, as B53's computed keys
weren't; the comparison does. searchUids isn't called here, so the From-B44 rule doesn't apply.

**TSDoc:** every function, method, constant and type; readTools, the handler object and its five handlers, and
accountReads' list_folders and search_emails, which had none, have one, stating in order which input is refused with which
error and which refusals come before connecting. Every fact of the old comments is kept. Every claim is run
(`.run/tmp/b54/claims.mjs`, 36 claims on the scripted client, each holding for the base's file, src and dist).

**Found and left as it is** (each for its own item if wanted, both low):
1. list_folders tests `\Noselect` in that case only, where the all-folder search ignores case (hasFlag): a server that
   writes `\noselect` has such a folder shown as `selectable: true`. (`\NonExistent` is covered: imapflow adds \Noselect.)
2. get_email's `include_html` is the one switch that isn't validated: any truthy value counts, so the text `"false"` gives
   the HTML, where every other switch refuses text.

**No behaviour change:** the exported names (`.run/tmp/b54/exports.mjs`: each export's kind, each function's and
method's name, length and kind, async included) are identical for the base's file, `src/lib/tools/read.ts` through
Node's type stripping and the built `dist/lib/tools/read.js`. Two scripts load `git show
b53-convert-tools-attachments:src/lib/tools/read.js` (its local imports pointed at the same `src/lib/*.ts`) twice (two
instances, to show the cases are deterministic), the new module and the built one, and compare each result or error (class,
message and own fields) with every call the module made and every file in IMAP_STATE_DIR afterwards, each case per
module with a fresh folder under `.run/tmp/b54/work`:
- **Scripted, `.run/tmp/b54/compare.mjs`: 19,507 cases, 78,028 results, all identical.** withImap's own client is a
  scripted imapflow (`fake-imapflow.mjs`, through `hooks.mjs`), so the real withImap, parsers, search.ts, thread.ts,
  message.ts and checkState.ts run; every call is recorded in order with its arguments. The tool list as JSON (key order
  included) for every combination of `stateDir`, `ignoreSenders`, `anyIgnoreSenders` and `maxBodyChars` absent, undefined,
  null, empty and set, two loadConfig configs, two ToolViews, none and null; every argument of every tool missing, null, of
  a wrong type and at its bounds (34 uid forms: "1:5", "*", 0, 1.5, 2^32, CR/LF, a full-width digit; 19 folder, 22 limit,
  16 date, 19 text, 22 window and 11 format forms; each switch true, false, null, undefined, "true", "", 0, ...), with and
  without IMAP_STATE_DIR and an ignore list, alone, with new_only, all_folders and include_text; every ordered pair of bad
  arguments (the checks' order); new_only × mark_checked (5 values each) × all 16 sets of filters, with and without
  IMAP_STATE_DIR; 26 stored states (none, below, at and above the folder's UIDs, another server, UIDVALIDITY, account or
  folder, corrupt in 8 ways, full) × 32 folder answers (uidValidity undefined, null, false, 0n, a number, text, NaN; path
  missing, empty, not text, CR/LF; no or odd uidNext; no box) × mark_checked; pages by limit; connect, LIST, EXAMINE,
  SEARCH, FETCH and LOGOUT refused or the connection lost, odd answers and unsolicited rows; IMAP_STATE_DIR a file,
  state.json a folder, and the file changed by another process while listing; one accountReads entry read with two
  configs in both orders, with 7 forms of the server's config; get_email's windows and trim, get_thread's include_text
  and trim, each combination; then 8,000 drawn calls. **Not one rule broken** in any module's run (`world.mjs`'s check,
  written from the rules): every folder opened read-only, every SEARCH and FETCH by UID, no FETCH with `*`, no fetchOne
  but of the one validated UID, no other client property read; no connection with an invalid UID, with new_only without
  IMAP_STATE_DIR, or with mark_checked without new_only or with a filter; the state changed only by a mark_checked call
  that succeeded; exactly one of first_check, uidvalidity_changed and stored_uid; the mark the highest listed or the
  baseline.
- **Mock server, `.run/tmp/b54/server.mjs` (the real imapflow through withImap's own connection, the tests' hoodiecrow
  on 127.0.0.1, a fresh server and folder per case per module): 490 cases of 616 calls, 1,960 results, all identical**, each
  with every command the server got (LOGIN not recorded). 7 servers (gmail and plain layouts; refusing EXAMINE, UID SEARCH
  or UID FETCH; without UIDVALIDITY; one sending an unsolicited FETCH) × 70 cases for the five handlers, four of them
  sequences: a baseline, nothing new, new mail, a page marked, the rest; hidden mail passed over; two folders; a changed
  UIDVALIDITY, a lower mark, another server and a corrupt file. **No forbidden command:** the folders were only ever
  opened with EXAMINE (804 times per module, no SELECT); no STORE, COPY, MOVE, EXPUNGE, APPEND or CLOSE was sent; every
  FETCH was a UID FETCH of numbers, body parts with BODY.PEEK; nothing was sent after a refused argument; and no \Seen
  or other flag changed (read back before and after each call, except on the two plain servers that refuse EXAMINE or UID
  FETCH, where they can't be).

Mutants show the scripts see a change (`.run/tmp/b54/mutants.mjs`, each one change to `src/lib/tools/read.ts`, against
the base, with 300 drawn cases; scripted differences / rules broken, then server differences / forbidden commands):
the highest listed not used: the mark stays at the stored UID, 116 / 105, 9 / 0; the baseline is the highest listed, 6
/ 6, 0 / 0; an entry for another server used, 40 / 0, 3 / 0; a changed UIDVALIDITY ignored, 234 / 0, 3 / 0;
UIDVALIDITY undefined not refused, 313 / 0, 4 / 0; UIDVALIDITY null not refused, 52 / 0, 0 / 0; UIDVALIDITY false not
refused, 52 / 0, 0 / 0; UIDVALIDITY tested by truthiness, 208 / 0, 0 / 0; box read without ?., 104 / 0, 0 / 0; the key
is the folder as asked, 214 / 0, 3 / 0; an empty path taken as the key, 36 / 0, 0 / 0; no baseline asked for, 535 / 0,
13 / 0; the mark written without mark_checked, 1015 / 625, 9 / 15; first_check named for both reasons, 194 / 0, 3 / 0;
stored_uid given as null on a first check, 1201 / 1196, 13 / 0; marked_checked_uid always there, 1015 / 1006, 9 / 0;
more_new before stored_uid (key order), 108 / 0, 6 / 0; the state's warning dropped, 487 / 0, 3 / 0; marking allowed
with a filter, 17 / 17, 7 / 0; mark_checked allowed without new_only, 52 / 5, 7 / 0; the filters named in another
order, 4 / 0, 0 / 0; new_only taken without IMAP_STATE_DIR, 774 / 144, 7 / 0; no server config refused by TypeError,
58 / 0, 0 / 0; mark_checked checked before new_only, 179 / 0, 0 / 0; limit checked before folder, 5 / 0, 0 / 0; one
scan budget for every account, 20 / 0, 0 / 0; the folder checked with all_folders, 28 / 0, 7 / 0; search_emails'
include_ignored and hide_automated dropped, 16 / 0, 0 / 0; unanswered ignored, 180 / 0, 12 / 0; flagged: false read as
not given, 8 / 0, 6 / 0; a criterion not validated, 783 / 0, 7 / 0; include_html only for true, 244 / 0, 0 / 0; the
UID not validated, 151 / 235, 28 / 6; trim taken without include_text, 252 / 0, 7 / 0; the thread's texts not trimmed
by default, 191 / 0, 10 / 0; special_use null instead of undefined, 94 / 0, 7 / 0; flags without ?., 3 / 0, 0 / 0; a
schema's keys reordered, 204 / 0, 0 / 0; the ignore list's sentence for an empty list, 105 / 0, 0 / 0. All 39 are
caught by the scripted run; where the server run shows none, it drives no such input. The two controls (`allFolders`
put back in search_emails' read, and `mark` for `marked !== undefined`) give 0 / 0 and 0 / 0, as expected.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b54/probe/probe.ts`, not committed) uses the
exports as server.js does (readTools on a ToolView, an AccountConfig and a ToolConfig into `ToolDefinition[]`; the handlers
spread into `Record<string, ToolHandler>`; accountReads as `Record<string, AccountRead>`, called with the server's config
and read with an account's) and reads each result as a later TypeScript caller would, narrowing each variant; `tsc` passes
and 19 `@ts-expect-error` lines hold. A copy with the first removed fails `tsc`. A consumer of the built declarations
(`.run/tmp/b54/consumer`, as B32's: NodeNext, no `allowImportingTsExtensions`, `skipLibCheck` false) type-checks clean, and
a copy without its `@ts-expect-error` fails.

`npm test`: 766 tests, 762 pass, 4 skipped, as on the base (B53); the startup tests against `dist/index.js`: 207, 204
pass, 3 skipped.

## Review

### B54 review (PR #66), step 1

omp (DeepSeek V4.1 Flash) on 3bc3920, 2026-12-22 13:41:19 to 13:54:50; 137,538 input, 108,798 output (102,334 reasoning)
and 5,554,048 cache-read tokens; $0.0618; 40 turns, 89 tool calls, every command within its allowlist. No defect; two
nits. It found the conversion faithful and each recorded runtime edit equivalent. Its checks: `tsc --noEmit`, `lint`,
`format:check`, `build` and `npm test` (766: 762 pass, 4 skipped), all clean. It didn't run `npm audit`.

| Finding | Outcome |
| --- | --- |
| 1. `accountQuery`'s outer arrow has no explicit return type (nit) | Fixed: `(config: OwnAddressConfig) => SearchObject` |
| 2. `readHandlers`' TSDoc says each handler checks its arguments before it connects, but get_email doesn't check `include_html` (nit) | Fixed: the exception is named. The missing check itself stays recorded in Step 0 |

A type and a comment: the code Node runs is unchanged.

CI is red on `npm audit --omit=dev` only, from advisories published on 2026-12-22 (domutils, hono); the base's lock file
is the same. The dependency fix is its own PR on top of this one.
