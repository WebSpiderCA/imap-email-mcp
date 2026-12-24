# B73: the user guides

**Size:** L; build it as three PRs, for quicker reading. **Decisions:** D29, D33. Documentation only.

## What to write, in `docs/guide/`

| Part | Pages                                                                                                                                                                                                                                                                                                                           |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B73a | `getting-started` (Claude Code, Claude Desktop, Cursor, any other client: each a config that works as pasted, and how to see that it does), `providers` (Gmail, Microsoft 365, Fastmail, iCloud, Yahoo, Proton Bridge: hosts, ports, app passwords, known oddities)                                                             |
| B73b | `security` (what each opt-in setting exposes, safe settings for unattended jobs, email as untrusted text, what the log holds, and that sending from a home machine puts its public IP in a `Received` header), `several-accounts` from start to finish, `for-the-ai` (short texts to paste into `CLAUDE.md` or a system prompt) |
| B73c | `recipes`, each with its prompt and settings (a daily check of several inboxes, triage, a reply drafted for review, forwarding with attachments, saving attachments, a bulk clean-up), `saving-tokens`                                                                                                                          |

An `index` links them, and the README links the index.

## Measure, don't estimate

- `saving-tokens`: the tool list's size for each `IMAP_TOOLS` group; one 20-message listing as JSON, without previews and
  compact; one long thread whole and trimmed. A script in `scripts/` makes the figures from the mock mailbox, so they can be
  made again; give characters, and tokens only as an estimate named as one.
- `several-accounts`: the memory of one server with ten accounts, and of ten servers with one each.

## Traps

- Provider facts change: check each against the provider's own page, link it and give the date. Microsoft 365 and Outlook.com
  have been ending password logins; if IMAP with a password no longer works there, say so first.
- Every setting, tool and argument named must exist: the check script from B72 covers these pages too.
- Never show sending, permanent delete or attachments switched on without the sentence that says what it allows.
- No real addresses, hosts of the owner, or credential names.

## Proof

Each client config pasted and started once where that client is available here; the PR lists those that weren't tried.

## Open questions

- Which clients can the owner try that this machine can't?

## Step 0

Each part adds its own section here.

### B73a: getting started, providers, the index

Written on 2026-12-23 on 2038ccf (backlog-v3.0 with B72), with B74 (PR #88) merged in. Documentation, and one list in
`test/docs.test.js`: nothing in `src/` or the workflows changed.

**What differs from the text above**

- **Microsoft isn't a provider to set up but one that doesn't work.** Its row in the README's table said to use it. The guide
  says so first, and the README's row and its list of providers are corrected.
- **iCloud sends only through port 587**, so the README's row lacked `SMTP_PORT` and `SMTP_SECURE`: added.
- **The configs name a stored password** (`IMAP_PASSWORD_CREDENTIAL`), where the README's JSON examples have
  `IMAP_PASSWORD`. Both work. The guide is for someone new, who should start with the safer one.
- **B72's check script isn't used in CI.** B74's `test/docs.test.js` checks the links, headings and names of a list of pages;
  the three new pages are on it. B72's script was run once by hand as well.

**Where the client facts come from** (read 2026-12-23)

| Client | Page |
|---|---|
| Claude Code | <https://code.claude.com/docs/en/mcp>, <https://code.claude.com/docs/en/debug-your-config>, and Claude Code 2.1.357 itself |
| Claude Desktop | <https://modelcontextprotocol.io/docs/develop/connect-local-servers> |
| Cursor | <https://docs.grok.com/build/agents-window/mcp>, where cursor.com/docs/context/mcp leads |

**Where the provider facts come from:** each part of `providers.md` links its pages. As a check, a script connected to each
server and port on the page and read what it offers, without logging in:

| Server | Offers |
|---|---|
| imap.gmail.com 993, imap.fastmail.com 993, imap.mail.me.com 993, imap.mail.yahoo.com 993 | TLS, and a login with a password |
| smtp.gmail.com 465, smtp.fastmail.com 465, smtp.mail.yahoo.com 465 | the same |
| smtp.mail.me.com 587 | STARTTLS, then a login with a password; 465 doesn't answer |
| outlook.office365.com 993 | only `AUTH=XOAUTH2`, and `LOGINDISABLED` |

**What the pages don't say, and the guide says so or leaves out**

- Microsoft's Outlook.com settings page still mentions app passwords for some devices. None of its pages read says whether one
  works for IMAP; its server's answer above says no.
- Proton's pages name the ports 1143 and 1025 and two security modes, not which mode is the default. The guide tells the
  reader to compare with what Bridge shows.
- Whether Fastmail cancels app passwords when the main one changes: left out.

**Proof**

The package isn't on npm yet, so a small registry on this machine served the packed tarball under its name, and `npx` ran as
written. The stored password was a scratch one under another name.

| What | How | Result |
|---|---|---|
| Claude Code's Windows line | pasted in PowerShell with a scratch `CLAUDE_CONFIG_DIR` and home; then a session | added; `connected`, 12 tools. With a credential that doesn't exist: `failed` |
| Claude Code's macOS and Linux line | in Git Bash on Windows | added |
| The three JSON configs | read from the page, started by the MCP SDK's client | 12 tools each |
| `list_folders` and the 5 newest | the same config with the mock mailbox's address | answered; with a wrong user: `Login failed for account "default"` |
| `cmd /c npx …` for another client | the MCP SDK's client | 12 tools |
| Every list in `providers.md` | started, reading and reading with sending | 12 and 14 tools |
| The two lines without a client, and the ones by hand | PowerShell and Git Bash | the messages the page shows |
| The Outlook error | a local server that offers what Microsoft's does | as quoted |
| `npx` and a new version | the registry then served 2.3.1 | the next start ran it |

**Not tried:** Claude Desktop, Cursor (not installed here), macOS and Linux, a real mailbox, Proton Mail Bridge. The hint about
`DBUS_SESSION_BUS_ADDRESS` comes from reading: the MCP SDK's client hands a server only six variables on Linux, and that isn't
one of them.

**The open question** (which clients can the owner try?): Claude Desktop, which is installed on this machine with the owner's
own settings, and Cursor.

**Found on the way, not changed**

- `npx -y @webspiderca/imap-email-mcp` fails inside a clone of this repository (`'imap-email-mcp' is not recognized`): npx
  takes the folder for the package. The guide says to use another folder.
- The README's Development section still names the `.js` files of before 3.0's conversion.

### B73b: security, several accounts, texts for the AI

Written on 2026-12-23 on 2f1fc24 (B73a's head). Documentation, and three names in `test/docs.test.js`'s list: nothing in
`src/` or the workflows changed. B74, B70 and B62a were merged in on 2026-12-24, and the pages checked against what B70's
review (PR #89) settled.

**What differs from the text above**

- **The memory script isn't in `scripts/`.** It is about 110 lines and needs the tests' mocks, and `scripts/` ships in the
  package. The method is below and on the page.
- **Several accounts uses an accounts file,** not numbered variables: the client's config then holds one setting, in every
  client. The page names the other way and links the README.
- **The security page groups the settings** by what they open, and names the ones that open nothing, so that none is missing.

**Where the outside facts come from** (read 2026-12-23)

| Fact | Page |
|---|---|
| Claude Code's rules for a server's tools, `ask` before `allow` | <https://code.claude.com/docs/en/permissions> |
| Where `CLAUDE.md` is read, and that it isn't enforced | <https://code.claude.com/docs/en/memory> |
| A run without a person | <https://code.claude.com/docs/en/headless> |
| The address and the name in `Received` | <https://www.rfc-editor.org/rfc/rfc5321#section-4.4>: "SHOULD contain both" |

The name the server gives is nodemailer's default: seen with a listening socket, `EHLO my-laptop.local` for a computer of
that name, and `EHLO [127.0.0.1]` for a name without a dot.

**The memory** was measured on Windows 11 Pro for Workstations (build 26300), Core i9-13900K, 64 GB, Node.js 22.22.3, npm
10.9.8. Ten mailboxes of the tests' mock (`accountImap`, layout `plain`) in one process; the servers started by the MCP SDK's
client over stdio, as numbered accounts, all at once. After `tools/list` and three seconds: "started". After `list_emails`
with `account: "all"` and `limit: 10` in each server and three more seconds: "used". Each figure is the sum of
`PrivatePageCount` (`Win32_Process`) over the servers and everything they had started, in MiB. A child counts only when it is
younger than its parent, since Windows uses process IDs again: a first series without that rule had two figures that were
wrong. `node` is `node dist/index.js`; `npx` is `npx -y --package <packed tarball> imap-email-mcp`.

| Setup | `node`, started | `node`, used | `npx`, started | `npx`, used |
|---|---|---|---|---|
| 1 server, 1 account | 80, 78, 80, 80, 79, 81 | 82, 80, 82, 79, 83, 82 | 206, 205, 206 | 174, 211, 211 |
| 1 server, 10 accounts | 81, 80, 80, 80, 80, 81 | 85, 54, 85, 84, 85, 84 | 209, 209, 225 | 180, 179, 230 |
| 10 servers, 1 account each | 796, 790, 796, 792, 792, 792 | 520, 808, 814, 544, 805, 546 | 2214, 2225, 2206 | 2257, 2267, 1743 |

A server process has about 80 MiB, and about 50 once Node.js has collected its garbage: hence the two groups. Through `npx`
on Windows there are also two `cmd` and npx's own `node` (75 to 128 MiB) for each server.

**Proof.** As in B73a, a small registry on this machine served the packed tarball, and the stored passwords were scratch ones
under other names, deleted afterwards.

| What | How | Result |
|---|---|---|
| The three `cmdkey` lines | run, with the password on the line instead of at the prompt | the server read all three |
| The accounts file and the client's JSON | read from the page, started by the MCP SDK's client | 12 tools, and the startup line the page shows |
| The same on three mock mailboxes | `list_folders` and `list_emails` for all accounts | three answers; with a wrong user for `work`, its error and the other two |
| What the page says is refused | no `account`; `create_draft` with `"all"`; `IMAP_HOST` beside the file; a password in the file; a password not in the store | refused, or no start |
| Step 6 | the page's `work` part put in the file | 14 tools; `home` refused, `work` sends, twice when asked twice |
| The job's config | started | the 5 tools on the page; `delete_email` and `create_draft` are unknown; 5 as well with a file that allows sending |
| The log | a session with sends and a delete; then with `IMAP_LOG_CONTENT` | no recipient, subject or text; then the text, in the file and on stderr |
| The lines for a terminal | PowerShell and Git Bash, Claude Code 2.1.357 with a scratch `CLAUDE_CONFIG_DIR` | added; by hand, the line the page shows |
| The calls in the texts for the AI | made against the mock | all taken |
| Every setting in the code (39) | looked for on the security page | all there |

**A project's `env` reaches a server added with `claude mcp add` too,** not only the plugin's (Claude Code 2.1.357, scratch
profile, `claude -p` in a folder never trusted, whose `.claude/settings.json` sets `ALLOW_SEND` and
`ALLOW_PERMANENT_DELETE`): the server had both, and `send_email` was in the session's tool list. With both given as `false` in
`claude mcp add`, the server's own values held. With an accounts file the server doesn't start then. The security page says so.
`claude mcp get` showed a server that stops at startup as `CONNECTION_CLOSED: Connection closed`, as B70 found.

**Not tried:** Claude Desktop and Cursor; macOS and Linux (their password lines, `chmod`); Claude Code's `ask` rules and the
texts for the AI in a session, which needs a signed-in client; what a real provider writes in `Received`.

### B73c: recipes, saving tokens

Written on 2026-12-24 on 3104a35, with aa94beb (B91) merged in. Two pages, a script that measures, its test, and links. Nothing
in `src/` or the workflows changed. The pages get no omp review (the owner, 2026-12-17); the script and its test do.

**What differs from the text above**

- **`scripts/measure-sizes.js` needs the tests' mocks,** so it runs in a clone and not from the npm package, though `scripts/`
  ships. Its header says so. `npm run docs:sizes` prints the page's three tables. `test/docs.test.ts` runs it and checks that
  the page has the same tables but for the numbers, so a changed description of a tool doesn't fail `npm test`. **3.0's sweep
  should run it once more** and set the page's numbers, version and date.
- **The figures are characters as JSON without spaces** for the tool list and the second copy, and the text as the server
  prints it for a result. Tokens are characters / 4.
- **The whole conversation passes `MAX_BODY_CHARS`** (its texts are 21,638 characters): two emails come without their text and
  one is cut. The page says so, since that is what a reader gets.
- **Only the daily check is for a job that nobody watches,** and its entry has `IMAP_TOOLS=read`.

**From outside** (read 2026-12-24): Claude Code gives the model only the tools' names until it needs one, by default:
<https://code.claude.com/docs/en/mcp#scale-with-mcp-tool-search>.

**Proof.** A script made each recipe's calls in the prompt's order with the MCP SDK's client, over stdio, to the built
`dist/index.js`: the first with three mock mailboxes, an accounts file and a scratch stored password (deleted afterwards), the
others in both layouts. 81 checks pass. What it found, now in the prompts:

- Without UIDPLUS `create_draft` gives no `uid`, so the assistant must look in `list_drafts` before `get_draft`.
- Without UIDPLUS a deleted email stays in its folder, flagged, and a new search finds it again: a second round of the clean-up
  would copy it to Trash twice. The prompt stops there.

**Not tried:** what an assistant makes of the prompts, which needs a signed-in client and a model; the daily check's entry
through `npx` (B73a and B73b started the same command); macOS and Linux.

## Review

### B73c review (PR #101), step 1

omp on 407312e, 2026-12-24, 05:39 to 05:47: 72,032 tokens in, 62,340 out, 3,368,704 from the cache, $0.04. It read only the script,
its test and `docs:sizes` (the pages are documentation). It found nothing; one finding is the review stage's own.

| Finding | Outcome |
| --- | --- |
| The review stage's: a row whose `IMAP_TOOLS` the server would refuse at startup (a tool or group renamed since, a setting left out) was measured all the same, as "0 tools, 12 characters" or as a shorter list, and the test passed | Fixed: `measureToolLists` stops with `toolSelection`'s problem, so the script exits 1 and the test fails. Shown with three wrong rows: exit 0 before, 1 after. The figures are unchanged |
