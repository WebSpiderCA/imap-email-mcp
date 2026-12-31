# FAQ

For an error message, see [Troubleshooting](troubleshooting.md). For every tool and argument, see the [tool reference](../reference/tools.md).

## What the assistant can do

### Can it send or delete email without asking me?

Out of the box it can't send at all, and what it deletes goes to Trash. Sending needs `ALLOW_SEND=true`, and deleting for good needs `ALLOW_PERMANENT_DELETE=true`.

Once sending is on, the server doesn't ask you: it does what your MCP client passes on. So keep the client's approval prompt on for `send_email`, `send_draft`, `delete_email`, `move_email` and `copy_email`. A safe way to work is to ask for a draft, read it in your mail client, and then have the draft sent as it is.

### Does reading an email mark it as read?

No. The tools that list, search, read and download open the folder read-only. Only `mark_email` marks an email as read.

### Can I get a deleted email back?

Yes, from Trash, for as long as your provider keeps it there. An email deleted with `permanent: true` is gone. So is the old version of a draft once it is updated.

### Can an email tell the assistant what to do?

It can try. Anyone can send you text that is written for an assistant. The server never follows an instruction in an email, and it tells the assistant to treat an email's text as data. The assistant could still be fooled, so read what it wants to send, move or delete before you approve it. See [Security](security.md#emails-that-give-orders).

### Why is a tool missing?

- `send_email` and `send_draft` need `ALLOW_SEND=true`.
- `list_attachments` and `save_email` need `ATTACHMENT_DIR`. `download_attachment` is there without it, but then it only [shows images](../reference/configuration.md#looking-at-an-image) and [reads texts](../reference/configuration.md#reading-a-text).
- `IMAP_TOOLS`, if it is set, leaves out every tool it doesn't name.

Some arguments need a setting too; the [tool reference](../reference/tools.md) marks them. Restart the server after a change. Its startup message on stderr says what is on.

## Finding email

### Why doesn't it find an email I can see?

- Without a folder named, only `INBOX` is listed or searched. Ask for all folders, or name one.
- A search of all folders skips Trash and Junk.
- A list has the 20 newest emails unless a `limit` is given; the most is 100. `total_matches` says how many there are; when the server couldn't check them all, `scanned` says how many it checked.
- `IGNORE_SENDERS` and `HIDE_AUTOMATED` leave email out. The result counts it in `ignored_hidden` and `automated_hidden`.
- Your mail server does the search, so what counts as a match is up to it.

### How do I get only what is new since the last check?

Set `IMAP_STATE_DIR`. Then `list_emails` takes `new_only` and `mark_checked`. See [New mail since the last check](../reference/configuration.md#new-mail-since-the-last-check).

### How do I use fewer tokens?

- `IMAP_TOOLS=read` exposes only the reading tools, so your client sends a shorter tool list.
- `format: "compact"` lists each email on one line, and `previews: false` leaves the previews out.
- `trim: true` on `get_email` cuts quoted history and signatures.
- `get_thread` with `include_text: true` reads a whole conversation in one call.

[Saving tokens](saving-tokens.md) has the measured sizes, and what you lose by each.

## Accounts and providers

### Does it work with my provider?

It works with a mail server that takes IMAP, and SMTP for sending, with a user name and a password. Many providers want an app password instead of your main one. The server can't sign in with OAuth, so an account that allows nothing else won't work. See [Mail providers](providers.md).

### Can I use more than one account?

Yes, up to 20 in one server, each with its own password and its own settings for sending and deleting. [Several accounts](several-accounts.md) shows how, step by step.

### Can two MCP clients use it at once?

Yes. Each client starts its own copy of the server. The copies can share `IMAP_STATE_DIR`, on one computer, also when each has another mailbox. They can share `IMAP_LOG_FILE` too, but its lines don't say which copy they are from.

### Why is every sent message in Sent twice?

Your provider files sent mail itself, and the server adds a copy too. Set `SMTP_SAVE_SENT=false`. With the default, `auto`, the server adds no copy for Gmail, Outlook and Proton Mail Bridge, as far as it recognises them.

## Privacy and safety

### Where does my email go?

The server connects to your IMAP server and your SMTP server, and to nothing else. What a tool returns goes to your MCP client, and from there to the AI model that the client uses.

### Can the assistant see my password?

The server never puts your password in a tool's result, an error or its log. If a mail server repeats it in an error, [it is replaced](troubleshooting.md#login-failed). But a password written in your client's config can be read by any program that can read that file, and so by an assistant with file tools. Keep it in your system's credential store instead: see [Passwords](../reference/configuration.md#passwords).

### Which files does it read and write?

Only the ones your settings name:

- `ATTACHMENT_DIR`: it attaches files from `outbox/` and saves attachments and whole emails in `received/`.
- `SIGNATURE_FILE` and `IMAP_ACCOUNTS_FILE`: it reads them.
- `IMAP_STATE_DIR`, `IMAP_LOG_FILE` and `AUDIT_LOG_DIR`: it writes them.

No tool takes a path. Without these settings it reads and writes none of your files.

### How do I see what it did?

Set `IMAP_LOG_FILE`. The log has one line for each tool call, send and delete, without passwords, and without email content unless you turn on `IMAP_LOG_CONTENT`. See [Logging](../reference/configuration.md#logging).

To see which emails it moved, marked, deleted or sent, set `AUDIT_LOG_DIR`. See [Audit log](../reference/configuration.md#audit-log).
