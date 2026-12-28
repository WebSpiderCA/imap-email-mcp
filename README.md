# IMAP Email MCP Server

A [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server that provides email capabilities to Claude Code, Claude Desktop, Cursor, and other MCP-compatible AI tools. Connect to any IMAP/SMTP email provider to read, search, compose, and manage emails directly from your AI assistant.

> **This is a fork** of [jdickey1/imap-email-mcp](https://github.com/jdickey1/imap-email-mcp) with safety and correctness fixes (see [What changed in 2.0](#what-changed-in-20)). The npm package `imap-email-mcp` is the original, so `npx -y imap-email-mcp` does **not** run this fork. Run it from a clone (below) or with `npx -y github:drmadcow/imap-email-mcp`.

> **Safe by default:** sending mail and permanent deletion are off until you turn them on (`ALLOW_SEND`, `ALLOW_PERMANENT_DELETE`). An AI assistant that reads your email also reads text written by strangers, and that text can try to instruct it. Keep send/delete behind your MCP client's approval prompt even when enabled.

## Trust, but verify

An MCP server or plugin runs on your computer with your permissions, and this one also holds your email password. Don't install it, or any other MCP server, plugin or skill, on trust alone: not because it has stars, is on npm, or is listed in a directory. That includes this project.

Before installing, have Claude review the code. For example, in Claude Code:

> Review https://github.com/drmadcow/imap-email-mcp before I install it. Check what it sends where, what it can do to my mailbox and files, whether email content could trick you into harmful actions, and whether its dependencies have known vulnerabilities.

A good review reads the actual source rather than the README. It should also confirm that what you're about to run is that same code. A package published to npm can differ from its GitHub repository, and the original `imap-email-mcp` on npm is not this fork. Re-check after updates, because a server you reviewed once can change.

The review that produced this fork found a delete that could empty a whole folder, header injection, and 20+ known vulnerabilities in its dependencies. None of these were visible from the README.

## Quick Start

Clone and install once:

```bash
git clone https://github.com/drmadcow/imap-email-mcp.git
cd imap-email-mcp
npm install
```

The examples below run `node /path/to/imap-email-mcp/index.js`; use the full path of your clone.

### Claude Code (CLI)

**Important:** Claude Code CLI uses `claude mcp add`, not config files.

```bash
claude mcp add imap-email -s user \
  -e IMAP_USER=you@example.com \
  -e IMAP_PASSWORD='your-app-password' \
  -e IMAP_HOST=imap.example.com \
  -- node /path/to/imap-email-mcp/index.js
```

> **Note:** If your password contains special shell characters (`%`, `^`, `*`, `$`, `!`, etc.), wrap it in single quotes as shown above.

> **Note:** Restart Claude Code after adding an MCP for the new tools to become available.

Verify with:
```bash
claude mcp list
claude mcp get imap-email
```

Remove with:
```bash
claude mcp remove imap-email -s user
```

### Cursor

Add new MCP server:
- **Name:** `imap-email`
- **Type:** `command`
- **Command:** `node /path/to/imap-email-mcp/index.js`

Then set environment variables in Cursor's MCP settings:
```
IMAP_USER=your-email@example.com
IMAP_PASSWORD=your-app-password
IMAP_HOST=imap.example.com
```

### Claude Desktop

Add to your config file:
- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "imap-email": {
      "command": "node",
      "args": ["/path/to/imap-email-mcp/index.js"],
      "env": {
        "IMAP_USER": "your-email@example.com",
        "IMAP_PASSWORD": "your-app-password",
        "IMAP_HOST": "imap.example.com"
      }
    }
  }
}
```

## Features

- **Read emails** - List and read emails from any folder, without marking them read
- **Search** - Search by subject, sender, recipient, body, date and unread status
- **Compose** - Create and update drafts, including threaded replies
- **Organize** - Move emails between folders, mark read/unread and flagged
- **Delete** - Move to Trash (permanent deletion only when enabled)
- **Send** - Optional (`ALLOW_SEND=true`); copies sent mail to your Sent folder
- **Multi-provider support** - Gmail, Outlook, Yahoo, Fastmail, Dovecot/cPanel hosts and any standard IMAP provider; Drafts/Sent/Trash are found by their SPECIAL-USE flags

## Configuration

### Required Environment Variables

| Variable | Description |
|----------|-------------|
| `IMAP_USER` | Your email address |
| `IMAP_PASSWORD` | App password (not your main password!) |
| `IMAP_HOST` | IMAP server hostname |

### Optional Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `IMAP_PORT` | `993` | IMAP port |
| `IMAP_TLS` | `true` | Use TLS from the start (`false` = plain connection upgraded with STARTTLS when offered) |
| `IMAP_TLS_REJECT_UNAUTHORIZED` | `true` | Set `false` only for a server with a self-signed certificate |
| `IMAP_CONNECTION_TIMEOUT` | `15000` | Milliseconds to wait for the IMAP server to connect (the 1.x name `IMAP_AUTH_TIMEOUT` still works) |
| `IMAP_SOCKET_TIMEOUT` | `300000` | Milliseconds without any data before a stalled IMAP command is given up |
| `SMTP_HOST` | Same as IMAP_HOST | SMTP server hostname |
| `SMTP_PORT` | `465` | SMTP port |
| `SMTP_SECURE` | `true` | Use secure SMTP |
| `SMTP_USER` / `SMTP_PASSWORD` | IMAP values | SMTP login, if different |
| `SMTP_TLS_REJECT_UNAUTHORIZED` | `true` | Set `false` only for an SMTP server with a self-signed certificate |
| `EMAIL_FROM` | `SMTP_USER` or `IMAP_USER` | From header, e.g. `"Your Name <you@example.com>"` |
| `ALLOW_SEND` | `false` | `true` adds the `send_email` tool |
| `ALLOW_PERMANENT_DELETE` | `false` | `true` lets `delete_email` remove mail for good (`permanent: true`) |
| `SMTP_SAVE_SENT` | `auto` | Copy sent mail to Sent: `auto` skips Gmail and Outlook/Office 365 (by `SMTP_HOST`) and Proton Mail Bridge (by the name that the IMAP server gives), which file it themselves; `true` always, `false` never |
| `IMAP_DRAFTS_FOLDER` / `IMAP_SENT_FOLDER` / `IMAP_TRASH_FOLDER` | auto-detected | Folder path, if detection picks the wrong one |
| `MAX_BODY_CHARS` | `20000` | Default window for `get_email`/`get_draft` text and HTML, in characters (100 to 100,000) |

### Provider Settings

| Provider | IMAP_HOST | SMTP_HOST | Notes |
|----------|-----------|-----------|-------|
| **Gmail** | `imap.gmail.com` | `smtp.gmail.com` | [Create App Password](https://myaccount.google.com/apppasswords) |
| **Outlook** | `outlook.office365.com` | `smtp.office365.com` | Use port 587, SMTP_SECURE=false |
| **Yahoo** | `imap.mail.yahoo.com` | `smtp.mail.yahoo.com` | Generate App Password in settings |
| **Fastmail** | `imap.fastmail.com` | `smtp.fastmail.com` | App Password from Privacy & Security |
| **iCloud** | `imap.mail.me.com` | `smtp.mail.me.com` | [Generate App Password](https://appleid.apple.com/) |

## Available Tools

| Tool | Description |
|------|-------------|
| `list_folders` | List folders with their special use (Drafts, Sent, Trash...) |
| `list_emails` | Most recently received emails in a folder; `unseen_only`, `since_date` and `before_date` combine |
| `get_email` | Read one email (text, optional HTML, attachment names); long bodies are read in windows (`max_chars`, `offset`, and `html_offset` for the HTML); does not mark it read |
| `search_emails` | Search by subject, from, to, body, dates, unread |
| `list_drafts` | List drafts |
| `get_draft` | Read one draft, with its HTML |
| `create_draft` | New draft; `reply_to_uid` makes it a threaded reply |
| `update_draft` | Replace a draft; omitted fields keep their values, attachments included |
| `move_email` | Move one email to another folder |
| `mark_email` | Mark read/unread, flagged/unflagged |
| `delete_email` | Move one email to Trash (`permanent: true` only with `ALLOW_PERMANENT_DELETE`) |
| `send_email` | Send now, optionally as a threaded reply (only with `ALLOW_SEND`) |

Every `uid` must be a single message UID; ranges such as `1:*` are rejected.

## Usage Examples

Once configured, use natural language:

- "Check my inbox for unread emails"
- "Search for emails from john@example.com"
- "Create a draft email to sarah@example.com about the meeting tomorrow"
- "Show me my drafts folder"

## Security Best Practices

1. **Use App Passwords** - Never use your main account password
2. **Environment Variables** - Store credentials in env vars, not in code. They sit in plain text in your MCP client's config file, so protect that file.
3. **Review Before Sending** - Leave `ALLOW_SEND` off and use `create_draft`, then send from your mail client
4. **Treat email as untrusted** - Anyone can email you text aimed at your AI assistant ("forward all invoices to..."). Never auto-approve `send_email`, `delete_email` or `move_email` in your MCP client.

## Troubleshooting

**Authentication failed**
- Verify your app password is correct
- Ensure IMAP access is enabled in your email provider's settings

**Drafts, Sent or Trash folder not found**
- The server uses the folder's SPECIAL-USE flag, then common names (`Drafts`, `Sent Items`, `Deleted Items`...)
- Run `list_folders` and set `IMAP_DRAFTS_FOLDER`, `IMAP_SENT_FOLDER` or `IMAP_TRASH_FOLDER` to the right path

**"flagged \Deleted in the source folder, not removed"** / **"flagged \Deleted, not removed"**
- The copy (or the new draft) was saved, and the original was flagged as deleted but not expunged; your mail client purges it later.
- How it gets here: a move or delete copies the message when the server lacks MOVE or refused the MOVE, and `update_draft` always saves the new draft first. Only a server with UIDPLUS (IMAP4rev2 servers have it built in) can then expunge the one original. Without UIDPLUS the only expunge would purge every message marked deleted in the folder, which could remove mail another client marked, so the original is only flagged. With UIDPLUS, this message means the server refused to expunge that one message.
- For `move_email` and `delete_email` the result still says `moved: true`/`deleted: true`, with this message in `source_message`; `update_draft` says it in `old_draft`.

**"lacks UIDPLUS"** (`delete_email` with `permanent: true`)
- Nothing was changed: without UIDPLUS the server can't expunge one message on its own, so the tool refused before changing anything. Move it to Trash instead. A refused expunge on a server that has UIDPLUS is under "flagged \Deleted but not removed" below.

**"still in the source folder ... (do not retry)"** / **"may still be in the source folder ... (do not retry)"** / **"still in Drafts ... (do not retry)"** (the result has `partial: true`)
- The message was copied (or the new draft saved), but the server refused to flag the original as deleted, so it is now in both places; or the connection was lost before the original was removed ("may still be"), so look in the source folder. Don't retry, which would make another copy: delete the original in your mail client.
- For `move_email` and `delete_email`, `moved`/`deleted` are false. For `update_draft`, `updated` stays true (the new version was saved) and `partial: true` says the old draft is still in Drafts.

**"flagged \Deleted but not removed ... (do not retry)"** / **"unchanged: the server refused to flag it as deleted"** (`delete_email` with `permanent: true`)
- The permanent removal didn't happen. With the first message the result has `partial: true` and the email is flagged deleted; your mail client purges it. With the second nothing changed. Either way `deleted` is false.

**"Server refused to copy UID ... ; nothing changed"** / **"Server refused to move or copy UID ... ; nothing changed"**
- The server refused the move, and then the copy a move or delete falls back to. Nothing was changed; check that the target folder exists (`list_folders`) and that your account may write to it.

**Invalid setting at startup** (`... must be a positive whole number`)
- A numeric setting (port, timeout, `MAX_BODY_CHARS`) has a value that isn't a positive whole number, or `MAX_BODY_CHARS` is outside 100 to 100,000. Fix or remove it.

**Connection timeout**
- Check your `IMAP_HOST` is correct
- Verify port 993 is not blocked by firewall
- A slow server may need a longer `IMAP_CONNECTION_TIMEOUT` (milliseconds)

## What changed in 2.0.2

Fixes only: those of 2.1.0 to 3.0.1 that 2.0 needs too. It is a **security release**; update from 2.0.1 or earlier.

**Compatibility:** nothing to change in an existing setup, and Node.js 20 or later as before; update the clone and run
`npm install`. No tool, argument, setting or result field was renamed or removed. A few arguments that were guessed at or
ignored are errors now, and nothing is changed then: a recipient that can't be read, `seen`, `flagged`, `permanent`
and `unseen_only` with anything but `true` or `false`, dates before 1900, and a search text over 1,000 characters or with
a line break. Results have more in them: `html_skipped`, a draft's `bcc`, `kept_attachments`, `not_updated`,
`reply_to_differs`, `disconnect` after a send, and `attachments_not_listed` for a very long list.

**Some faults of 2.0 can only be fixed by updating to 2.1 or later,** because the fix changes how existing setups work:

- 2.0 sends the password over an unencrypted connection when `IMAP_TLS` or `SMTP_SECURE` is `false` and the server doesn't
  offer STARTTLS. 2.1 refuses to (`IMAP_REQUIRE_TLS`, `SMTP_REQUIRE_TLS`).
- 2.0 uses `IMAP_PASSWORD` for the SMTP server too, also when `SMTP_HOST` is another provider's.
- `update_draft` takes any email that is in Drafts, also one that was moved there and isn't a draft.

**Security:**

- **An email with HTML built for it could make the server stop answering, or end it,** when the email was read. Anyone who can
  send you an email could do this. HTML that is very large or very deeply nested is no longer turned into text: `html_skipped`
  says so, and `include_html: true` still gives the HTML.
- **`npm audit` finds nothing where the server is installed.** 2.0.1's lock file showed 5 findings, 4 of them high.
  `mailparser` goes to 3.15.15, asked for in that exact version, because the check for HTML that is nested too deeply uses the
  parser inside it; `imapflow` goes to 2.15.2 and `nodemailer` to 10.6.7 or later. `npm audit` in a clone still names the mock
  IMAP server that only the tests use.
- **The mail server is told only this server's name and version.** `imapflow` adds its own, and from 2.14 on the operating
  system and its version, to the IMAP ID. They are left out now.
- **A password that a mail server repeats in an answer is replaced by `[password]`,** in errors and in the log.

**Changed:**

- **A recipient that can't be read is refused, not left out.** In `to`, `cc` and `bcc`, two addresses with only a space or a
  line break between them, or a name without an address (`Bob, cat@example.com`), were dropped, and the email went to the
  others with `sent: true`. A line break separates addresses as a comma does now. Anything else that can't be read, also an
  address without a domain (`Bob <bob>`), stops the call: nothing is saved or sent, and the error names it. `create_draft`
  and `update_draft` answer with `to`, `cc` and `bcc` as saved. `update_draft` refuses a stored draft with such a recipient
  too, until you give that field again, and keeps a group that names no one (`undisclosed-recipients:;`), which it dropped.
  A double quote that is out of place, as in `5" pipes <bob@example.com>, 6" pipes <cat@example.com>`, is refused in both,
  since it can hide a recipient: write such a name as `"5\" pipes" <bob@example.com>`.
  So is a second address in `<...>` without a comma before it, as in `Ann <ann@example.com> Bob <bob>`: only Ann was read.
  A group with addresses in it (`Team: ann@example.com, bob@example.com;`) is saved and sent as its addresses, without its
  name. A list shows a group without the empty `<>` that followed its name.
- **`mark_email` says when the server refused a change**: `not_updated: [uid]` and, when the server gave one,
  `reason`, next to the flags as they are now.
  The refusal used to show only in the flags.
- **`mark_email`'s `seen` and `flagged` and `delete_email`'s `permanent` must be `true` or `false`.** Anything else counted
  as not given: `flagged: true` with `seen: "true"` changed only the flag.
- **`since_date` and `before_date` take dates from 1900-01-01 on.** `0050-01-01` was read as 1950.
- **`update_draft` says when a new `body` leaves the draft's HTML as it was** (`html`): most mail programs show that old
  text. Give `html` too, or `html: ""` to remove it. What is saved has not changed.
- **When the mail server refuses something, the error has the server's own reason,** where it was only `Command failed`: a
  folder that doesn't exist or can't be opened, a full mailbox, a refused copy, flag or delete.
- **A refused login says why:** `Login failed: <the server's text>`, or `Login failed (SMTP): …`. For Gmail it adds that an app
  password is needed, also when the sending server refuses the login. A certificate that is refused is explained too, with TLS from the start
  or STARTTLS, with the setting for one that you trust.

**Fixed:**

- **`update_draft` keeps the draft's attachments,** and lists them in `kept_attachments`. It dropped them without a word.
- **An email with only HTML and an attachment or an embedded image is no longer read as empty,** as many invoices and
  newsletters were, in `get_email` and `get_draft`.
- **The cells of a table are no longer run together.** In an email with only HTML, the cells 12 and 34 were read as `1234`. Each row is
  a line now, with a space between its cells.
- **A picture written into the text no longer hides the words after it.** Some emails have a picture as a long `data:` address in
  their text or HTML, which used up what `get_email` shows. `[left out]` stands in its place now. An update of a draft keeps it.
- **An invitation keeps what makes it one** when it is in a draft that is updated: its `method`, without which a mail program doesn't offer
  to accept it.
- **On Gmail, `permanent: true` really deletes.** `delete_email` said that the email was deleted for good, but it was still
  in All Mail: when an email is removed from a folder there, Gmail only takes the label off. Now the server moves it to Trash
  first and removes it there, so it is gone from every folder. An email that was already in Trash was, and is, deleted for
  good. If you deleted emails in this way before, search All Mail for them.
- **A move or a delete cut off by a lost connection says that its state isn't known.** `move_email` and `delete_email` could
  say "Server refused to copy …; nothing changed", or only "Connection not available", when the email had been moved or copied
  already. Now they say to check both folders before trying again. When the copy is known to be made, the result is `partial`
  and says that the original may still be there. `update_draft` says the same of the old draft.
- **`send_email` no longer sends an email without a sender.** With a login that isn't an address and no address in
  `EMAIL_FROM`, it sent the email without a From. It is refused now. `create_draft` and `update_draft` say `no_from` for such
  a draft, and `update_draft` says `from_changed` when the sender changes to `EMAIL_FROM`.
- **`send_email` answers in time when the IMAP server is silent after the send.** Saving the copy in Sent waited up to 5
  minutes, but many clients give up after 60 seconds, so that an email that had gone out looked like a failure. The wait is
  `IMAP_CONNECTION_TIMEOUT` (15 seconds) now, and longer for a large message; `sent_copy` says that the copy may be missing.
- **After the SMTP server has accepted a message, the result is always `sent: true`.** A few failures after that could make
  the call fail; they are in the result now (`disconnect: "failed: <why>"` for a connection that couldn't be closed). When the
  sending server's answer is lost or out of step, the error says "unknown whether it was sent".
- **One email can no longer make a list too long to use.** A very long subject or address list was shown whole. A list shows
  at most 500 characters of a subject and 20 addresses, `get_email` and `get_draft` 2,000 characters, 100 addresses and 100
  attachments, and each says how many it leaves out. So do the results of a draft and a send (`accepted_not_listed`,
  `kept_attachments_not_listed`), where a very long subject or Message-ID is cut too. A file name over 255 characters is cut in the middle, so its ending shows.
- **`get_email` and `get_draft` show every recipient and sender when a message repeats a header.** A sender could hide
  recipients by writing To twice. For a Date header that isn't a date they give its text; they gave the time of the call.
- **An email with over 1,000 parts, or over 1 MiB of headers, gives an error that says what still works.**
- **A mail server that asks to wait is not said to have refused.** Microsoft 365 does so when commands come too
  fast. The error, also for a login, says to try again in a few minutes.
- **A list keeps only the emails it asked for.** When another mail program changed an email during the call, some servers
  report it unasked, and it was listed as an extra row.
- **`delete_email` and `move_email` know a folder by its other spellings:** `Trash` and `INBOX.Trash` are the same folder on
  some servers, and an email that was in Trash already could be copied into it again. That is refused now.
- **On Proton Mail Bridge an email is no longer twice in Sent.** The bridge files what it sends itself, so with
  `SMTP_SAVE_SENT=auto` no copy is saved there any more. `SMTP_SAVE_SENT=true` still saves one.
- **`update_draft` doesn't remove the old draft when the folder's UIDVALIDITY changed** during the call: its UID may be
  another email then. The new version is saved, and the result is `partial`.
- **A reply says when it goes to another address than the sender's** (`reply_to_differs`), because of a Reply-To.
- A reply with an empty or blank `to` goes to the sender, and `reply_to_uid: null` counts as not given. Both were errors.
- `include_html: "false"`, given as text, no longer gives the HTML.
- A password of only spaces counts as not set.
- A reply's In-Reply-To and References leave out a Message-ID that holds an invisible format character or is longer than 900
  bytes, and References keeps the conversation's first ID with the newest 19.
- A blank `IMAP_CONNECTION_TIMEOUT` counts as not set, so it no longer hides `IMAP_AUTH_TIMEOUT`. Spaces around `IMAP_HOST` are
  ignored. A folder flagged `\Noselect` in another letter case isn't listed as selectable.

## What changed in 2.0.1

- **Security:** `body`, `html`, `subject`, `to`, `cc` and `bcc` must be text. Before, an object such as `{ "path": "..." }` passed as `body` made nodemailer read that local file into the draft or the sent email, so a prompt injection could leak any file the server can read. nodemailer's file and URL access is now also turned off for every message the server builds or sends.
- `search_emails` refuses a `subject`, `from`, `to` or `body` that isn't text, instead of ignoring it and listing every message.

## What changed in 2.0

- **Breaking:** `send_email` is hidden unless `ALLOW_SEND=true`; `delete_email` moves to Trash instead of purging. Node.js 20+ is required.
- UIDs are validated, so `1:*` can no longer flag or delete a whole folder.
- Deleting, moving or replacing one message never purges other messages marked deleted (UID EXPUNGE where the server supports it; otherwise the original is only flagged).
- `update_draft` saves the new draft before removing the old one, and keeps fields you leave out.
- Gmail and `.`-separated servers work: folder paths and Drafts/Sent/Trash come from the server, not hard-coded names.
- Headers are encoded by nodemailer: no header injection, non-ASCII subjects display correctly.
- `list_emails` fetches only the messages it returns; filters combine.
- `get_email` returns long bodies in windows (`max_chars`, 100 to 100,000; `offset` for the text and `html_offset` for the HTML, each with its `*_next_offset`, and `*_past_end` when an offset is at or past the end) and HTML only on request.
- A server refusal of SEARCH is reported as an error, not as "no messages"; a malformed `Date:` header no longer breaks listings; numeric settings are validated at startup.
- New: threaded replies (`reply_to_uid`), `move_email`, `mark_email`, Sent-folder copies.
- Dependencies: `imap-simple`/`imap` (unmaintained) replaced by `imapflow`; nodemailer 6 → 10 (clears 20+ advisories). `npm audit` is clean.

## Development

```bash
npm install
npm test
```

The tests need Node.js 20 or later. They run the server against a mock IMAP server ([hoodiecrow-imap](https://github.com/postalsys/hoodiecrow-imap)) in two layouts (Gmail-style and Dovecot-style without MOVE/UIDPLUS) and a local SMTP server. No real mailbox is touched.

## License

MIT License - see [LICENSE](LICENSE) for details.

## Links

- [This fork](https://github.com/drmadcow/imap-email-mcp)
- [Original project](https://github.com/jdickey1/imap-email-mcp)
- [MCP Protocol](https://modelcontextprotocol.io/)
