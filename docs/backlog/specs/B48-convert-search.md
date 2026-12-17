# B48: Convert `search` to TypeScript (D37)

## Goal

Convert `src/lib/search.js` (583 lines) to `src/lib/search.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b48-convert-search` off `b47-convert-compose`,
against `b47-convert-compose`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `./compact`, `./compose`, `./format`, `./imapClient`, `./messageIds`, `./messageParts`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/search.js src/lib/search.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./search.js` / `../search.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b47-convert-compose:src/lib/search.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b47-convert-compose`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/search.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B48 Status cell.

## Step 0

Checked against `b47-convert-compose` at bd352dc on 2026-12-17 (Windows, Node 22.22.3, TypeScript 6.0.3, imapflow
2.12.4). The spec matches the code: 583 lines (the plan's table says 556); six local imports (`./compact`, `./compose`,
`./format`, `./imapClient`, `./messageIds`, `./messageParts`, all converted) and imapflow's `lib/tools.js`
(`EXPANDED_RANGE_LIMIT`, `isValidSequenceValue`) and `lib/search-compiler.js` (`searchCompiler`), which resolve
through imapflow's exports map to `dist/esm`; 12 exports (`arrival`, `ATTACHMENT_SCAN_LIMIT`, `attachmentScanBudget`,
`hidingRules`, `LIST_FETCH`, `listMessages`, `listMessagesAfter`, `MAX_SEARCH_FOLDERS`, `SCAN_BATCH`,
`searchAllFolders`, `summarize`, `unansweredQuery`), used by thread.js (`arrival`, `LIST_FETCH`, `SCAN_BATCH`,
`summarize`), tools/drafts.js (`listMessages`) and tools/read.js (the other nine). No test imports the module.

**Import form:** `git grep -nE "(^|[^.A-Za-z_])search\.js\b" b47-convert-compose -- src test scripts .github
eslint.config.js .prettierignore package.json tsconfig.json` listed 12 lines before: the 3 static imports (thread.js,
tools/drafts.js, tools/read.js) and 9 comments (compact.ts 3, messageIds.ts, types/index.ts 5). After, it lists
nothing: each names `search.ts`. No dynamic `import()`, no `readFileSync` of the source, no test import, and no config
or script names the file, so the rename commit holds only the rename and the tests are unchanged. README line 822
still says `search.js` (README unchanged, as the spec says). `dist/lib/search.js` imports imapflow's two `lib/*.js`
and `./compact.js` … `./messageParts.js`; `search.d.ts` imports types from imapflow, `../types/index.js`,
`./compact.js` (compactList, for Presented) and `./compose.js` (ownSearchAddresses, for unansweredQuery's config)
(fix-dts-imports: 49 paths in 20 of 31 `.d.ts` files; 37 on the base). No `dist/` `.js` or `.d.ts` imports a `.ts`
path (CI's grep, run here); every `dist/` `.js` passes `node --check`.

**No type added to `src/types/index.ts`.** Module-private types at the top of `search.ts`, written from what the code
returns and its callers pass: `FetchClient` (`Pick<ImapFlow, "fetchAll">`), `ExecClient` (below), `ErrorFields`,
`ListedMessage`, `SummaryOptions`, `Summary` (`folder`, `has_attachments` and `preview` optional: present only when
they apply), `ListedSummary` (`duplicate_message_id?: true`), `ListingRow`, `PresentOptions`, `Presented`
(`ReturnType<typeof compactList> | { messages }`), `HiddenCount` (`"ignored_hidden" | "automated_hidden"`),
`HidingRule`, `HiddenCounts` (`Partial<Record<HiddenCount, number>>`), `HidingOptions`, `AttachmentScan` (has_attachment's
state: `want`, `remaining`, `scanned`, `capped`, `unknown`), `ScanResult`, `ArrivalOrder`, `MatchOptions`,
`FolderMatches`, `ListOptions`, `FolderListing`, `AfterOptions` (`after: (box: MailboxObject) => number | null`,
required, as the JavaScript had no default), `AfterListing`, `FolderFailure` (`error: unknown`: the caught value's
`message`, which only imapflow's errors make text), `Candidate` and `AllFoldersListing`. Each client parameter is the
`Pick` of what the function calls, except where `hasCap`, `searchCompiler` or `exec` need the whole `ImapFlow`
(sortByArrival, folderMatches, listMessages, searchAllFolders). When tools/read.js is converted it derives what it
builds (`NonNullable<Parameters<typeof listMessages>[4]>["scan"]`, `ReturnType<typeof hidingRules>`, the listings'
`Awaited<ReturnType<…>>`); thread.js reads `ReturnType<typeof summarize>`.

**Library types**, `import type`: imapflow's `FetchMessageObject`, `FetchQueryObject` (LIST_FETCH's annotation),
`ImapFlow`, `ImapResponse` (the root export), `MailboxObject`, `SearchObject`, and `SearchAttribute` from
`imapflow/lib/search-compiler.js` (`searchCompiler(connection: ImapFlow, query: SearchObject): SearchAttribute[]`,
`SearchAttribute = ImapAttributeNode | SearchAttribute[]`). `isValidSequenceValue` is typed `(value: unknown) => value
is number`; `EXPANDED_RANGE_LIMIT` is `16777216`. Where the types needed narrowing, each keeps today's results (the
code-only diff below shows them as the only runtime changes):
- **imapflow's `exec` is `@internal`**, so its published `ImapFlow` type has no `exec`. `ExecClient` types it as
  sortByArrival calls it (command, `SearchAttribute[]`, `untagged` handlers taking `ImapResponse | undefined`;
  resolves `{ next }`), and the call reads `(client as ImapFlow & ExecClient).exec(…)`: an assertion, erased.
- **SORT's CHARSET strip**: `criteria[0]?.type` doesn't type-check on a `SearchAttribute` (a list has no `type`), and
  `RegExp.test` wants text where the token's value is `string | Buffer | number | null | undefined`. It now reads
  `const first = criteria[0]; if (!Array.isArray(first) && first?.type === "ATOM" && /^CHARSET$/i.test(String(first.value)))`:
  a list's `type` was undefined (false either way), and `test` converts its argument as `String()` does for every
  value the type allows (never a symbol). The comparison's non-ASCII criteria with and without UTF8=ACCEPT and
  mutant 3 show it.
- **`query.since >= since`** (newestByArrival): tsc refuses `undefined >= Date` (TS18048). It now reads
  `query.since !== undefined && query.since >= since`: `undefined >= since` was false, so the SINCE search is sent as
  before; a text `since` (SearchObject allows one; read.js gives Dates) is compared as before. Mutants 1 and 2 show
  both cases are covered.
- **From B44: searchUids' `undefined`** (no folder open, which no caller hits: each opens the folder first). Where the
  JavaScript read the result as a list (hiddenCounts' `.filter`, folderMatches' `.sort`, listMessagesAfter's
  baseline `.reduce`, its listing's `.sort` and its new UIDs' `.filter`), the result is asserted `as number[]` (B46's
  assertExists form): a check would change what undefined gives, and the assertion is erased, so it still throws the
  same TypeError ("Cannot read properties of undefined (reading 'sort')" and so on), as the TSDoc says.
  newestByArrival's `new Set(await searchUids(…))` needs nothing: `new Set(undefined)` is empty, so no candidate is
  found, as before. The comparison's undefined searches (every one, or only the k-th) and mutants 4 and 5 show it.
- **Type-only:** `const AUTOMATED_HEADERS: SearchObject[]`, `LIST_FETCH: FetchQueryObject`, `let criteria:
  SearchAttribute[]`, `let response: { next: () => void }`, the locals' `number[]`, `Map<…>` and `HiddenCounts`, and
  `hidden: Record<string, number>` in searchAllFolders (from `Object.fromEntries`).

**Assertions, exactly 13** (`.run/tmp/b48/assertions.mjs`, a TypeScript AST count), each erased to the expression it
wraps, so none is a runtime change. Seven `as`: the five `as number[]` above, `client as ImapFlow & ExecClient`, and
`(err as ErrorFields)?.message` (searchAllFolders' catch: a caught value is unknown; read with `?.` as before). Six
`!`: `times.get(b)!` and `times.get(a)!` in newestFirst (the filter kept only UIDs `times.has`), `groups.get(id)!`
(right after `has`/`set`), `hidden[key]! += n` (each key is a rule's count, which `hidden` was given from the same
rules), `same.copies!++` and `c.copies!` in the reduce (every candidate put in `shapes` or `kept` is given `copies = 0`
before it is read). No `satisfies`, no `any`, no `no-explicit-any` warning.

**TSDoc:** every export, helper, type and constant group (DAY_MS gained one), each fact of the old JSDoc
kept (B6, B12's CO5 and review, B20, B23, B24, B25, D25, D33, R2.2's SE1, SE2 and CO1, the 2.3 audit's ST1, RFC 5256);
added for every parameter and result, and for arrival, which had none. What each throws or rejects, every claim run
(`.run/tmp/b48/claims.mjs`, 26 claims, holding for the base's file, src and dist): summarize's, hidingRules',
unansweredQuery's and arrival's TypeErrors; attachmentScanBudget's Error and its defaults; listMessages' null
options, a folder that can't be opened, a refused search naming the folder, searchUids' undefined (sort and filter),
read-only opens, scanned replacing total_matches, any other format giving `messages`; listMessagesAfter's missing
options or `after`, `after`'s own error, MAX_UID and above (no SEARCH, 0 per rule), highest's cases, the three
TypeErrors from undefined; searchAllFolders' null options, list's rejection, a folder's error (folders_failed, or the
call's once the connection is gone), the previews' open; sortByArrival's refusal and silence (dates instead) and a
drop (rejects), searchCompiler's throw (`gmraw` without X-GM-EXT-1: folders_failed), UTF-8 named once without
CHARSET; newestByArrival's undefined SINCE search (no candidate) and its own-since rule.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b48/probe/probe.ts`, not committed) uses every
export as tools/read.js (search_emails' read, listNew's `after` on a `MailboxObject`, the descriptions' constants),
tools/drafts.js (list_drafts), thread.js (THREAD_FETCH from LIST_FETCH, summarize's destructuring, arrival) and
server.js's merge (`messages` or `lines`) do, on withImap's `ImapFlow`; `tsc` passes, and 23 `@ts-expect-error` lines
hold (a text limit; listMessagesAfter without options; `after` returning undefined; an unknown format; a scan without
its counters; an unknown count key; searchAllFolders without the config; a numeric folder; a text query; total_matches,
`messages`, the stored UID, highest and summarize's date read as always set; a numeric summary folder; a count key read
as any string; unansweredQuery without the config; attachmentScanBudget with a number; arrival as a Date; SCAN_BATCH as
text; hidden counts by any key; a failed folder's error read as text unchecked). A copy with the first one removed
fails `tsc`.

**Found and left as it is:** no bug. listMessagesAfter's SEARCH asks for `<stored+1>:*` (B23): the one open range, in a
SEARCH only, never in a FETCH, STORE, MOVE, COPY or EXPUNGE, and every UID it returns is checked against the stored UID
before it is fetched.

**No behaviour change:** the code-only diff (`.run/tmp/b48/codediff.mjs`, B40's: both files through `ts.transpileModule`
with comments removed, then Prettier) differs only in the two narrowings above (the CHARSET strip and the since test)
and LIST_FETCH's layout. The exported names (`.run/tmp/b48/exports.mjs`: each function's name, length and kind, async
included, and each constant's value) are the 12 above, identical for the base's file, `src/lib/search.ts` through
Node's type stripping and the built `dist/lib/search.js`. Two scripts import `git show
b47-convert-compose:src/lib/search.js` (its local imports pointed at the same `src/lib/*.ts`) twice (two instances,
to show the cases are deterministic), the new module and the built one, and compare each result (B47's snapshot: the
value with undefined, -0, NaN, Maps, Sets, Buffers and non-enumerable keys kept apart, or the error's class and
message) together with every call the module made:
- **Scripted, `.run/tmp/b48/compare.mjs`: 17,577 cases, 70,308 results, all identical.** A fake ImapFlow records each
  mailboxOpen, search, fetchAll, exec and next, answers searches with a small evaluator of imapflow's criteria (flags,
  dates, FROM/TO/SUBJECT/TEXT, HEADER, NOT, OR, UID sets with `N:*`), FETCHes by the packed UID set, and UID SORT with
  or without the capability; it can give undefined searches (every one, or the 1st, 2nd or 4th), false (a refusal),
  rejections, unsorted results, expunged, unsolicited and split FETCH rows, a FETCH rejection, SORT answers as numbers,
  as attributes, with junk (0, -1, 2^32, 1.5, NaN, repeats), with null attributes, an undefined untagged response, none,
  a refusal and a lost connection. Folders of 0 to 260 messages with gapped UIDs and arrival dates out of UID order,
  hostile envelopes (CR/LF and `Bcc:` in subjects and names, NUL, U+202E, U+200B and U+FEFF, a 5,000-character subject,
  3,000-character names, `"Boss <boss@co>, Eve"`, missing envelopes, From lists empty or without an address, invalid
  and text dates, Message-IDs blank, padded, 950 bytes or shared), eight structures, flag sets and automated headers.
  summarize (60 rows × 6 options, and bad inputs), arrival, hidingRules (72), unansweredQuery (36), attachmentScanBudget
  (13 values) and the constants; listMessages (6,000 seeded cases: queries with Date, text and numeric-text sinces,
  limits, scans with budgets 0 to 2,000, every rule set, json and compact, previews on and off); listMessagesAfter
  (6,000: stored null, low, middle, top, MAX_UID, above it and a throwing `after`, with and without baseline, UIDNEXT
  valid, 0, NaN, missing, text, MAX_UID + 1 and + 2); searchAllFolders (5,000: six folder lists with Trash, Junk,
  `\Noselect`, `\NonExistent`, lower-case inbox, 103 folders and none, IMAP_TRASH_FOLDER, SORT on and off, folders over
  sortMessageLimit, dateFetchLimit 0, 3 and 20, copies across folders of the same and a different shape, folders that
  can't be opened or searched with the connection kept or lost, UTF8=ACCEPT on and off). The reference reached UID SORT
  in 931 calls (77 with a non-ASCII literal, none naming CHARSET), newestByArrival's SINCE search in 355, a text since
  in the date path in 148, `N:*` searches in 2,355, and every result key (folders_by_uid 413, folders_failed 1,675,
  folders_not_scanned 611, duplicates_skipped 29, duplicate_message_id 688, scan_limit_reached 862, …) and each
  rejection (1,909 `filter`, 1,056 `sort` and 65 `reduce` TypeErrors from undefined, refusals, lost connections).
  **Not one forbidden call** in any module's run (a folder opened without readOnly, a FETCH without `uid: true`, with
  `*`, or naming a UID the folder lacks or no SEARCH or SORT returned, an exec other than UID SORT).
- **Mock server, `.run/tmp/b48/server.mjs` (the real imapflow, the tests' hoodiecrow on 127.0.0.1, with and without
  its SORT plugin): 5,744 cases, 22,976 results, all identical.** 36 INBOX messages (dates out of UID order, mail moved
  in, encoded CR/LF, NUL and bidi in a name and subject, 3,000-character name, 5,000-character subject, `\p{Cf}`, no Date
  or Message-ID, List-Id, Precedence, Auto-Submitted, an ignored sender, an attachment, HTML only, an unparsable Date),
  Archive with copies of the same and a different shape, an empty folder, Trash, Junk and a `\Noselect` parent:
  searchAllFolders and listMessages over 9 queries (unanswered too) × 4 configs (rules, IMAP_TRASH_FOLDER,
  dateFetchLimit, sortMessageLimit) × 3 limits × previews/format × 4 scans, and listMessagesAfter over 4 folders (one
  missing) × 7 stored UIDs × 5 queries × 2 limits. All 209,936 commands the servers got were EXAMINE, UID SEARCH, UID
  FETCH (BODY.PEEK for previews) and UID SORT: no SELECT, STORE, EXPUNGE, APPEND, COPY or MOVE.

Mutants show the scripts see a change (`.run/tmp/b48/mutants.mjs`, each one change to `src/lib/search.ts`, against
the base; scripted / server differences): an unset since skipping newestByArrival's SINCE search, 355 / 224; a text
since compared as a date, 63 / 0; SORT keeping SEARCH's CHARSET, 60 / 192; folderMatches reading searchUids'
undefined as no matches, 1,232 / 0; newestByArrival's undefined SINCE search finding every candidate, 21 / 0; a
same-shape copy not counted, 29 / 48; hidden counts not summed over folders, 933 / 1,240; summarize trimming the
subject, 751 / 0; SORT numbers checked only as integers, 109 / 0 (and 3,855 forbidden FETCHes of UIDs no answer
gave). The server run has no undefined search, text since, junk SORT answer or subject with outer white space, so those
show in the scripted run only. `npm test`: 766 tests, 762 pass, 4 skipped, as on the base; the startup tests against `dist/index.js`:
207, 204 pass, 3 skipped.

## Review

### B48 review (PR #60), step 1

omp (DeepSeek V4.1 Flash) on fc19275, 2026-12-17 09:10:37 to 09:16:01; 160,657 input, 22,313 output (15,960
reasoning) and 3,244,544 cache-read tokens; $0.0318; 50 turns, every command within its allowlist (one flagged call,
the review file's own write; read-only git and text tools, the checks, logs under `.run/logs/` and one `git show` copy
of the base's file to `.run/tmp/`, removed at the end; no probe script, no connection other than the test suite's own
local servers). **Verdict: APPROVED** (no defect, no minor, no nit). It found `9ad1553` a pure rename and, apart from
comments and types, only the SORT CHARSET strip (`String(first.value)` converting every `SearchAttribute` value as
`RegExp.test` did; a list has no `type` in both), newestByArrival's `query.since !== undefined &&` (`undefined >=
since` was false) and LIST_FETCH's layout; the 13 assertions erased, the five `as number[]` sites throwing the same
TypeError on searchUids' `undefined`; `ExecClient` matching imapflow 2.12.4's internal `exec`; every importer naming
`search.ts`. Its checks: `tsc --noEmit`, `format:check`, `lint`, `npm audit --omit=dev`, `build` (fix-dts-imports:
49 paths in 20 of 31 files; no built file imports a `.ts` path), `node --check` on the three changed `.js` files,
`npm test` and the suite against `dist/index.js` (766: 762 pass, 4 skipped each), all clean. The review stage checked
too: every bound (ATTACHMENT_SCAN_LIMIT, SCAN_BATCH, DATE_BATCH, DATE_FETCH_LIMIT, SORT_MESSAGE_LIMIT,
MAX_SEARCH_FOLDERS, MAX_UID, EXPANDED_RANGE_LIMIT) keeps its value and its uses; folders still open with
`readOnly: true` and UID SORT only under `hasCap`; the `<stored+1>:*` range is still sent only in a SEARCH.

| Finding | Outcome |
| --- | --- |
| 1. README still names `search.js` (note, not a finding) | By design: the spec's Docs leave README unchanged; no change |
| 2. `hidden[key]!`, `same.copies!`, `c.copies!` (and newestFirst's `times.get()!`) are not literally right after `has()`/`set()` as AGENTS.md phrases it; each is guaranteed by the code and commented (note, not a finding) | By design: a check would only change what an impossible path does; no change |

No step 2 code change or fix check was needed.


**From B44 (PR #56):** `searchUids` (imapClient.ts) now returns `Promise<number[] | undefined>`: imapflow gives `undefined` when no folder is open, which no caller hits today. Narrow it where this module calls it in a way that keeps today's behaviour exactly (what the JavaScript did with `undefined`), shown in the comparison; don't change searchUids.
