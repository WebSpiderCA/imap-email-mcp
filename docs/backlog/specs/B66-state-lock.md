# B66: a lock for IMAP_STATE_DIR shared by several processes

**Size:** M. **Comes from:** the 2.3 audit, ST3. Also fixes B42's low finding (the unbounded name loop in `keepCorrupt`).

## Goal

Two server processes sharing one state folder can lose a mark: `markChecked` reads the file, changes it and renames a new one
over it, so the later writer drops what the earlier one wrote in between. After this, no mark is lost.

## What to build

1. In `src/lib/checkState.ts`, a lock around `markChecked`'s whole read, change and write: `state.lock` in the folder, made
   with an exclusive create (`wx`, mode 0600), holding the process ID, the host name, a random token and the time.
2. Waiting: retry with a short random pause, for at most 5 seconds in all, then fail as a write that fails does today:
   the error says nothing was marked checked, so the next call lists the same mail again.
3. A stale lock (its process died): older than 30 seconds by its own time and the file's, or its process no longer exists on
   the same host. Take it over by renaming it to a unique name, then checking that what was renamed is the lock that was
   judged stale; if it isn't, put it back and wait again.
4. Release in a `finally`: delete the lock only if it still holds this process's token.
5. `keepCorrupt`'s search for a free name gets a bound (100), then fails like any write.

## Traps

- **Deleting a stale lock directly is the classic bug:** two waiters judge it stale, one deletes it and takes the lock, the
  other then deletes the new one. Hence the rename and the check.
- `markChecked` is synchronous today. A waiting lock must not block the whole server for 5 seconds: make it `async` and check
  every caller awaits it. Two calls inside one process need the same protection.
- Windows: renaming or deleting a file another process has open gives `EPERM` or `EBUSY`: treat it as "held", within the bound.
- Reading (`readState`) takes no lock: the rename keeps it whole. A read must never fail because of the lock.
- The rules that a mark never moves backward and that a listing which failed writes nothing stay as they are.

## Tests

- Four child processes each mark 25 different folders in one state folder at once: all 100 entries are there. Run it on the
  old code to show it loses some.
- A lock left by a killed process is taken over; a live one isn't, and the call fails within its bound, naming the setting.
- Two waiters and one stale lock: one winner at a time (repeat 50 times).
- A lock file that is a symlink, a folder or garbage: no hang and no write through it.

## Docs

README ("New mail since the last check"): remove the advice to use one folder per process, and say network drives aren't
covered. CHANGELOG `### Fixed`.

## Open questions

None. The 5 and 30 seconds are Claude's defaults.

## Step 0

Checked against cd60149. The goal, the 5 and 30 seconds and the checks stand. **The lock's shape changed**, because the
spec's design (a file, renamed away when stale, checked, put back) can lose a mark in two ways:

- **A holder paused for more than 30 seconds.** It has read the file; another takes the stale lock over and writes; the
  first wakes up and renames its old copy over the new file. Checking the token before the rename only makes the gap
  smaller.
- **The put-back.** Waiter A renames away the live lock of B by mistake; C finds no lock, takes it, writes and releases; A
  puts B's lock back; B, which read before C wrote, sees its own token and writes. A rename back also replaces C's lock.

**The protocol** (`src/lib/stateLock.ts`, its own module: the lock knows nothing of what the file holds).

1. `state.lock` is a folder with one folder in it, the holder's, named `<process ID>.<time>.<hash of the host
   name>.<random token>`. It is made beside its place with the holder's folder already in it, and renamed into place. That
   fails when a lock is there, and there is never a lock without its holder's name. An empty `state.lock` is a free one.
2. The holder reads `state.json`, writes the new text into its own folder, and renames it from there over `state.json`.
3. A stale lock is taken over by renaming the old holder's folder to the new holder's name. Then any new file in it is
   deleted, and only then is `state.json` read.
4. Release: the holder's own folder, then `state.lock` if it is empty.
5. A step that finds its path gone starts again from a fresh read, within the 5 seconds; after them the mark is refused.

**The rule it rests on:** a holder's name is never used twice, so once its folder is renamed away no path leads to its new
file again, and its last rename must fail. Judging a lock stale can then be wrong without losing anything.

| Case | Why no mark is lost |
|---|---|
| Two waiters, one stale lock | Both rename the same old name; one succeeds, the other finds it gone and waits. The old name is in the path, so a lock taken since is never touched, and there is no put-back |
| A holder paused past 30 seconds, which wakes up and writes | Its folder has another name now: opening or renaming its new file fails, and it marks late or is refused |
| The same, its rename already begun inside the system when the folder was renamed | Step 3 deletes the new file before reading: the rename came first and is read, or it fails |
| A process ID used again by another process | The lock looks alive until it is 30 seconds old, so marks are refused until then, and it is then taken over |
| A process judged gone that isn't (two containers with one host name) | As the paused holder |
| A crash between any two steps | Before the last rename `state.json` is as it was; after it the mark is made. The lock left has its holder's name or is empty |
| A crash just after a takeover | The lock has the new holder's name, and is judged by it |
| The put-back | There is none |

**Other changes to the design**

- **`keepCorrupt` copies the corrupt file, and no longer renames it.** A paused holder that had read a corrupt file could
  rename away the good one written since. The new file then replaces the corrupt one, so there is also no moment without
  a `state.json`. If the write then fails, the copy is deleted again.
  The copy is fsynced before the corrupt file is replaced, so a power cut can't take its text; the folder isn't fsynced, so on
  Linux the copy's name could still be lost.
- **A `state.lock` that isn't ours is refused at once**, with a message that says so, whatever its age: a file, a link, a
  folder with anything else in it. On Windows, Node's rename of a folder over a file replaces the file, so it is looked at
  first.
- **No separate protection inside one process:** the token is the call's, not the process's, so two calls in one process
  wait for each other like two processes. From taking the lock to the last rename nothing is awaited.
- **A time more than 30 seconds in the future counts as old**: a clock that was wrong would otherwise block marks for as
  long as it was wrong by.
- `getErrorField` moved from `checkState.ts` to `errors.ts`, since both modules need it.

**What stays open**

- A process killed between making a lock and putting it in place leaves a `state.lock.<token>.tmp` folder with only an
  empty folder in it (on Windows, so can a program that has it open just then). Nothing deletes it, since it isn't the
  next process's to delete; the README says it can be deleted.
- A power cut can still undo the last write, as before: the folder isn't fsynced.
- 2.3 and older take no lock, so every process must be 3.0 or later. Network drives aren't covered.
- On Windows a corrupt `state.json` that is also read-only now fails the mark, as a good read-only one always has.

**Proof** (Windows 11, NTFS, Node 22; Linux is CI's)

| Check | Old code | New code |
|---|---|---|
| 4 processes marking 25 folders each at once, 5 times (500 marks) | 140 lost, 235 refused (`EPERM`) | |
| The same 100 times (10,000 marks) | | 0 lost, 0 refused |
| 8 processes, 25 folders each, 20 times, with a reader all the while | | 0 lost, 0 refused; 120,574 reads, none failed |
| 4 processes marking for a minute, one killed at random 437 times (206 times a lock was there afterwards) | | 10,201 marks reported made, 0 lost; 7 empty `.tmp` folders left |
| Three marks, the second between any two file steps of the first, the third between any two of the second (2,600 cases) | | 0 lost, 0 refused |

- 26 mutants, at least one for each rule above, are all caught by `test/statelock.test.js`: no fence, no lock, a stale lock
  deleted, a takeover without the rename, no bound, this process's own lock taken for a stale one, and so on.
- `npm test` keeps one run of the 4 × 25 race, 50 of two waiters with one stale lock, and the second mark at every step of
  the first (six starting points). The file takes about 11 seconds, beside the other files.
- **Not tested:** a real pause of more than 30 seconds (the clock and the folder's time are moved instead), two hosts, and a
  rename caught inside the system (a test does the same rename by hand at each step).

**Open questions:** none.

## Review

### B66 review (PR #79), step 1

omp on c915b68: 19:20–19:28, 2,538,102 tokens, $0.03; three findings, one of them medium. The builder's protocol was also gone
through step by step by the reviewer, for Windows and Linux: no way to lose a mark was found.

| Finding | Outcome |
|---|---|
| 1 (medium). `state.lock` with something else beside its holder was "held" for good, unless the file system listed the other thing first | Fixed: every entry is checked, and it is refused at once. Tests: a file before the holder and one after it, a link as the holder, a link as the new file |
| 1, second part: two holders' folders should be refused at once too | By design, now said in the code: a listing during a takeover's rename may show the old name and the new one, so refusing at once could fail a good mark |
| 2 (nit). The left `state.lock.….tmp` folder isn't empty: it has an empty folder in it | Fixed: README and this spec |
| 3 (nit). A failed clean-up of that folder hid the rename's error | Fixed, with a test |
| Reviewer: the race test could fail at random. Four processes that mark without a pause can starve one for its 5 seconds: with 40 ms added to each fsync, 1 of 200 marks was refused, with 80 ms 3 of 200 | Fixed: a mark refused after 5 seconds is allowed there and made afterwards; the test compares the file with what each process was told |
| Reviewer: the kept copy of a corrupt file wasn't fsynced before the corrupt one was replaced, so a power cut could take both (renaming it, as before, couldn't) | Fixed: fsynced first; a copy that can't be is deleted and the mark fails. Two tests |

### B66 review (PR #79), step 3: fix check 1

omp on 1a72a5a: 19:35–19:37, 282,214 tokens, $0.01. **Confirmed:** all three findings fixed, no new defect. CI green on Linux and
Windows with Node 22, 24 and 26. The test file was run 20 times, 15 of them five at once: no failure.

#### Leftover nits (fix check 1)

- This spec's `keepCorrupt` line and `src/lib/checkState.ts`, keepCorrupt's comment: "a power cut can't take both" says too much
  for Linux, where the state folder itself isn't fsynced, so the copy's name could still be lost; its content can't.
- `src/lib/stateLock.ts`, takeLock (the reviewer's): on Windows a rename of the lock that keeps failing with `EPERM` (a folder that
  allows making but not renaming) is reported as "held for all of 5 seconds", not with its code.
