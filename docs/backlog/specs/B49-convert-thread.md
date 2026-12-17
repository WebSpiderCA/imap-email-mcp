# B49: Convert `thread` to TypeScript (D37)

## Goal

Convert `src/lib/thread.js` (637 lines) to `src/lib/thread.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b49-convert-thread` off `b48-convert-search`,
against `b48-convert-search`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `./compose`, `./errors`, `./format`, `./imapClient`, `./message`, `./messageIds`, `./messageParts`, `./search`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/thread.js src/lib/thread.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./thread.js` / `../thread.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b48-convert-search:src/lib/thread.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b48-convert-search`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/thread.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B49 Status cell.

## Step 0

Checked against `b48-convert-search` at 43d1949 on 2026-12-17 (Windows, Node 22.22.3, TypeScript 6.0.3, imapflow
2.12.4, mailparser 3.15.5). The spec matches the code: 637 lines (the plan's table says 589); eight local imports
(`./compose`, `./errors`, `./format`, `./imapClient`, `./message`, `./messageIds`, `./messageParts`, `./search`, all
converted) and mailparser's `simpleParser`; 10 exports (`MAX_LINK_IDS`, `MAX_SUBJECT_SCAN`, `MAX_THREAD`,
`MAX_THREAD_IDS`, `MAX_THREAD_SCAN`, `MAX_THREAD_SEARCHES`, `MAX_THREAD_TEXT_BYTES`, `newerInThread`, `readThread`,
`THREAD_ID`), used by send.js (`THREAD_ID`), tools/common.js (`newerInThread`), tools/read.js (`readThread` and the
seven constants) and test/trim.test.js (`MAX_THREAD_TEXT_BYTES`).

**Import form:** `git grep -nE "(^|[^.A-Za-z_])thread\.js\b" b48-convert-search -- src test scripts .github
eslint.config.js .prettierignore package.json tsconfig.json` listed 8 lines before: the 4 static imports (send.js,
tools/common.js, tools/read.js, test/trim.test.js), 3 comments (messageIds.ts, search.ts, types/index.ts) and
test/trim.test.js's `./fixtures/trim/outlook-thread.js`, another file. After, `git grep -nE
"(^|[^.A-Za-z_-])thread\.js\b"` over the same paths lists nothing: each names `thread.ts`. No dynamic `import()`, no
`readFileSync` of the source, and no config or script names the file, so the rename commit holds only the rename and
the only test change is trim.test.js's import line. README line 822 still says `thread.js` (README unchanged, as the
spec says). `dist/lib/thread.js` imports mailparser and `./compose.js` … `./search.js`; `thread.d.ts` imports types
from imapflow, `../types/index.js`, `./compose.js` (ownAddresses, for newerInThread's config), `./message.js`
(messageText, for the text fields) and `./search.js` (summarize, for the listed message) (fix-dts-imports: 53 paths in
21 of 31 `.d.ts` files; 49 on the base). No `dist/` `.js` or `.d.ts` imports a `.ts` path (CI's grep, run here); every
`dist/` `.js` passes `node --check`.

**No type added to `src/types/index.ts`.** Module-private types at the top of `thread.ts`, written from what the code
returns and its callers pass: `FetchClient`, `SearchClient` and `TextClient` (the `Pick`s of what each path calls;
findThread, readThread and newerInThread take the whole `ImapFlow`, for `hasCap`), `ErrorFields` (search.ts's form),
`LinkIds`, `LinkOptions`, `ThreadRow` (`FetchMessageObject & { links?: LinkIds }`: a row fetchThreadRows read carries
`links` and no headers; the start message keeps its headers), `FolderFailure` (`error: unknown`, as search.ts's),
`GmailThread`, `StartIds`, `Candidate` (`partial?`: never set on the start entry), `ThreadMethod` (`"headers" |
"gmail_thread_id"`), `ThreadMessage` (`duplicate?: true`, set only by readThread), `FoundThread`, `TextOptions`,
`ThreadOptions` (`{ previews: boolean; text: TextOptions | undefined }`, both required: read.js passes both, and the
JavaScript had no default), `TextFields` (`ReturnType<typeof messageText>["fields"]`), `OmittedReason` (`"too large" |
"result limit" | \`failed: ${string}\``), `ReadText`, `ShownText`, `ThreadTexts`, `ThreadListedMessage`,
`ThreadListing`, `ReplyStatus` (`"checked" | \`not checked: ${string}\``), `NewerMessage` and `NewerCheck` (`{ status;
newer?: never } | { newer; status?: never }`, so common.js's `const { status, newer } = …` type-checks once it is
converted). Config parameters: `Pick<AccountConfig, "folders">` (readThread, findThread), and that with
`Parameters<typeof ownAddresses>[0]` (newerInThread). When tools/read.js and tools/common.js are converted they read
the results through `Awaited<ReturnType<…>>`.

**Library types**, `import type`: imapflow's `FetchMessageObject`, `FetchQueryObject` (THREAD_FETCH's annotation),
`ImapFlow`, `MessageAddressObject` (newerInThread's address lists) and `SearchObject` (linkQuery's result); mailparser's
`simpleParser` result goes straight to messageText, which takes `Pick<ParsedMail, "text" | "subject">` (B37). Where the
types needed narrowing, each keeps today's results (the code-only diff below shows them as the only runtime changes):
- **findThread's Gmail branch:** `res` is non-null only when `allMail` was set (All Mail is searched only then), but
  tsc can't tell, and `new Map([..., [allMail, res.msgs]])` and `searched.add(allMail)` want text. It now reads `if
  (res && allMail)`: whenever `res` is truthy, `allMail` is, so the branch runs exactly as before (mutant 12, the guard
  removed, gives no difference).
- **batchTexts' sizes:** `sizes.get(uid) > MAX_THREAD_TEXT_BYTES` doesn't type-check on `number | undefined` (TS18048).
  It now reads `(sizes.get(c.msg.uid) ?? 0) > MAX_THREAD_TEXT_BYTES`: `??` replaces only undefined and null, for which
  the comparison was false (NaN, 0), and `0 > MAX_THREAD_TEXT_BYTES` is false too. Mutant 1 shows the case is covered.
- **batchTexts' fetched size:** `row.size > MAX_THREAD_TEXT_BYTES` likewise; it now reads `(row.size !== undefined &&
  row.size > MAX_THREAD_TEXT_BYTES)`, message.ts's form (B37): undefined was false, as it is now. Mutant 2.
- **threadTexts' `if (r.text_omitted)`** is kept as written: `ReadText`'s variants mark each other's keys `never`, and
  `OmittedReason` has no empty value, so the truthy test tells them apart for tsc (a probe with `text_omitted: string`
  fails with TS18048 on `r.chars`). Type-only.
- **From B44: searchUids' `undefined`** (no folder open, which no caller hits: each search follows its folder's open).
  Each of the three calls reads the result as a list: threadByGmailId's `.sort`, the SUBJECT search's `.sort` and the
  ID searches' `for … of`. Each is asserted `as number[]` (B46's form, as B48 did), so undefined still throws the same
  TypeError inside the same `try`: All Mail goes to folders_failed ("Cannot read properties of undefined (reading
  'sort')") and the headers path runs; the SUBJECT search is skipped (best effort) without the folder joining
  folders_searched; an ID search's folder goes to folders_failed ("(intermediate value) is not iterable"). The comparison's
  undefined searches (every one, or the 1st, 2nd or 3rd) and mutants 3 to 5 show it.
- **Type-only:** `THREAD_HEADERS: string[]`, `THREAD_FETCH: FetchQueryObject`, the Maps' and Sets' type arguments,
  `const own: [string, Map<number, ThreadRow>][]` (findThread), `const r: ReadText` (threadTexts), the locals'
  `ThreadMessage[]`, `FolderFailure[]` and `ThreadMessage | null`.

**Assertions, exactly 24** (`.run/tmp/b49/assertions.mjs`, B40's TypeScript AST count), each erased to the expression
it wraps, so none is a runtime change. Nine `as`: the three `as number[]` above; four `(err as ErrorFields)?.message`
(threadByGmailId's and threadByHeaders' failures, batchTexts' `failed`, newerInThread's status: a caught value is
unknown; still read with `?.`); `as ThreadRow[]` on fetchThreadRows' rows (a widening: a `FetchMessageObject` is a
`ThreadRow` without `links`, which the loop sets); and `folders as [string, ...string[]]` for threadByHeaders, whose
`folders[0]` is the start message's folder (findThread's list is never empty: INBOX is pushed unless a folder named INBOX
in any case is there already). Fifteen `!`: three right after a `has` (`pool.get(folder)!.get(row.uid)!` in `add`,
`have.get(uid)!`) or a `has`/`set` (`waiting.get(id)!`); and twelve with a reason, each a get the code's construction
guarantees, where a check would only change what an impossible path does (B48's review accepted the same):
`queue.pop()!` (the `while (queue.length)` just above); `found.get(e.folder)!`, `pool.get(folder)!` (four: `add`'s
three and the SUBJECT loop's), `pool.get(folders[0])!`, `found.get(folders[0])!`, `const have = pool.get(folder)!`,
and `searches.get(folder)!` (two): pool and searches are built from `folders`, found by findThread from the same list,
and only those folders are looked up (a comment in threadByHeaders says so); findThread's `found.get(folder)!`: the
folder is the first of folders, as a parsed folder name is never empty. No `satisfies`, no `any`, no
`no-explicit-any` warning.

**TSDoc:** every export, helper, type and constant group, each fact of the old JSDoc kept (B14, B15, B17, B25, B26,
D22, D30, R2.2's SE1, SE3, SE6, SE7 and CO2, the 2.3 audit's RS4, RFC 3501 and RFC 5322 §3.6.4); MAX_THREAD_IDS,
MAX_THREAD_SCAN, MAX_SUBJECT_SCAN and MAX_THREAD_SEARCHES, which shared one comment, have one each (the group's
comment kept above them; MAX_THREAD_SCAN's names its Gmail use too), and include_text's two constants a group
comment. Added for every parameter and result, and for subjectKey, which had none. What each throws or rejects, every
claim run (`.run/tmp/b49/claims.mjs`, 55 claims, holding for the base's file, src and dist, each copied with its
private functions exported): referencesField's results; linkIds' and startIds' TypeErrors (null, undefined, null
options) and their orders, cut and dropped; linkQuery's shape; normalizeSubject, subjectKey and subjectSearchText;
fetchThreadRows' rejection and its links; threadByGmailId's null and `failed` for a failed open, search, FETCH,
refusal and searchUids' undefined, its rejection when the connection is lost, and null when nothing is found;
threadByHeaders' skipped SUBJECT search, SUBJECT FETCH and undefined, its failed folder for an open, an ID search's
FETCH and an undefined ID search, and its three rejections once the connection is lost; readThread's InputError (its
text), the open's, start FETCH's, All Mail LIST's and Sent LIST's errors, the previews' open and FETCH errors, and the
TypeError for null, undefined and missing options; batchTexts' `failed: <message>` for a FETCH and an open, "failed:
the server gave no source for it", its rejection once the connection is lost; threadTexts' budget 0; newerInThread's
status for a lookup that rejects (a null config on the headers path is one), its TypeError without `smtp` or `imap`,
and with a null config on the Gmail path.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b49/probe/probe.ts`, not committed) uses every
export as tools/read.js (get_thread's `withImap(config, (client) => readThread(…, { previews, text }))` with read.js's
`text`, the result's keys, the description's constants), tools/common.js (latestCheck's `const { status, newer }`,
newer's `replyTo`, `ownOnly`, `replyToDiffers`, `uid`, `folder`, `date`, `from`, `subject`), send.js (`THREAD_ID.test`)
and test/trim.test.js do, on withImap's `ImapFlow`; `tsc` passes, and 14 `@ts-expect-error` lines hold (a UID as text;
readThread without options; include_text without a budget; previews as text; a config without folders; an unknown
method; folders_failed read as always set; a listed message's text read unchecked; newerInThread without the owner's
logins; the newer message's folder read as always text; status and newer read as both set; a status other than
checked or not checked; a constant as text; THREAD_ID as text). A copy with the first one removed fails `tsc`.

**Found and left as it is:** no bug.

**No behaviour change:** the code-only diff (`.run/tmp/b49/codediff.mjs`, B40's: both files through
`ts.transpileModule` with comments removed, then Prettier) differs only in the three narrowings above (`res &&
allMail`, `?? 0`, `row.size !== undefined &&`) and two layouts (linkQuery's object, newerInThread's first status). The
exported names (`.run/tmp/b49/exports.mjs`: each function's name, length and kind, async included, and each
constant's value, THREAD_ID's source) are the 10 above, identical for the base's file, `src/lib/thread.ts` through
Node's type stripping and the built `dist/lib/thread.js`. Two scripts import `git show
b48-convert-search:src/lib/thread.js` (its local imports pointed at the same `src/lib/*.ts`) twice (two instances, to
show the cases are deterministic), the new module and the built one, and compare each result (B47's snapshot) together
with every call the module made:
- **Scripted, `.run/tmp/b49/compare.mjs`: 13,388 cases, 53,552 results, all identical.** A fake ImapFlow records each
  mailboxOpen, fetchOne, list, search and fetchAll; it answers UID SEARCH by X-GM-THRID, SUBJECT and OR-ed HEADER
  criteria (substring, any case, as servers compare), FETCHes by the packed UID set with the linking header lines
  (folded, any case), size, a capped source and preview parts; it can give undefined searches (every one, or the 1st,
  2nd or 3rd), refusals, rejections, lost connections, unsorted results, expunged, split and unsolicited rows, empty
  FETCHes, a FETCH rejection or drop at the k-th, folders that can't be opened (connection kept or lost), LIST
  failures and a missing start message. Worlds: 260 conversations on servers without X-GM-EXT-1 (tree, chain, star
  and cycle shapes; full, root-only or no References; same-second arrivals; copies of the same and a different
  shape; Sent by SPECIAL-USE, by name under INBOX., or none; starts in lower-case `inbox` and a missing folder), 200
  on Gmail (All Mail by \All, a \Noselect one, none; X-GM-THRIDs valid, 20 digits, 21 digits, text, empty, padded;
  starts in INBOX, Sent, Trash and All Mail), the bounds (threads of 51 to 71, chains of 99, 102 and 140 linked by
  In-Reply-To only, 80 extra References per message, a start with 600 References, 1,100 messages replying to the
  start, 1,100 same-subject messages, a Gmail thread of 1,050), 40 include_text worlds (sizes over and at
  MAX_THREAD_TEXT_BYTES, no size with a source over it, a small size with a source over it, no source, budgets 0, 1,
  120, 2,500, 100,000 and -1, trim on and off, more than TEXT_BATCH messages) and 12 same-second worlds; hostile IDs
  (quotes, backslashes, non-ASCII, 950 characters, 898 and 899 inside the brackets, a space, `<>`, `*`, bidi, U+200B,
  NUL, CR/LF and `Bcc:`, no brackets, doubled brackets) and subjects (CR/LF, NUL, prefixes in any case, 5,000
  characters, astral characters past 200 code points, blank); null, undefined and partial options and configs, odd
  UIDs; THREAD_ID on every ID. The reference reached each bound (MAX_THREAD_SEARCHES ID searches in a folder in 20
  calls, a SUBJECT search over MAX_SUBJECT_SCAN in 20, an X-GM-THRID search over MAX_THREAD_SCAN in 42, truncated in
  92, links_not_followed in 949, text_budget_reached in 1,812, text_omitted "too large" 310 times), undefined searches
  in 3,348 calls (folders_failed "(intermediate value) is not iterable" 2,365 times, "Cannot read properties of
  undefined (reading 'sort')" 98), every newerInThread status and newer variant (ownOnly, replyToDiffers, the
  same-second tie). **Not one forbidden call** in any module's run (a folder opened without readOnly, a SEARCH or FETCH
  without uid, a FETCH with `*` or naming a UID no SEARCH returned, a HEADER criterion failing THREAD_ID, a SUBJECT
  criterion with a control character or over 200 code points, a source without maxLength MAX_THREAD_TEXT_BYTES + 1, a
  preview part without its maxLength, more than SCAN_BATCH rows or TEXT_BATCH sources in one FETCH).
- **Mock server, `.run/tmp/b49/server.mjs` (the real imapflow, the tests' hoodiecrow on 127.0.0.1, plain and Gmail
  with X-GM-EXT-1 and \All): 2,470 cases, 9,880 results, all identical.** Replies by In-Reply-To and folded
  References, a forward's X-Forwarded-Message-Id, a cycle, a quoted, a backslashed, a non-ASCII and a 950-character
  ID, no Message-ID, an encoded CR/LF and bidi subject, Re:/RE: re:/Fwd:/AW: prefixes, another conversation with the
  same subject, a copy with another subject, the owner's reply, a draft, two messages in one second, a 1.1 MB source,
  a 600-ID References, 80-ID ones, a conversation of 60 split over INBOX and Sent: readThread (previews on and off ×
  four include_text settings) and newerInThread (two configs) from every message of every folder, and a missing UID.
  All 169,198 commands the servers got were LIST, EXAMINE, UID SEARCH and UID FETCH (BODY.PEEK for previews and
  sources): no SELECT, STORE, EXPUNGE, APPEND, COPY or MOVE.

Mutants show the scripts see a change (`.run/tmp/b49/mutants.mjs`, each one change to `src/lib/thread.ts`, against
the base; scripted / server differences): a size the server didn't give read as too large, 568 / 0; a fetched source
without a size read as too large, 112 / 0; the X-GM-THRID search's undefined read as no matches, 137 / 0; the SUBJECT
search's, 1,075 / 0; an ID search's, 1,918 / 0; one ID search past MAX_THREAD_SEARCHES, 20 / 0; a capped message
keeping one ID fewer, 28 / 140; a text exactly filling the budget cut, 12 / 0; same-subject candidates compared with
case, 329 / 30; THREAD_ID taking 899 characters, 258 / 0 (and 2,020 forbidden HEADER criteria); a same-second message
in the original's folder counted newer when its UID is lower, 90 / 0 (0 / 0 before the 12 same-second worlds were
added, which is why they were); the control, findThread's `allMail` guard removed, 0 / 0, as expected. Mutants 1 to 8
and 10 to 12 ran on the scripted run before those worlds (13,148 cases). The server run has no undefined
search, missing size, 51-ID boundary or 899-character ID, so those show in the scripted run only. `npm test`: 766
tests, 762 pass, 4 skipped, as on the base; the startup tests against `dist/index.js`: 207, 204 pass, 3 skipped.

## Review

### B49 review (PR #61), step 1

omp (DeepSeek V4.1 Flash) on fd6892c, 2026-12-17 10:32:58 to 10:38:34; 178,075 input, 23,047 output (18,002
reasoning) and 1,552,384 cache-read tokens; $0.0288; 23 turns, 42 tool calls, every command within its allowlist (two
flagged calls, both false positives: a `sed -n '/## Review/,$p'` read and the review file's own write; read-only git
and text tools, the checks, logs under `.run/logs/` and `git show`/`git diff` copies to `.run/tmp/`, removed at the
end; no probe script, no connection other than the test suite's own local servers). **Verdict: APPROVED** (no defect,
no minor, no nit). It found `f4f61e2` a pure rename and, apart from types and comments, only the three narrowings
(findThread's `res && allMail`, batchTexts' `?? 0` and `row.size !== undefined &&`), each equal for every value; the
24 assertions erased, the three `as number[]` sites throwing the same TypeError on searchUids' `undefined` inside the
same `try`; `ThreadOptions` and `NewerCheck` matching read.js's and common.js's calls; no importer left naming
`thread.js`. Its checks: `tsc --noEmit`, `lint`, `format:check`, `build` (fix-dts-imports: 53 paths in 21 of 31
files; no built file imports a `.ts` path), `node --check` on the four changed `.js` files, `npm audit --omit=dev`,
`npm test` and the suite against `dist/index.js` (766: 762 pass, 4 skipped each), all clean. The review stage checked
too: every bound (MAX_LINK_IDS, THREAD_ID_GROUP, MAX_THREAD_IDS, MAX_THREAD_SCAN, MAX_THREAD_SEARCHES,
MAX_SUBJECT_SCAN, MAX_SUBJECT_SEARCH, MAX_THREAD, MAX_THREAD_TEXT_BYTES, TEXT_BATCH) keeps its value; folders still
open with `readOnly: true` (6 sites, as before); X-GM-THRID is still searched only under `hasCap(client,
"X-GM-EXT-1")`; THREAD_ID and GMAIL_THREAD_ID still filter every ID before a SEARCH.

| Finding | Outcome |
| --- | --- |
| 1. `NewerMessage.folder` is `string \| undefined` though always set at runtime (note, not a finding) | By design: the type follows summarize's optional field, as the comment says; narrowing it is beyond a no-change conversion |
| 2. 12 of the 15 `!` are not literally right after `has()`/`set()` (note, not a finding) | By design: each is guaranteed by construction and commented; a check would only change what an impossible path does (B48's review accepted the same) |
| 3. batchTexts' `@return`: "a parse that fails gives its messages" reads as if a parse failure covered the folder (note, wording only) | No change: "its messages" are each failure's own (a parse's is its one message), and omp found the sentence and the code correct |
| 4. README still names `thread.js` (note, not a finding) | By design: the spec's Docs leave README unchanged; recorded for after B58 |

No step 2 code change or fix check was needed.


**From B44 (PR #56):** `searchUids` (imapClient.ts) now returns `Promise<number[] | undefined>`: imapflow gives `undefined` when no folder is open, which no caller hits today. Narrow it where this module calls it in a way that keeps today's behaviour exactly (what the JavaScript did with `undefined`), shown in the comparison; don't change searchUids.
