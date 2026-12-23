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
`compose`, `organise` and `login.test.js`. `npm run test:integration` runs them, one file at a time, each test bounded at 60
seconds. CI's job is `integration` in `ci.yml`.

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

**For B72**, how to run them: with Docker, bash and openssl, `bash test/integration/servers.sh up`, `npm run
test:integration` (Node 22.19 or later), then `bash test/integration/servers.sh down`.

**Open questions:** none. **B63b** (point 5, coverage) is still to do.

## Review

(Filled in by the review stage.)
