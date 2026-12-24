# B61: logging

**Size:** M. **Decision:** D29's logging part (read it whole in `PLAN-2.2.md`: it lists what may and may not be logged).

## Goal

One logger for the whole server: structured lines on stderr, never on stdout (it carries the protocol), and optionally the
same lines in a file only the user can read. No password ever, and no email content unless the user turns that on.

## What to build

1. `src/lib/logger.ts`: levels `error`, `warn`, `info`, `debug`. One line per event: ISO time, level, event name, then
   `key=value` pairs with strings quoted and control characters escaped, so a subject can't forge a line.
2. **One redactor** every line passes through: each account's passwords in every form `redactSecret` knows, and fields whose
   name matches a secret (`password`, `secret`, `token`, `key`).
3. **Email content** (bodies, HTML, quoted text, previews, attachment names and contents) is logged as
   `<content: N chars>`. Subject, From, To, Cc and Bcc may be logged (D29).
4. Settings, all off by default:
   - `IMAP_LOG_LEVEL` (default `info`; the lines on stderr today are the `info` and `error` ones);
   - `IMAP_LOG_FILE`: an absolute path; the file gets every line at the level set;
   - `IMAP_LOG_CONTENT=true`: content is logged too; the startup line warns while it is on. Passwords stay redacted.
5. Events worth a line: startup (as today), a tool call's name, account, duration and outcome (never its arguments' text),
   a connection's error, a refused login, a send and its accepted/rejected counts, a delete.
6. Every `console.error` in `src/` goes through the logger. ESLint's `no-console` then guards it.

## Rules for the file

Created with mode 0600 and `O_NOFOLLOW`; an existing one that others can write, or that isn't a plain file, is refused at
startup, as the accounts file is (AC4). It may not be inside `ATTACHMENT_DIR`. At 10 MiB it is renamed to `<name>.1`
(replacing the last one), so it can't fill a disk. A write that fails later is reported once on stderr; the tools go on.

## Traps

- The startup messages are documented and tested: keep their wording inside the new line, or keep them as plain lines.
- Two server processes may share one file: open for append, one `write` per line, and make the rotation survive the other
  process having renamed it first.
- imapflow has its own logger option: keep it off, or its lines (commands with content) bypass the redactor.
- `process.exit(0)` when the client closes the pipe stays (a recorded exception): write synchronously, or the last lines
  are lost.
- An error's `cause` (B60) is logged only through the redactor.

## Tests

- A whole session of every tool, with a password and marked content in subject, body, HTML and file names: stdout holds only
  JSON-RPC; the password appears nowhere at any setting; the content only with `IMAP_LOG_CONTENT=true`.
- A subject with a line break and a fake `level=error` makes one line. File mode (POSIX), a symlink refused, rotation.

## Docs

README and `.env.example`: the three settings. CHANGELOG `### Added`.

## Open questions

- The setting names above, and 10 MiB with one old file: Claude's defaults.

## Step 0

Checked against a5a7aad (B60's head).

- **Without the settings stderr is exactly today's.** The startup messages and the connection error stay plain lines: they
  are documented and matched on, and an MCP client may show stderr to its user. Structured lines go to the file (at `info`
  unless `IMAP_LOG_LEVEL` says otherwise), and to stderr only once `IMAP_LOG_LEVEL` is set. So the default level adds
  nothing to stderr, which differs from the spec's "default `info`". An event with a plain message has that on stderr,
  whatever the level, and its structured line in the file.
- **The plain startup messages aren't redacted.** They hold this server's words and the settings' values. Redacting them
  would change today's text for a short password (the tests use `p`) and show by its place what the password is.
- **Redaction (2).** A value is redacted, then cut, then quoted, and the finished line is redacted once more. The password
  is looked for as `redactSecret` knows it, in each spelling two rounds of quoting give (a result is JSON, the line quotes
  it again). A very short password also takes out parts of the line's own words: safe before readable.
- **No argument of a call is logged**, so not the subject or recipients of a send, a folder or a UID either, though D29
  allows the first two: a send and a delete have counts. A name that is no tool's is logged as `unknown`, and a failure as
  its error's class and code, since messages quote arguments.
- **Content (3)** is logged by one event, `tool_result`, at `debug`: the result as the client got it and, for a failure,
  the chain of causes. So content needs `IMAP_LOG_CONTENT=true` and `IMAP_LOG_LEVEL=debug`; the warning says so.
- **The logger reaches the clients through the account's config** (`logger`, one for the server, made by `loadConfig`): a
  handler is given nothing else. Its logins are a `#` field, so no handler can read another account's password through it
  (B67's test of what an account's config holds found that). A config made by hand has none, and then only the plain messages are printed.
- **The file, stricter than the spec:** one that others can read is refused too (the goal says only the user can read it),
  and so is one with another hard link, or that is the accounts file, a `SIGNATURE_FILE` or `state.json` (or would
  replace one when renamed). Its folder must exist and pass `othersMayWrite`, for a new file as well.
- **A link** put in the file's place while the server runs is refused at the next line. On Linux and macOS it is never opened;
  Windows has no O_NOFOLLOW, so there it is opened, seen and closed: an empty file may be made at its end, nothing written.
- **Order at startup:** settings, passwords, then the log file, then the attachment folders, so a startup that fails on a
  setting or a password still creates nothing, and the file says why the folders failed.
- **Rotation.** The file is opened for each line. An empty file, `<name>.rotating`, lets one process at a time rename, and
  it looks at the size again first: without that, a second process renames the new small file over the full one. A marker
  left by a process that ended is removed after 10 seconds. A file that can't be renamed grows to 20 MiB, then lines are
  refused and that is reported.
- **Open questions:** put to the owner on 2026-12-22, unanswered. The defaults are built: the three names, 10 MiB, one old
  file. An unrecognised value stops the server (D53).

### Proof

- The existing tests pass with one change: the lists of the server's settings have the three new names.
- test/logging.test.js: 44 tests. Three are skipped on this Windows machine (modes, links) and were run on Linux too.
- Mutants: 35 changes to the new code, each caught by a test (four of them on Linux only).

## Review

### B61 review (PR #83), step 2

omp on 50b203e: 2026-12-23 21:04 to 21:24, $0.09 (109,024 tokens in, 11,425,664 cached, 162,419 out). R: found by the review stage, not omp.

| Finding | Outcome |
|---|---|
| R1. **Defect.** A client that has closed stderr ended the server at the second line written to it (an uncaught EPIPE), with `IMAP_LOG_LEVEL` set on the first calls: an accepted send never got its answer | Fixed in index.ts; test: three sends after stderr is closed |
| 1. A stderr that throws kept the line from the file | Fixed (`print`); test |
| 2. `imap_connection_error` untested | Test added, with an echoed password and a line break |
| 3. The `quote` spelling of a password untested | Added to the spellings |
| 4. README: "no argument" isn't true of errors' text with `IMAP_LOG_CONTENT`; `content_logged` missing | README and CHANGELOG say so |
| R2. README, CHANGELOG and `.env.example` said the file is the user's only, on every system | They say what Windows does: the folder decides |
| R3. A client that keeps stderr open and never reads it stops the server once the pipe is full (tried on Windows: 12 calls with content) | README says to use the file there. Not reading it at the client is its fault, and writing without waiting would lose lines at exit |
| Note: a password that is part of `[password]` is "in" the replaced text | By design: only the replacement is shown, as in every redacted text since 2.3 |
| Note: a line cut by a full disk took the next one with it | Fixed; test |
| Note: `config.logger` may be undefined for an embedder | README: `config.logger?.openFile()` |
| Note: `<name>.rotating` not checked against the other settings' files | Fixed (`logFileNames`); test |
| R4. Comment lines over 120 characters | Wrapped |

Looked for and not found:

- A password or a forged line on stderr or in the file, in 117 sessions with IMAP and SMTP servers that echo it in the greeting, the login,
  each command and broken replies, at three settings; none ended the server. Node prints an uncaught exception itself, unredacted, as
  before: no way to one that holds a server's text was found (imapflow and nodemailer give theirs to the call).
- A password in a plain startup message: 39 broken configurations, with it as a variable, in the accounts file, and in JSON that
  doesn't parse. A setting's bad value is quoted, never a password setting's; no server has been spoken to yet.
- Another way to the logins from a handler's config (inspection, JSON).

### B61 review (PR #83), step 3

omp's fix check 1 on f553ec1: 2026-12-23 21:30 to 21:35, $0.02 (50,075 tokens in, 1,944,320 cached, 29,519 out). **Confirmed**: every
finding fixed, no new defect. The head after it only merges B67 (confirmed) and has this section.

#### Leftover nits (fix check 1)

- src/lib/logFile.ts, `append`: after a cut line, a next line that makes the file rotate starts the new file with an empty line.
- test/logging.test.js, "a connection error, plain on stderr ...": it checks the file's line only; test/tools.test.js checks the plain one.
- src/index.ts, the comment on `process.stderr.on`: a line of 121 characters.
