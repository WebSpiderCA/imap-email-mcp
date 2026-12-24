# B94: a class for one lookup of a conversation by its headers

**Size:** M. **Comes from:** B62d's list (D50 (2), D58). No behaviour change.

## Goal

`thread.ts`'s `threadByHeaders` finds a conversation by message IDs and subject. It is one function of about 145 lines with seven
parameters, three of which it fills for its caller, and a dozen local variables that its closures `keep`, `add`, `failure` and `usable`
and its two loops share. That is an object written as a function. As a class, one object for each lookup, each step is a method that can be
read alone, and the caller asks the object for what it found.

## What moves

To a new `src/lib/headerThread.ts`, a class `HeaderThread`:

- the client, the folders and the start message, given to the constructor, which only assigns them;
- the lookup's state: the kept and the searched IDs, the messages seen in each folder, those waiting for an ID, the counts of kept and read
  messages and of searches, the folders that failed here, and whether a bound was reached;
- a method that runs the lookup, and one each for its steps: the same-subject candidates, the ID searches, keeping a message, adding one;
- the helpers only it uses (`linkQuery`, the subject functions) as functions beside it.

What both files need moves as well, and `thread.ts` imports it: `fetchThreadRows` and `linkIds` (the Gmail path), `startIds` (`findThread`
says with it that the start message has no ID to look for), `THREAD_FETCH`, `THREAD_ID` and the bounds. The other way round would be a
cycle: `headerThread.ts` never imports `thread.ts`.

## What stays

In `thread.ts`, as functions: the Gmail path (`threadByGmailId`, one search and one read), `findThread`, which chooses the path,
`readThread`, the texts (`batchTexts`, `threadTexts`) and `newerInThread`. They pass results on and share no state.

## Traps

- The bounds count exactly as now: the start message counts as read, the kept messages, IDs and searches of each folder each have their
  own limit, and reaching any sets `links_not_followed`.
- `keep` goes through a queue, not by calling itself: a conversation of 1,000 messages would overflow the stack.
- A folder that failed in the Gmail path is still searched here (R2.2, CO2), so the failures of this lookup are apart from the list
  the result shows.
- A failure that lost the connection is thrown, any other is noted. In the subject step a refused search is not a failure.
- The order of the folders, the searches and the reads stays: the tests count commands, and the first copy found decides the order.
- `AGENTS.md` says result accumulators are parameters, not fields. Here they are the lookup's own state, and an object is used once.

## Tests to add first

- The whole list of commands (EXAMINE, SEARCH, FETCH) of one lookup in three folders that needs two rounds of ID searches, compared
  as it is. Today only their number is checked, for some lookups.
- A folder that fails in the second round: it is in `folders_failed` once, and isn't opened again.

Covered already: `thread.test.ts` (both paths, every bound, the failures), `trim.test.ts` (the texts), `answered.test.ts` and
`integration/read.test.ts`.

## Touches

`src/lib/thread.ts`; the imports of the bounds in `src/lib/tools/read.ts` and of `THREAD_ID` in `src/lib/send.ts`; the modules in
`docs/architecture.md` (the diagram and the table). After B93 it imports `SCAN_BATCH` from `matchScan.ts`; if both are built at once, the
imports there and in `tools/read.ts` are the only conflicts.
