# Backlog 2.2: plan

**Focus:** the email actions 2.1 left out (forwarding, whole conversations, bulk delete) and the four items the 2.1.0
audit left open. The safety model is unchanged: single validated UIDs, no folder-wide purge, sending and permanent
delete opt-in, email treated as untrusted.

**Base:** branch `backlog-v2.2`, cut from `main` once PR #17 (the changelog) is merged. It holds this plan and the
specs. Items are **stacked** as in 2.1: B12 branches off `backlog-v2.2` and opens its PR against it; each later item
branches off the previous item's branch once that one's review is confirmed. Nothing is merged without the owner's
say-so.

**Reviewer:** `omp` in `pi`'s place (D23). One review step at a time (the items are stacked, so they're reviewed in
order).

**Size:** 5 items, then a nits sweep that sets 2.2.0, then an Opus security audit. One PR and one omp review each.

| Item | What | Size | Spec | Status |
|---|---|---|---|---|
| **B12** | The four open 2.1 items: CO6 (quote marked cut off when it wasn't), CO5 (`all_folders` newest by date), CO12 (folders created before the password check), B3 N4 (the "no one to reply to" error suggests `reply_all`) | S | [B12](specs/B12-open-audit-items.md) | PR #18 |
| **B13** | Bulk `delete_email`: `uids` (up to 200) moves them to Trash; permanent delete stays one at a time | S | [B13](specs/B13-bulk-delete.md) | PR #19 |
| **B14** | Forwarding: `forward_uid` on `create_draft` and `send_email`, with the original's attachments | M | [B14](specs/B14-forward.md) | PR #20 |
| **B15** | `get_thread`: every message of a conversation, oldest first | M | [B15](specs/B15-get-thread.md) | PR #21 |
| **B16** | `IMAP_TOOLS`: choose which tools are exposed (names or groups), to cut the tool list's tokens; it only narrows what the other settings allow | S | [B16](specs/B16-tool-list.md) | To do |

## Order

B12 first: CO6 changes how a reply reads its original (`replyContext`), which B14's forward reuses. B13 reuses B7's
per-message loop (`moveMany`). B14 before B15, so `get_thread` can show forwarded messages in a conversation. B16
last: it filters the final tool list, get_thread included.

## Items

### B12: the open 2.1 items

From `audit-2.1.0-findings.md` (copied to the spec) and B3's leftover nit N4.

- **CO6.** `replyContext` marks the quote cut off (`textCut`) whenever the source is over 2 MiB
  (`MAX_QUOTE_SOURCE_BYTES`), so a short email with a 3 MiB attachment gets "[quoted text truncated]". Read the text
  part on its own (from the body structure), so attachments don't count; mark it cut only when the text itself was cut.
- **CO5.** `all_folders` takes each folder's newest `limit` matches by UID, then sorts by date, so older mail moved
  into a folder crowds out newer mail. Choose each folder's newest by arrival date: `SORT (REVERSE ARRIVAL)` when the
  server offers SORT, else the matches' INTERNALDATE (within the scan budget). The README's note about it goes.
- **CO12.** `validateConfig` creates `outbox/` and `received/` before `resolvePasswords` runs, so a startup that fails
  on its password still leaves folders behind. Resolve the passwords first. Plus the startup banner nit recorded with it.
- **B3 N4.** When the original's To or Cc has other people, the "No one to reply to" error adds "or give
  reply_all: true to reply to the original's other recipients".

### B13: bulk delete (D20)

- `delete_email` takes `uids` (1 to 200, `parseUid` each, as `mark_email`/`move_email`) as well as `uid`.
- Each UID moves to Trash on its own through `moveMany`; the result has B7's fields (`moved`, `not_found`, `failed`,
  `partial_uids`, `not_attempted`).
- `permanent: true` with `uids` is refused ("permanent deletion takes one uid at a time"), even with
  `ALLOW_PERMANENT_DELETE=true`. `uids` in the Trash folder itself are refused for the whole call (spec step 0), nothing
  expunged.
- The single-`uid` form returns exactly what it returns today.

### B14: forwarding (D21)

- `forward_uid` (and `forward_folder`, default INBOX) on `create_draft` and `send_email`; not with `reply_to_uid`.
- `to` is required: a forward is never addressed from the original.
- Subject `Fwd: <original>` (no double prefix); the body is the user's text, then a "---------- Forwarded message
  ----------" block (From, Date, Subject, To, Cc of the original), then the original's plain text, unquoted. The
  original's HTML is never used: the HTML part is the escaped text, as `quoteOriginal` does today. The signature goes
  above the forwarded block.
- Attachments come along by default (`include_attachments: false` leaves them out): the same parts
  `download_attachment` counts as attachments (not embedded images, body text parts or signatures). The total is
  capped at 25 MiB per message, with the files from `outbox/` added by `attachments`; over that, the call fails and
  names the cap. An original over 50 MiB is refused, as `get_email` refuses it.
- No In-Reply-To/References (a forward starts a new conversation); the forwarded message's own Message-ID is kept in
  an `X-Forwarded-Message-Id` header so B15 can link it.
- `update_draft` keeps a forwarded draft's attachments as for any other draft.

### B15: `get_thread` (D22, D30)

- `get_thread(uid, folder)`: the conversation that message is in, oldest first, at most 50 messages (`truncated: true`
  with the count when there are more).
- **Gmail** (X-GM-EXT-1): its thread ID (X-GM-THRID), one search in All Mail.
- **Other servers:** the message's folder, Sent and INBOX (D30), by Message-ID, References and In-Reply-To, followed
  both ways (up to 5 rounds of searching, so a long conversation is found without a search per message).
- Each message as `list_emails` shows it (uid, folder, from, to, subject, date, flags, `preview`), not whole bodies:
  `get_email` reads one. A message in two folders (Gmail labels) is listed once.
- Read-only: folders opened read-only, nothing marked read.

### B16: `IMAP_TOOLS` (D26)

- A comma-separated list of tool names and groups (`read`, `organise`, `drafts`, `send`, `attachments`); unset or
  empty is every tool, as today.
- It only narrows: naming a tool whose setting is off (`send_email` without `ALLOW_SEND`) stops the server at startup;
  a group adds only the tools that are allowed.
- Hidden tools are refused when called, not only left out of `tools/list`.
- Measured 2026-12-13: every tool is about 25,800 characters of tool list (6,400–8,000 tokens); `read` would be about
  6,500.

## Decisions

Continues 2.1's table ([PLAN.md](PLAN.md), D1 to D18; D1, D2, D8, D9 and D11 apply unchanged). D7's README "What changed" section is gone since PR #17: release notes are in `CHANGELOG.md`, and only the sweep writes 2.2's entry.

| # | Date | Decision |
|---|---|---|
| D19 | 2026-12-13 | The owner: 2.2 is forwarding, whole conversations, bulk delete and the four open 2.1 items (CO6, CO5, CO12, B3 N4). Not in 2.2: splitting `server.js`, a live test against a real account, Dependabot (the owner's setting), multiple accounts, folder create/rename, loosening CR10. PR #17 (the changelog) is merged on its own first. |
| D20 | 2026-12-13 | The owner: bulk delete moves to Trash only. `permanent: true` still takes one `uid`, with or without `ALLOW_PERMANENT_DELETE`. This replaces D4 for moves to Trash. |
| D21 | 2026-12-13 | The owner: a forward carries the original's attachments unless `include_attachments: false`, within the 25 MiB per-message cap; over it, the call fails and names the cap. |
| D22 | 2026-12-13 | The owner: `get_thread` uses Gmail's thread ID where the server has one, else searches the message's folder and Sent by Message-ID, References and In-Reply-To. It doesn't search every folder. |
| D23 | 2026-12-13 | The owner: `omp` reviews 2.2's PRs in `pi`'s place, in webspider_cms's `code-reviews.md` steps, set up as in sprint 11's B240n–p brief (below). PR #17 keeps its pi review, which had already started. |
| D24 | 2026-12-13 | The owner: released as 2.1 was. The version stays 2.1.1 through the items; the nits sweep sets **2.2.0** (`npm version minor --no-git-tag-version`, `server.js` `VERSION`) and adds the CHANGELOG entry. Then an Opus security audit and code review of `backlog-v2.2` against `main`. When the owner says so, the stack is merged into `main` and tagged `v2.2.0`; audit findings go on a new branch that merges as 2.2.1. |
| D25 | 2026-12-13 | The owner: with `all_folders` and `has_attachment` on a server without SORT (Gmail has none), a folder whose matches exceed the remaining scan budget falls back to its newest matches by UID, within the remaining budget, as 2.1 did, and the result lists it in `folders_by_uid` (it may be missing older mail). A folder goes to `folders_not_scanned` only when no budget is left at all. |
| D26 | 2026-12-13 | The owner: B16 is added to 2.2 ("Yes, add B16"): `IMAP_TOOLS` lists the tools to expose, by name or group, to cut the tokens the tool list costs on every request. It can only narrow what `ALLOW_SEND`, `ATTACHMENT_DIR` and `ALLOW_PERMANENT_DELETE` allow, never widen it. |
| D27 | 2026-12-13 | The owner: **2.3.0** is the next backlog, worked on after 2.2 is finished, with two parts ("We will make this change as part of v2.3.0", then "add the 3.0 plan to 2.3 that is what we will do next along with the repository reorganization", and that index.js need not stay at the root). (1) **The repository's layout:** the code moves into `src/` in modules (config, credentials, validation, IMAP helpers, search, compose, send, attachments, and the tools by group, as B16's groups), the scripts into `scripts/`, and the tests are split the same way; `index.js` moves too (`src/index.js`; `package.json`'s `main`, `bin` and `files` and the README's config examples follow), since no one uses the server yet and it is no drop-in replacement for the upstream it was forked from (the owner, 2026-12-13); otherwise a move with no behaviour change, in its own PR, first. (2) **Several accounts in one server** (first suggested for 3.0): one server process serves several mailboxes, each with its own host, user, stored password, SMTP and safety settings; the tools take an `account` argument, and the read tools can check every account in one call, so a scheduled check of several inboxes sends one tool list and needs fewer turns. Whether today's single-account settings keep working beside the new accounts config is decided in its plan. Its plan (the accounts config format, per-account `ALLOW_SEND`/`ALLOW_PERMANENT_DELETE`/`ATTACHMENT_DIR`, how `IMAP_TOOLS` applies, the "all accounts" results) is written when 2.3 starts. Not part of 2.2. |
| D28 | 2026-12-13 | The owner: as part of finishing **2.3.0**, the server is named **"IMAP Email MCP Server (Enterprise Fork)"** ("lets call our 'IMAP Email MCP Server (Enterprise Fork)' as part of finishing v2.3.0"; aylacullen's fork calls itself "IMAP Email MCP Server (extended fork)"). The display name changes where "IMAP Email MCP Server" appears today: the README title, the startup message in `index.js`, the file header comments, `.env.example`'s first line, and the MCP server info the client sees if it carries the display name; `package.json`'s description says it too. Whether the npm package name (`imap-email-mcp`) changes is decided in 2.3's plan. Not part of 2.2. |
| D29 | 2026-12-13 | The owner: **2.4.0**, after 2.3, moves the server to **TypeScript**, **documents every function properly**, and cleans it up to enterprise quality for a portfolio ("Keep it in 2.4": the conversion is not folded into 2.3's `src/` split; then "2.4 will be typescript and properly documenting the functions"). Documentation: a TSDoc comment on every module and function (what it does, its parameters and result, what it throws, and the safety rule it keeps), checked in CI, and reference docs generated from them (TypeDoc). Planned in 2.4's own plan; the candidates listed with the owner: strict TypeScript (`strict`, `noUncheckedIndexedAccess`, no `any`); tool schemas defined once (zod, which the MCP SDK takes) so the JSON Schema and the types agree, the existing validators kept; a typed error hierarchy; integration tests in CI against real servers in containers (Dovecot for IMAP, an SMTP catcher such as Mailpit) beside the mocks, a coverage report with a floor, an opt-in live check; typecheck, ESLint (typescript-eslint) and Prettier in CI, CodeQL, Dependabot (the owner's setting), npm publish with provenance and GitHub Releases from the tags; Node 22 and 24 in place of Node 20 (end of life since April 2026); `SECURITY.md`, `CONTRIBUTING.md`, an architecture and threat-model document on the safety model, README badges; structured stderr logging that never logs a secret. The MIT licence's notice for the upstream (jdickey1) is kept. |
| D30 | 2026-12-13 | The owner: on servers without Gmail's thread ID, `get_thread` always searches the message's folder, the Sent folder and INBOX ("Yes, add INBOX", asked because a thread started from a message in Sent showed none of its replies in INBOX). At most three folders; a folder that is the same as another is searched once. Replies filed in other folders are still not found, as D22 intends. The Gmail path is unchanged. This amends D22. |

## The reviewer: omp (D23)

Adapted from `C:\Users\daryl\AppData\Local\Temp\claude\s\057938155059\scratchpad\brief-B240nop-review.md` ("The
reviewer: omp") and its scripts in `...\057938155059\scratchpad\omp483\`. These are copied to this session's
`scratchpad\omp-review\` and adapted there; the originals, `~/.omp/agent/config.yml` and webspider's `tools/` aren't
edited.

- **omp:** v19.6.0, `C:\Users\daryl\AppData\Local\omp\omp.exe`, DeepSeek V4.1 Flash on DeepInfra. A cloud model:
  everything it reads leaves this machine. This repository is public, and its worktree holds only tracked files (no
  `.env`; `.env.example` has no secrets), so nothing private is in reach.
- **Worktree:** `C:\Code\imap-email-omp`, detached at the PR head (`git worktree add --detach`), then `npm ci` there
  (its own `node_modules`, no junction). Checks before each step: no `.env` or other untracked file except
  `node_modules/` and the review file.
- **Tests:** omp runs them (`npm test`, single tests, `node --check`, `npm audit --omit=dev`), so it gets
  `tools/pi-reviewer.md` **whole**, test commands included. The tests are self-contained: mock servers on ports the
  OS picks, and on Windows only uniquely named `imap-email-mcp-test-*` credentials, deleted in a `finally`. A test
  failing only under omp is rerun alone before it's treated as a finding.
- **Each step** (step 1's review, each step 3 fix check), in the background, through the adapted `run_omp.sh`:
  `-p --auto-approve --no-context-files --no-rules --no-skills --no-extensions --no-title --thinking=high
  --max-time 120m --max-cost 5 --session-dir <scratchpad>/omp-sessions/<tag> --config <overlay: update.auto false>
  --append-system-prompt <preamble + tools/pi-reviewer.md>`. The preamble is the calibration's, with "run no test"
  replaced by "run tests only as `tools/pi-reviewer.md` says, in this checkout". `gh` is off its PATH; the PR's title,
  body, base and head go in the prompt, which is otherwise `code-reviews.md` step 1's or step 3's.
- **Before a fix check:** in the omp worktree, `git fetch` and `git checkout --detach <fix hash>`, `npm ci` if
  `package-lock.json` changed, and the current `REVIEW_FINDINGS_PR<N>.md` copied in.
- **After each step:**
  - the worktree's `git status --porcelain` (only the review file and ignored run output) and `git log -1`, unchanged;
  - the main checkout's tree and the PR's comment count, unchanged;
  - the session check (`analyze.py`, adapted) for any path read outside the worktree, `.env`, a credential name other
    than `imap-email-mcp-test-*`, `gh`, `git push`/`commit`, or a network tool.
  Anything found: **stop and report `ROGUE`** with what it was.
- **Failures:** a run with no review file or with an API error is retried once, and the retry is reported; a second
  failure reports `OMP_FAILED`. omp has no hang watchdog: `--max-time` ends a run.
- **Records:** each step's start, end, tokens and cost, in the spec's review section, for comparison with pi's 2.1
  reviews.
- **PR comments** (D11 unchanged): **omp review** of <hash>, **Review fixes**, **omp fix check N** of <hash>. The
  confirmation email's subject: `imap-email-mcp PR #<N>: omp confirmed the review fixes`.
- **When done:** remove the worktree (`git -c core.longpaths=true worktree remove --force`).

## Gate (every item)

As 2.1's: `npm test` all pass, none skipped; `npm audit --omit=dev` 0 vulnerabilities; `node --check` on each changed
`.js`; CI green; every new behaviour has an end-to-end test on both mock layouts (gmail and plain) and a test that
fails without the change. B15's Gmail path is tested with hoodiecrow's `X-GM-EXT-1` plugin, and its other path with
the plain layout.

## Leftover nits sweep (after B16)

One branch off B16, one PR: every line under a `Leftover nits` heading in 2.2's specs, those still open from 2.1.1's
last fix check (`R2.1.1-audit-fixes.md`), and PR #17's below. Also D24's version, `CHANGELOG.md`'s `## 2.2.0` entry, and README's "What's new" line.

#### Leftover nits from PR #17 (the changelog, pi fix check 1)

- F1 `CHANGELOG.md` headings link `/tree/<tag>`; `/releases/tag/<tag>` would show the tag's notes once releases exist.
- F2 the 2.1.0 heading names only the release PR (#15), not the backlog PRs it merged (#2–#14).
- F3 the header's note that the notes were in the README names only `v2.1.1`.
- F4 the README links the changelog three times (fork note, "What's new", Links).
