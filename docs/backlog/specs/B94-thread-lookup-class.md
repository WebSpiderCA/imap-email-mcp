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

## Step 0 (2026-12-24)

Checked against `thread.ts` at 314f081 (B93): the function, what it shares and its callers are as described. A class makes it easier to read:
the 145 lines become nine methods of at most 30 lines, each piece of state has a field with its rule beside it, and the caller gives three
arguments instead of seven. Corrected or decided there:

- **What `thread.ts` needs of what moves** is `fetchThreadRows`, `THREAD_FETCH`, `MAX_THREAD_SCAN` and three types. `linkIds` isn't exported,
  `THREAD_ID` is for `send.ts` and the other bounds are for `tools/read.ts`. Nor does it need `startIds`: the lookup's result says itself whether
  the start message had an ID to look for (`unlinked`), so nothing is computed by one side and handed to the other.
- **`run` gives the result,** instead of filling three of the caller's collections or being asked afterwards. No one can ask before it has run.
- **The failures need one list, not two.** The lookup's own is apart from the caller's, so a folder that failed in the Gmail path is searched
  here (R2.2, CO2) without a second set; `findThread` adds the list to its own.
- **The IDs already searched for are a local** of the method that runs the rounds, the only one that uses them.
- **The queue in `keep` stays, for another reason than the trap gives.** A message joins by an ID kept just before, and at most MAX_THREAD_IDS
  (500) are, so calls within calls would be at most 500 deep: today's bounds don't overflow the stack.
- **The test of the class alone comes with the move,** as in B92 and B93. The tests over a mail server come first, and pass on the old code.
- **`src/lib/headerThread.ts` is in the "Mailbox work" box** of `docs/architecture.md`. It imports `search`, `matchScan`, `imapClient` and what is below.
- **"Touches":** the module list in `docs/architecture.md` is a conflict too when two of B92 to B95 are built at once. B93 was merged first.
- **No CHANGELOG line:** nothing a reader of the release can see changes.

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

## Record (2026-12-24)

- **Tests first:** `thread.test.ts`, "the commands of a lookup in three folders", 5 tests: the whole list of commands over three rounds, a folder
  that fails in the second, and three the spec doesn't name: a folder that can't be opened for its candidates, a refused SUBJECT search, a
  connection lost during an ID search. All pass on the old code. No existing test changed.
- **The class alone:** `headerthread.test.ts`, 11 tests: each bound at its limit and one past it, and the rules below. They pass on the old
  function too, put behind the same class in a copy.
- **Old against new:** both run on 12,000 random mailboxes with refused commands and lost connections (a script, not kept): the same commands
  with the same arguments, and the same result or error, each time.
- **Not only moved or renamed:** the points of Step 0; `fail` throws a lost connection's error itself, in place of a check in two `catch` blocks; the
  start message is put in `found` once, by `keep`, not by the caller, then taken out and kept; the pool and the count of searches of a folder are
  read into a local.
- **57 breaks,** each a rule undone in a copy (`headerthread`, `thread` and `answered` run). 56 are caught, 14 of them by `headerthread` only, which no
  test guarded before. Among those: an ID with a quote in a message that was found never reaches a SEARCH, and that reaching the bound on
  messages read, or on messages kept, is told. The other is `keep` calling itself (Step 0).

## Review

### B94 review (PR #99), step 1

omp on 714e38e (2026-12-24, 04:49:27 to 04:53:26; 57,586 tokens in, 1,404,544 from the cache, 22,407 out; $0.02): no findings. The review
stage's own reading, line by line against the old function, found one:

| Finding | Outcome |
| ------- | ------- |
| `headerThread.ts`, `failed` (nit): the reason the lookup keeps its own list of failures (a folder the Gmail path failed in is still searched here: R2.2, CO2) stood beside `failedHere` and was left out of the move | Fixed: the field's comment says it. No code changed |

The review stage ran the build stage's comparison again, with a count of the bounds and failures. In its 12,000 random mailboxes each is reached
but one: the bound on the searches of a folder (MAX_THREAD_SEARCHES). 3,000 more, made for long chains, wide fans and late failures, reach that
one too (137 times); in 749 a folder failed in the second round or later. Old and new sent the same commands and gave the same result or error in
all of them, and in the 3,000 no unsafe ID reached a SEARCH. The scripts aren't in the repository.

### B94 review (PR #99), step 3: fix check 1

omp on d5c6087: confirmed, nothing new. 1 minute, 19 K tokens in (0.4 M cached), 5 K out, under $0.01. No nit is left over.
