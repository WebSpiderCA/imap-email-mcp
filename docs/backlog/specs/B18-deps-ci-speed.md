# B18: Dependencies and Linux CI speed (D39, D40)

## Goal

2.3's first PR, on the old layout (before B19's move): every direct dependency at its latest release within its
major version and the GitHub Actions pins current (D39); and the experiment that should bring Linux CI from about 10
minutes a job to near Windows's 1–2 (D40). One PR, branch `b18-deps-ci-speed` off `backlog-v2.3`, against
`backlog-v2.3`. The version stays 2.2.0.

## Step 0

(The build fills this in: `npm outdated` and the Actions' latest releases on the day; each changelog read; the
before and after CI times; what the experiment showed.)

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

(The review stage fills this in.)
