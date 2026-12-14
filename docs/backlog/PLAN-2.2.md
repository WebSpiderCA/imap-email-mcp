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

**Size:** 6 items, then a nits sweep that sets 2.2.0, then an Opus security audit. One PR and one omp review each.

| Item | What | Size | Spec | Status |
|---|---|---|---|---|
| **B12** | The four open 2.1 items: CO6 (quote marked cut off when it wasn't), CO5 (`all_folders` newest by date), CO12 (folders created before the password check), B3 N4 (the "no one to reply to" error suggests `reply_all`) | S | [B12](specs/B12-open-audit-items.md) | PR #18 |
| **B13** | Bulk `delete_email`: `uids` (up to 200) moves them to Trash; permanent delete stays one at a time | S | [B13](specs/B13-bulk-delete.md) | PR #19 |
| **B14** | Forwarding: `forward_uid` on `create_draft` and `send_email`, with the original's attachments | M | [B14](specs/B14-forward.md) | PR #20 |
| **B15** | `get_thread`: every message of a conversation, oldest first | M | [B15](specs/B15-get-thread.md) | PR #21 |
| **B16** | `IMAP_TOOLS`: choose which tools are exposed (names or groups), to cut the tool list's tokens; it only narrows what the other settings allow | S | [B16](specs/B16-tool-list.md) | PR #22 |
| **B17** | `get_thread` finds long Outlook conversations: candidates by subject and the thread's root ID, kept only when linked by message IDs; no round limit | S | [B17](specs/B17-thread-linking.md) | PR #23 |

## Order

B12 first: CO6 changes how a reply reads its original (`replyContext`), which B14's forward reuses. B13 reuses B7's
per-message loop (`moveMany`). B14 before B15, so `get_thread` can show forwarded messages in a conversation. B16
last: it filters the final tool list, get_thread included. B17 after B16: it changes B15's search, found while B16 was being built.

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
  both ways (up to 5 rounds of searching, so a long conversation is found without a search per message; B17 removes
  the round limit and adds same-subject candidates, D32).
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

### B17: `get_thread` linking (D32)

- Outlook keeps only the parent's ID in `References`, so B15's 5 rounds cut a long Outlook conversation short.
- Candidates: B15's ID searches, messages citing the thread's root ID, and messages with the same normalized subject
  (`Re:`/`Fwd:` and the like removed), in the folders D30 names.
- Kept: only the messages linked to the start message through message IDs, so a same-subject message of another
  conversation never joins. The round limit goes; the existing caps bound the work.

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
| D27 | 2026-12-13 | The owner: **2.3.0** is the next backlog, worked on after 2.2 is finished, with two parts ("We will make this change as part of v2.3.0", then "add the 3.0 plan to 2.3 that is what we will do next along with the repository reorganization", and that index.js need not stay at the root). (1) **The repository's layout:** the code moves into `src/` in modules (config, credentials, validation, IMAP helpers, search, compose, send, attachments, and the tools by group, as B16's groups), the scripts into `scripts/`, and the tests are split the same way; `index.js` moves too (`src/index.js`; `package.json`'s `main`, `bin` and `files` and the README's config examples follow), since no one uses the server yet and it is no drop-in replacement for the upstream it was forked from (the owner, 2026-12-13); otherwise a move with no behaviour change, in its own PR, first. (2) **Several accounts in one server** (first suggested for 3.0): one server process serves several mailboxes, each with its own host, user, stored password, SMTP and safety settings; the tools take an `account` argument, and the read tools can check every account in one call, so a scheduled check of several inboxes sends one tool list and needs fewer turns. Whether today's single-account settings keep working beside the new accounts config is decided in its plan. Its plan (the accounts config format, per-account `ALLOW_SEND`/`ALLOW_PERMANENT_DELETE`/`ATTACHMENT_DIR`, how `IMAP_TOOLS` applies, the "all accounts" results) is written when 2.3 starts. Not part of 2.2. **Split rules (the owner, 2026-12-13, from the owner's `AGENTS.md` standard):** `src/index.js` is the composition root (config, validation, passwords, attachment folders, server, run); the modules go in `src/lib/` with camelCase file names (`imapClient.js`, `smtpClient.js`, per-group tool files), so 3.0 only renames `.js` to `.ts`; files split by responsibility, not length: client modules wrap IMAP and SMTP and hold no tool rules, tool handlers (grouped as B16's groups) depend on them and never the reverse; each module exports only what another module or a test uses (the tests go through the MCP client and import a few names); imports grouped third-party, then `node:` built-ins, then local, keeping the `.js` extension that plain Node ESM needs; the existing rules are kept and written down: validate before any side effect, every loop driven by the server's data bounded, a broken connection reports the rest "not attempted". The multi-account config follows the standard's config rule: a JSON file whose fields are all optional, resolved into a fully required type, each value's type checked. No reformatting in the move. |
| D28 | 2026-12-13 | The owner: as part of finishing **2.3.0**, the server is named **"IMAP Email MCP Server (Enterprise Fork)"** ("lets call our 'IMAP Email MCP Server (Enterprise Fork)' as part of finishing v2.3.0"; aylacullen's fork calls itself "IMAP Email MCP Server (extended fork)"). The display name changes where "IMAP Email MCP Server" appears today: the README title, the startup message in `index.js`, the file header comments, `.env.example`'s first line, and the MCP server info the client sees if it carries the display name; `package.json`'s description says it too. Whether the npm package name (`imap-email-mcp`) changes is decided in 2.3's plan. Not part of 2.2. |
| D29 | 2026-12-13 | The owner: **3.0.0** (first planned as 2.4.0), after 2.3, moves the server to **TypeScript**, **documents every function properly**, and cleans it up to enterprise quality for a portfolio ("Keep it in 2.4": the conversion is not folded into 2.3's `src/` split; then "2.4 will be typescript and properly documenting the functions"; then "Lets bump 2.4 version to 3.0"). Documentation: a TSDoc comment on every module and function (what it does, its parameters and result, what it throws, and the safety rule it keeps), checked in CI, and reference docs generated from them (TypeDoc). Planned in 3.0's own plan; the candidates listed with the owner: strict TypeScript (`strict`, `noUncheckedIndexedAccess`, no `any`); tool schemas defined once (zod, which the MCP SDK takes) so the JSON Schema and the types agree, the existing validators kept; a typed error hierarchy; integration tests in CI against real servers in containers (Dovecot for IMAP, an SMTP catcher such as Mailpit) beside the mocks, a coverage report with a floor, an opt-in live check; typecheck, ESLint (typescript-eslint) and Prettier in CI, CodeQL, Dependabot (the owner's setting), npm publish with provenance and GitHub Releases from the tags; Node 22 and 24 in place of Node 20 (end of life since April 2026); `SECURITY.md`, `CONTRIBUTING.md`, an architecture and threat-model document on the safety model, README badges; structured stderr logging that never logs a secret. The MIT licence's notice for the upstream (jdickey1) is kept. **From the owner's `AGENTS.md` standard (2026-12-13):** its TypeScript, naming, class, JSDoc and "Converting JavaScript" rules apply in 3.0; Prettier (tabs, width 120), ESLint 9 flat config and Husky with lint-staged come in a formatting-only PR of their own. Adapted for an MCP stdio server, to settle in 3.0's plan: logs never go to stdout (it carries the protocol): stderr, plus an optional log file (the owner, 2026-12-13: "an external log file would be okay"), created owner-only; email content is treated as a secret, as passwords are, and redacted by the same code: bodies (text and HTML), quoted and forwarded text, previews, attachment names and contents are never logged, while Subject, From, To, Cc and Bcc may be; a debug setting, off by default, lets the user log email content too, for debugging or developing the server (the startup message warns while it is on); passwords and stored credentials are redacted whatever that setting says; no CLI flags or prompts (clients configure the server by environment); `process.exit(0)` when the client closes the pipe stays, as a recorded exception to "use `process.exitCode`"; extension-less relative imports only once there is a bundler; `moduleResolution` `Bundler` (not `node`) with esbuild, whether `tsc` emits declarations for embedders, and whether Node's own type stripping replaces `tsx`. **README review at the 3.0 release:** before 3.0.0 is tagged, the README is checked against what the server then does (every tool and its arguments and results, every setting and its default, the safety model, the install and client setup, provider notes, troubleshooting), with every gap or stale line fixed, and its layout reworked for a reader new to it (what it is and why it is safe first, then a quick start, then reference), part of 3.0's close. **User guides in 3.0:** a `docs/guide/` folder (apart from `docs/backlog/`), linked from a short README: getting started per client (Claude Code, Claude Desktop, Cursor and others); providers (Gmail, Outlook/Microsoft 365, Fastmail, iCloud, Yahoo, Proton Bridge: app passwords, hosts and ports, quirks such as Gmail's labels and own Sent copy); recipes with their prompts (a scheduled check of several inboxes, triage, a reply drafted for review before sending, forwarding with attachments, saving attachments, bulk clean-up); saving tokens (`IMAP_TOOLS` groups, `MAX_BODY_CHARS`, previews, `unseen_only` and limits, with measured sizes); security (what each opt-in setting exposes, email as untrusted, safe settings for unattended jobs, the logging rules), beside the architecture and threat-model document; the multi-account config from 2.3, end to end; instructions for the AI (snippets for `CLAUDE.md` or a system prompt, such as "always create a draft and show me before sending"); a tool reference of every tool, argument and result **generated from the tool definitions**, which CI fails when it is stale; troubleshooting and an FAQ, moved out of the README and expanded. **README "What makes it enterprise" section in 3.0:** what has been done since the upstream 1.0 to raise its quality, each claim true at 3.0 and backed by something a reader can check (a CI badge or run, a coverage figure, a file, a doc): testing (end-to-end through a real MCP client, both mock server layouts, real servers in CI containers, a failing-first test for every change, the test count and coverage from CI, not typed by hand); code quality (strict TypeScript, ESLint and Prettier gates, every function documented, generated references); the review process (every change reviewed by a second model with fix checks until no defect is left, a security audit before each minor release); logging (stderr and an optional owner-only log file, email content redacted like passwords); safe defaults and gates (sending, permanent delete and attachments off until set; `IMAP_TOOLS`; required TLS; single validated UIDs, no folder-wide purge); confinement, called by its real name rather than "sandboxing" unless the server then is sandboxed: no tool takes a file path, attachments only through `outbox/` and `received/` with link and real-path checks, downloads marked as from the internet, no file or URL access while building a message, credentials read only when marked for this server and through a fixed command without a shell; supply chain (npm audit gate, Dependabot, CodeQL, publishing with provenance); and the changelog of each release. |
| D30 | 2026-12-13 | The owner: on servers without Gmail's thread ID, `get_thread` always searches the message's folder, the Sent folder and INBOX ("Yes, add INBOX", asked because a thread started from a message in Sent showed none of its replies in INBOX). At most three folders; a folder that is the same as another is searched once. Replies filed in other folders are still not found, as D22 intends. The Gmail path is unchanged. This amends D22. |
| D31 | 2026-12-13 | The owner: the sprint close runs on its own once the last item (B17, added after this was decided) is confirmed ("when the final task finishes the automated sprint close"): the nits sweep (D24: 2.2.0, the CHANGELOG entry), then an Opus security audit and code review of the whole of 2.2 (`main` against the stack's head) as for 2.1.1, **before** the merge, its findings fixed in a PR of their own stacked on the sweep and reviewed by omp like every item, so they ship in 2.2.0 rather than a 2.2.1 (this amends D24). When every PR of the close is confirmed, Claude merges the stack bottom-up into `backlog-v2.2` with merge commits, deletes the merged branches locally and on GitHub, opens and merges the release PR `backlog-v2.2` → `main` once its CI is green, deletes `backlog-v2.2`, and creates and pushes the annotated tag `v2.2.0` on the merge commit. Then a `backlog-v2.3` branch is cut from `main` and the 2.3 backlog (D27, D28) starts. |
| D32 | 2026-12-13 | The owner: B17 is added to 2.2 ("Yes, fix it in 2.2"): `get_thread`'s header path finds candidates by normalized subject and by the thread's root ID, then keeps only the messages connected to the start message by message-ID links, with no round limit (the existing caps bound it), because Outlook keeps only the parent's ID in `References` and B15's 5 rounds cut long Outlook conversations. Found by comparing with ph33nx/claude-code-email-skill (MIT), whose `thread_refs` works this way. |
| D33 | 2026-12-13 | The owner: ideas from ph33nx/claude-code-email-skill (MIT; ideas only, no code taken) recorded for later backlogs. **2.3** (with several accounts and scheduled checks): new mail since the last check (a stored UIDVALIDITY and last UID per account and folder); a per-account ignore list of automated senders hidden from that list unless asked; an `unanswered` filter, and `\Answered` set on the original when a reply is sent (today it is never set); a reply to a message that isn't the conversation's latest refused unless forced (it would re-add people the conversation dropped); trimmed reading (quoted history, signatures, mobile footers and Outlook header blocks cut, the full text on request), so `get_thread` can return the text of a conversation in one call (the skill measured a 10-message Outlook thread at 125,228 characters whole and 13,513 trimmed); a compact one-line-per-message list format. **3.0**: a Claude Code plugin that installs the server's config with a skill holding the usage rules; Markdown bodies rendered to text and HTML (a new dependency); in the security guide, that sending from a home machine puts the public IP in a `Received` header; each server copy's memory measured for the multi-account guide. Checked in 2.2's audit: whether long Message-IDs (Outlook's) survive in `References` and `In-Reply-To` without being encoded. |
| D34 | 2026-12-13 | The owner, on **2.3's several accounts**: (1) the accounts can be configured **either** in a JSON file (`IMAP_ACCOUNTS_FILE`: one entry per account; passwords only as stored-credential names) **or** with numbered environment variables (`IMAP_1_HOST`, `IMAP_1_USER`, ...), the user's choice ("Give the user the option to use either"); 2.3's plan says what happens when more than one way is set. (2) Today's single-account settings keep working, as one account named `default` ("Keep, as one account"). (3) `ALLOW_SEND`, `ALLOW_PERMANENT_DELETE` and `ATTACHMENT_DIR` are **per account**, each off by default; `IMAP_TOOLS` still trims the one tool list for the whole server. (4) The read tools take `account: "all"` **or** `account: [a list of account names]` ("I like the idea of account \"all\" or account: [ array of accounts to check]"); results are grouped by account, and an account that fails is listed as failed, never shown as empty. |
| D35 | 2026-12-13 | The owner, on **3.0's toolchain**: published to npm as **`@drmadcow/imap-email-mcp`** (`imap-email-mcp` on npm is the upstream author's 1.0.0); built by **`tsc` into `dist/`** with type declarations (not the esbuild bundle in the owner's `AGENTS.md`); run in development and tests by **Node's own type stripping** (no `tsx`); **Node 22 and 24** in CI and `engines`; tool schemas defined once in **zod**, the existing validators kept on top; the **coverage floor** set after the conversion at the measured figure rounded down. 3.0 is **not** built in parallel: one item at a time, each a small PR with its own review, as 2.2 ("Do not build 3.0 in parallel this leads to lower quality code as the code reviews aren't focusing on smaller chunks."). |
| D36 | 2026-12-13 | The owner, on **emails and the close of each backlog**: for 2.2 and 2.3, no email per PR; one summary email when each release is merged and tagged (its PRs, findings, omp's time and cost), plus one whenever a run stops and needs the owner. 2.2's and 2.3's closes run on their own (D31). For **3.0**, an email per confirmed PR as before ("I want 3.0 to be special so every PR same as now"), and its close (nits sweep, audit, merge, tag) **does not start until the owner starts it** ("I don't want the sprint end / backlog end to start until I start it"). |
| D37 | 2026-12-13 | The owner: 3.0's **TypeScript conversion is split by module**, one stacked PR per module of 2.3's `src/lib/` layout (the owner: "The modules should be their own PRs if possible"; two modules share a PR only when one can't be converted without the other, and the PR says why), each branch built on the one before it, so every review sees one module ("split the TypeScript conversion into multiple by library they create so the branches built on the previously converted set"). First a toolchain PR: `tsconfig` with `allowJs` so converted `.ts` and not-yet-converted `.js` modules build and run together (with `rewriteRelativeImportExtensions`, so `tsc` turns the `.ts` imports Node's type stripping needs into `.js` in `dist/`), the scripts, and CI's type check. Then the modules in dependency order, leaves first: shared types and constants, validation, credentials, config; the IMAP and SMTP clients; compose, search, attachments; each tool group; then the server, then `src/index`, last. Each PR converts its module without changing behaviour (the owner's `AGENTS.md`: "Convert without changing behaviour; refactor afterwards"), with its JSDoc/TSDoc and its tests passing unchanged; `allowJs` is removed in the last one, when no `.js` is left. |
| D38 | 2026-12-13 | The owner: Node 20 is dropped in 2.2 ("Yes change it"), because it reached end of life on 2026-04-30. From 2.2.0, `engines` is `>=22.0.0` and CI runs Node **22, 24 and 26** (the supported lines; 26 became LTS in October 2026) on Linux and Windows; the README states the requirement and CI's versions, and the 2.2.0 CHANGELOG entry lists it under **Breaking**. Built in the audit-fixes PR (R2.2), the last code change before the release. This amends D35: 3.0's CI and `engines` cover the Node lines still supported when it ships (22 reaches end of life in April 2027), not a fixed "22 and 24". |
| D39 | 2026-12-13 | The owner: dependencies are updated at the start of 2.3, not in 2.2 ("Let's update all at start of next version"). On 2026-12-13 `npm outdated` showed four direct packages behind, all patch releases: `imapflow` 2.12.2 → 2.12.4, `mailparser` 3.15.4 → 3.15.5, `nodemailer` 10.6.6 → 10.6.7 and the test mock `smtp-server` 3.21.11 → 3.21.12; `npm audit --omit=dev` reported none vulnerable. 2.3's first PR, before the `src/` move (D27), updates every direct dependency to its latest release within its major version (a major bump only with its own changelog read and the tests green) and the GitHub Actions pins, with the gate and a CHANGELOG line. |
| D40 | 2026-12-13 | The owner: 2.3's first PR (D39's dependency update) also tries to speed up Linux CI ("Yes"). On PR #24's run 49214386804 the tests took 548 s on Linux and 39 s on Windows (Node 22), and every IMAP and SMTP test was 10–14 times slower on Linux, not a few slow ones. The likely cause, not yet tested: Nagle's algorithm with Linux's 40 ms delayed ACK on loopback, since neither the mocks (hoodiecrow-imap, smtp-server) nor imapflow and nodemailer set `TCP_NODELAY`; the tests already use `127.0.0.1`, so name lookup is ruled out. The experiment: a test-only preload (given to `node --test` in `npm test`) that calls `setNoDelay(true)` on every socket. If Linux falls to about Windows's time, it stays, with the before and after times in the PR; if not, it is removed and the PR records what was measured. The server's own code is not changed for this without a measurement on a real network. |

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

## Leftover nits sweep (after B17)

**Status:** PR #24

One branch off B17, one PR: every line under a `Leftover nits` heading in 2.2's specs, those still open from 2.1.1's
last fix check (`R2.1.1-audit-fixes.md`), and PR #17's below. Also D24's version, `CHANGELOG.md`'s `## 2.2.0` entry, and README's "What's new" line.

#### Leftover nits from PR #17 (the changelog, pi fix check 1)

- F1 `CHANGELOG.md` headings link `/tree/<tag>`; `/releases/tag/<tag>` would show the tag's notes once releases exist.
- F2 the 2.1.0 heading names only the release PR (#15), not the backlog PRs it merged (#2–#14).
- F3 the header's note that the notes were in the README names only `v2.1.1`.
- F4 the README links the changelog three times (fork note, "What's new", Links).

## Audit fixes (R2.2)

**Status:** PR #25

The fixes from the Opus audit of all of 2.2 (four lenses: SE, CS, DG, CO), plus Node 22+ (D38): [R2.2](specs/R2.2-audit-fixes.md).
