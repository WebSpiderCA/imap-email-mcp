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
- **`docs/reference/tools.md`** was written again with `npm run docs:tools`, since B74's branch doesn't have the last changes to B67 and B68 yet.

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

## Review

(Filled in by the review stage.)
