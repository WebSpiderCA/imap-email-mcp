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
