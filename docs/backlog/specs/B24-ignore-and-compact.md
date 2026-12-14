# B24: Automated senders and the compact list (D33)

## Goal

A scheduled check reads less noise, in fewer tokens:

- **Ignore list.** Each account can name senders to leave out of the lists, such as `noreply@` and newsletters. The
  result always says how many messages it hid. An opt-in switch also hides the usual automated mail, by its headers.
- **Compact format.** The list and search tools can return one line per message instead of a JSON object each.

One PR, branch `b24-ignore-and-compact` off `b23-new-since-last-check`, against it.

## Step 0

Done on `b23-new-since-last-check` at b96c9c3 (2026-12-14).

**The code.** `folderMatches` (one folder: SEARCH, or UID SORT / dates with `all_folders`), `listMessagesAfter`
(B23's `new_only`: SEARCH with `uid: <stored+1>:*`) and the has_attachment scan all take an imapflow query object,
so the rules are added to that object once, at the top of `folderMatches` and `listMessagesAfter`, and every path
(SORT's compiled criteria, `newestByArrival`'s second SEARCH with SINCE, the scan's UIDs) sees only what is shown.
`summarize` stays as it is; a new `present` (search.js) gives either `messages` or the compact form, for the
single folder, `all_folders` and `new_only`. B21's `ACCOUNT_SETTINGS` gains `IGNORE_SENDERS` (string) and
`HIDE_AUTOMATED` (boolean), so the numbered names (`IMAP_<n>_IGNORE_SENDERS`) and the accounts file come for free and
`accountProblem` renames the variable in a message. B22's `accountReads[tool](args, server)` checks the new arguments
once; each account's `read(config)` builds its own rules from its own settings. `list_drafts` calls `listMessages`
without rules or format, so it is unchanged.

**hoodiecrow** (3.3.1, `lib/commands/handlers/search.js`) supports `NOT`, `OR`, `FROM` and `HEADER`: FROM is a
substring of the whole From header without ASCII case (so the display name too), `HEADER <name> ""` matches any message
that has the header, and imapflow's `or: [...]` of any length compiles to nested `OR` pairs, `not: { or: [...] }` to
`NOT OR … …`. Probed with imapflow against it (an exact address, `@domain`, `noreply@`, each automated header,
`Precedence: first-class` not matched, `Auto-Submitted: no` matched, the ignore list and the headers in one `NOT`):
every answer as expected.

**Measured** (`list_emails`, a 120-message mailbox of ordinary mail: names, subjects of 15-40 characters, a 3-line
body, every fifth with a PDF; bytes as the server prints a result, `JSON.stringify(data, null, 2)`; tokens estimated
at 4 bytes each):

| Messages | previews | JSON | compact | ratio |
|---|---|---|---|---|
| 20 | on | 10,006 B (~2,500 tokens) | 3,815 B (~950 tokens) | 38% |
| 20 | off | 6,386 B (~1,600 tokens) | 2,120 B (~530 tokens) | 33% |
| 100 | on | 49,692 B (~12,400 tokens) | 18,290 B (~4,570 tokens) | 37% |
| 100 | off | 31,592 B (~7,900 tokens) | 9,875 B (~2,470 tokens) | 31% |

Part of the saving with previews is the shorter preview (80 characters, not 160). The test pins the 20-message ratio
below 60% on the test INBOX.

**Design adjustments (within the goal):**

- **The hidden count is searched directly:** one UID-only `SEARCH` per rule for `query AND OR(rule)`, which is the
  folder's matches without the rule less those with it, at the same cost (one search per rule per folder), and it can
  never come out below 0 when mail arrives between two searches. With `new_only` it counts only UIDs above the stored
  one. With `has_attachment` it counts the hidden matches of the server-side criteria; their attachments aren't
  checked (that would cost a structure fetch per hidden message). The README says so.
- **The From match includes the display name on hoodiecrow** (and on most servers): `news` would hide "Newsletter
  Team <…>". The README says it; it still only over-hides.
- **The single-account names** are `IGNORE_SENDERS` and `HIDE_AUTOMATED` (like `ALLOW_SEND`), numbered
  `IMAP_<n>_IGNORE_SENDERS` and `IMAP_<n>_HIDE_AUTOMATED`. `HIDE_AUTOMATED` is strict `true`/`false`, as the
  `*_REQUIRE_TLS` settings are. Entries are trimmed, so spaces around the commas are allowed; a trailing comma is an
  empty entry and an error. Non-ASCII entries are allowed (imapflow sends them with UTF-8).
- **Compact details the spec left open:** `dup` holds `yes` or nothing and comes before `preview`, which is always
  last; the flag letters are space-separated (`S A`), in the order S F A D @; a Date header that isn't a date is kept
  as its text (one field); an empty list has its `columns` and `lines: []`. The cut is in code points, as previews
  are cut today.
- **B22's result cap** counted `messages`; it now counts `lines` too, so a compact call across accounts stops at the
  same total (a test pins it).
- **The `UNTRUSTED` note** is in the tool descriptions, not in a result, so it is kept there; the compact form adds
  no field to the result beyond `format`, `columns` and `lines`.

The original checklist:

- Check this spec against B21–B23's code: `folderMatches`, `sortByArrival`, `searchAllFolders` and `summarize` in
  `src/lib/search.js`; B21's `ACCOUNT_SETTINGS`; B22's `accountReads[tool](args, server)` (B23 added `server`); B23's `new_only` filter (`listMessagesAfter`).
- Check what hoodiecrow supports: `NOT`, `OR`, `FROM` and `HEADER` search keys, and `HEADER <name> ""` for "has the
  header".
- Measure the compact format against today's JSON, in bytes and estimated tokens, for 20 and for 100 messages. Put
  the numbers in this section and in the PR body.
- Record any design change here.

## The ignore list

- `IGNORE_SENDERS`: a **per-account** setting.
  - Single-account variable, `IMAP_<n>_IGNORE_SENDERS`, or the accounts file's `IGNORE_SENDERS` (a string there too).
  - A comma-separated list of at most 50 entries, each 1–254 characters with no spaces, quotes, control characters
    or commas.
  - Each entry is a **substring of the From address**, matched the way the server's `SEARCH FROM` matches.
    Examples: `noreply@`, `@news.example.com`, `alerts@bank.example`.
  - The README says it is a substring match, so `@example.com` also hides `@example.com.au`. That over-hides, and
    never over-shows.
  - A bad entry is a startup error naming the account and the entry's position, not its text.
- **Server-side:**
  - The entries become `NOT (OR FROM a (OR FROM b …))` added to the query, in imapflow's form:
    `not: { or: [{ from: a }, …] }`, nested for more than two. This puts it before the limit and the paging.
  - So `limit`, `total_matches`, B23's `new_only` and has_attachment's scan all count only the mail that is shown.
  - It applies to `list_emails` and `search_emails`, with and without `all_folders`, and to each account in B22's
    several-account calls.
- **`include_ignored: true`** turns it off for the call.
- **The hidden count.** With an ignore list and without `include_ignored`, the result says `ignored_hidden: <n>`.
  - n is the folder's matches without the list, minus its matches with it.
  - That costs one extra `SEARCH` per folder, which returns UIDs only, never the messages.
  - With `all_folders`, it is the sum over the folders searched.
  - It is absent when the account has no list.
- **B23's `mark_checked`** still moves to the highest UID *listed*. An ignored message above it is passed over,
  since the owner asked for it to be hidden. The README says so.

## Automated mail (opt-in)

- `hide_automated: true` on the same tools hides messages with any of these headers:
  - `Auto-Submitted` (any value; the README notes that a rare `Auto-Submitted: no` is hidden too);
  - `List-Unsubscribe`;
  - `List-Id`;
  - `Precedence: bulk`, `list` or `junk`.
- It is done server-side with `HEADER` keys, combined with the ignore list in one `NOT (OR …)`.
- It is counted in `automated_hidden`. It is computed as for `ignored_hidden`, so it costs one more UID-only `SEARCH`
  per folder. When both are on, each count is the mail its own rule hides, and a message both rules hide is counted
  in both. The README says so.
- If the mock or a real server refuses `HEADER` searches, the folder fails as a search failure does today. It is
  never silently shown unfiltered.
- The default is off. A per-account `HIDE_AUTOMATED=true` setting makes it the default for that account.
  `hide_automated: false` in a call overrides it.

## The compact format

- `format: "compact"` on `list_emails` and `search_emails`. `format: "json"` is the default and is today's result.
- The result keeps every field except `messages`, which is replaced by:

  ```json
  {
    "format": "compact",
    "columns": ["uid", "date", "from", "subject", "flags", "preview"],
    "lines": ["4512\t2026-12-14 08:00\tAlice Example <alice@example.com>\tLunch?\tS A\tAre you free on…"]
  }
  ```

- **Columns:**
  - `folder` is added after `uid` with `all_folders`.
  - `date` is `YYYY-MM-DD HH:MM` in UTC; the README says it is UTC.
  - `from` is the first address only. `+n` is added when there are more.
  - `flags` holds letters: `S` seen, `F` flagged, `A` answered, `D` draft, `@` has attachments (when known).
  - `preview` is cut to 80 characters with `…` added when cut. It is absent from `columns` when `previews: false`.
- **Untrusted content stays data:**
  - Each field has every control character replaced by a space (tab, CR, LF and the Unicode line and paragraph
    separators U+2028 and U+2029 included), and runs of spaces collapsed.
  - A subject or name can't fake another line or column, and each line is a separate JSON string.
  - The `UNTRUSTED` note the JSON listing carries is kept.
- `duplicate_message_id` (B20) becomes a `dup` column, added only when some listed message has it.
- B22's grouped result puts `columns` and `lines` in each account's entry.

## Tests (each fails on B23's head)

- **Ignore list:**
  - An exact address, `@domain` and a prefix (`noreply@`) each hide their mail.
  - `ignored_hidden` is right.
  - `include_ignored` shows them again.
  - `limit` counts only shown mail: 3 shown with 2 ignored among the 5 newest gives the 3 newest not ignored.
  - The same under `all_folders`, and under B22's `"all"` with a different list per account.
  - Under B23's `new_only`.
- **Startup errors:** 51 entries, an entry with a space, an empty entry.
- **`hide_automated`:**
  - Each header hides its message.
  - The per-account default is overridden by `false`.
  - `automated_hidden` is right.
- **Compact:**
  - The columns, the letters, the UTC date and the `+n`.
  - A subject with CR LF, a tab and U+2028 stays on one line and in one column.
  - The `folder` column with `all_folders`.
  - No `preview` column with `previews: false`.
  - The `dup` column.
  - The grouped shape with `"all"`.
- **Measurement:** the compact form of 20 listed messages is smaller than the JSON form. A test pins the ratio
  loosely, for example less than 60%, using Step 0's measure.

## Docs

- README:
  - an "Ignoring automated senders" section (the setting, the substring rule, the counts, `include_ignored`,
    `hide_automated`);
  - a "Compact lists" section with an example and the measured saving;
  - the configuration table rows.
- `.env.example`.
- Tool descriptions.
- `CHANGELOG.md` under `## Unreleased`.
- `docs/backlog/PLAN-2.3.md`: B24's Status cell `PR #<n>`, Spec cell linked.

## Review

### B24 review (PR #33), step 2

omp's review of f559975: 2026-12-14 08:17:33 to 08:26:27 (9 min), 85,064 input, 64,942 output (55,553 reasoning)
and 6,417,024 cache-read tokens, $0.0463. Verdict: no blocking issues.

| Finding | Outcome |
|---|---|
| F1 (Low): `compactDate` tests only an ISO prefix, so an unparsable Date header that starts like one (`2026-13-45T99:99 soon`) is cut to 16 characters, against "kept as written" | Fixed: only the whole form `isoDate` gives a real date (`YYYY-MM-DDTHH:MM:SS.sssZ`) is reformatted; anything else is the header's text as one field. Test: the compact fixture's unparsable Date is now ISO-like and its line keeps it whole (fails on f559975's `compact.js`) |
| F2 (Nit): tool description "a message both hide counts in both" | Fixed ("both rules hide") |
| F3 (Nit): `.env.example` says each result counts ignored_hidden, though `include_ignored: true` has no count | Fixed ("Unless a call sets include_ignored: true …") |
| F4 (coverage): `format: "compact"` with `new_only`/`mark_checked`; `include_ignored` with `hide_automated`; `dup` with `previews: false` | Added: one test for the first two (compact lines, the mark at the highest listed UID, then nothing new), and the `dup`-last column order without previews in the all-folders test |
| F5 (observation): a `new_only` first check counts the folder's hidden mail, not only among the newest `limit` | By design (as `total_matches` on a first check); now said in the README's "With `new_only`" paragraph and pinned by F4's test (4 hidden while 3 are listed) |

Against f559975's `compact.js`, the F1 test fails; the F4/F5 tests are coverage of code that was already right.

### B24 review (PR #33), step 3: fix check 1 (ff38347)

omp: 2026-12-14 08:30:11 to 08:34:24 (4 min), 40,079 input, 29,602 output (24,861 reasoning) and 1,295,360
cache-read tokens, $0.0164. F1 to F5 fixed (F1's test confirmed to fail on f559975's `compact.js`); no new bug in
ff38347. Confirmed: no defect and no failing gate left.

| Finding | Outcome |
|---|---|
| N1 (Nit): the README's first-check sentence says "the whole folder's hidden mail", though with `unseen_only`/`since_date`/`before_date` the count follows those filters, as `total_matches` does | Nit: recorded below |

#### Leftover nits (fix check 1)

- `README.md:382-383`: "A first check counts the whole folder's hidden mail" leaves out that `unseen_only`, `since_date` and `before_date` still apply (as for `total_matches`); say "the folder's hidden matches".
