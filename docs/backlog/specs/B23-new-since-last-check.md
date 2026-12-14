# B23: New mail since the last check (D33)

## Goal

A scheduled check ("what's new in my inboxes?") that shows each message once: `list_emails` can list only the mail
that arrived since the client last marked a folder checked, from a small state file the owner points to
(`IMAP_STATE_DIR`, off when unset, D41). The state is kept per account and folder, as the folder's UIDVALIDITY and the
highest UID marked checked. Nothing is stored on the mail server, and nothing changes there. One PR, branch
`b23-new-since-last-check` off `b22-multi-account-reads`, against it.

## Step 0

Checked against B22's head (1e669aa), 2026-12-14.

- **The query and UID order.** `list_emails`' query is built in `accountReads.list_emails` (`src/lib/tools/read.js`);
  `folderMatches` (`src/lib/search.js`) opens the folder, searches and takes the newest `limit` by UID. Its `byDate`
  and `scan` paths are `search_emails`' only, and new_only needs the opened folder's UIDVALIDITY before it can choose
  what to list, so new_only gets a sibling, `listMessagesAfter`, in the same file: it opens the folder read-only,
  asks the caller what the stored UID is (given the folder imapflow reports), searches, and shares `LIST_FETCH` and the
  summaries (previews) with `listMessages`. With no usable entry it lists exactly as `listMessages` does (a test
  compares the two).
- **B22's per-account result.** `readAccounts` puts `account` first and then the account's own result
  (`withAccount`), so the new fields go in each account's entry with no change there. A `not_read` account never
  calls `read`; a failed one throws from `read` before any write, since the state is written only after the listing.
- **`accountReads[tool](args)` has no config**, but refusing `new_only` and `mark_checked` without `IMAP_STATE_DIR`
  is an argument check that must happen once, before any connection. **Design change:** `accountReads[tool](args,
  server)` gets the server's config as a second argument (only its server-wide `stateDir` is read); `readAccounts`
  passes the server's config and `readHandlers.list_emails` the account's (which carries the same server-wide value).
  The other reads ignore it. The 100-message cap is unchanged: a new_only listing lists at most `limit` per account.
- **Server-wide settings.** `IMAP_STATE_DIR` is added to `SERVER_WIDE_SETTINGS` (accounts.js, so the accounts file and
  `IMAP_<n>_STATE_DIR` refuse it with the "server-wide" hint) and to `SERVER_WIDE` (config.js), read in `loadOne` as
  `stateDir` and shared into every account with the other server-wide values; `toolView` carries it as a boolean,
  as it does `attachmentDir`. The test helpers' `SERVER_SETTINGS` lists (test/support/mcp.js, test/credentials.test.js)
  gain it; the existing tests check them against config.js.
- **imapflow** (`mailboxOpen`) returns `path` (normalized: `INBOX` in any case is `INBOX`), `uidValidity` as a
  BigInt and `uidNext` as a number. hoodiecrow gives the fixture INBOX UIDVALIDITY 1 and UIDNEXT 32, and answers `UID
  SEARCH UID 40:*` with `[31]`, the folder's last message: the `N:*` case is real in the mock, and the test of "nothing
  new" goes through it.

Decisions the spec left open (none changes the goal):

1. The entry's folder key is the path imapflow opened (`box.path`), so `inbox` and `INBOX` are one entry.
2. The search is narrowed with `UID <stored+1>:*` and every UID is then checked against the stored one; a stored UID at
   IMAP's maximum (4294967295) searches nothing.
3. `stored_uid` is left out after a UIDVALIDITY change too (nothing was compared), not only on a first check.
4. A server that reports no UIDVALIDITY for the folder fails a new_only call: it can't tell which messages are new.
5. The baseline is UIDNEXT − 1 as the folder was opened, and never below the highest UID listed. Without a usable
   UIDNEXT (none, or one above 2^32 − 1, review F2) it is the highest UID from a search, taken right after the folder
   opens and before the listing (fix check 1), so a message arriving meanwhile is listed, never marked unlisted.
6. With new_only, `total_matches` counts the new matches.
7. Corrupt also covers: a key twice in one object (B21's `duplicateKey`), any unknown key, an account key that isn't an
   account name, more than 20 accounts or 500 folders, a file that isn't UTF-8 or is over 1 MiB. The test's "`__proto__`
   folder key" is a `__proto__` key whose entry is malformed (validation reaches it; nothing reaches
   `Object.prototype`); a `__proto__` folder with a valid entry is only a key and is kept (its own test).
8. A `state.json` that exists but can't be opened, or isn't a regular file, fails the call instead of counting as
   corrupt (it is not renamed). A path through something that isn't a folder (`ENOTDIR` on POSIX, `ENOENT` on Windows)
   is missing state, as a missing file is; a mark then fails to make the folder (found by CI on Linux).
9. A mark is refused like the caps when the file would pass 1 MiB, and for a 21st account. A refused or failed mark
   fails the call after the listing; the listing is not returned.
10. `server` is SHA-256 over the JSON array `[host in lower case, port, user]`.
11. A corrupt copy whose name is taken gets `-1`, `-2`, … appended, so none is overwritten.
12. `list_emails` keeps `readOnlyHint: true`: nothing changes on the mail server, and `mark_checked` writes only the
    owner's own state file. (The owner may prefer `false` with `IMAP_STATE_DIR` set; it would make clients ask before
    every `list_emails`.)
13. The file is written as indented JSON. A mark with nothing new rewrites `checked_at` and leaves `last_uid`.

The test "the stored UID never moves backward" calls the new module directly (no other process can be made to write
between a call's read and its write); it fails on B22's head only because the module is new. Every other new test
fails there through the tool (checked by copying B22's `src/` to `.run/tmp/` with the new module beside it), and
mutations of the `N:*` filter and the oldest-first page each fail their tests.

## The setting

- `IMAP_STATE_DIR`: an absolute path, **server-wide** (one for every account, added with `MAX_BODY_CHARS` and the
  others to both server-wide lists, so it is refused in the accounts file and as `IMAP_<n>_STATE_DIR`). A relative path,
  a path that exists and is not a directory, or a path that can't be checked (on Linux and macOS, for example a path
  through a file: review step 2), is a startup error naming the variable, not the path.
- Unset or empty: the feature is off. `new_only` and `mark_checked` are then **absent from the schema** (as B21 leaves
  out `account` with one account) and refused if passed, saying to set `IMAP_STATE_DIR`.
- The directory is created on the first write if it doesn't exist (mode `0o700`), and the file inside it is
  `state.json` (mode `0o600`). On Windows the modes are ignored. The README says the directory should be one only the
  owner's account can read.

## The arguments (list_emails only)

- `new_only: true`: list only the messages whose UID is above the stored one for this account and folder.
  - Apply it **after** the server's search. `N:*` returns the folder's last message even when its UID is below N, so
    keep only UIDs greater than the stored UID. A test covers the case where nothing is new.
  - It combines with `unseen_only` and `limit` as the other filters do.
  - When more new messages match than `limit`, list the **oldest** `limit` of them, still in the result's usual
    newest-first order, and say `more_new: true`. Marking that page checked then never skips a new message the
    client wasn't shown. The README explains this, and that calling again lists the next page. This is a change from
    the plan's "newest first within limit", made so that `mark_checked` can't pass over unseen mail.
  - With no stored entry for the folder (first check), or when the stored server or UIDVALIDITY differs from the
    folder's, list the newest `limit` messages as `list_emails` does today. Say `first_check: true` or
    `uidvalidity_changed: true`.
- `mark_checked: true` (only with `new_only: true`, otherwise refused): after the listing, move the stored UID forward
  to the highest UID listed. On a first check or after a UIDVALIDITY change, the folder's highest UID at the time
  (`uidNext - 1`) is stored instead, as the baseline. The stored UID never moves backward. The result says
  `marked_checked_uid`.
- The result keeps today's fields and adds `new_only: true`, `stored_uid` (the UID it was compared against, absent on
  a first check), and the flags above when they apply.
- **B22's several-account calls:** `new_only` and `mark_checked` apply per account, each against its own entry. An
  account that failed, or that B22 lists as `not_read`, has its entry left untouched.

## The file

```json
{
  "version": 1,
  "accounts": {
    "work": {
      "server": "3f9a1c0e5b7d2a84",
      "folders": {
        "INBOX": { "uidvalidity": "1700000000", "last_uid": 4512, "checked_at": "2026-12-14T08:00:00.000Z" }
      }
    }
  }
}
```

- `server` is the first 16 hex characters of SHA-256 over the account's host, port and user. If it doesn't match,
  the entry is treated as a first check and replaced on the next mark, so an account pointed at another mailbox under
  the same name never uses the old numbers. The file holds no password, no message content, no subjects and no
  addresses.
- `uidvalidity` is stored as a string, since imapflow gives a BigInt. `last_uid` is a safe integer.
- **Read:**
  - The file is read on every call that uses it. A missing file is empty state. Size is capped at 1 MiB.
  - Build the maps with `Object.create(null)` or `Map`, so a folder or account name such as `__proto__` is only a
    key.
  - Validate every field. A file that isn't valid JSON, has the wrong `version`, or has a wrong-typed field is
    **corrupt**. It is reported in the result as `state_warning` (the variable's name and what was wrong, no path, no
    content) and treated as empty state, never trusted in part.
- **Write (only on `mark_checked`):**
  - A folder key the reader would refuse (over 1,000 characters, or holding CR, LF or NUL) is refused before
    anything is made: the folder is listed but not marked (review F1, one rule `isFolderKey` for reader and writer).
  - Re-read the file, merge in this folder's entry (for the same server and UIDVALIDITY, keep the larger
    `last_uid`), and write to a temporary file in the same directory. fsync it, then rename it over `state.json`.
  - Two server processes sharing the directory therefore never leave a half-written file. A lost race costs at most
    one mark, and the next check repeats a message rather than skipping one.
  - A corrupt file is first renamed to `state.json.corrupt-<ISO time, colons replaced>` and never deleted, then a
    fresh file is written.
  - A write that fails (read-only directory, disk full) fails the call with the variable's name, after the listing,
    and says nothing was marked.
- **Caps:** at most 20 accounts (B21's cap) and 500 folders per account. Marking a 501st folder is refused, naming the
  cap. Entries for accounts no longer configured are kept as they are, not pruned, so a temporary config change loses
  nothing.

## Not changed

- Reads still open folders read-only. No flag is set on the server. `\Seen` stays as the client leaves it.
- `search_emails`, `get_thread` and the acting tools don't take `new_only`. Say in the README that the check is
  `list_emails` per folder (INBOX by default).

## Tests (each fails on B22's head)

Except two (review step 2): the never-backward merge test calls the new module alone, so it passes with B22's other
code, and the mode test is skipped on Windows, where the build was checked.

- Off: with no `IMAP_STATE_DIR` the schema has no `new_only` or `mark_checked`, and passing them is refused. Startup
  errors for a relative path and for a path that is a file.
- First check: lists the newest `limit` messages with `first_check: true`. `mark_checked` stores `uidNext - 1`, and the
  file has the documented shape and no subjects or addresses.
- The next check after an APPEND to the mock lists only the new message. A check with nothing new lists none (the
  `N:*` case). Without `mark_checked` the next call lists the same messages again.
- More new than `limit`: the oldest `limit` are listed with `more_new: true`. Marking, then checking again, lists the
  rest, and no message is skipped across the pages.
- `unseen_only` with `new_only`.
- UIDVALIDITY changed (a hand-written state file with another value): `uidvalidity_changed: true`, then re-baselined
  on mark. A different `server` is treated as a first check.
- Corrupt files (bad JSON, wrong version, a string `last_uid`, a `__proto__` folder key): each gives `state_warning`
  and is treated as empty. A mark renames the corrupt file and writes a fresh one.
- The stored UID never moves backward when an older state is merged.
- Two accounts (B22's `"all"`) each keep their own entry. A failed account's entry is untouched.
- The 501st folder is refused.
- On POSIX only (a platform-only test): the file mode is `0o600` and the directory mode is `0o700`.
- A temporary directory per test, removed in a `finally`.

## Docs

- README: a "New mail since the last check" section with the setting, the arguments, the result fields, a scheduled
  check prompt example (with `"all"`), the paging rule, and where the file is and what it holds. The configuration
  table row and `.env.example` line for `IMAP_STATE_DIR`.
- The tool description.
- `CHANGELOG.md` under `## Unreleased`.
- `docs/backlog/PLAN-2.3.md`: B23's Status cell `PR #<n>`, and the Spec cell linked.

## Review

### B23 review (PR #32), step 2

omp's review of 6e7c6eb: 2026-12-14 07:14:00 to 07:31:56 (18 min), 85,159 input, 129,548 output (119,409 reasoning)
and 5,434,496 cache-read tokens, $0.0624.

| Finding | Outcome |
|---|---|
| F1: `markChecked` writes a folder key `readState` rejects (over 1000 characters, CR/LF/NUL), so the next read calls the file corrupt and the other entries are lost | Fixed: one rule (`isFolderKey`) for reader and writer; a mark of such a folder is refused (InputError, nothing marked) before anything is made. Tests: the module refusal and the 1000-character round trip; through the tool, a 1001-character folder is listed but not marked and the file is unchanged |
| F2: a UIDNEXT above 2^32 - 1 baselines above every UID and disables the folder | Fixed: such a UIDNEXT is unusable, and the search gives the highest UID, as without UIDNEXT. Test: a mock answering EXAMINE with UIDNEXT 9999999999 baselines at 31 |
| F3: `keepCorrupt` checks a name, then renames: two processes in the same millisecond can overwrite a copy | Fixed: the name is claimed by an exclusive create (`wx`, a taken one gets the next suffix), then renamed over. Test: a name taken after any check (existsSync stubbed) is not overwritten; the copy goes to `-1` |
| F4: a refused mark still makes the state folder | Wrong for the caps: a cap or size refusal needs a `state.json` in the folder, so it exists already. The one refusal possible with no file (F1's) comes before the folder is made, and its test checks that |
| F5: `readOnlyHint: true` with `mark_checked` | By design (decision 12); the owner's call, noted separately. Unchanged |
| README: "keeping the larger UID" without the UIDVALIDITY condition | Fixed ("while the UIDVALIDITY is the same") |
| `.env.example`: "made on first use" | Fixed ("made on the first mark_checked") |
| Tool description: "state_warning means the file was unreadable" | Fixed ("was corrupt"; a file that can't be read fails the call) |
| Spec: "Tests (each fails on B22's head)" overstates | Fixed: a note names the two exceptions |
| README: startup sentence leaves out a path that can't be checked | Fixed (on Linux and macOS, for example a path through a file) |
| Test gaps 1 to 6 | Added: the F1 tests; the 1 MiB read cap, non-UTF-8, `state.json` a directory (read and mark fail), the 21st account and a mark past 1 MiB refused; `since_date`/`before_date` with `new_only` and `new_only: false`; no UIDVALIDITY fails the call, no UIDNEXT and an out-of-range one baseline by search; one account by name in a multi-account config; startup with a path through a file (ENOTDIR on POSIX) |

Against 6e7c6eb's `checkState.js`, `search.js` and `tools/read.js`, the F1 (2), F2 and F3 tests fail; the others
are coverage of code that was already right.

### B23 review (PR #32), step 3: fix check 1 (d9fb297)

omp: 2026-12-14 07:39:29 to 07:46:49 (7 min), 40,147 input, 51,060 output (45,126 reasoning) and 1,963,136
cache-read tokens, $0.0247. F1 to F3 fixed, F4 resolved, F5 by design, docs and test gaps done; no new production bug
in d9fb297.

| Finding | Outcome |
|---|---|
| Residual edge (omp: pre-existing, no change requested): without a usable UIDNEXT the baseline search ran after the listing, so a message arriving between the two was marked checked without being listed | Defect (a message passed over, against "no message is skipped"): fixed, the baseline is taken right after the folder opens, before the listing. Test: a mock without UIDNEXT that delivers a message before the second UID SEARCH; it is listed and marked (fails on d9fb297, which marks it unlisted) |
| N1, N2, N3 | Nits: recorded below |

#### Leftover nits (fix check 1)

- `test/newsince.test.js` (the corrupt-copy test): the `existsSync` stub only defeats the old check-then-rename; its comment reads as if the new code still checks. Reword it (keep the stub for the regression value).
- `README.md:340` (151 characters) and `.env.example:88` (131): re-wrap to the surrounding ~120 columns.
- This spec's normative sections lag the code: decision 5 (an out-of-range UIDNEXT, and the baseline taken before the listing), "The setting" (a path that can't be checked stops the server), and the writer's folder-key rule (only in the Review table).

### B23 review (PR #32), step 3: fix check 2 (c53c9c2)

omp: 2026-12-14 07:49:00 to 07:53:07 (4 min), 35,176 input, 28,745 output (24,524 reasoning) and 995,200 cache-read
tokens, $0.0148. The baseline defect fixed (its test fails on d9fb297), F1 to F3 still fixed, no new production bug,
no failing gate: confirmed.

#### Leftover nits (fix check 2)

- `test/newsince.test.js` (`deliverBeforeSecondSearch`): it keys on the second UID SEARCH; name the two searches (baseline, then listing) in its comment, or trigger on the query, so a later extra search can't hide the window.
