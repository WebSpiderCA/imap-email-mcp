# B93: a class for the messages a listing checks one by one

**Size:** S. **Comes from:** B62d's list (D50 (2), D58); not one of B62's candidates, found while reading `search.ts`. No behaviour
change.

## Goal

`has_attachment` and the owner's other accounts (`unanswered`, D55) can't be asked of the server, so a listing checks messages itself,
within a budget that all folders of one call share. That budget is a plain object, `MatchScan`, with six fields that change. Five functions
of `search.ts` change or read them, two of them only to take messages off the budget or to note that it ran out. A class keeps the
counting rules in one place, and `search.ts` (1,049 lines) loses the part that isn't about searching.

## What moves

To a new `src/lib/matchScan.ts`, a class `MatchScan`, one object for each account's listing:

- `want`, `others` and the counters, private;
- `scanMatches`, `checkEveryMatch` and `matchCounts` as methods, `attachmentScanBudget` with them;
- one method each for what `newestByArrival` and `searchAllFolders` do to the fields today: take the dates' messages off the budget,
  and say whether it is spent, noting that it stopped the scan.

`matchScan` stays a function that gives a scan, or undefined when there is nothing to check: its checks may throw, a constructor's may not.
`SCAN_BATCH` moves too (`thread.ts` and `tools/read.ts` import it), and `ATTACHMENT_SCAN_LIMIT` (`tools/read.ts` does). So does `DATE_BATCH`:
`checkEveryMatch` scans with it, and `arrivalTimes`, which stays in `search.ts`, then imports it.

## What stays

In `search.ts`: the order of the matches, the merge of the folders, the hiding rules and the listing's form. They are functions of
their arguments, and stay so.

## Step 0 (2026-12-24)

Checked against `search.ts` at 04a9aed: the six fields that change, the five functions and the imports are as described. Decided there:

- **`newestByArrival` needs two methods, not one.** It reads the budget in two places: with at most `limit` matches it only asks whether they
  all fit (`covers`), else it takes the dates off, if they leave `limit` checks (`takeDates`).
- **What a scan pays from is a small object** (`{ remaining, scanned }`), one of the class's and a new one for each folder checked for a total. Both
  methods call one private `check` with theirs. With only the budget as an argument, `scanned` would go up batch by batch: a total's check that
  fails in its second FETCH would leave the first 1,000 counted, and today it leaves none.
- **`matchCounts` keeps a function of the same name in `search.ts`,** for a listing without a scan: `total_matches`, in one place instead of three.
- **The test of the class alone comes with the move,** as in B92. The tests over a mail server come first, and pass on the old code.
- **`src/lib/matchScan.ts` is in the "Mailbox work" box** of `docs/architecture.md`: `search`, `thread` and `tools/read` import it, and it imports
  `compose`, `messageParts`, `errors` and types.
- **No CHANGELOG line:** nothing a reader of the release can see changes.

## Traps

- `checkEveryMatch` scans with a **copy** of the object that has its own budget, and takes back only `scanned`. That second budget
  becomes an argument; it must not come off `remaining`, or a total would cost a later folder its turn.
- `exact` never becomes true again within a call, and `forTotal` is shared by the folders.
- In `newestByArrival` the dates are paid for before they are fetched, and only when `limit` checks are left after them (SE2, CO1).
- Without a scan (undefined) a listing sends what it always sent.
- `matchScan.ts` may import `compose.ts` and `messageParts.ts`, never `search.ts`: that would be a cycle.

## Tests to add first

The results are covered (below); what a scan costs is not:

- `unanswered` over all folders, the first checked in full for the total and the next not: the UIDs each FETCH asks for. The second folder
  gets the whole budget. The result alone would not show a budget spent on the total.
- The same for `has_attachment` with dates taken off the budget, on a server without SORT.

Covered already: `read.test.ts` (the budget, `scan_limit_reached`, `structure_unavailable`), `answered.test.ts` (D55, the total and its
bound), `multiread.test.ts` (each account its own budget).

## Touches

`src/lib/search.ts`; one import in `src/lib/tools/read.ts` and in `src/lib/thread.ts`; the comments in `src/types/index.ts` that name
`search.ts` for what moved; the modules in `docs/architecture.md` (the diagram and the table).

## Record (2026-12-24)

- **Tests first:** `answered.test.ts`, "what each folder's checks take off the call's budget", with SORT and without: 5 tests each, by the UIDs
  that each folder's FETCHes ask for. All pass on the old code. The fifth (a folder with at most `limit` matches) was written after the move,
  when a break showed that no test had it, and was run on the old code too. No existing test changed.
- **The class alone:** `matchscan.test.ts`, 6 tests.
- **Not only moved or renamed:** the budget and `scanned` are one object, and a total's check has a new one instead of a copy of the whole scan;
  `scanMatches` and `checkEveryMatch` call `check`, the old loop; `newestByArrival` and `searchAllFolders` ask `covers`, `takeDates` and
  `stopIfSpent`. The copy also had its own `capped` and `unknown`, which were dropped. A total's check now shares the scan's, but never sets
  them: its budget is the number of its messages, and with `has_attachment` there is no total. The checks and their order are the old ones.
- **39 breaks,** each a rule undone in a copy (`matchscan`, `answered`, `read` and `multiread` run): all are caught. Four are caught by
  `matchscan` only: the sizes of the two kinds of batch, a total's check that fails after its first 1,000 messages, and that a spent
  budget passes over no folder while the total is known.

## Review

### B93 review (PR #98), step 1

omp on 314f081 (2026-12-24, 04:27:25 to 04:31:13; 64,867 tokens in, 1,429,248 from the cache, 18,566 out; $0.02): no findings. The review
stage's own reading found none either.

The review stage also ran the old functions and the class side by side on 9,983 random folders (a budget shared by up to 5 folders, up to 2,599
messages in one, with and without dates, 714 with a FETCH that failed): the same UIDs, errors, FETCHes and SEARCHes in the same order, and
the same counters after each folder. The script isn't in the repository.
