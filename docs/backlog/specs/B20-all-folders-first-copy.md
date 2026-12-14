# B20: `all_folders` lists the first-arriving copy (2.2 audit SE1, deferred)

## Goal

`search_emails` with `all_folders` stops letting a later copy of a Message-ID stand in for the first one, as
`get_thread` has done since 2.2.0 (R2.2, SE1). One PR, branch `b20-all-folders-first-copy` off `b19-src-layout`,
against `b19-src-layout`.

## Step 0

Checked against B19's head (3db15a8) on 2026-12-14. Nothing needs the owner: built as specified, with three
choices the spec left open recorded here.

**The code as found.** `searchAllFolders` (`src/lib/search.js`) sorted the candidates newest first and kept the first
copy seen of each trimmed Message-ID, counting the rest in `duplicates_skipped` only until `limit` entries were
chosen. `get_thread` (`src/lib/thread.js`) sorts oldest first and compares copies by a local `shape` (From as listed,
Subject, Date as ISO) and has its own `messageIdOf`; the merge in search.js inlined the same trim.

**Design kept**, with these choices:

- **Shared helpers.** `shape` moves to `src/lib/messageIds.js` as `copyShape`, with `messageIdOf` (thread.js's,
  which search.js had inlined); both modules import them. `thread.js` no longer imports `formatAddresses` or
  `isoDate`. No change to `get_thread`'s behaviour.
- **A differing copy is compared with every listed shape, not only the first's.** A copy whose shape matches any
  copy of that ID already listed collapses into it (and counts in `duplicates_skipped`); only a new shape adds an
  entry. So a stranger's copy that Gmail shows in INBOX and All Mail is listed once, not twice, beside the owner's.
  The first copy is still the owner's whenever it arrived first; only identical copies merge.
- **`duplicates_skipped` counts the copies of the messages listed.** The grouping now runs over every candidate
  before `limit`, so a copy of a message past `limit` is not counted (as before, when the loop stopped at `limit`).
- **The existing B6 test's Archive copy of INBOX 11** had no From or To, so under the new rule it differs from
  INBOX's and would be listed with `duplicate_message_id`. That test means "a Gmail label copy is listed once", so
  the fixture gains INBOX 11's From and To (its structure is unchanged, so the has_attachment counts are too).

**Proof.** The 8 new tests (4 per layout, `test/read.test.js`, "all_folders lists the first-arriving copy") all fail
with B19's `src/lib/search.js` and pass with this one.

## The problem

`searchAllFolders` (`src/lib/search.js`, B19's layout) sorts the candidates newest first and keeps the **first copy
seen** of each Message-ID, so the **newest** copy wins. A stranger who reuses the ID of the owner's sent message (they
learn it once the real one exists) with `From:` the owner and new text gets their copy listed and the owner's real
copy counted in `duplicates_skipped`. R2.2 deferred it: the merge reads only each folder's `limit` newest matches, so
the earliest copy may not be among them; every hit carries its folder and UID; the stakes are lower than a thread's.

## The change (default design; the build may improve it and says why)

- Group the candidates by Message-ID (trimmed, as today). For each ID, order its copies by arrival (INTERNALDATE),
  then folder order, then UID, **oldest first**, as `get_thread` does.
- Copies whose From, Subject and Date agree with the first (the same `shape` `get_thread` compares: move that helper
  to a shared module rather than copy it) are collapsed into the first; each collapsed copy counts in
  `duplicates_skipped`, as today.
- A copy that **differs** from the first is not hidden (it matched the search, and hiding it hides the evidence):
  it is listed as well, and every listed copy of that ID carries `duplicate_message_id: true`.
- The kept entries are then ordered newest first (internal date, then folder order, then UID, as today) and the
  first `limit` returned.
- "First" means first **among the copies this search read**: each folder contributes only its `limit` newest
  matches, so an older copy beyond that is not seen. Say so in the tool description and README, in one clause.
- Messages without a Message-ID are never grouped (as today).
- No change to single-folder `search_emails`, `list_emails` or `get_thread`.

## Tests (each fails on B19's head)

- Gmail layout and plain layout: the owner's message in Sent; a forged copy with the same Message-ID, `From:` the
  owner and another subject arriving later in INBOX; `search_emails` `all_folders` matching both: both listed,
  both `duplicate_message_id: true`, `duplicates_skipped` absent.
- The same message in two folders with identical From/Subject/Date (Gmail's labels): one entry, from the folder its
  earliest copy is in (not the newest), `duplicates_skipped: 1`.
- An identical copy that arrived **later** than the first in a folder earlier in folder order: the earlier-arriving
  copy is the one listed (this is the line that changes from 2.1's rule).
- `limit` with duplicates: the count of listed entries never exceeds `limit`.

## Docs

`search_emails`'s description and the README's `all_folders` text: which copy is listed, `duplicate_message_id`, and
the "among the copies read" clause. `CHANGELOG.md` `## Unreleased`: one line. `docs/backlog/PLAN-2.3.md`: B20's
Status cell `PR #<n>` and Spec cell linked.

## Review

(The review stage fills this in.)

### B20 review (PR #29), step 1

omp (DeepSeek V4.1 Flash) on 322d1f2, 2026-12-14 02:19:27–02:28:59 (9 min 32 s), 59,246 input, 74,967 output and
4,156,672 cache-read tokens, $0.0401. Verdict: approve; no defect, four minor findings and one nit. omp ran the gate
and the PR's proof (the 8 new tests on B19's `src/lib/search.js`: 0 pass, 8 fail) and a scratch probe of the paths the
tests didn't cover (all as documented).

| Finding | Outcome |
|---|---|
| 1. `search.js:346`: every new shape re-flags all the shapes of that Message-ID (O(k²), k up to folders × `limit`) | Fixed: the second shape flags both, each later one only itself. New test (three shapes, all flagged) fails with the third-shape branch removed |
| 2. `tools/read.js:105`, `search.js:287`: `duplicates_skipped` "counts the copies left out" (only those of the messages listed are) | Fixed: "left out of the messages listed", as the README says |
| 3. README, `tools/read.js`: "is listed once" contradicted by the next clause; `search.js:327` says "the first's" shape where any listed copy's is meant | Fixed: "identical copies ... are listed once" in both; the comment says "a listed copy's" |
| 4. Nit: `PLAN-2.3.md`'s B20 paragraph says "lists each Message-ID once" | Fixed: the paragraph adds Step 0's choice (the differing copy is listed too, every listed copy flagged) |
| 5. No test of a differing shape with two copies, nor of a flagged copy whose differing copies are past `limit` | Fixed: two tests per layout ("a differing copy in two folders is listed once ...", "a listed copy keeps its flag ..."); both fail on B19's `search.js` and with the collapse limited to the first copy's shape |
| Note: an entry is placed by its first copy's INTERNALDATE, so a later identical copy doesn't lift it | By design: the spec keeps the first copy and orders the kept entries newest first; not changed |
| Note: B19's module map says `lib/messageIds.js` imports none; it now imports `format.js` | Not changed: B19's spec records B19's layout; this spec's Step 0 records the move (`format.js` is a leaf, no cycle) |

Gate after the fixes: `npm test` 508 tests, 506 pass, 2 skipped (POSIX-only), 0 fail; `npm audit --omit=dev` 0
vulnerabilities; `node --check` ok on `src/lib/search.js`, `src/lib/tools/read.js`, `test/read.test.js`.

### B20 review (PR #29), fix check 1

omp on c5fada5, 2026-12-14 02:32:21–02:35:28 (3 min 7 s), 24,013 input, 22,692 output and 980,224 cache-read tokens,
$0.0119. Verdict: all five findings fixed, no new finding; omp reran the gate (508 tests, 506 pass, 2 skipped) and the
two new tests on B19's `search.js` and both mutations (they fail in each). **CONFIRMED.**

#### Leftover nits (fix check 1)

- `docs/backlog/PLAN-2.3.md:65`: the B20 paragraph still opens "lists each Message-ID once" before the parenthetical
  that qualifies it.
