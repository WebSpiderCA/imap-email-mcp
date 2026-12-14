# B18: Dependencies and Linux CI speed (D39, D40)

## Goal

2.3's first PR, on the old layout (before B19's move): every direct dependency at its latest release within its
major version and the GitHub Actions pins current (D39); and the experiment that should bring Linux CI from about 10
minutes a job to near Windows's 1–2 (D40). One PR, branch `b18-deps-ci-speed` off `backlog-v2.3`, against
`backlog-v2.3`. The version stays 2.2.0.

## Step 0

Checked 2026-12-14 against `backlog-v2.3` (dce3bff).

**Dependencies.** `npm outdated`: imapflow 2.12.2 → 2.12.4, mailparser 3.15.4 → 3.15.5, nodemailer 10.6.6 → 10.6.7,
smtp-server 3.21.11 → 3.21.12 (dev), all within the major version; `@modelcontextprotocol/sdk` 1.32.2 and
`hoodiecrow-imap` 3.3.1 are at their latest. No major bump. Changelogs read (each package's `CHANGELOG.md` and the
upstream fix commits):

- imapflow 2.12.3: a selected session hears of a new message (untagged EXISTS) before a repeated UID FETCH; touches
  `download()` only in timing. 2.12.4 (e8a587a): three quadratic regular expressions replaced by linear scans, in
  `download()`/`downloadMany()`'s Content-Transfer-Encoding comment strip, the AUTH=LOGIN prompt and
  `formatMessageResponse`'s `.fields` cut. Same results for any input; `server.js` uses `download()` for attachments
  (`server.js:1401`). Nothing in the search compiler or `normalizePath`.
- nodemailer 10.6.7 (37a4601, GHSA-2rr7-3r8j-j22f, GHSA-7j7x-qp4q-rwj3): `addressparser` names no mailbox in an entry
  holding a second `@` after the mailbox (e.g. `user@evil.com<U+00A0>@company.com`), and reads CFWS around a
  local-part dot as obs-local-part. `server.js` uses `addressparser` on `EMAIL_FROM` and the reply-all `to`/`cc`
  lists (`server.js:3246`, `3272`, `3295`, `3772`): such an entry now drops out instead of naming the first mailbox,
  which is the safer reading. The other two fixes are in `fetch` (cookies) and the types. No change to header
  folding or MailComposer.
- mailparser 3.15.5 and smtp-server 3.21.12: "update dependencies" only (mailparser now takes nodemailer 10.6.7 and
  linkify-it 6.1.1).
- `npm audit --omit=dev`: 0. The full `npm audit` still lists 3 moderate in dev only, all in `hoodiecrow-imap`'s own
  nested nodemailer and smtp-server (old copies it pins); its only "fix" is `--force` to hoodiecrow-imap 2.1.0, a
  downgrade, so it stays. Unchanged by this item.
- **Actions:** `actions/checkout` v7.0.1 (latest release, 2026-07-20) and `actions/setup-node` v7.2.0 (latest,
  2026-12-02) are already the pins; both tags are lightweight and resolve to the pinned commits (3d3c42e…, 8fccf15…).
  No change to the pins.

**Where the sockets are (correcting this spec's design).** The tests do not run the server in a child process:
`connectMcp` (`test/server.test.js:254`) creates the server in the test process and links it to the client with
`InMemoryTransport`. imapflow, nodemailer and the mocks all open their sockets in the test file's process. The only
spawned `index.js` processes (`test/server.test.js:4418`, `4437`, `7404` at B18's head, after its review fix;
`test/credentials.test.js:402`, `418`; since B19 the spawns are in `test/attachments.test.js`, `test/config.test.js`
and `test/credentials.test.js`, of `src/index.js`, and B21 added one in `test/accounts.test.js`) check startup
messages and exit codes and open
no IMAP or SMTP connection. So the preload is needed only in the test processes, by `--import` in `npm test`; no
`NODE_OPTIONS` or `execArgv` for the spawned server. `node --test` passes `--import` on to each test file's process
(checked: the file's `process.execArgv` is `["--import","./test/support/nodelay.js"]`).

**The module** (`test/support/nodelay.js`): client sockets through the `net.client.socket` diagnostics channel
(published when `connect` is called, before the socket has a handle; Node keeps the setting and applies it on connect), server sockets by setting a server's
`noDelay` (`net.createServer`'s option) as it starts listening, so each accepted socket has it before `connection` is
emitted. The `net.server.socket` channel was tried first: on Node 22 it is published after `connection`, too late for
a greeting written in the handler. A scratch test showed both ends `noDelay` with the preload and neither without.

**CI, before and after** (run 49237585762 at 83bbb16, dependencies only; run 49239234471 at 3bd2e37, with the module;
job time from the API's start and end; `npm test`'s `duration_ms`):

| Job | Before: job / tests | After: job / tests |
|---|---|---|
| ubuntu, Node 22 | 617 s / 608 s | 57 s / 45 s |
| ubuntu, Node 24 | 603 s / 594 s | 44 s / 35 s |
| ubuntu, Node 26 | 613 s / 602 s | 45 s / 34 s |
| windows, Node 22 | 89 s / 57 s | 77 s / 50 s |
| windows, Node 24 | 77 s / 47 s | 76 s / 47 s |
| windows, Node 26 | 76 s / 43 s | 80 s / 46 s |

Five slowest tests on Linux (Node 22) before: "refuses a path, a hidden or device name…" 22.0 s, "a 102-message chain
from its root…" 21.2 s, "1,200 replies to the start message…" 10.3 s, "the header path: a root with 1,001 replies…"
9.4 s, "searches at most 100 folders…" 8.4 s. After: "1,200 replies…" 5.3 s, "the header path…" 4.3 s, "600 replies
with new subjects…" 2.6 s, "index.js names a switch…" 1.1 s, "the Proton match (D17)…" 1.0 s. On Windows the five
slowest are the same before and after (the credential-store and `index.js` startup tests, "1,200 replies…", "the
header path…"), within a second.

**Decision:** Linux fell from about 10 minutes a job to under a minute, now faster than Windows, so Nagle's algorithm
with delayed ACK on loopback was the cause. The module stays and `timeout-minutes` goes back to 10. Windows is
unchanged, as expected (its loopback does not delay ACKs that way). The server's own sockets are untouched (D40);
whether real users see a delay over a real network stays a separate question.

## Dependencies (D39)

- `npm outdated` on the day. On 2026-12-14: imapflow 2.12.2 → 2.12.4, mailparser 3.15.4 → 3.15.5, nodemailer
  10.6.6 → 10.6.7, smtp-server 3.21.11 → 3.21.12 (dev). Update each to its latest within its major version: the
  `package.json` range's floor raised to the new version (as today's ranges are written), `npm install`, the lock
  file committed. Read each package's changelog between the two versions and list in Step 0 anything that touches
  behaviour this server relies on (imapflow's search compiler and `normalizePath`, nodemailer's header folding and
  MailComposer, mailparser's part handling). A major bump only if the changelog is read and the tests are green;
  none is expected — if one is the only fix for a reported vulnerability, say so in Step 0.
- `hoodiecrow-imap` is at its latest (3.3.1); check again on the day.
- `.github/workflows/ci.yml`: `actions/checkout` and `actions/setup-node` to their latest releases, pinned by full
  commit hash with the version in the comment, as today. Get the hashes from the releases' tags
  (`gh api repos/actions/checkout/git/ref/tags/<tag>`, dereferencing an annotated tag to its commit).
- Gate: `npm test`, `npm audit --omit=dev` (0), CI green on all six jobs. A `CHANGELOG.md` line under a new
  `## Unreleased` heading (the 2.3 sweep turns it into `## 2.3.0`): the versions updated.

## Linux CI speed (D40)

The measurement so far: on PR #24's run 49214386804 (Node 22) the tests took 548 s on Linux and 39 s on Windows,
every IMAP and SMTP test 10–14 times slower on Linux. The likely cause: Nagle's algorithm with Linux's delayed ACK
(about 40 ms) on loopback; nothing in the mocks, imapflow or nodemailer sets `TCP_NODELAY`. The tests already use
`127.0.0.1`.

- **Where the sockets are:** the mocks (hoodiecrow-imap, smtp-server) run in the test process; the server under test
  runs in a **child process** the MCP client spawns (`index.js`), and its imapflow and nodemailer sockets live there.
  The experiment must reach both: a test-only module (e.g. `test/support/nodelay.js`) that sets `noDelay` on every
  socket created in its process, client and server side, loaded with `--import` in the test process (`npm test`'s
  `node --test --import …`; check that `node --test` passes it to its test-file subprocesses) and in the spawned
  server (the `NODE_OPTIONS` or `execArgv` the tests already control when they spawn it — test-only; no change to
  `index.js`, `server.js` or `credentials.js`).
- **Measure:** first a run with only the dependency update (the before), then with the module (the after). Record
  per OS and Node version: the job time and `npm test`'s `duration_ms`, and the five slowest tests before and after.
- **Decide:** if Linux falls to within about twice Windows's time, keep the module, lower `timeout-minutes` back to
  10, and put the table in the PR and Step 0. If not, remove the module, keep the timeout at 20, and record what was
  measured and what that rules out (then the next suspect, named in Step 0, is for a later item).
- Never change the server's own socket settings here (D40): whether real users see this delay over a real network is
  a separate question.

## Tests

No new behaviour, so no failing-first test. The gate is the existing suite, green on all six CI jobs, before and
after the experiment.

## Docs

`CHANGELOG.md` `## Unreleased`; README only if a version it names changed. `docs/backlog/PLAN-2.3.md`: B18's Status
cell to `PR #<n>`.

## Review

### B18 review (PR #27), step 2

omp review of f7bb5d9: 2026-12-14 01:00:07 to 01:09:41 (9 min 34 s), 45,294 input, 71,933 output (61,906
reasoning) and 3,159,424 cache-read tokens, $0.0349. Verdict: no blocking issue; one risk, three nits, two notes.

| Finding | Outcome |
|---|---|
| 1. `timeout-minutes: 10` is below the unoptimised Linux time, so a preload that silently stops working shows as a timeout | The 10 minutes is the spec's decision (D40). Fixed the other half: a guard test, "npm test turns off Nagle's algorithm on both ends of a loopback connection" (`test/server.test.js`), checks both ends of a loopback connection; it fails with a no-op preload and is skipped when the tests run without `npm test`'s `--import` |
| 2. Step 0's list of spawned `index.js` processes misses `test/credentials.test.js:402`, `418` | Fixed (the conclusion stands: they open no IMAP or SMTP connection) |
| 3. "Published at creation": Node publishes `net.client.socket` in `connect()` | Confirmed on Node 22.22.3; fixed in `test/support/nodelay.js` and Step 0 |
| 4. The changelog's imapflow note leaves out the AUTH=LOGIN prompt, and "FETCH keys" is loose | Fixed: the three linear scans named |
| 5. The preload applies only through `npm test` | By design (the spec loads it with `--import` in `npm test`); the README's Development section now says so and what a direct `node --test` run gives up |
| 6. nodemailer 10.6.7's `addressparser` change is untested | Fixed: "EMAIL_FROM with a second @ after the mailbox names no address" (`test/server.test.js`, configuration) pins it through `ownAddresses` (`envelopeSender` uses the same parse); with nodemailer 10.6.6 it fails (`me@evil.example` taken) |

Gate after the fixes (534f75b): `npm test` 496 tests, 494 pass, 0 fail, 2 skipped (POSIX-only, Windows); `npm audit
--omit=dev` 0 vulnerabilities; `node --check` test/server.test.js, test/support/nodelay.js ok. CI run 49242086851
green on all six jobs; the guard test runs on each.

### B18 review (PR #27), fix check 1

omp fix check 1 of 534f75b: 2026-12-14 01:15:12 to 01:19:50 (4 min 38 s), 20,121 input / 33,550 output (28,322
reasoning) / 779,648 cache-read tokens, $0.0141. Verdict: findings 1-6 addressed, no defect in the fix commit; no
defect, no failing gate: **confirmed**. omp total for B18: 14 min 12 s, $0.0490.

#### Leftover nits (fix check 1)

- N1: `docs/backlog/specs/B18-deps-ci-speed.md:42`: Step 0 still cites `test/server.test.js:4382`, `4401`, `7368`;
  the fix commit moved those spawns to `4418`, `4437`, `7404` (B19's split will move them again).
- N2: `test/server.test.js:2600`: the guard test reads Node's internal `kSetNoDelay` symbol (green on Node 22, 24 and
  26 in CI) and is skipped, not failed, if `--import` stops reaching the test file's process.
- N3: PR #27's description says 494 tests; there are 496 since 534f75b.
