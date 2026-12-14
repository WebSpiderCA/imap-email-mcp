# Backlog 2.3: plan

**Focus:** the repository's layout (D27 part 1), several accounts in one server (D27 part 2, D34) and the scheduled-
check features that build on them (D33's 2.3 ideas), released as **2.3.0** under today's name (the rename moved to
3.0: D44). The safety model is unchanged: single validated UIDs, no folder-wide purge, sending,
permanent delete and attachments opt-in (now per account), email treated as untrusted.

**Base:** branch `backlog-v2.3`, cut from `main` at 2.2.0 (021fde0). It holds this plan; each item's spec is added
by that item's PR. Items are **stacked** as in 2.2: B18 branches off `backlog-v2.3` and opens its PR against it; each
later item branches off the previous item's branch once that one's review is confirmed.

**Reviewer:** `omp` (D23), one review step at a time. **Emails:** one summary when 2.3.0 is merged and tagged, plus
one whenever a run stops and needs the owner (D36). **Close:** runs on its own as 2.2's did (D31, D36): nits sweep
(2.3.0, CHANGELOG; no rename: D44), an Opus audit of `main...` the stack head, its fixes in their own PR, then the merge,
the tag `v2.3.0` and the email.

**Size:** 9 items, then the sweep, the audit and its fixes. One PR and one omp review each.

| Item | What | Size | Spec | Status |
|---|---|---|---|---|
| **B18** | Dependencies to their latest within the major version, Actions pins (D39); the Linux CI speed experiment (D40) | S | [B18](specs/B18-deps-ci-speed.md) | PR #27 |
| **B19** | The `src/` layout: `src/index.js`, `src/lib/*.js` by responsibility, `scripts/`, tests split the same way; no behaviour change (D27) | L | [B19](specs/B19-src-layout.md) | PR #28 |
| **B20** | `search_emails` `all_folders`: the first-arriving copy of a Message-ID is listed, as `get_thread` does since 2.2 (the 2.2 audit's SE1, deferred) | S | [B20](specs/B20-all-folders-first-copy.md) | PR #29 |
| **B21** | Several accounts: an accounts file or numbered variables, the single-account settings as account `default`, per-account safety settings, an `account` argument on every tool (D34) | L | [B21](specs/B21-accounts.md) | PR #30 |
| **B22** | Read tools across accounts: `account: "all"` or a list; results grouped by account, a failed account listed as failed (D34 4) | M | [B22](specs/B22-multi-account-reads.md) | PR #31 |
| **B23** | New mail since the last check: a stored UIDVALIDITY and last UID per account and folder (D33) | M | [B23](specs/B23-new-since-last-check.md) | PR #32 |
| **B24** | A per-account ignore list of automated senders, hidden unless asked; a compact one-line-per-message list format (D33) | M | [B24](specs/B24-ignore-and-compact.md) | PR #33 |
| **B25** | `unanswered` filter; `\Answered` set on the original when a reply is sent; a reply to a message that isn't the conversation's latest refused unless forced (D33) | M | [B25](specs/B25-unanswered-reply-safety.md) | PR #34 |
| **B26** | Trimmed reading: quoted history, signatures, mobile footers and Outlook header blocks cut (full text on request); `get_thread` can return the conversation's text in one call (D33) | L | [B26](specs/B26-trimmed-reading.md) | PR #35 |
| **SWEEP-2.3** | Leftover nits sweep: 2.3.0, the CHANGELOG in Keep a Changelog form (D43), D42–D44, WebSpiderCA links, the login error | M | [SWEEP-2.3](specs/SWEEP-2.3-leftover-nits.md) | PR #36 |

## Order

B18 first (D39, D40): the dependency update and the CI experiment land on the old layout, so their review sees no
moves. B19 next, before anything else touches the code (D27: "in its own PR, first"), so every later item is written
in the new layout. B20 is small and touches only search. B21 before B22–B25: they all take the `account` argument.
B22 before B23 and B24: "new since last check" and the ignore list are what a scheduled check of several inboxes
reads. B26 last: it changes how bodies are read, which B25's reply check and every read tool use.

## Items

### B18: dependencies and Linux CI speed (D39, D40)

- Every direct dependency to its latest release within its major version (`npm outdated`; on 2026-12-13: imapflow
  2.12.4, mailparser 3.15.5, nodemailer 10.6.7, smtp-server 3.21.12), the lock file refreshed, the GitHub Actions
  pins to their latest release by commit hash. A major bump only if its changelog is read and the tests are green;
  none is expected.
- The experiment: a test-only preload, passed to `node --test` by `npm test`, sets `noDelay` on every socket (client
  and server side). Measure Linux CI before (the 2.2.0 release run: about 10 min a job) and after. It stays only if
  Linux falls to near Windows's time; otherwise it is removed and the PR records the measurements. The job timeout
  (20 minutes since 2.2's R2.2) goes back down to 10 if the experiment works.

### B19: the `src/` layout (D27 part 1)

A move with no behaviour change, following D27's split rules: `src/index.js` is the composition root; modules in
`src/lib/` with camelCase names (config, credentials, validation, the IMAP and SMTP clients, search, compose, send,
attachments, and the tools by B16's groups); client modules hold no tool rules and tool handlers depend on them, never
the reverse; each module exports only what another module or a test uses; imports grouped third-party, `node:`,
local, with `.js` extensions; no reformatting. `save-password.ps1` and `.sh` move to `scripts/`; the tests split by
the same groups under `test/`. `package.json`'s `main`, `bin`, `files`, `scripts`, the README's config examples
(`node /path/to/imap-email-mcp/src/index.js`), `.env.example` and CI follow. The review checks that every exported
function's body is byte-for-byte the one it moved from (a script can show it), so omp reviews the seams, not the code.

### B20: `all_folders` first copy (2.2 audit SE1, deferred)

`search_emails` with `all_folders` lists identical copies of a Message-ID once, from the copy that arrived first
(INTERNALDATE, then folder order, then UID), as `get_thread` does since 2.2.0; a copy that differs in From, Subject or
Date is listed too, and every listed copy of that ID is flagged `duplicate_message_id: true` (Step 0).
The merge reads only each folder's `limit` newest, so the spec says what "first" means when the earliest copy isn't
among them (the default: first among the copies read, documented as such).

### B21: several accounts (D27 part 2, D34)

- **Three ways to configure, one at a time** (D34 1, 2): an accounts file (`IMAP_ACCOUNTS_FILE`, an absolute path to
  JSON: `{ "accounts": { "<name>": { ...settings } } }`, every field optional and resolved into a fully required
  config with each value's type checked; passwords only as stored-credential names, never plain text), numbered
  variables (`IMAP_1_NAME`, `IMAP_1_HOST`, `IMAP_1_USER`, `IMAP_1_PASSWORD_CREDENTIAL`, ... for `1`…`20`), or today's
  single-account variables, which make one account named `default`. **More than one way set is a startup error**
  naming the variables found (D41).
- **Names:** `[a-z0-9][a-z0-9_-]{0,31}`, unique; `default` is an ordinary name.
- **Per account** (D34 3): host, port, TLS settings, user, password credential, SMTP settings, `EMAIL_FROM`,
  folders (Sent, Drafts, Trash), `ALLOW_SEND`, `ALLOW_PERMANENT_DELETE`, `ATTACHMENT_DIR`, `SIGNATURE_FILE`, each off
  or unset by default. Server-wide: `IMAP_TOOLS`, `MAX_BODY_CHARS` and the other limits. A tool is listed when at
  least one account allows it; a call for an account that doesn't is refused naming the setting.
- **The `account` argument** on every tool: optional when exactly one account is configured; otherwise required,
  and the error lists the account names. Acting tools (send, draft, move, mark, delete, download) take one account,
  never `"all"`.
- **Startup:** each account's settings are checked before any password is read; the startup message lists the
  accounts and, per account, what is enabled. Passwords are read only for the accounts configured.
- One IMAP connection per call per account, as today; no pool.

### B22: reads across accounts (D34 4)

The read tools (`list_emails`, `search_emails`, `list_folders`; the spec settles `get_email` and `get_thread`) take `account: "all"` or a list of
names. Results are grouped by account (`accounts: { <name>: { ...the single-account result } }`); an account whose
connection or login fails is listed with `error` and never as empty; the accounts are read one after another with
the per-call limits applied per account, and a total cap on the result's size (the spec sets it, measured).

### B23: new since the last check (D33)

A state file (`IMAP_STATE_DIR`, an absolute path, created owner-only; off when unset) stores, per account and folder,
the UIDVALIDITY and the highest UID the client was shown. `list_emails` gains `new_only: true` (only UIDs above the
stored one; all of them, newest first, within `limit`, when the UIDVALIDITY changed, saying so) and `mark_checked:
true` (moves the stored UID to the highest listed). The file is written atomically, holds no message content, and a
corrupt file is reported and ignored, never trusted.

### B24: automated senders and the compact list (D33)

- Per-account `IGNORE_SENDERS` (addresses, `@domain`, or `*`-free patterns such as `noreply@`): such messages are
  left out of `list_emails` and `search_emails` unless `include_ignored: true`, and the result says how many were
  hidden. Plus a built-in, opt-in list of the usual automated headers (`Auto-Submitted`, `List-Unsubscribe`,
  `Precedence: bulk`) behind `hide_automated: true`.
- `format: "compact"` on the list and search tools: one line per message (UID, date, from, subject, flags, a short
  preview), measured against today's JSON in the PR.

### B25: unanswered and reply safety (D33)

`unanswered: true` on `list_emails`/`search_emails` (no `\Answered` flag, and not from the account's own address);
`send_email` and `send_draft` with a reply set `\Answered` on the original after a successful send (a failure to set
it is reported, never an error after sending); a reply to a message that isn't the newest in its conversation is
refused unless `reply_to_latest: false` is given, naming the newer message (it would re-add people the conversation
dropped). The conversation is found as `get_thread` finds it, within its caps.

### B26: trimmed reading (D33)

`get_email` and `get_thread` gain `trim: true` (the default for `get_thread`'s new `include_text`): quoted history
(`>` blocks, "On … wrote:" and Outlook's "From: … Sent: …" header blocks), signatures (`-- ` and common sign-offs) and
mobile footers ("Sent from my …") are cut, with what was cut counted; `trim: false` returns the full text. The spec
fixes the rules with a test corpus (Gmail, Outlook, Apple Mail, a mailing list) and measures a 10-message Outlook
thread whole and trimmed.

## Leftover nits sweep (after B26)

One branch off B26, one PR: every line under a `Leftover nits` heading in 2.3's specs, and the two from 2.2's R2.2
fix check (below). Also the version 2.3.0 (`npm version minor --no-git-tag-version`, `VERSION`), `CHANGELOG.md`'s
`## 2.3.0` entry and README's "What's new" line; the rename (D28) is not in 2.3, it moved to 3.0 (D44). The npm
package name stays `imap-email-mcp` until 3.0
publishes it as `@drmadcow/imap-email-mcp` (D35, D41).

#### Leftover nits from 2.2 (R2.2, omp fix check 1)

- `README.md:269`, `CHANGELOG.md:27`: the forwarded-`.eml` sentence lists a NUL, a bare CR and a line over 998
  bytes; add that a bare LF stays 7bit/8bit (the saved draft and Sent copy keep it; sending makes it CRLF).
- `server.js` `replyableId`: Unicode format characters (a bidi override) pass in reply headers and `get_thread`'s
  `message_id`/`in_reply_to` (display only, not injectable); strip or refuse `\p{Cf}` there, as the forwarded block
  does.

### R2.3: audit fixes

The fixes from the 2.3 audit (D31), four Opus reviews of `main...2ad0647` on 2026-12-14: accounts, credentials and
configuration (AC), stored state, ignore lists and listing formats (ST), replies, flags, send and trimming (RS), and
correctness, tests and documentation (CO). It found no High, 7 Mediums (RS1, RS2, ST1, ST2, CO1, CO2, CO3), 12 Lows
and 13 nits; every Medium and Low is fixed, the spec's nits with the sweep review's two are fixed or documented, and
the rest are recorded with the reason in the [spec](specs/R2.3-audit-fixes.md). One PR against `sweep-2.3-nits`,
landing before the 2.3.0 release; the version stays 2.3.0.

**Status:** PR #37

## Decisions

D1–D40 are in `PLAN-2.2.md` (and `PLAN.md` for 2.1); they still apply where they say so.

| # | Date | Decision |
|---|---|---|
| D41 | 2026-12-14 | Claude's defaults for what D27 and D34 left to this plan (the owner may change any before its item is built): more than one way of configuring accounts is a startup error, not a precedence order, so a forgotten variable never silently changes which mailbox a tool acts on; account names are lower-case `[a-z0-9_-]`, at most 32; a tool is listed when any account allows it and refused per account otherwise; acting tools never take `"all"`; the npm package name stays `imap-email-mcp` in 2.3 (D35 renames it in 3.0); "new since the last check" keeps its state in a file the owner points to (`IMAP_STATE_DIR`), off by default, rather than on the mail server. |
| D42 | 2026-12-14 | The owner: when 2.3.0 is released, 3.0 is not started on its own ("When 2.3 don't start 3.0. I will wait for my weekly reset to start it."). The close ends with the merge, the tag `v2.3.0` and the release email; no `backlog-v3.0` branch is cut until the owner starts 3.0. |
| D43 | 2026-12-14 | The owner: from 2.3.0 on, `CHANGELOG.md` follows Keep a Changelog ("Start with 2.3.0"), as nikolausm/imap-mcp-server's does. Each release is `## [x.y.z] - YYYY-MM-DD`, with its PR linked on the next line. Its first line is a compatibility statement: whether any tool, argument, result shape, setting or entry point was renamed, removed or changed meaning. Then come `### Breaking` (only when there is something), `### Added`, `### Changed`, `### Fixed`, `### Removed` and `### Security` (each only when non-empty). Each change is one bullet of a few sentences, linking the README section instead of repeating it. `## [Unreleased]` is kept at the top, and version links are at the foot. Every earlier release, back to the first, is rewritten in the same layout ("Can we update all the old versions to adhere to the new layout so the entire changelog is consistent?"), keeping each version, its date, its PR links and every fact; the tags keep the old text where they were cut. From 3.0, the release workflow can copy a version's section into the GitHub Release. |
| D44 | 2026-12-14 | The owner: the rename to "IMAP Email MCP Server (Enterprise Fork)" (D28) moves from 2.3.0 to **3.0** ("Put the enterprise fork rename in version 3.0"). 2.3.0 is released under today's name, "IMAP Email MCP Server". 3.0's plan does the rename in the places D28 lists, alongside 3.0's npm name (D35). This replaces D28's "as part of finishing 2.3.0". |
