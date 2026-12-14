# B22: Reads across accounts (D34 4)

## Goal

A scheduled check of several inboxes in **one** tool call: the read tools that work on a folder take
`account: "all"` or `account: ["work", "home"]`, and the result is grouped by account, with an account that fails
listed as failed, never as empty (D34 4). One PR, branch `b22-multi-account-reads` off `b21-accounts`, against it.

## Step 0

Checked against the code on `b21-accounts` (3508f8b), 2026-12-14. Nothing needs the owner; the design holds, with
the changes below.

**The tools widened** are `list_folders`, `list_emails` and `search_emails` (`MULTI_ACCOUNT_TOOLS` in
`src/lib/server.js`, the keys of `accountReads` in `src/lib/tools/read.js`). Not widened, and why:

- `get_email`, `get_thread`, `get_draft`, `download_attachment`: they take a `uid`, which means something only in one
  account's folder.
- `list_drafts`: it reads a folder, but it is the drafts group's (B16), and the drafts it lists are what `get_draft`,
  `update_draft` and `send_draft` then act on by UID in one account; a scheduled check reads inboxes. It can be
  widened later the same way if wanted.
- `list_attachments`: it lists the account's local `ATTACHMENT_DIR`, not a mailbox.
- Every acting tool (send, draft, move, mark, delete) keeps one account (D41).

Each of these refuses `"all"` or a list before anything else with its own message,
`<tool> takes one account, not "all" or a list: only list_folders, list_emails, search_emails read several (the
accounts are …)`, and its `account` description says "one account, never "all" or a list". B21 answered
`Unknown account "all"` there; B21's two test lines that pinned that on `list_folders` now pin the new refusal on
`list_drafts`.

**The result-size cap, measured.** A listed message as the result prints it (JSON, indented by 2), with a realistic
From and To, an 80-character subject and a full 160-character preview, is about 680 bytes (678 to 688 across 1 to 20
accounts; the grouping adds about 1%). One account at the largest `limit` (100) is about 62 KB today. 200 messages
across accounts would be about 136 KB, roughly 34,000 tokens: past the 25,000 tokens Claude Code accepts from one MCP
tool result by default, so the client would cut the result. **The cap is 100 messages** (`ACCOUNT_RESULT_LIMIT`,
equal to `MAX_LIMIT`): a grouped result is never larger than one account's largest list, about 68 KB. A test sets
`config.accountResultLimit` lower, as `attachmentScanLimit` and the other caps' hooks do.

**Changes to the design, and why:**

1. **How the cap is applied.** An account is read only while the messages already listed plus the call's `limit` are
   at most the cap (the first account always is; outside tests the cap is never below `MAX_LIMIT`). So the total never passes the
   cap and no account's own list is ever cut short (which giving the next account only the room left would do,
   unseen); an account that lists fewer than `limit` leaves room for the next. With the default `limit` of 20 at least
   five accounts are read; a smaller `limit` reads more. `list_folders` lists no messages, so the cap never stops it.
2. **The arguments are checked once, before any connection.** `list_folders`, `list_emails` and `search_emails`
   were each one function that checked its arguments and then connected; they are split into `accountReads[tool](args)`
   (the checks) returning `{ limit, read(config) }` (one account's read), and the single-account handlers call the
   same two steps, so a single-account call is unchanged. A bad argument (`limit: 0`, a bad date) refuses the whole
   call as it would alone, rather than failing every account the same way. `has_attachment`'s scan budget is made
   inside `read`, so each account has its own, as it would alone.
3. **`accounts` is an array** (the spec's shape), not the plan's `accounts: { <name>: … }`, so the order read is the
   order shown.
4. **The schema.** On the widened tools `account` is `anyOf: [{ type: string, enum: [names…, "all"] }, { type: array,
   items: { enum: names }, minItems: 1, maxItems: <the number of accounts>, uniqueItems: true }]`, required, its
   description giving the grouped result and the cap. `maxItems` is the number of accounts, as a list of distinct
   names can be no longer; the server still refuses a list over 20 first, so a long list costs nothing. With one
   account `account` stays out of the schema (B21) and `"all"` or `["<its name>"]` is still accepted.
5. **Refusals and errors.** A list is checked in this order: over 20 names; then each entry (a non-string or unknown
   name, `"all"` inside a list included, is `Unknown account … in the list`; a repeat is `account "<name>" is in the
   list twice`); an empty list is refused too. Each message lists the names. A failed account's `error` is exactly
   the message a call for it alone gives (without `Error: `). The read tools open no file, so no error carries a
   path; imapflow's connection errors may name the account's own host and port, as a single-account error does,
   never another account's settings. The account's own switches (`accountRefusal`) are checked for each account as
   a single call checks them, though none gates a read today.
6. **Tests:** `test/multiread.test.js` (new). The B21 tests' `accountImap` and `connectConfig` moved to
   `test/support/` so both files use them.

## Which tools

- **Widened:** `list_emails`, `search_emails` (with and without `all_folders`), `list_folders`.
- **Not widened:** every tool that takes a `uid` (`get_email`, `get_thread`, `get_draft`, `download_attachment`, …):
  a UID means something only in one account's folder, so they keep a single `account`. Every acting tool (send,
  draft, move, mark, delete) keeps a single `account`, never `"all"` (D41). Say so in their `account` description.

## The argument

- `account` on the widened tools: a name (today's single-account result, unchanged), `"all"` (every configured
  account, in configuration order), or an array of 1–20 distinct names (in the order given). `all` is reserved as an
  account name since B21. An unknown name, an empty array, a repeated name or a non-string entry is refused before
  any connection, listing the names.
- With one account configured, `"all"` and `["<its name>"]` are accepted and give the grouped shape below, so a
  client's scheduled prompt works the same whether one account or many is configured.
- The schema: `account` is `string | string[]` on the widened tools (with B21's `enum` on the strings); with one
  account it stays absent from the schema, as B21 decided, and is still accepted.

## The result

```json
{
  "accounts": [
    { "account": "work", "messages": [ ... ], "total_matches": 3 },
    { "account": "home", "error": "Login failed (the server's own message, as single-account errors show it)" }
  ],
  "accounts_failed": ["home"]
}
```

- `accounts` is an **array** in the order read (configuration order for `"all"`), each entry the account's
  single-account result plus `account`, or `{ account, error }` when its connection, login or folder failed.
  `accounts_failed` lists those names (absent when none failed). A failed account is never shown with an empty
  `messages`.
- The per-call arguments (`folder`, `limit`, `unseen_only`, the search criteria, `all_folders`) apply to each account
  as they would alone; a folder name that one account lacks fails only that account.
- **Bounds:** the accounts are read **one after another**, each over its own connection, closed before the next opens
  (one connection at a time, as today); each account's connection timeout applies. A total cap on the messages
  returned across accounts (set from a measurement in Step 0; start from 200): when reached, the accounts not yet read
  are listed as `{ account, not_read: "result limit" }`, never silently dropped, and the result says
  `result_limit_reached: true`.
- Errors carry no password, no absolute path, and no other account's settings.

## Tests (each fails on B21's head)

- Two (and three) accounts on separate mocks: `list_emails` with `"all"`, with a list, with a list in another order;
  `search_emails` the same, with and without `all_folders`; `list_folders` with `"all"`.
- One account's mock refuses the login: its entry has `error`, it is in `accounts_failed`, the other's messages are
  there.
- A folder only one account has: only the other fails.
- Refusals: unknown name, empty array, repeated name, non-string entry, `"all"` on `get_email` and on `send_email`.
- One account configured: `"all"` gives the grouped shape with that one account; a plain call is unchanged.
- The total cap: a small test cap (a config hook, as other caps have) lists the unread accounts with `not_read`.
- Each call reaches only the mocks of the accounts asked for.

## Docs

README's "Several accounts" section: reading several accounts in one call, with a scheduled-check prompt example and
the result shape. Tool descriptions. `CHANGELOG.md` `## Unreleased`. `docs/backlog/PLAN-2.3.md`: B22's Status cell
`PR #<n>`, Spec cell linked.

## Review

### B22 review (PR #31), step 1

omp review of cfeec98: 2026-12-14 06:33:00 to 06:43:27 (10 min 27 s), 75,187 input, 79,401 output and 5,534,208
cache-read tokens, $0.0470. No correctness problem found in a production path; four Low findings and three minor notes.

| Finding | Outcome |
|---|---|
| 1. README (`account` argument; tools table note) and the tool description's "an error does not" contradict the grouped result | Fixed: an error *result* carries no `account`; "a call for one account works only on…"; the tools table note names the three tools that also take `"all"` or a list |
| 2. Per-account `has_attachment` budget and the cap with `all_folders` untested | Fixed: two tests (each account scans with its own budget of 1; the cap counts `all_folders`' merged list). Both pin the current, correct behaviour |
| 3. "The total never passes the cap" is false when a test cap is below `limit` | Fixed: the comment states the precondition (limit at most MAX_LIMIT, which the cap equals outside tests); the cap test pins that the first account's list (20) is never cut short by a cap of 5 |
| 4. Every error thrown by an account's read becomes `{ account, error }` | By design: a call for that account alone reports any error as its message (`fail(err.message)`), and step 0 point 5 makes the entry's `error` exactly that message; it is still named in `accounts_failed`. The comment now says so |
| Minor: `list_folders` is never capped | By design (Step 0: the cap counts messages; folder lists are small) |
| Minor: `config.accountResultLimit` not validated (NaN disables the cap) | Fixed: `accountResultCap` refuses anything but a whole number of at least 1, before any connection; new test fails on cfeec98 |
| Minor: schema `maxItems: names.length` vs runtime `MAX_ACCOUNTS` | By design: the config refuses more than 20 accounts, so the two cannot differ |

Review fixes: cb59d52. Gate: `npm test` 565 tests, 563 pass, 0 fail, 2 skipped (POSIX-only); `npm audit --omit=dev` 0
vulnerabilities; `node --check` clean; CI green (runs 49300877618, 49300866132).

### B22 review (PR #31), fix check 1

omp fix check of cb59d52: 2026-12-14 06:47:13 to 06:52:24 (5 min 11 s), 49,613 input, 40,059 output and 1,500,032
cache-read tokens, $0.0210. All four findings and the validated minor note confirmed fixed (finding 4 accepted as by
design); the two new tests pin behaviour that was already correct (they pass on cfeec98). No defect, no failing gate:
confirmed.

#### Leftover nits (fix check 1)

- `docs/backlog/specs/B22-multi-account-reads.md:42`: Step 0 says "the cap is never below `MAX_LIMIT`", which the
  test hook (cap 5) contradicts; say "outside tests".
- `src/lib/server.js:81`: `toolDefinitions` interpolates the raw `config.accountResultLimit`, not `accountResultCap`
  (test-only: a bad hook value shows in the description; a non-primitive one would throw while listing).
