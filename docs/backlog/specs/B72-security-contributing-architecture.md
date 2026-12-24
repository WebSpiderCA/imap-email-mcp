# B72: SECURITY.md, CONTRIBUTING.md and the architecture document

**Size:** M. **Decision:** D29. Documentation only, so no code review is needed (the owner, 2026-12-17); check each claim
against the code.

## What to write

1. **`SECURITY.md`:** the supported versions, how to report a problem privately (GitHub's private reporting), what happens
   next, what counts as a vulnerability here, and what doesn't (the operator turning a safety setting off).
2. **`CONTRIBUTING.md`:** set-up, the scripts, the gates, how the tests work (the mocks, both layouts, the real servers with
   Docker), the coding standard in short with a link to `AGENTS.md`, commit and PR form, how a change is reviewed.
3. **`docs/architecture.md`:**
   - the modules and which may use which, with one diagram (Mermaid, so GitHub shows it);
   - the path of one call: arguments, validation, account, connection, result;
   - **the threat model:** what is protected (the mailbox, the password, the user's files, their name as a sender); who may
     attack (the sender of an email, someone on the network, a hostile or broken mail server, another local user, a misled
     assistant); for each attack the measure that stops it, the file that holds it and the test that proves it; then what is
     **not** covered.

## Rules

- Every claim names a file or a test a reader can open. No claim about the future.
- Call it confinement, not "sandboxing" (D29).
- Say the limits plainly: an assistant that follows an email's instructions can still use every tool that is turned on.

## Proof

A small script checks that every path and test name the documents mention exists; run it in CI's lint job if it is short.

## Open questions

- Private reporting must be turned on in the repository's settings: the owner's part.

## Step 0

Written on 2026-12-23 on b71-release-workflow (66acb6d). Documentation only: nothing under `src/`, `test/` or
`.github/` changed.

**What differs from the text above**

- **The threat model is a list per attacker, not a table.** Each attack names two or three tests by title, and a table with
  those cells can't be read.
- **The path check isn't in CI.** It is about 40 lines, and a change to a workflow would need a review of its own. It was run
  by hand. For the nits sweep: make it a script and run it in the lint job, since a renamed test or file makes these
  documents wrong without a word.
- **The README and the CHANGELOG** got a few lines that link to the three files.
- **The order of the modules** in the diagram comes from a script that reads every `import` in `src/`: 35 files, no import
  upwards, no cycle, type-only imports left out. Nothing in CI holds it.
- **Issues are turned off in the repository**, so SECURITY.md and CONTRIBUTING.md don't mention them. `package.json`'s `bugs`
  still points at them.

**What the documents decide, for the owner to change:** only the newest release gets security fixes; no bounty and no
promised time to answer; pull requests from others are welcome.

**The open question:** private reporting is off (`gh api repos/WebSpiderCA/imap-email-mcp/private-vulnerability-reporting`
gives `{"enabled":false}` on 2026-12-23). It is SECURITY.md's only way to report, so it must be on before this reaches
`main`: Settings, then the security section, "Private vulnerability reporting", Enable.

**At the close:** SECURITY.md's table of supported versions must name 3.0.

**Proof**

- Every link, heading, file name and test title in the three files exists, by the script. Each named test was opened and
  read against what the document says of it.
- Every command in CONTRIBUTING.md ran on Windows 11 with Node 22.22, except those that need Docker, which isn't on that
  machine: `servers.sh` and, with the servers up, `npm run test:integration`. CI's `integration` job runs them.

## Review

(Filled in by the review stage.)
