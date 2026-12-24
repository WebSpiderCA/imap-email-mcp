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

`npm run dev` and `npm start` read their settings from environment variables, as the README's
[Configuration](README.md#configuration) lists them. Without them they say what is missing and stop.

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

To run one file, or the tests whose title matches:

```bash
node --test --import ./test/support/nodelay.ts test/organise.test.ts
node --test --import ./test/support/nodelay.ts --test-name-pattern "rejects UID ranges" test/tools.test.ts
```

`nodelay.ts` only makes the mock connections faster. A few tests are skipped on Windows, which has no file modes, and a few
others run only there. On Windows `npm test` also writes test credentials with names of their own to Credential Manager, and
deletes them.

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
- What a user notices goes in [CHANGELOG.md](CHANGELOG.md), under `[Unreleased]`, and in the README where it describes it. Leave
  the version number alone.
- No passwords, real addresses or real mail in code, tests, commits or comments.

## How a change is reviewed

1. CI must be green.
2. A change to the code is read by a reviewer other than its author. For the items of a backlog plan that has been an AI model.
   Its findings are posted on the pull request.
3. Each finding is checked against the code before anything is changed, since a finding can be wrong. It is then fixed, or
   answered with the reason why not.
4. The fixes are checked again. What is left after that is a defect, which is fixed, or a small remark, which is written down for
   later.
5. A maintainer merges.

For an item of a plan, its file in [`docs/backlog/specs/`](docs/backlog/specs) keeps the findings and what became of them.

## Development

To change the code, start with [CONTRIBUTING.md](CONTRIBUTING.md); [docs/architecture.md](docs/architecture.md) shows how it is built.

```bash
npm install
npm test
```

The server and its tests are TypeScript: `src/` holds the sources (with the types several modules share in `src/types/`), and `tsc` builds them into `dist/` with type declarations. `npm run build` lints and rebuilds `dist/` (a lint error fails the build); `npm run typecheck` type-checks `src/` and the tests without building; `npm run docs:tools` writes `docs/reference/tools.md` from the tool definitions; run it after changing one, since CI fails when the file is out of date (`npm run docs:check`). `npm run dev` runs the server from `src/` directly (Node 22.18 and later strip the types themselves, so no build is needed), and `npm start` runs the built `dist/index.js`. `npm test` runs against `src/`; the tests that start the server as a child process start the file `IMAP_MCP_ENTRY` names instead when it is set, which is how CI tests the built `dist/index.js`.

The tests run the server against a mock IMAP server ([hoodiecrow-imap](https://github.com/postalsys/hoodiecrow-imap)) in two layouts (Gmail-style and Dovecot-style without MOVE/UIDPLUS) and a local SMTP server. No real mailbox is touched. `npm test` also loads `test/support/nodelay.ts` (`--import`), which turns off Nagle's algorithm on the tests' own sockets; without it (`node --test test/read.test.ts` directly, say) the tests still pass but run about ten times slower on Linux, and the check that the preload works is skipped.

`test/credentials.test.ts` covers the credential-store reader (`src/lib/credentials.ts`) with a stand-in for `execFile` on every OS, and `save-password.sh`'s Linux path under bash with stand-ins for `uname` and `secret-tool` (on Windows, Git for Windows' bash); on Windows it also writes uniquely named test credentials to Credential Manager (directly and through `save-password.ps1`), reads them back with the server's reader, starts `src/index.ts` with one, and deletes them.

Embedding the server (`loadConfig`, `validateConfig` and `prepareAttachments` are in `src/lib/config.ts`, `createServer` in `src/lib/server.ts`): `loadConfig` only records `IMAP_PASSWORD_CREDENTIAL` / `SMTP_PASSWORD_CREDENTIAL`; call `resolvePasswords(config)` from `src/lib/credentials.ts` between `validateConfig` and `createServer`, as `src/index.ts` does, or the server has no password; then `config.logger?.openFile()`, which makes `IMAP_LOG_FILE` and returns the problem or null (without it nothing goes to the file); then `prepareAttachments(config)`, which creates `ATTACHMENT_DIR`'s `outbox/` and `received/` and returns any problems as `validateConfig` does (`validateConfig` only checks the folder, so a startup that stops on its password creates nothing).

The code is in `src/`: `src/index.ts` is the stdio entry and the only place the pieces are put together (configuration, its checks, the stored passwords, the attachment folders, the server). `src/lib/` holds the modules, one responsibility each: `config.ts` (the environment, `IMAP_TOOLS`, the startup checks), `credentials.ts`, `validation.ts` (tool arguments), `imapClient.ts` and `smtpClient.ts` (the connections; no tool rules), `search.ts`, `thread.ts`, `message.ts`, `messageParts.ts`, `move.ts`, `compose.ts`, `send.ts`, `attachments.ts`, `logger.ts` and `logFile.ts` (the only place that prints) and a few small shared ones, and `tools/` the tools by group (`read.ts`, `drafts.ts`, `organise.ts`, `attachments.ts`, `send.ts`, and `common.ts` for what they share); `server.ts` assembles the tool list and handlers and makes the MCP server. A module imports only from modules below it (tools from the feature modules, those from the clients), never in a cycle, and exports only what another module or a test uses. The rules every change keeps: arguments are validated before anything is sent to a server; every loop over the server's data is bounded; a lost connection in a bulk operation reports the rest as `not_attempted`. `scripts/` holds the password scripts. The tests are split the same way (`test/read.test.ts`, `test/drafts.test.ts`, ..., `test/config.test.ts`, `test/credentials.test.ts`, and `test/tools.test.ts` for every tool end to end), with the mock servers and the MCP client helpers in `test/support/`.

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs the build, the tests and `npm audit --omit=dev` on every push and pull request, on Linux and Windows with Node 22, 24 and 26; the format check, ESLint (the comments in `src/` too), the type check, the build, whether the tool reference is current, and the API reference made from the comments (`npm run docs:api`); and the startup tests against the built `dist/index.js`.

A pushed tag `v1.2.3` runs [`.github/workflows/release.yml`](.github/workflows/release.yml): it checks that the tag is `package.json`'s version, on `main` and in the changelog with a date, runs the tests, packs once, installs and starts that tarball, publishes it to npm after an approval, and makes the GitHub Release. A push that changes that file, its scripts or `package.json`, or a run started by hand, is a dry run that publishes nothing. `node scripts/changelog-section.js 2.3.0 v2.3.0` prints a release's text.
