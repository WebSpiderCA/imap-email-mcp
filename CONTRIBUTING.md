# Contributing

Pull requests are welcome. For anything larger than a fix, open a draft pull request with the idea first, so that no work is
wasted. A security problem is reported privately: see [SECURITY.md](SECURITY.md).

How the server is built, and what it must protect, is in [docs/architecture.md](docs/architecture.md).

## Setting up

You need Git and Node.js 22.22.1 or later. No mail account is needed. The server itself runs on 22.18: lint-staged, which the Git
hook below runs, asks for more.

```bash
git clone https://github.com/WebSpiderCA/imap-email-mcp.git
cd imap-email-mcp
npm ci
npm test
```

`npm ci` also builds `dist/` and sets up the Git hook that formats and lints the files you commit.

## The scripts

| Command                    | What it does                                                                 |
| -------------------------- | ---------------------------------------------------------------------------- |
| `npm test`                 | Every test that needs no Docker, against `src/`. About a minute              |
| `npm run lint`             | ESLint; `npm run lint:fix` also fixes what it can                            |
| `npm run format:check`     | Whether Prettier would change a file; `npm run format` changes it            |
| `npm run typecheck`        | The type check of `src/` and the tests, without building                     |
| `npm run build`            | ESLint, then `dist/` built anew from `src/` with `tsc`                       |
| `npm run docs:tools`       | Writes `docs/reference/tools.md` from the tool definitions                   |
| `npm run docs:check`       | Whether that file is what the tool definitions give                          |
| `npm run docs:api`         | Writes the API reference to `docs/api/`, from the comments in `src/`         |
| `npm run docs:sizes`       | Prints the sizes that `docs/guide/saving-tokens.md` gives, measured anew     |
| `npm run dev`              | The server from `src/`: Node runs the TypeScript itself, so nothing is built |
| `npm start`                | The server from `dist/`                                                      |
| `npm run test:integration` | The tests against real mail servers, which must be running (below)           |

`npm run dev` and `npm start` read their settings from environment variables, as the
[configuration reference](docs/reference/configuration.md) lists them. Without them they say what is missing and stop.

## Before you open a pull request

These must pass. [CI](.github/workflows/ci.yml) runs them too: the tests, the build and the audit on Linux and Windows with
Node 22, 24 and 26, the others once on Linux.

```bash
npm test
npm run format:check
npm run lint
npm run typecheck
npm run build
npm run docs:check
npm run docs:api
npm audit --omit=dev
```

`npm audit` also fails when the registry gives no answer (`audit endpoint returned an error`): run it again. CI does so by itself.

After a change to a tool's description, arguments or result, run `npm run docs:tools` and commit
[the tool reference](docs/reference/tools.md) with it. A new message that stops the server at startup, or a changed message that
[Troubleshooting](docs/guide/troubleshooting.md) quotes, goes on that page as it is printed: `npm test` compares the two.

CI also runs the startup tests against the built server, the tests against real mail servers, and a coverage check that fails
below 99% of lines, 92% of branches or 99% of functions. [CodeQL](.github/workflows/codeql.yml) scans the code.

`npm run lint` also checks the comments in `src/`: every class, type and method has one, and every function that is declared or is the
value of a variable or a property, inside another function too. It describes each parameter (`@param name What`; one for a
destructured parameter as a whole) and the result (`@return`). A small helper, whose body is one expression or at most four
statements, may have a one-line comment without them. A function that stands anywhere else, such as a callback, needs none.
`npm run docs:api` makes pages from the comments of what each module exports; it fails for a link that leads nowhere. CI keeps
the pages with its run as `api-reference`.

After a change in [`plugin/`](plugin), the Claude Code plugin, or in `.claude-plugin/`, which lists it, also run
`claude plugin validate ./plugin --strict` and `claude plugin validate . --strict`. CI doesn't have that command.

## The tests

The tests are in [`test/`](test), split as the code is, and use Node's own test runner. They are
TypeScript, which Node runs as it is. `npm test` fails for a test in JavaScript, since its pattern would leave it out.

**With the mocks (`npm test`).** The tests call the tools through an MCP client in the same process, connected to a mock IMAP
server ([hoodiecrow-imap](https://github.com/postalsys/hoodiecrow-imap)) and an SMTP server that keeps what it receives. No real
mailbox is touched. The helpers are in [`test/support/`](test/support): `mcp.ts` (the client, and `call`) and `mocks.ts` (the
servers and their mail).

Many tests run once for each of two mailbox layouts, `LAYOUTS` in [`mocks.ts`](test/support/mocks.ts):

- `gmail` has MOVE, UIDPLUS and marked special folders;
- `plain` has none of them, so moving copies and flags, and folders are found by their names.

A change to moving, deleting, drafts or sending must hold in both.

**When something goes wrong.** `thingsgowrong.test.ts` makes a call for each way that each tool works, and lets one thing go wrong at each step of it: the
connection is lost, the server refuses or asks to wait, the email is gone. The answer must say what was really done. A new tool, or a new way that one works, needs
a call in [`faultCases.ts`](test/support/faultCases.ts); the test fails for a tool without one, but can't know of a new way. `oddfolders.test.ts` does the same with unusual folders. Both have
a list, `KNOWN`, of what is still wrong: a fix takes its lines out.

To run one file, or the tests whose title matches:

```bash
node --test --import ./test/support/nodelay.ts test/organise.test.ts
node --test --import ./test/support/nodelay.ts --test-name-pattern "rejects UID ranges" test/tools.test.ts
```

`nodelay.ts` only makes the mock connections faster: without it the tests take much longer on Linux. A few tests are skipped on Windows, which has no file modes, and a few
others run only there. On Windows `npm test` also writes test credentials with names of their own to Credential Manager, and
deletes them. On other systems the credential store is a stand-in.

To test the built server's start instead of the sources', name it in `IMAP_MCP_ENTRY` (Bash):

```bash
npm run build
IMAP_MCP_ENTRY=dist/index.js node --test --import ./test/support/nodelay.ts test/entry.test.ts
```

**With real servers.** Two Dovecots, one with MOVE and UIDPLUS and one that lists neither, and Mailpit for SMTP run in Docker, on
this computer only. The tests refuse any other host. You need Docker, Bash, openssl and curl:

```bash
bash test/integration/servers.sh up
npm run test:integration
bash test/integration/servers.sh down
```

`up` makes a certificate and passwords that are good for nothing else, and `down` removes them with the servers. When a test
fails, `bash test/integration/servers.sh logs` prints what each server saw.

## The code

[AGENTS.md](AGENTS.md) is the coding standard. In short: strict TypeScript without `any`, an explicit return type and JSDoc on
every function, named constants, and errors that say what is wrong and how to fix it. Where this project differs from it:

- `tsc` builds, not esbuild, and Node runs the sources in development, not tsx. So imports name the `.ts` file.
- The settings are environment variables: there are no command-line options.
- Only [`logger.ts`](src/lib/logger.ts) prints, and only to stderr, since stdout carries the protocol.

Some rules keep a user's mailbox safe. A change that breaks one isn't merged:

- A UID from a call goes through `parseUid`. No range and no `*` reaches a command that changes messages.
- Nothing expunges a message other than the one named.
- Messages are built by nodemailer's MailComposer. Headers are never put together by hand, and an address is never read out of a
  display name.
- Sending, permanent delete and attachments exist only where their setting allows them.
- Reading opens a folder read-only.
- An email's content never chooses a path, a recipient or an action. A reply's own recipients are the one exception, and the
  result says where it goes.
- No password reaches a result, an error or the log.
- A loop over what a server sends has an upper bound.

A new dependency needs a reason in the pull request.

## Commits and pull requests

- Work on a branch, and open the pull request against `main`, unless a plan in [`docs/backlog/`](docs/backlog) names another
  branch.
- One subject per pull request.
- The first line of a commit says what changes. For an item of a backlog plan it starts with the item's number:
  `B66: a lock for a state folder shared by several processes`.
- The description says what changes for a user, why, and how you tested it.
- A new behaviour has a test that fails without the change. Run it against the old code once, to see that it does.
- What a user notices goes in [CHANGELOG.md](CHANGELOG.md), under `[Unreleased]`, and in the page of the
  [guide](docs/guide/index.md) or the [reference](docs/reference/configuration.md) that describes it. The README changes only when
  what it says does. Leave
  the version number alone.
- No passwords, real addresses or real mail in code, tests, commits or comments.

## How a change is reviewed

1. CI must be green.
2. A change to the code is read by a reviewer other than its author. For the items of a backlog plan that has been an AI model.
   It reads the whole change once.
3. Each finding is checked against the code before anything is changed, since a finding can be wrong. It is then fixed, small
   remarks too, or answered with the reason why not.
4. The fixes are checked again. From here on only two things are changed: a **defect** (the code does the wrong thing, or a test
   passes when what it tests is broken) and a check that fails. A remark on wording or a rare case is written down in one line in
   the plan, under `Leftover nits`, and nothing is changed for it.
5. The review ends when no defect and no failing check is left. After five checks of the fixes it stops, and a maintainer
   decides about what is still open.
6. A maintainer merges.

- **The leftover nits** of a version are fixed together, in one pull request at its end.
- **A second reviewer,** when there is one, reads a version once, after the first. Its defects are fixed together, and its
  remarks join the leftover nits.
- **What moves, copies, deletes or sends email** is also read once by a reviewer of another kind, after the first has approved it. Each of its
  findings is checked like the first one's. The checks of those fixes count with the others: there are no extra rounds.
- **The same fix in several versions** is reviewed in one of them. The tests of each version cover it in the others.
- **On the pull request** is one comment with the state of the review, changed as it goes on, not one for each round.

For an item of a plan, its file in [`docs/backlog/specs/`](docs/backlog/specs) keeps the findings and what became of them.

## The live smoke test

The tests use mock mail servers, and CI a real Dovecot. `npm run smoke` tries every tool against a real mailbox, as a client would.
Run it before each release, on Gmail and on another provider. It never runs in CI.

Give it the account's settings in the environment, as the server takes them, and name the account: `default` when only one is
configured. In PowerShell, with a [saved credential](docs/guide/getting-started.md#3-save-the-password):

```powershell
npm run build
$env:IMAP_HOST = "imap.example.com"
$env:IMAP_USER = "you@example.com"
$env:IMAP_PASSWORD_CREDENTIAL = "imap-email-mcp"
$env:SMOKE_ACCOUNT = "default"
npm run smoke
```

- **What it changes:** it makes two folders called `imap-email-mcp-smoke-` and the time, writes five emails of its own into them, and makes
  one draft. At the end those go to Trash, and the two folders are deleted if they are empty. Your own emails are only read.
- **How it keeps to its own:** before it gives a tool a folder, a draft or an email, it looks with a connection of its own whether that is
  the test's. An email is the test's by its Message-ID and its whole subject, so an answer to one is left alone. A draft is sent only when it
  is the one that was just saved, and is addressed to the account alone. What it can't see beforehand is a tool that takes another folder or email than it was told. So run `npm test` first.
- **`SMOKE_SEND=true`** also sends two emails, to the account's own address only, and moves them to Trash once they arrived.
- **`SMOKE_KEEP_FOLDERS=true`** leaves the two empty folders.
- **The output** has a line for each check, without addresses or anything from an email, so it can go into a pull request. Of an error it
  gives only the kind, its code, and the settings that it names: call the tool in your client to read its words. The exit code is 1 when a check
  failed. What couldn't be cleaned up is in a line of its own, and the last line has the word that is in the subject of every email of the test.

## How a release is made

A maintainer pushes a tag such as `v1.2.3`. That runs [the release workflow](.github/workflows/release.yml), which:

1. checks that the tag is the version in `package.json`, is on `main`, and has a dated section in the changelog;
2. runs the tests, packs the package once, and installs and starts that tarball;
3. builds the installer for Claude Desktop from that tarball ([`build-installer.js`](scripts/build-installer.js)), unpacks it and starts its server;
4. attests both files, and makes the GitHub Release with them and with the changelog's section as its text.

Before the tag, install the `.mcpb` file by hand in Claude Desktop on Windows, and on macOS if you can: the dry run keeps it as the artifact
`installer`. No test does that. Also run the [live smoke test](#the-live-smoke-test).

Nothing goes to npm yet: `"private": true` in `package.json` says so, to the workflow and to npm itself, which refuses to publish such a
package. Once that line is taken out (planned), the workflow first publishes the tarball to npm, after a maintainer has
approved it in the GitHub environment `npm`, and makes the GitHub Release only if that worked.

The README, the guide and the plugin start the server from the release's address, which has the version in it. So a new version
in `package.json` needs the new address in all of them: `npm test` names each one that was forgotten.

A run started by hand, or by a push that changes the workflow, its scripts or `package.json`, is a dry run: it does the first three steps and
publishes nothing. To see the text of a release:

```bash
node scripts/changelog-section.js 2.3.0 v2.3.0
```
