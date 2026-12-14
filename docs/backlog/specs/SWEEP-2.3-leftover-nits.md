# SWEEP-2.3: Leftover nits sweep and 2.3.0

## Goal

Close 2.3's items (D24, D31, D36): set the version to **2.3.0**, write the CHANGELOG in the new layout (D43), fix
every line under every `Leftover nits` heading still open (or record why not), and apply the decisions and findings
listed below. One PR, branch `sweep-2.3-nits` off `b26-trimmed-reading`, against `b26-trimmed-reading`. The Opus
audit of all of 2.3 comes after this PR is confirmed; its fixes go in their own PR stacked on this one and add their
lines to the same `## [2.3.0]` entry.

**No rename in 2.3 (D44):** the name stays "IMAP Email MCP Server" everywhere; 3.0 renames it.

## Step 0

Checked on `b26-trimmed-reading` at 5085742, 2026-12-14. The spec matches the code; no nit was already fixed by a
later item. What the code showed, and the choices made within the goal:

- **Login errors:** imapflow sets `authenticationFailed` only on a tagged NO or BAD to LOGIN or AUTHENTICATE (a lost
  connection or a timeout during login doesn't), and its own refusals (`No password configured`, …) carry their own
  message, which is kept; the bare `Command failed` is replaced by `responseText`. The text is put on one line, cut
  at 300 characters, and a password the server echoes is replaced with `[password]` (in any letter case, as sent or
  with its spacing put on one line, and in the connection log too: the review's finding 1). Gmail is the host
  `imap.gmail.com` or `imap.googlemail.com`, or `X-GM-EXT-1` in the capabilities the server greeted with.
  `loginError` is exported for its unit test. The README's Troubleshooting entry names the new message.
- **Version places:** `package.json`, `package-lock.json` (its two root entries), `VERSION` in
  `src/lib/constants.js`, README's "What's new". The lock file's other `2.2.0`s are dependencies' ranges.
- **Repository links:** `package.json`, README (the fork note's `npx`, the review prompt, the clone, the links list)
  and the CHANGELOG's links. Outside this spec, `grep -rn drmadcow` leaves three, on purpose: `PLAN-2.2.md` D35 and `PLAN-2.3.md`'s sweep
  section name the npm scope `@drmadcow/imap-email-mcp` (D35's decision, not a repository URL; 3.0's plan settles it),
  and B1's spec records the API call it made on 2026-12-12 under the old path (history).
- **CHANGELOG:** the old releases' tag links (`tree/vX`) stay, on the PR line; the foot has compare links (2.0.0's is
  its release tag). The 2.3.0 compatibility line also names the two behaviours of an existing argument that changed
  (a reply to an older message refused unless `reply_to_latest: false`; `\Answered` set on a sent reply's original),
  so it doesn't call them unchanged. Its PR line lists #27–#35 and this PR; the release PR's link is added when it is
  opened. Its date is the build's (2026-12-14); the close moves it if the release lands later.
- B20's spec had the same "(The review stage fills this in.)" placeholder as B19's; both removed.

**CHANGELOG check** (`check-changelog.mjs`, in the session scratchpad, not committed; it only reads): per release,
every version, date, PR and issue number, link target (with `github.com/drmadcow/` read as `github.com/WebSpiderCA/`),
README anchor, code span, number and word. Before the layout commit (5085742):

```
## 2.2.0  dates 2 (2026-12-14 2026-04-30), PRs #26 #18 #25, links 4, anchors 2, code 58, numbers 27, words 402
## 2.1.1  dates 1 (2026-12-12), PRs #16, links 2, anchors 1, code 34, numbers 10, words 284
## 2.1.0  dates 1 (2026-12-12), PRs #15 #2 #11 #13 #14, links 6, anchors 6, code 68, numbers 19, words 365
## 2.0.1  dates 1 (2026-12-12), PRs #12, links 2, anchors 0, code 13, numbers 4, words 87
## 2.0.0  dates 1 (2026-12-11), PRs #1, links 3, anchors 0, code 21, numbers 11, words 165
```

After it (89621e5), and again at the PR's head, against 5085742:

```
## header: dates 0/0, prs 0/0, urls 0/0, anchors 1/1, code 2/2, numbers 1/1, words 36/36
## 2.2.0: dates 2/2, prs 3/3, urls 4/4, anchors 2/2, code 58/58, numbers 27/27, words 402/402
## 2.1.1: dates 1/1, prs 1/1, urls 2/2, anchors 1/1, code 34/34, numbers 10/10, words 283/284, (missing words: also)
## 2.1.0: dates 1/1, prs 5/5, urls 6/6, anchors 6/6, code 68/68, numbers 19/19, words 365/365
## 2.0.1: dates 1/1, prs 1/1, urls 2/2, anchors 0/0, code 13/13, numbers 4/4, words 87/87
## 2.0.0: dates 1/1, prs 1/1, urls 3/3, anchors 0/0, code 21/21, numbers 11/11, words 165/165
RESULT: every version, date, PR, link, anchor, code span and number is present
```

The one word gone is 2.1.1's "Also:" label, which the sections replace. After the 2.3.0 commit the `Unreleased`
section is `[2.3.0]`, rewritten as this spec says, so the script reports it changed; the older releases are as above.

**Work list** (outcome per nit):

| Source | Nit | Outcome |
|---|---|---|
| B18 N1 | Step 0 cites stale `test/server.test.js` lines | Fixed: B18 head's lines, and where the spawns are since B19 and B21 |
| B18 N2 | The preload guard reads `kSetNoDelay` and skips if `--import` stops reaching the process | Fixed: under `npm test` (`npm_lifecycle_event`) a new test fails when the preload isn't loaded; a Node without the symbol already fails, not passes (the comment says so). The internal symbol stays: Node has no public getter |
| B18 N3 | PR #27's description says 494 tests (496 since 534f75b) | Left: another item's PR; this PR edits only its own body. Recorded here |
| B19 | Review placeholder above the filled section | Fixed (and B20's) |
| B20 | PLAN's B20 paragraph opens "lists each Message-ID once" | Fixed: "identical copies … once", the differing copy in the same sentence |
| B21 N1 | `send.js` comment: Drafts is "one per mailbox" | Fixed: the different-`IMAP_DRAFTS_FOLDER` case, a false refusal, never a double send |
| B21 N2 | `-1e21`, `-1.5` told "a whole number of at most …" | Fixed: "a positive whole number", the limit only when too large. Test |
| B21 | A value quoted with plain quotes holding `"` or ending in `\` isn't matched whole (cosmetic) | Left, by design: the fix is JSON-quoting every value in startup messages, which doubles every backslash of a Windows path shown there |
| B21 | `1e15` passes as a port or timeout, failing at connection | Left, by design: the same as the variables' check; a port range would be a new startup rule for every config |
| B21 | Finding 7 (named pipe) | By design: stays dismissed |
| B22 | Step 0's "never below `MAX_LIMIT`" | Fixed: "outside tests" |
| B22 | `toolDefinitions` shows the raw test cap | Fixed: the cap a call applies; a bad test value is neither shown nor thrown while listing. Test |
| B23 | Corrupt-copy test's `existsSync` comment | Fixed: the claim is exclusive; the stub guards against the old check-then-rename |
| B23 | README and `.env.example` lines over 120 columns | Fixed: re-wrapped |
| B23 | Spec's decision 5, "The setting", the writer's folder-key rule | Fixed in B23's spec |
| B23 (fix check 2) | `deliverBeforeSecondSearch` keys on the second search | Fixed: its comment names the baseline and listing searches and when they happen |
| B24 | README "the whole folder's hidden mail" | Fixed: "the folder's hidden matches", the date and unseen filters named |
| B25 | "no Message-ID" for not checked | Fixed: the description and B25's spec say "no usable Message-ID, In-Reply-To or References" |
| B25 | Spec line 66 reads as a bound; "501 matches" | Fixed: "the build read at most 20"; "501 containing IDs plus the exact one (502 matches)" |
| B25 | `MAX_ANSWERED_MATCHES` exported, unused | Fixed: a plain `const` |
| B26 N1 | Past the budget, "result limit" wins over "too large"/"failed", undocumented and unpinned | Fixed: README, the description, the code comment and the 2.3.0 entry say so; a test pins it (a 3-message conversation across Archive and Sent; it passes on 5085742 too, as it pins existing behaviour) |
| B26 N2 | Sources stop per batch of 10; the test says "the newest 10 fill" | Fixed: README, description and comment say the batch that spends it is fetched whole; the test says the newest 6 |
| B26 N3 | The cross-folder test checks only Archive for `\Seen` | Fixed: Archive and Sent, there and in the Outlook-thread test |
| R2.2 | Forwarded `.eml`: a bare LF | Fixed: README and 2.2.0's CHANGELOG bullet say it stays 7bit/8bit (the draft and Sent copy keep it; sending makes it CRLF) |
| R2.2 | `replyableId` lets `\p{Cf}` through | Fixed: refused, as control characters are (reply headers, `get_thread`'s `message_id`/`in_reply_to`). Test |
| Live check | Every tool: "Error: Command failed" on a refused login | Fixed: `Login failed for account "<name>": <server's text>`, Gmail advice; tests on both layouts, across accounts and on the function |

New tests that fail on 5085742 (run against its `src/` copied to `.run/tmp/`): the accounts file's number message,
the tool list with a bad test cap, the refused-login tests (tools, across accounts), the format-character test. The
preload test is skipped outside `npm test`; the precedence and `\Seen` checks pass on 5085742 (they pin behaviour
that was right).

## Work list sources

1. Every line under a `Leftover nits` heading in `docs/backlog/specs/B18-*.md` through `B26-*.md` (B18's N1–N3, B19's
   review placeholder, B20's PLAN line, B21's four, B22's two, B23's N1–N4, B24's one, B25's three, B26's).
2. 2.2's R2.2 fix-check nits, listed in `PLAN-2.3.md` under the sweep's heading (the bare-LF sentence, `\p{Cf}` in
   `replyableId`).
3. The decisions and findings below.
4. 2.2's specs are **not** in scope: 2.2's sweep and R2.2 closed them.

## Decisions to add to `PLAN-2.3.md`

Add D42, D43 and D44 to its Decisions table (rows below, verbatim), and change the plan's text as D44 says.

| # | Date | Decision |
|---|---|---|
| D42 | 2026-12-14 | The owner: when 2.3.0 is released, 3.0 is not started on its own ("When 2.3 don't start 3.0. I will wait for my weekly reset to start it."). The close ends with the merge, the tag `v2.3.0` and the release email; no `backlog-v3.0` branch is cut until the owner starts 3.0. |
| D43 | 2026-12-14 | The owner: from 2.3.0 on, `CHANGELOG.md` follows Keep a Changelog ("Start with 2.3.0"), as nikolausm/imap-mcp-server's does. Each release is `## [x.y.z] - YYYY-MM-DD`, with its PR linked on the next line. Its first line is a compatibility statement: whether any tool, argument, result shape, setting or entry point was renamed, removed or changed meaning. Then come `### Breaking` (only when there is something), `### Added`, `### Changed`, `### Fixed`, `### Removed` and `### Security` (each only when non-empty). Each change is one bullet of a few sentences, linking the README section instead of repeating it. `## [Unreleased]` is kept at the top, and version links are at the foot. Every earlier release, back to the first, is rewritten in the same layout ("Can we update all the old versions to adhere to the new layout so the entire changelog is consistent?"), keeping each version, its date, its PR links and every fact; the tags keep the old text where they were cut. From 3.0, the release workflow can copy a version's section into the GitHub Release. |
| D44 | 2026-12-14 | The owner: the rename to "IMAP Email MCP Server (Enterprise Fork)" (D28) moves from 2.3.0 to **3.0** ("Put the enterprise fork rename in version 3.0"). 2.3.0 is released under today's name, "IMAP Email MCP Server". 3.0's plan does the rename in the places D28 lists, alongside 3.0's npm name (D35). This replaces D28's "as part of finishing 2.3.0". |

- **D44 text changes in `PLAN-2.3.md`:** the Focus paragraph loses `under the name "IMAP Email MCP Server
  (Enterprise Fork)" (D28)`; the sweep section loses the rename sentence (the npm-name sentence stays). Each cites
  D44.

## Version

`npm version minor --no-git-tag-version` (package.json and package-lock.json to 2.3.0) and the `VERSION` constant to
`2.3.0`. Check every other place that states the version (`grep -rn "2\.2\.0"` outside the backlog docs and
CHANGELOG's history) and change only those that mean "the current version". README's "What's new" line names 2.3.0.

## CHANGELOG (D43)

Two commits, in this order, so the review can check each on its own:

1. **Layout only (older releases):** every release from 2.2.0 back to the first rewritten in Keep a Changelog form.
   - Each release is `## [x.y.z] - YYYY-MM-DD`, with its PR linked on the next line.
   - First comes a compatibility line, then `### Breaking` (only when there is something), `### Added`,
     `### Changed`, `### Fixed`, `### Removed` and `### Security` (each only when non-empty).
   - Each change is one bullet of a few sentences, keeping its README link.
   - **Nothing dropped:** every version, date, PR and issue link, README anchor and stated change stays. A fact that
     fits no section goes under `### Changed`.
   - A script (in the scratchpad or `.run/`, not committed) lists each release's versions, dates, links and anchors
     before the commit and shows them all present after it. Its output goes in the PR body. The commit message says
     "layout only".
   - The header says the file follows Keep a Changelog and Semantic Versioning. Version compare links go at the foot.
2. **The 2.3.0 entry:** `## Unreleased` becomes `## [2.3.0] - <date>`, with an empty `## [Unreleased]` above it.
   - Every B18–B26 bullet is sorted into the sections, each cut to one short bullet with its README link.
   - The compatibility line says the entry point moved to `src/index.js` (breaking for MCP client configs: B19), and
     that every other existing tool, argument and result is unchanged, with new ones optional.
   - It doesn't mention the rename (D44).

## Repository links

The repository moved to `https://github.com/WebSpiderCA/imap-email-mcp` (the owner's GitHub account was renamed from
drmadcow on 2026-12-14). Every repository URL the repo carries moves there: `package.json`'s `repository`, `bugs` and
`homepage`, the README, the CHANGELOG's links (in the layout commit) and `docs/`. The backlog plans' history
(decision rows quoting old links) is left as written. `grep -rn "drmadcow"` lists the rest for Step 0.

## Live-check findings

Each gets a fix and a test against the mocks:

- **Login errors:**
  - Every tool reports a failed login as only `Error: Command failed`. imapflow's error carries
    `authenticationFailed: true`, `serverResponseCode` and `responseText` (Gmail: "Invalid credentials (Failure)").
  - `withImap`'s errors become `Login failed for account "<name>": <server's response text>` when
    `authenticationFailed` is set. When the message is the bare "Command failed", the response text is used.
  - For a Gmail host (`imap.gmail.com` or `X-GM-EXT-1`), add: "Gmail needs an app password (2-step verification on);
    see the README". Never include the password.
  - A mock with a wrong password tests it on both layouts.
- **No other finding.** A second live check on a hosted (non-Gmail) mailbox, at B26's head 5085742, passed on every point,
  with no change needed:
  - list_folders; the JSON and compact lists; the ignore list and its counts; `hide_automated`; `unanswered`; `new_only`.
  - `trim` and `include_text` on real replies, with nothing marked read.
  - `send_email`; a reply drafted with the reply-to-latest check ("checked") and sent with `send_draft`, which removed
    the draft and set `\Answered` on the original, which `unanswered` then left out.
  - Moving the test copies.

  Gmail validation moves to 3.0 (owner's call). The PR body records only pass/fail, never an address or a host.

## Gate and review

- **Gate:** the brief's (npm test, npm audit --omit=dev, node --check), and CI green on both commits' head.
- **PR body:**
  - the work list as a table (source, nit, fixed / why not);
  - the CHANGELOG check script's before and after;
  - the version places changed.
- **omp review:** as the brief says. The review checks the layout commit for lost facts, with the script's output
  as evidence.

## Review

### SWEEP-2.3 review (PR #36), step 1

omp (DeepSeek V4.1 Flash) on f736dd3, 2026-12-14 10:52:12 to 11:03:26 (11 min); 107,001 input, 94,531 output
(76,242 reasoning) and 8,775,936 cache-read tokens; $0.0641. Verdict: approve with two low findings and nits. The
three checks asked for: the layout commit 89621e5 lost no fact (pass, checked on its own); the login error's
password (an exact echo replaced; the variants below were not); the tests appended to `test/tools.test.js` (sound:
they run, and three mutations each fail them).

| Finding | Outcome |
|---|---|
| 1 (low): the password is replaced only as an exact, case-sensitive echo, after the text is put on one line (so a password with a run of spaces or a tab leaked in its one-line form); README and CHANGELOG said "never" | Fixed: replaced in any letter case, in the server's text as sent and again after it is put on one line (with the password put on one line the same way), as a literal (no regular-expression characters); a partial or encoded echo is not recognised, and the README, CHANGELOG and the function's comment now say what is replaced instead of "never". Test |
| 2 (low): the 2.3.0 compatibility line called every other result unchanged, though the format-character fix changes `get_thread`'s result | Fixed: the line names the edge-case result changes (all_folders' first-arrived copy, the format-character IDs, the login error) |
| 3 (nit): literal U+202E/U+200B/U+2066/U+FEFF in `test/tools.test.js` and `test/thread.test.js`; the appended lines were the file's longest | Fixed: `\u{…}` escapes; the appended block re-wrapped (now at most 150 columns, the file's old maximum 166) |
| 4 (nit): the 300-character cut counts UTF-16 units and can split a surrogate pair; the Gmail advice doubles a period | Fixed: `codePointCut` (code points, a pair never split); no second period after `.`, `!` or `?`. Tests |
| 5 (note): withImap's `error` listener logged the event's message as it was | Fixed: the listener replaces an echoed password as `loginError` does. Test (imapflow's `connect` stubbed to emit an error and refuse) |
| Minor: the 2.3.0 "Several accounts" bullet lost "off unless it sets them" | Fixed |
| Minor: "Compact lists" gave 37% without its sample | Fixed: 38% for 20 messages, 37% for 100 |
| Minor: "New mail" said only "no message content" | Fixed: "no message content, subjects or addresses" |
| Minor: step 0's "`grep -rn drmadcow` leaves three" is now self-referential | Fixed: "Outside this spec" |
| Minor: the `## Review` placeholder | Filled (this section) |

Tests new in the fixes (they fail on f736dd3's `src/`, copied to `.run/tmp/`): the period, the code-point cut, the
password in any case and spacing, the connection log. Gate: `npm test` 728 tests, 725 pass, 0 fail, 3 skipped
(POSIX-only); `npm audit --omit=dev` 0 vulnerabilities; `node --check` ok. The CHANGELOG check against 5085742 still
finds every fact of 2.0.0 to 2.2.0 (2.1.1's "Also" label the one word gone); against f736dd3, only 2.3.0's "about".

### SWEEP-2.3 review (PR #36), fix check 1

omp on c95d8f4, 2026-12-14 11:08:53 to 11:17:43 (9 min); 46,269 input, 73,498 output (63,163 reasoning) and
2,716,160 cache-read tokens; $0.0341. Verdict: every finding and minor note of step 1 fixed; the three checks still
pass; two new findings, both nits (no defect, no failing gate): **confirmed**.

#### Leftover nits (fix check 1)

- N1: `src/lib/imapClient.js:64`: the second `redactPassword` pass also scans the `[password]` markers the first put in, so a password inside the word "[password]" (`pass`, `a`, `[`) garbles the marker (`[[password]word]`); no password shown. Skip the second pass when the one-line password equals the password, or replace both in one pass.
- N2: `src/lib/imapClient.js:96`: the connection log replaces only the password as sent (any letter case), not its one-line form as `loginError` also does, though its comment says "as in loginError"; the login path doesn't reach that listener.
