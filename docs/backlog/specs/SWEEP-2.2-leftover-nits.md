# SWEEP-2.2: Leftover nits sweep and 2.2.0

## Goal

Close 2.2's items (D24, D31): set the version to **2.2.0**, write `CHANGELOG.md`'s `## 2.2.0` entry and README's
"What's new" line, and fix every line under every `Leftover nits` heading still open, or record why not. One PR,
branch `sweep-2.2-nits` off `b17-thread-linking`, against `b17-thread-linking`. The Opus audit of all of 2.2 comes
after this PR is confirmed; its fixes go in their own PR stacked on this one and add their lines to the same
`## 2.2.0` entry.

## Step 0

Checked on `sweep-2.2-nits` (off `b17-thread-linking` fb836c2). No nit was already fixed by a later item.

- **Sources.** 18 nits: B12 N1 and finding 8's rest; B13 N1, N2; B14 N1; B15 N2, N3 (the one PLAN-2.2 leaves for the
  sweep; no item section leaves another); B16 N1; B17 N1; 2.1.1's X1–X5; PR #17's F1–F4. Line numbers in the nits
  have moved with later items; each was found by its text.
- **B12 finding 8's rest.** Confirmed: `Math.floor(NaN)` leaves `scan.remaining` NaN, so `scanAttachments` takes
  empty batches (`slice(start, NaN)`) and never ends (the new test never finishes on fb836c2). `attachmentScanLimit`
  is set only by tests; a bad one is now refused with an error, not replaced by the default, so a test can't pass on
  a budget it didn't set.
- **X1.** Confirmed: imapflow 2.12.2 (`append.js`, `flagSource`) filters APPEND's flags only when the target is
  selected read-write, and `readMessage` leaves Drafts open read-only, so appending before the read-write open lets
  the server decide. Moving the open after the APPEND adds one case the old order didn't have: the APPEND succeeds
  and the read-write open is refused; that is reported as a refused flag is (`partial: true`, the old draft "still in
  Drafts", `updated: true`), never as an error that invites a retry (a third copy).
- **X2.** Checked by running `b93ccca`'s test against `9c2b2f1`'s server: received/ is listed 5 times (2 for each saved
  attachment, 1 for the refused third), so pi was right.
- **X4.** The README line it names moved into `CHANGELOG.md`'s 2.1.1 entry with PR #17; corrected there (the wording
  only: 2.1.1 already behaved so) and in `server.js`'s two comments.
- **X5.** Trimming `IMAP_HOST` changes behaviour: a blank one is now reported missing at startup (before, a host of
  spaces passed the check and failed to connect), and the SMTP fallback host is the trimmed one.
- **CHANGELOG.** The spec's "B14 `forward_email`": there is no such tool; B14 is `forward_uid` on `create_draft` and
  `send_email`, and the entry and "What's new" say that. Nothing in 2.2 is breaking (every new argument and setting is
  optional), so the entry has no **Breaking** list. The places stating 2.1.1 outside the backlog docs and the history
  are `package.json`, `package-lock.json`, `server.js` `VERSION` and README line 7; the rest ("since 2.1.1", "(2.1.1,
  CR1)") date a change and stay.

## Work list sources

1. Every line under a `#### Leftover nits` heading in `docs/backlog/specs/B12-open-audit-items.md`,
   `B13-bulk-delete.md`, `B14-forward.md`, `B15-get-thread.md`, `B16-tool-list.md`, `B17-thread-linking.md`.
   Also any nit `docs/backlog/PLAN-2.2.md`'s item sections leave for "the sweep" (for example B15's N3).
2. `R2.1.1-audit-fixes.md`'s `#### Leftover nits (fix check 1)`: X1–X5 (2.1.1's last fix check).
3. PR #17's F1–F4 (the changelog), listed in `PLAN-2.2.md` under the sweep's heading.
4. 2.1's specs (B1–B11, `SWEEP-leftover-nits.md`) are **not** in scope: 2.1's sweep closed them.

## Version, changelog and README

- `npm version minor --no-git-tag-version` (package.json and package-lock.json to 2.2.0) and `server.js`'s
  `VERSION` to `2.2.0`. Check every other place that states the version (`grep -rn "2\.1\.1"` outside the backlog
  docs and CHANGELOG's history) and change only those that mean "the current version".
- `CHANGELOG.md`: a `## 2.2.0` entry above 2.1.1, in the same style (heading with the tag link and date
  2026-12-13; a short lead; **Breaking** first if anything is; then the rest). What it covers: B12 (the four open 2.1
  items CO6, CO5, CO12, B3 N4, and D25's `folders_by_uid`), B13 bulk delete to Trash, B14 `forward_email` with
  attachments carried over, B15 `get_thread`, B16 `IMAP_TOOLS`, B17 thread linking. Read each spec and the README
  for the user-facing wording; link README sections as 2.1.1's entry does. Name the PRs that make up the release
  (#18–#23 and this one) in the heading line instead of a release-PR number; Claude adds the release PR's number
  when it opens it. Apply PR #17's F1 (`/releases/tag/<tag>` or keep `/tree/<tag>`: decide, and record why) and F2
  (the 2.1.0 heading names #2–#14 too) consistently with what this entry does.
- README's "What's new" line (line 7) becomes 2.2.0's, in one sentence like the current one.

## Rules for this PR (these override the item brief where they differ)

- The brief's "don't change the version" and "don't edit `CHANGELOG.md`" do **not** apply to this PR: it is the
  one that does both.
- Each nit: fix it, or record in one line why not (by design, not applicable now, already fixed by B<n>, or too
  big for a nit with where it goes instead). Never silently drop one.
- A nit that turns out to need a behaviour change larger than a nit (more than about an hour, or a new setting) is
  not built here: record it as "deferred to 2.3" with one line saying what it needs.
- Tests: a nit that changes behaviour gets a test that fails without the change; comment, doc and spec nits need
  none.
- `PLAN-2.2.md`: under `## Leftover nits sweep (after B17)`, add `**Status:** PR #<n>` once the PR exists. Change
  no item row.

## Work list

| # | Source | ID | Change (file:line), or why not | Test |
|---|---|---|---|---|
| 1 | B12 fix check 1 | N1 | `newestByArrival` builds the by-UID order only on the paths that return it (`reversed`, server.js:2070) | none (no behaviour change) |
| 2 | B12 fix check 1 | Finding 8's rest | `attachmentScanBudget` (server.js:737): `attachmentScanLimit` must be a whole number of at least 0, else the call fails | new: "an attachmentScanLimit that is not a whole number of at least 0 is refused, not scanned forever" (never ends on fb836c2) |
| 3 | B13 fix check 1 | N1 | README.md:356: "with one `uid`, the result still says `moved: true` or `deleted: true` ... (with `uids`, the UID is listed in `moved`)" | none (doc) |
| 4 | B13 fix check 1 | N2 | server.js:10: the safety-model comment names `delete_email` (to Trash only) with `uids` | none (comment) |
| 5 | B14 fix check 1 | N1 | B14-forward.md:18: "(a blank one counts as not given)" | none (spec) |
| 6 | B15 fix check 1 | N2 | B15-get-thread.md:25: "in more than one of the folders searched (... with D30 up to three)" | none (spec) |
| 7 | B15 fix check 1 | N3 | README.md:246 and `get_thread`'s description (server.js:3856): `links_not_followed` also on Gmail, a thread of more than 1,000 (the newest 1,000 read) | none (doc; the Gmail bound's own test exists) |
| 8 | B16 fix check 1 | N1 | test/server.test.js:6922: the comment says the group comparison can't catch a gate missing from `TOOL_NEEDS` and the startup-error assertion does | none (comment) |
| 9 | B17 fix check 1 | N1 | test/server.test.js:6775: the read-by-ID test also asserts the newest message read is `<m-999@example.com>` and the oldest shown `<m-950@example.com>`, so a slice from the wrong end fails | the test itself (passes on fb836c2, whose slice is right) |
| 10 | R2.1.1 fix check 1 | X1 | server.js:4422: `update_draft` APPENDs while Drafts is open read-only, then opens it read-write; a refused open reports the old draft left (`partial`) | new: "the APPEND comes while Drafts is open read-only, the read-write SELECT after it" (both layouts) and "a refused read-write open after the APPEND keeps the new version and reports the old one left (partial)"; all fail on fb836c2 |
| 11 | R2.1.1 fix check 1 | X2 | R2.1.1-audit-fixes.md:119: "5 listings" (checked, Step 0) | none (spec) |
| 12 | R2.1.1 fix check 1 | X3 | README.md:293: "Office files that can hold macros or add-ins, such as" with the template, add-in, binary and 97-2003 template/show types | none (doc) |
| 13 | R2.1.1 fix check 1 | X4 | server.js:113, 130 and CHANGELOG.md:35 (2.1.1's entry, where the README line went): "empty or only white space" | none (comment, doc) |
| 14 | R2.1.1 fix check 1 | X5 | server.js:138: `IMAP_HOST` trimmed (`envName`), blank is unset, so missing; the SMTP fallback and same-host check use it | new: "spaces around IMAP_HOST are dropped ..." and "a blank IMAP_HOST is missing" (fail on fb836c2) |
| 15 | PR #17 fix check 1 | F1 | Not changed: the headings keep `/tree/<tag>`. The repository has no GitHub Releases (D29 brings them with 3.0), so `/releases/tag/<tag>` would show a bare tag page with no notes, while `/tree/<tag>` shows that release's code and README; 3.0 switches every heading in one edit when releases exist | none |
| 16 | PR #17 fix check 1 | F2 | CHANGELOG.md:44: the 2.1.0 heading names the PRs it merged (#2–#11, #13, #14; #12 was 2.0.1), as 2.2.0's names #18–#23 and #24 | none (doc) |
| 17 | PR #17 fix check 1 | F3 | CHANGELOG.md:4: "each tag up to `v2.1.1` still has them there" (v2.0.0 to v2.1.1 all hold "What changed" sections) | none (doc) |
| 18 | PR #17 fix check 1 | F4 | README.md:5: the fork note no longer links the changelog; "What's new" (line 7) and Links keep theirs | none (doc) |

Also: version 2.2.0 (`package.json`, `package-lock.json`, `server.js` `VERSION`), `CHANGELOG.md`'s `## 2.2.0` entry
(CHANGELOG.md:7) and README's "What's new" (README.md:7).

Counts: 18 nits; 17 fixed, 1 not changed (F1), 0 deferred to 2.3.

## Review

### SWEEP-2.2 review (PR #24), step 1

omp (DeepSeek V4.1 Flash) on 214cbc2, 2026-12-13 21:55:22 to 22:09:21 (14 min), 86 turns, 103,114 input, 99,512
output and 9,602,432 cache-read tokens, $0.0676. Verdict: approve with minor notes; no defect; gate passed in its
worktree (461 tests, 459 pass, 2 POSIX-only skipped).

| Finding | Outcome |
|---|---|
| 1 (low) `update_draft`: a connection lost at the read-write open after the APPEND rethrew, so a retry would add a third copy | Fixed: any failed open (refused or lost connection) leaves the old draft and returns `updated: true`, `partial: true`; an open changes no message, so the state is known. New test "a connection lost at the read-write open after the APPEND is partial too" (fails on 214cbc2: the result is an error) |
| 2 (low) the refused open reused "the server refused to flag the old one" | Fixed: its own `old_draft`, "Drafts could not be opened read-write to remove the old one (do not retry)"; README troubleshooting names that cause. The refused-open test now pins the exact text (fails on 214cbc2) |
| 3 (nit) CHANGELOG/README tool-list sizes were B16's | Fixed: re-measured on the fix commit (JSON of the `tools/list` result): 32,869 / 21,308 / 9,378, so README "about 32,900 / 21,300 / 9,400" and the CHANGELOG line "about 9,400 against about 21,300" |
| 4 (nit) "on Gmail …; elsewhere …" read as excluding Gmail's header fallback | Fixed: "by thread ID … ; by headers …" in `get_thread`'s description and the README (with the `method` values, "on Gmail too") |

### SWEEP-2.2 review (PR #24), fix check 1

omp on 5722a10, 2026-12-13 22:13:38 to 22:19:17 (6 min), 50 turns, 39,882 input, 34,279 output and 2,117,248
cache-read tokens, $0.0202. Verdict: all four findings fixed, no new defect; gate passed in its worktree (462 tests,
460 pass, 2 POSIX-only skipped). **CONFIRMED.**

#### Leftover nits (fix check 1)

- README.md:366: the parenthetical "(for `update_draft`, or Drafts couldn't be opened read-write to remove it)" reads as if a refusal to flag were `update_draft`'s cause too before the "or"; reword as "the old one was not removed: the server refused to flag it, or, for `update_draft`, Drafts couldn't be opened read-write".
- server.js:4442 (pre-existing, not introduced by this PR): a connection lost during `update_draft`'s `removeOne` after a successful read-write open still throws after the new version is saved, so a retry could add a third copy; for the 2.2 audit.
