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
