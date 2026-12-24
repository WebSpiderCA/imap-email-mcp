# B63: tests against real servers, and a coverage floor

**Size:** L; two PRs (B63a the servers, B63b coverage). **Decisions:** D29, D35.

## Goal

The mock servers show the code does what we think servers want. Dovecot and Mailpit show what real ones do. A coverage
floor stops the tested share from falling unnoticed.

## What to build

1. `test/integration/`: its own npm script (`test:integration`), not part of `npm test`, so the gate's "none skipped" holds
   on a machine without Docker.
2. A Linux CI job that starts both servers with `docker run` in a step after checkout, images pinned by digest, then waits
   for their ports with a bound. (GitHub's `services:` start before the checkout, so they can't mount our config.)
3. Dovecot: TLS on 993 with a certificate made in the job, STARTTLS on 143, two users, special-use folders, UIDPLUS, MOVE and
   SORT. Mailpit: STARTTLS and a login, its HTTP API to read what arrived.
4. Tests, through the MCP client as the others are: listing, search (every criterion, `all_folders`), threads, a draft
   created, updated and sent, a reply that sets `\Answered`, Bcc absent from what Mailpit received, move, mark, delete to
   Trash, permanent delete with UID EXPUNGE leaving other `\Deleted` messages alone, attachments both ways, two accounts,
   `new_only` across calls, a wrong password, an untrusted certificate refused.
5. Coverage: Node's own (`--experimental-test-coverage`) over `src/`, printed in the job's summary, with
   `--test-coverage-lines`, `-branches` and `-functions` at the measured figures rounded down.

## Traps

- **Nothing may reach a real mailbox:** hosts are fixed to localhost in the helper, which refuses any other.
- A bug these tests find is recorded and gets its own item, unless it is a safety rule being broken: then stop and report.
- Without UIDPLUS or MOVE the server takes other paths: run the delete and move tests against a second Dovecot config with
  those turned off, if Dovecot allows it; else say so.
- Coverage differs by Node version and platform (the POSIX-only tests): enforce it in one job only.
- The passwords in the job are throwaway values made there, never secrets of the repository.

## Proof

The CI job green, and red once with a deliberate fault (for example a folder-wide EXPUNGE in a scratch branch). The job's
time in the PR; keep it under five minutes.

## Docs

`CONTRIBUTING.md` comes in B72: note there how to run them with Docker. CHANGELOG: one line, development only.

## Open questions

None.

## Step 0

### B63a (points 1 to 4: the servers and their tests)

**Nothing under `src/` changed, and the real servers showed no bug.** Every tool did against Dovecot and Mailpit what it
does against the mocks. No safety rule was broken.

**Files.** `test/integration/servers.sh` makes the certificate and passwords and starts, logs and removes the servers;
`test/integration/dovecot/` has their configuration; `servers.js` is the tests' support; the tests are `read`,
`compose`, `organise` and `login.test.js`. `npm run test:integration` runs them, one file at a time, each test, and
each file, bounded at 60 seconds. CI's job is `integration` in `ci.yml`.

**What differs from the text above:**
- **Ports.** Dovecot's image runs without root and listens on 31993 (TLS) and 31143 (STARTTLS), not 993 and 143. They are
  published on 127.0.0.1 only, as 10993 and 10143.
- **The second Dovecot** (`basic.conf`) lists no UIDPLUS, MOVE or SPECIAL-USE, and keeps its folders under `INBOX.` with `.`
  between names, as cPanel hosts do. Turning them off changes only what it lists: it would still take the commands, and
  still gives COPYUID and APPENDUID. A test checks what each server lists, so neither can drift into testing the other
  path.
- **Versions.** Dovecot 2.4.4 and Mailpit v1.34.1, not the newest: Dovecot 2.4.5 was two days old. The digests were read
  from Docker's registry. Dependabot doesn't update them, since they are in a script.
- **Dovecot's whole configuration is ours**, not the image's plus changes: the image turns on IMAP4rev2 and a full-text
  index, both off in Dovecot by default. So IMAP4rev2 isn't tested here.
- **Trust.** The test process adds the certificate to Node's own list. The untrusted-certificate tests start the server as
  a program of its own, which doesn't have it, and then once with `NODE_EXTRA_CA_CERTS` to show that nothing else was
  wrong. A certificate for another name is refused too (127.0.0.1 instead of localhost).
- **Bcc.** Mailpit itself writes a `Bcc` header naming the recipients that no header names, above everything it was given.
  So the test can't ask for no `Bcc` at all: it checks that this line is there, exactly, and that no other follows.
- **Dovecot delays a failed login by two seconds.** That stays, but its growing penalty for the address is off, or it
  would slow every later test.

**Localhost only.** Every test's settings go through `localConfig`, which reads the loaded config, so it sees a host however
it was set (numbered accounts and an accounts file too), and refuses any but `localhost` and `127.0.0.1`. The direct
connections have a fixed host. The refusal is tested in `test/integrationhosts.test.js`, part of `npm test`, since it needs
no server.

**On a failure** the job prints the servers' logs and each IMAP session from after the login, up to 6,000 bytes each way.
The passwords are in none of them.

**Proof.** 61 tests pass on CI in 13 seconds; the job takes 40 seconds. With `removeOne` changed to a folder-wide EXPUNGE, on a
scratch branch pushed once and deleted, [the job failed](https://github.com/WebSpiderCA/imap-email-mcp/actions/runs/51454858993):
4 of the 61, the permanent delete on the first Dovecot and the moves and the delete to Trash on the second.

**Seen, not changed:** with that fault the six `npm test` jobs never ended and were stopped at the job's 10-minute limit. A
mock test waits for something the fault prevents, and `npm test` has no `--test-timeout`.

**For B72**, how to run them: with Docker, bash, openssl and curl, `bash test/integration/servers.sh up`, `npm run
test:integration` (Node 22.19 or later), then `bash test/integration/servers.sh down`.

**Open questions:** none.

### B63b (point 5: coverage; and a time limit for the tests)

**Nothing under `src/` changed.** A new CI job, `coverage` in `ci.yml` (Linux, Node 24), runs `npm test`'s tests once more
with Node's own coverage and puts the table in the job's summary. `npm test` has no floor: the figures differ by platform.

| | Measured in that job | Floor | On Windows, Node 22 |
|---|---|---|---|
| Lines | 99.32% | 99 | 99.33% |
| Branches | 92.91% | 92 | 93.25% |
| Functions | 99.10% | 99 | 99.10% |

- **The figures move a little between runs of the same code:** V8 reports a few branches differently from run to run, in
  `attachments.ts`, `config.ts` and `move.ts`. Three runs of the CI job gave
  lines 99.32, 99.34, 99.34; branches 92.91, 92.93, 93.01; functions 99.10 each time, as in six runs on Windows. So 93 for
  branches would fail some runs, and 92 doesn't. Functions have no room: 659 of 665 run, so one
  new untested function fails the job. Branches have room for about 33 of 3,671, lines for about 45 of 14,184.
- **What a line counts.** Node counts every line of a file that isn't inside code that never ran, comments and types
  included. These files have long comments, so the line figure flatters; the branch figure says more.
- **Lowest:** by branches, `checkState.ts` (78.83%), `send.ts` (85.88%), `attachments.ts` (89.32%), `signatureFile.ts`
  (89.47%), `messageParts.ts` (89.62%); by lines, `index.ts` (96.00%) and `checkState.ts` (96.22%).
- **Not run there:** mostly what follows a failure the tests don't cause. `checkState.ts`: a state file that can't be written
  or renamed. `send.ts`: the folder's UIDVALIDITY changed, or the message gone, before `\Answered` is set. `index.ts`: an
  attachment folder that can't be made, and the last catch. No test was written to raise a number.
- **Not in the table:** `src/types/index.ts`, which is only types. Node lists only files a test loaded; a new module that
  `index.ts` imports, directly or not, is loaded by the startup tests, so it is counted.
- **The tests that start the server as a child process count.** Node gives the child its coverage folder by itself, they
  run the same `src/`, and without them `index.ts` isn't in the table at all. A child that is killed writes nothing; the tests
  only kill one that is still running after 60 seconds.
- **Not counted:** the real-server tests (another job), and `dist/`.
- **The job also needs a test that passed:** with a pattern that finds no file, Node reports 100% and exits 0.

**Time limit.** `npm test`, the `dist` job's tests and this job have `--test-timeout=120000`; `test:integration` had its 60
seconds already (B63a; its slowest file takes 6). Node applies it to each test and to each file as a whole. The slowest file
in five CI runs was `credentials.test.js` on Windows, about 26 seconds.

**The hang B63a saw** wasn't a wait. "A server that refuses to flag messages \Deleted" in `organise.test.js` closed its mock
server in its last lines, which a failed check skips; the listening server then kept the file's process alive for good.
Four more tests had the same shape (one more in `organise`, and one each in `drafts`, `read` and `tools`). All five now close in
`t.after`, which runs either way.

**Proof.**
- [A CI run](https://github.com/WebSpiderCA/imap-email-mcp/actions/runs/51483433588) with the branch floor at 93, above the
  figure: 866 tests passed, none failed, and the job failed on the floor.
- The job's own script, locally, with failing tests and the floors met: it fails, and the table is still written.
- With the folder-wide EXPUNGE in `removeOne`, locally: before, `organise.test.js` ran until its time limit; now all of
  `npm test` ends in 18 seconds with 31 failures and no timeout.
- A failure put into each of the other four tests: before, each file ran until its limit; now each ends in 2 to 8 seconds.

**Open questions:** none.

## Review

### B63a review (PR #77), step 1

omp on 5defff4: no defect; two low findings and five nits. It ran in 10 minutes for $0.04 and couldn't run these tests (no
Docker there). The rows marked "own" are the review stage's own reading. The digests were checked with Docker Hub: each
is the version its comment names. The fault run's log holds no password, masked or not.

| Finding | Outcome |
|---|---|
| own, defect: the job passed when no test ran: `node --test` with a pattern that finds no file exits 0 | Fixed: the step also needs a summary with tests that passed. Tried with no file, a passing test and a failing one |
| own, defect: `unanswered`'s test passed with the `\Answered` criterion gone: no message in that INBOX had the flag | Fixed: a test on Projects, which has one |
| own, nit: `body`'s test passed if the search took headers in | Fixed: a word that is only in a header isn't found by `body` |
| own, nit: the wait for Mailpit's HTTP was 60 seconds for each of 21 tries | Fixed: 5 seconds a try, 60 in all |
| Low: `servers.sh` and Node could choose different temporary folders | Fixed: TMPDIR, TMP, TEMP, then /tmp in both |
| Low: `down` and `logs` could remove `tls/` or a file with one of our names from a folder `up` didn't make | Fixed: `up` leaves a marker, and nothing is removed from a folder without it |
| Nit: the private key is readable by all (0644) | By design: the servers' users in the containers must read it, its folder is 0700, and it is good for two days and `localhost` only |
| Nit: B72's text leaves out curl | Fixed |
| Nit: SMTP with a certificate for another name wasn't tested | Fixed |
| Nit: the guard's tests had no other SMTP host in a numbered account or an accounts file | Fixed: both |
| Nit: the job never removes the servers | Fixed: a last step runs `down`, which also shows that it works |

Fix check 1 of 8e41b1a: no defect, nothing new; one nit left over. CI ran 63 tests against the servers, all passing. omp took 4
minutes and $0.02. **Confirmed.**

#### Leftover nits (fix check 1)

- `test/integration/servers.sh:23` and `servers.js:21`: on Windows, Node ignores TMPDIR and takes TEMP before TMP, so the
  two defaults differ when TMPDIR is set there or TEMP and TMP differ. `servers.js` could use the script's own chain.

### B63b review (PR #78), step 1

omp on cd60149: no defect; three nits. It ran in 4 and a half minutes for $0.03. The rows marked "own" are the review
stage's own reading. The job's script was run locally with a failing test, a file that never ends, no matching file and
figures under the floor: it failed each time. With the real files it passed (99.33, 93.14, 99.10).

| Finding | Outcome |
|---|---|
| own, low: one more test with the hang's shape: "received/ replaced by a junction" in `attachments.test.js` had two checks between starting its mock server and its `try` | Fixed: the server closes in `t.after`, set right after it starts. With the second check made to fail, the file ran until its time limit before (30 seconds in the trial) and now ends in 1 |
| own, nit: two tests in `tools.test.js` closed a client in their last lines. It holds nothing open, so a failure didn't hang | Fixed: `t.after` |
| own, nit: this spec said one or two untested functions fail the job | Fixed: it is one, and the cause of the moving figures is named |
| Nit: the coverage job repeats `npm test`'s command, and a change to one can miss the other | A comment in `ci.yml` says to change both. Node reads no option after the file pattern, so `npm test -- <flags>` can't be used |
| Nit: `t.after` is set after both the server and the client are made, and closes both | By design: the client is made in this process and connects to nothing, and the tests' `try`/`finally` blocks have the same order. The time limit covers the rest |
| Nit: when `npm ci` fails, the summary step fails too, on the missing log | Fixed: it ends quietly without a log |

Fix check 1 of 173b2af: no defect, nothing new, no nit left over. omp took 2 minutes and $0.01. **Confirmed.**
