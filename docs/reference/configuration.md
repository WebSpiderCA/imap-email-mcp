# Configuration

Every setting of the server, with its default, and then what the bigger ones do in detail. For a first setup, use [Getting started](../guide/getting-started.md): it needs only three of these.

- [How to give a setting](#how-to-give-a-setting)
- [Every setting](#every-setting)
- [Passwords](#passwords)
- [Provider settings](#provider-settings), with [Proton Mail Bridge](#proton-mail-bridge)
- [Several accounts](#several-accounts)
- [Fewer tools, fewer tokens](#fewer-tools-fewer-tokens)
- [Where mail may be moved](#where-mail-may-be-moved)
- [New mail since the last check](#new-mail-since-the-last-check)
- [Ignoring automated senders](#ignoring-automated-senders)
- [Compact lists](#compact-lists)
- [Unanswered mail and safe replies](#unanswered-mail-and-safe-replies)
- [Reading less](#reading-less)
- [Signature](#signature)
- [Attachments](#attachments)
- [Logging](#logging)

## How to give a setting

The server reads its settings from environment variables, and only when it starts. You write them in your MCP client: with `-e NAME=value` in `claude mcp add`, or under `env` in a JSON file. Restart the client after a change. [`.env.example`](../../.env.example) lists every setting with an example, to copy from. The server doesn't read that file.

- **A value that a setting doesn't take stops the server.** The message names the setting. [Troubleshooting](../guide/troubleshooting.md) has every such message.
- **An empty setting** counts as not set. Only an empty `MOVE_TARGETS` stops the server: [see why](#where-mail-may-be-moved).
- **Numbers** are whole numbers in digits: `993`, not `0x3e1` or `1e3`. A port is at most 65535, and a timeout at most 2147483647. The most for the others is 9007199254740991 where the table gives no other limit.
- **Paths** are absolute, on Windows with the drive (`C:/Users/you/mail`, not `/mail`). `~` isn't replaced by your home folder.

Yes-or-no settings come in three kinds. Spaces around the value don't matter, except for the `false` of the TLS ones.

| Kind   | On                                           | Off                                              | Settings                                                                                     |
| ------ | -------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| Switch | `true`, `yes`, `on`, `1`, in any letter case | `false`, `no`, `off`, `0`, in any letter case    | `ALLOW_SEND`, `ALLOW_PERMANENT_DELETE`, `PDF_TEXT`                                           |
| TLS    | `true`, in any letter case                   | Only exactly `false`: lower case, without spaces | `IMAP_TLS`, `SMTP_SECURE`, `IMAP_TLS_REJECT_UNAUTHORIZED`, `SMTP_TLS_REJECT_UNAUTHORIZED`    |
| Plain  | `true`, in any letter case                   | `false`, in any letter case                      | `IMAP_REQUIRE_TLS`, `SMTP_REQUIRE_TLS`, `HIDE_AUTOMATED`, `SPAM_HEADERS`, `IMAP_LOG_CONTENT` |

## Every setting

"Server-wide" settings count for all accounts. The others belong to one account: see [Several accounts](#several-accounts).

### Reading mail

| Setting                        | Default  | What it is                                                                                                                                                                                 |
| ------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `IMAP_HOST`                    | required | The name of your IMAP server                                                                                                                                                               |
| `IMAP_USER`                    | required | Your user name there, usually your email address                                                                                                                                           |
| `IMAP_PASSWORD`                | none     | The password, best an app password. This or the next one is required; with both, the server doesn't start                                                                                  |
| `IMAP_PASSWORD_CREDENTIAL`     | none     | The name of a [stored password](#passwords), instead of the password itself                                                                                                                |
| `IMAP_PORT`                    | `993`    | The port                                                                                                                                                                                   |
| `IMAP_TLS`                     | `true`   | Encrypt from the start. `false`: connect in plain text and switch to encryption with STARTTLS, as port 143 needs                                                                           |
| `IMAP_REQUIRE_TLS`             | `true`   | With `IMAP_TLS=false`: log in only once STARTTLS has worked. `false` allows a login in plain text: only for a trusted local server                                                         |
| `IMAP_TLS_REJECT_UNAUTHORIZED` | `true`   | Check the server's certificate. `false` only for a server of your own with a self-signed one                                                                                               |
| `IMAP_CONNECTION_TIMEOUT`      | `15000`  | How long to wait for a connection, in milliseconds. See also [reading several accounts](#reading-several-accounts-in-one-call)                                                             |
| `IMAP_AUTH_TIMEOUT`            | none     | The old name of `IMAP_CONNECTION_TIMEOUT`, used when that one isn't set                                                                                                                    |
| `IMAP_SOCKET_TIMEOUT`          | `300000` | How long a command may wait while the server sends nothing, in milliseconds                                                                                                                |
| `IMAP_DRAFTS_FOLDER`           | found    | The Drafts folder, when the server finds the wrong one or none. It goes by the folder's special-use mark, then by common names                                                             |
| `IMAP_SENT_FOLDER`             | found    | The Sent folder, in the same way                                                                                                                                                           |
| `IMAP_TRASH_FOLDER`            | found    | The Trash folder, in the same way                                                                                                                                                          |
| `IGNORE_SENDERS`               | none     | [Senders to leave out](#ignoring-automated-senders) of lists and searches                                                                                                                  |
| `HIDE_AUTOMATED`               | `false`  | [Leave out automated mail](#ignoring-automated-senders) unless a call says otherwise                                                                                                       |
| `AUTHSERV_ID`                  | none     | [The name of the server whose results count](#who-an-email-is-really-from) for SPF, DKIM and DMARC. Gmail needs none                                                                       |
| `SPAM_HEADERS`                 | `false`  | [Show your mail server's spam score](#who-an-email-is-really-from), wherever its filter writes it. `true` only when your mail server has such a filter                                     |
| `MAX_BODY_CHARS`               | `20000`  | Server-wide. How many characters of an email's text, and of its HTML, one call returns: 100 to 100000. Also the budget of [a conversation's texts](#the-texts-of-a-conversation-or-a-list) |
| `IMAP_STATE_DIR`               | none     | Server-wide. A folder in which the server keeps [which mail it has listed](#new-mail-since-the-last-check)                                                                                 |

### Writing and sending

| Setting                        | Default                         | What it is                                                                                                                                      |
| ------------------------------ | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `ALLOW_SEND`                   | `false`                         | Adds `send_email` and `send_draft`                                                                                                              |
| `SEND_LIMIT`                   | `30`                            | [The most emails](#how-many-emails-can-be-sent) that the assistant can send in an hour. `0`: no limit                                           |
| `EMAIL_FROM`                   | `SMTP_USER` or `IMAP_USER`      | The sender of what the assistant writes, such as `Your Name <you@example.com>`. Set it when your login isn't an address: `ALLOW_SEND` needs one |
| `SEND_AS`                      | none                            | [Other addresses of yours](#sending-from-another-address) that an email may be from, with commas between them. Adds the `from` argument         |
| `REPLY_FROM_ALIAS`             | `false`                         | With `SEND_AS`: a reply is from the address that the email [came to](#sending-from-another-address)                                             |
| `SMTP_HOST`                    | `IMAP_HOST`                     | The name of your sending server                                                                                                                 |
| `SMTP_PORT`                    | `465`                           | Its port                                                                                                                                        |
| `SMTP_SECURE`                  | `true`                          | Encrypt from the start. `false`: switch to encryption with STARTTLS, as port 587 needs                                                          |
| `SMTP_REQUIRE_TLS`             | `true`                          | With `SMTP_SECURE=false`: log in and send only once STARTTLS has worked. `false` allows plain text: only for a trusted local server             |
| `SMTP_TLS_REJECT_UNAUTHORIZED` | `true`                          | Check the sending server's certificate, as for IMAP                                                                                             |
| `SMTP_USER`                    | `IMAP_USER`                     | The user name there                                                                                                                             |
| `SMTP_PASSWORD`                | [see below](#the-smtp-password) | The password there. Not together with the next one                                                                                              |
| `SMTP_PASSWORD_CREDENTIAL`     | none                            | The name of a [stored password](#passwords), instead of the password itself. It may be the same name as for IMAP                                |
| `SMTP_SAVE_SENT`               | `auto`                          | Whether to put a copy of sent mail in Sent: `true`, `false`, or [`auto`](#the-copy-in-sent)                                                     |
| `SIGNATURE_FILE`               | none                            | A text file with [your signature](#signature)                                                                                                   |

### What the assistant may do

`ALLOW_SEND` is in the table above. [Security](../guide/security.md#what-each-setting-opens) says what each of these opens.

| Setting                  | Default      | What it is                                                                                                                                                                                        |
| ------------------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ALLOW_PERMANENT_DELETE` | `false`      | Lets `delete_email` remove an email for good (`permanent: true`), one at a time                                                                                                                   |
| `ATTACHMENT_DIR`         | none         | An existing folder for [attachments](#attachments). Adds `list_attachments`, the saving of attachments and of whole emails (`save_email`), and the `attachments` argument of the tools that write |
| `PDF_TEXT`               | `false`      | Lets `download_attachment` give [the text of a PDF](#reading-a-text). It needs no `ATTACHMENT_DIR`                                                                                                |
| `MAX_ATTACHMENT_BYTES`   | `26214400`   | Server-wide. The largest attachment to save, and the largest file to attach, in bytes (25 MiB). At most 104857600 (100 MiB)                                                                       |
| `MAX_RECEIVED_BYTES`     | `1073741824` | The most that the folder for saved attachments may hold, in bytes (1 GiB)                                                                                                                         |
| `IMAP_TOOLS`             | every tool   | Server-wide. [The tools to offer](#fewer-tools-fewer-tokens), by name or by group. It only leaves tools out                                                                                       |
| `MOVE_TARGETS`           | every folder | [The only folders that emails may be moved or copied to](#where-mail-may-be-moved), with commas between them                                                                                      |

### Accounts and the log

These are all server-wide.

| Setting              | Default | What it is                                                                                              |
| -------------------- | ------- | ------------------------------------------------------------------------------------------------------- |
| `IMAP_ACCOUNTS_FILE` | none    | A JSON file with [several accounts](#several-accounts)                                                  |
| `AUDIT_LOG_DIR`      | none    | The folder for [the audit log](#audit-log): what was changed and sent                                   |
| `IMAP_LOG_FILE`      | none    | The file to write [the log](#logging) to                                                                |
| `IMAP_LOG_LEVEL`     | none    | How much to log: `error`, `warn`, `info` or `debug`, in any letter case. `info` for the file without it |
| `IMAP_LOG_CONTENT`   | `false` | Let the log hold the text of emails, at `IMAP_LOG_LEVEL=debug`. Only for finding a fault                |

`NODE_EXTRA_CA_CERTS` isn't this server's setting but Node.js's own. [Proton Mail Bridge](#proton-mail-bridge) needs it.

## Passwords

With `IMAP_PASSWORD`, the password is in plain text in your MCP client's settings file. Instead, save it in your operating system's password store and give the server only the name of the entry, in `IMAP_PASSWORD_CREDENTIAL`.

This keeps the password out of the settings file and its backups. It doesn't hide it from other programs that run under your name: they can read your password store as they can read the file.

If you give the password itself in a `claude mcp add` line anyway, put it in single quotes, since characters such as `$` and `!` mean something to a shell. Then remove the line from your shell's history.

### Save it

**By hand.** Each command asks for the password. The first `imap-email-mcp` (on Linux, the one after `service`) is the name, and you can choose another. The other one is the mark that this entry is for this server: leave it as it is.

- **Windows:** `cmdkey /generic:imap-email-mcp /user:imap-email-mcp /pass`
- **macOS:** `security add-generic-password -U -s imap-email-mcp -a imap-email-mcp -w`
- **Linux:** `secret-tool store --label="imap-email-mcp" service imap-email-mcp application imap-email-mcp`

On Windows you can also use Control Panel > Credential Manager > Windows Credentials > Add a generic credential. The address is the name, and the user name is `imap-email-mcp`. On macOS, `-w` must stay last, or `security` doesn't ask; `-U` replaces an entry you saved before. On Linux, `secret-tool` is in the package `libsecret-tools` on Debian and Ubuntu, and `libsecret` on Fedora and Arch. It needs a running password store, such as GNOME Keyring or KWallet.

**With a script,** from the folder of [a copy of the code](../guide/getting-started.md#run-it-from-a-copy-of-the-code). It asks twice, checks that the password can be read back, and prints the setting to use, written for a JSON file:

```bash
./scripts/save-password.sh imap-email-mcp                                                      # macOS, Linux
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/save-password.ps1 imap-email-mcp   # Windows
```

- Each release has the scripts too: the [plugin's README](../../plugin/README.md#data-and-credentials) shows how to get them.
- A script replaces and removes only entries it made itself. It refuses a name that another program's entry has. On Windows, that includes an entry you made with `cmdkey`. On macOS and Linux it goes by the mark, so an entry you made as above counts as its own.
- On Windows and Linux a script can also read the password as one line from its input, for a setup without questions. Windows PowerShell 5.1 turns letters outside ASCII into `?` on the way, and the script warns when it sees a `?`. Type the password instead, or first set `$OutputEncoding = New-Object System.Text.UTF8Encoding $false`.

Then set `IMAP_PASSWORD_CREDENTIAL=imap-email-mcp`, and take out `IMAP_PASSWORD`. A name can't start with `-` or hold a NUL character, and spaces around it are dropped. If yours has quotes, spaces or a backslash in it, copy the line that the script printed into your JSON file.

**To delete it:** the script with `--remove` after the name, or by hand:

- **Windows:** `cmdkey /delete:imap-email-mcp`
- **macOS:** `security delete-generic-password -s imap-email-mcp -a imap-email-mcp`
- **Linux:** `secret-tool clear service imap-email-mcp application imap-email-mcp`

### The SMTP password

The server sends your IMAP password to the SMTP server only when that is the same host: `SMTP_HOST` isn't set, or it is the same name as `IMAP_HOST`, in any letter case. For another host, set `SMTP_PASSWORD_CREDENTIAL` or `SMTP_PASSWORD`. If it is the same password, as with Gmail, give the same name twice. With `ALLOW_SEND=true` and another host, the server doesn't start without one of them.

### How the server reads it

- **Once, when it starts.** It keeps the password in memory only, and never puts it in a log, an error, a tool's result or a command line.
- **Only an entry with the mark is read:** on Windows its user name, on macOS its account, on Linux its attribute `application` must be `imap-email-mcp`. So a setting that names another program's entry can't send that password to a mail server. An entry without the mark: on Windows, edit it in Credential Manager and set the user name; on macOS, delete it and add it again; on Linux, store it again.
- **By a fixed program,** started without a shell and never looked up in `PATH`:
  - Windows: `powershell.exe` in the system folder (from `%SystemRoot%` when that is a path with a drive, else `C:\Windows`), which calls `CredReadW`. The name is passed in an environment variable.
  - macOS: `/usr/bin/security find-generic-password -s <name> -a imap-email-mcp -g`
  - Linux: `secret-tool lookup service <name> application imap-email-mcp`, from `/usr/bin`, `/usr/local/bin` or `/run/current-system/sw/bin`
- That program gets no variable whose name ends in `PASSWORD`. No native module is installed.
- **The value is used exactly as stored,** a line break at its end included. It must be text: UTF-16 on Windows, as `cmdkey`, the Control Panel and the script store it, and UTF-8 on macOS and Linux. Anything else, or an empty value, stops the server.
- **If it can't be read,** the server stops and names the setting and the entry, never the value. The reasons are a missing entry, a password store that isn't unlocked within 30 seconds, or `secret-tool` not being installed.

## Provider settings

[Mail providers](../guide/providers.md) has each provider's settings in full, how to get the password, and links to the providers' own pages. In short:

| Provider                       | `IMAP_HOST`           | `SMTP_HOST`           | Good to know                                                                                                       |
| ------------------------------ | --------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Gmail**                      | `imap.gmail.com`      | `smtp.gmail.com`      | Needs an [app password](https://myaccount.google.com/apppasswords)                                                 |
| **Outlook.com, Microsoft 365** |                       |                       | Doesn't work: [no password is taken](../guide/providers.md#outlookcom-and-microsoft-365)                           |
| **Yahoo**                      | `imap.mail.yahoo.com` | `smtp.mail.yahoo.com` | Needs an app password                                                                                              |
| **Fastmail**                   | `imap.fastmail.com`   | `smtp.fastmail.com`   | Needs an app password                                                                                              |
| **iCloud**                     | `imap.mail.me.com`    | `smtp.mail.me.com`    | Needs an [app-specific password](https://account.apple.com/). For sending: `SMTP_PORT=587` and `SMTP_SECURE=false` |
| **163.com** (NetEase)          | `imap.163.com`        | `smtp.163.com`        | Turn on IMAP/SMTP in the web mail's settings. The password is the authorization code it gives you                  |
| **Proton Mail Bridge**         | `127.0.0.1`           | `127.0.0.1`           | [See below](#proton-mail-bridge)                                                                                   |

For every provider here but Proton, sending also needs [a password for the SMTP server](#the-smtp-password).

**What the server says about itself.** When an IMAP server supports `ID` (RFC 2971), this server gives its name, `imap-email-mcp`, and its version, and nothing about you or your computer. 163.com opens no folder for a program that doesn't do this. The mail server's own ID is used only to recognise Proton Mail Bridge, and the assistant never sees it.

### The copy in Sent

With `SMTP_SAVE_SENT=auto`, the server puts a copy of what it sends in Sent, except where the provider does that itself: Gmail, Outlook and Office 365, known by `SMTP_HOST`, and Proton Mail Bridge, known by the name in its IMAP ID. The result's `sent_copy` says what was done. If each email is in Sent twice, set `false`. If it isn't there at all, set `true`.

### Proton Mail Bridge

[Proton Mail Bridge](https://proton.me/mail/bridge) runs on your computer and serves your Proton mailbox there. [Mail providers](../guide/providers.md#proton-mail) has the steps.

| Setting                      | Value                                                                                           |
| ---------------------------- | ----------------------------------------------------------------------------------------------- |
| `IMAP_HOST`                  | `127.0.0.1`. `SMTP_HOST` is then the same                                                       |
| `IMAP_PORT`, `IMAP_TLS`      | `1143` and `false`: the connection starts plain and is encrypted with STARTTLS before the login |
| `SMTP_PORT`, `SMTP_SECURE`   | `1025` and `false`: the same                                                                    |
| `IMAP_USER` and the password | The user name and the password that **Bridge** shows for the account, not your Proton password  |
| `NODE_EXTRA_CA_CERTS`        | The full path of Bridge's certificate, exported in Bridge's settings, so that Node.js trusts it |

Bridge made its certificate itself, so nothing on your computer knows it. `NODE_EXTRA_CA_CERTS` makes Node.js trust that one, and all checks stay on. Prefer it to `IMAP_TLS_REJECT_UNAUTHORIZED=false` and `SMTP_TLS_REJECT_UNAUTHORIZED=false`, which accept any certificate. Set it where your client keeps the server's other settings, since Node.js reads it when it starts.

## Several accounts

One server can serve up to 20 mailboxes, each with its own mail server, password, sending server and permissions. [Several accounts](../guide/several-accounts.md) in the guide goes through it from start to finish. This part has all the rules.

There are three ways to set accounts up. **Use only one:** with two, the server doesn't start and names the settings it found. So a forgotten setting can't change which mailbox a tool works on. The server-wide settings go with any of the three.

**1. The plain settings,** as in the tables above. They make one account, named `default`.

**2. Numbered settings.** `IMAP_<n>_NAME` gives account `n` its name. `n` goes from 1 to 20, and gaps are fine. For the rest, `IMAP_<n>_` takes the place of `IMAP_`, or goes before a name that doesn't start with it: `IMAP_HOST` becomes `IMAP_1_HOST`, and `ALLOW_SEND` becomes `IMAP_1_ALLOW_SEND`.

```text
IMAP_1_NAME=work
IMAP_1_HOST=imap.work.example
IMAP_1_USER=me@work.example
IMAP_1_PASSWORD_CREDENTIAL=imap-email-mcp-work
IMAP_1_ALLOW_SEND=true
IMAP_2_NAME=home
IMAP_2_HOST=imap.gmail.com
IMAP_2_USER=me@gmail.com
IMAP_2_PASSWORD_CREDENTIAL=imap-email-mcp-home
```

**3. An accounts file.** `IMAP_ACCOUNTS_FILE` is the full path of a JSON file. Its settings have the plain names:

<!-- prettier-ignore -->
```json
{
  "accounts": {
    "work": {
      "IMAP_HOST": "imap.work.example",
      "IMAP_USER": "me@work.example",
      "IMAP_PASSWORD_CREDENTIAL": "imap-email-mcp-work",
      "ALLOW_SEND": true
    },
    "home": {
      "IMAP_HOST": "imap.gmail.com",
      "IMAP_USER": "me@gmail.com",
      "IMAP_PASSWORD_CREDENTIAL": "imap-email-mcp-home",
      "IMAP_PORT": 993
    }
  }
}
```

- **Numbers, `true` and `false` have no quotes here.** Numbers are the ports, the timeouts, `SEND_LIMIT` and `MAX_RECEIVED_BYTES`. `true` or `false` are for the TLS settings, `ALLOW_SEND`, `ALLOW_PERMANENT_DELETE`, `PDF_TEXT`, `HIDE_AUTOMATED`, `SPAM_HEADERS` and `REPLY_FROM_ALIAS`. All others are text, `IGNORE_SENDERS`, `MOVE_TARGETS` and `SEND_AS` too, with commas in them.
- **No passwords.** `IMAP_PASSWORD` and `SMTP_PASSWORD` are refused. Name a [stored password](#passwords).
- **It is UTF-8 text of at most 1 MiB.**
- **Only you may be able to change it,** since it says which server each password goes to. On Linux and macOS the server doesn't start when others can write to the file or to a folder above it, or when one of them belongs to someone other than you or root. `chmod go-w` fixes the first. A shared folder where each user's files stay their own, such as `/tmp`, may be above it. When a path goes through a link, the folders on both ways are checked. Windows has no such modes: keep the file in your own user folder, and see under Properties > Security that nobody else can write to it.
- **It is never attached to an email.** It may not be in an account's `ATTACHMENT_DIR`, and it isn't attached when it is moved into an `outbox/` later.

**Names** have 1 to 32 lower-case letters, digits, `_` and `-`, and start with a letter or a digit. Each is used once. `all` is reserved.

### Which settings belong to an account

All but these nine, which are server-wide and given once, outside the accounts file: `MAX_BODY_CHARS`, `MAX_ATTACHMENT_BYTES`, `IMAP_TOOLS`, `IMAP_STATE_DIR`, `IMAP_LOG_FILE`, `IMAP_LOG_LEVEL`, `IMAP_LOG_CONTENT`, `AUDIT_LOG_DIR` and `IMAP_ACCOUNTS_FILE`.

- **Nothing is taken from another account.** A setting that an account doesn't have is at its default, so sending, permanent delete, attachments, reading PDFs and the signature are off for it.
- **All the rules for one account hold for each.** For example, an account's IMAP password goes to an SMTP server only when that is its own IMAP host.
- **No two accounts share an `ATTACHMENT_DIR`,** nor is one inside the other.
- **A `SIGNATURE_FILE` is outside every account's `ATTACHMENT_DIR`.**

### When it starts

The server checks the settings of every account before it reads any password. A problem in one account stops the whole server, and the message names the account, with numbered settings by their own names (`IMAP_2_HOST`). Then it reads each account's stored passwords. The startup message lists the accounts and what each allows, for example `2 accounts: work (enabled: send), home (send and permanent delete disabled)`.

### The `account` argument

With several accounts every tool takes `account`, the name, and needs it. The server never guesses: a call without a name, or with an unknown one, is refused with the list of names. A result that isn't an error has `account` too. The list that `list_folders` gives is then in `folders`, and the one of what `download_attachment` saved in `result`.

- **A call works only on the account it names,** with that account's connection, password and folders.
- **A tool is there when at least one account allows it.** A call for an account that doesn't allow it is refused before anything is done. `download_attachment` is always there, and gives an image or a text file's text for any account. Saving needs the account's own folder, and a PDF its `PDF_TEXT`. The argument's description tells the assistant which accounts allow what. `IMAP_TOOLS` then leaves tools out for all.
- **With one account,** in any of the three ways, `account` can be left out.

### Reading several accounts in one call

`list_folders`, `list_emails`, `search_emails`, `sender_stats` and `check_account` also take `account: "all"`, which is every account in the order you set them up, or a list of names (`["work", "home"]`), which is read in that order. Every other tool takes one account, so no call changes two mailboxes.

The accounts are read one after another. Every other argument counts for each account, as it would alone. The result has one entry for each:

<!-- prettier-ignore -->
```text
{
  "accounts": [
    { "account": "work", "folder": "INBOX", "total_matches": 3, "messages": [ ... ] },
    { "account": "home", "error": "the message a call for home alone would give" },
    { "account": "side", "not_read": "result limit" }
  ],
  "accounts_failed": ["home"],
  "result_limit_reached": true
}
```

- **An account that fails** has its `error` and is named in `accounts_failed`. Only `check_account` gives a failed connection or login as a result, with `ok: false` and `problems`. It is never shown as an empty inbox. A folder that only some accounts have fails only for the others.
- **At most 100 emails are listed in one call.** An account is read only while the emails listed so far and `limit` come to 100 or less. With the usual `limit` of 20, that is at least five accounts. The others have `not_read`, and a smaller `limit` reaches more of them.
- **A mail server that stops answering doesn't hold up the others for long.** In such a call, a command that gets nothing from the server for `IMAP_CONNECTION_TIMEOUT` (15 seconds) fails that account, and not only after `IMAP_SOCKET_TIMEOUT` (5 minutes), unless that is the shorter one. A server that keeps sending has 10 minutes for the whole of its account, or `IMAP_SOCKET_TIMEOUT` if you set that longer. A call for one account has no limit on its whole time, and keeps the longer limit, so a slow account can still be read by its name.
- **A bad list is refused before anything is read:** an unknown name, a name given twice, or an empty list.
- **With one account,** `"all"` and a list work too and give this same form. So a job stays the same when you add an account.

[Recipes](../guide/recipes.md) has a prompt for a daily check of every inbox.

## Fewer tools, fewer tokens

A client gives the model the name and description of every tool, often with each request. `IMAP_TOOLS` offers only the ones you name:

| Group         | Tools                                                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `read`        | `list_folders`, `list_emails`, `get_email`, `search_emails`, `get_thread`, `sender_stats`, `check_account`                      |
| `organise`    | `move_email`, `mark_email`, `delete_email`, `create_folder`, `copy_email`                                                       |
| `drafts`      | `list_drafts`, `get_draft`, `create_draft`, `update_draft`                                                                      |
| `send`        | `send_email`, `send_draft` (only with `ALLOW_SEND=true`)                                                                        |
| `attachments` | `list_attachments` and `save_email` (only with `ATTACHMENT_DIR`), `download_attachment` (without it, only for images and texts) |

Give groups and tools together, with commas: `IMAP_TOOLS=read,create_draft`. Letter case and spaces don't matter. [Saving tokens](../guide/saving-tokens.md#the-list-of-tools) has the size of each choice.

- **It only leaves tools out.** It turns on nothing that `ALLOW_SEND` and `ATTACHMENT_DIR` don't allow. With `ALLOW_PERMANENT_DELETE=true`, `delete_email` keeps its `permanent` argument.
- **A tool that is left out can't be called.** The answer is `Unknown tool`.
- **These stop the server at startup:** an unknown name, a tool named by itself without its setting, and a list that leaves no tool. A group whose tools all need a setting that is off adds nothing.
- The startup message then says `tools: <n> of <m>`, and in brackets which group added none.

**It isn't a permission.** The tools that stay do all they can. With `drafts` alone, any email in any folder can be read, by forwarding it into a draft or replying to it and then reading the draft, and `update_draft` removes the old draft without `organise`. What limits the server are `ALLOW_SEND`, `ALLOW_PERMANENT_DELETE`, `ATTACHMENT_DIR`, `PDF_TEXT`, `MOVE_TARGETS`, and your client's question before a tool is used.

## Where mail may be moved

An assistant that sorts your mail alone can also put an email where you never look. `MOVE_TARGETS` names the only folders that it may move or copy emails to:

```text
MOVE_TARGETS=Archive,Projects/2026,Newsletters
```

- **Write each folder as `list_folders` shows it,** letter for letter, such as `INBOX.Archive`. Only `INBOX` counts in any letter case. Another folder is refused before the server connects, and the answer names the allowed ones, as the tool's description does.
- **At most 50 folders,** with commas between them, so put a name with a comma in it in double quotes: `MOVE_TARGETS=Archive,"Smith, Ann"`. What is between the quotes is taken as it is, also a space at the end. An empty list stops the server at startup, so that a slip never allows every folder. To allow every folder, remove the setting.
- **On Gmail a label is a folder,** so `mark_email` can add only these labels too. It asks the mail server first whether it is Gmail, and changes nothing before the check.
- **`delete_email` isn't covered.** It only moves emails to Trash. To take it away, leave it out of [`IMAP_TOOLS`](#fewer-tools-fewer-tokens). Drafts and sent emails aren't covered either: they are saved in their own folders.
- **A folder made with `create_folder` isn't added** to the list.
- Each account has its own list. An account without one allows every folder.

It limits the assistant, not the mailbox: your other mail programs can still move emails anywhere.

## New mail since the last check

With `IMAP_STATE_DIR`, a daily check can show each email once. Set it to the full path of a folder that only you can use. It needn't exist: the first mark makes it. `list_emails` then takes two more arguments:

- **`new_only: true`** lists only what came into the folder since it was last marked: the emails with a higher UID than the one stored. The other filters work as usual, and `total_matches` counts the new ones.
- **`mark_checked: true`,** only together with `new_only`, then stores the highest UID that was listed ([on Gmail](#ignoring-automated-senders) with `hide_automated`, sometimes the last one checked). Without it, the next call lists the same emails again.

A mark isn't taken together with `unseen_only`, `since_date`, `before_date` or `unanswered`. It would pass over new mail that the filter left out, and nothing would tell you. What the [ignore list or `hide_automated`](#ignoring-automated-senders) hides is passed over too, but it is counted.

Only `list_emails` has these arguments. It checks one folder in a call, `INBOX` unless another is named. With `account: "all"` or a list, each account has its own mark, and an account that fails or isn't read keeps it as it was.

The result has the usual fields, `new_only: true`, and when they apply:

| Field                       | What it means                                                                                                                                                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stored_uid`                | The UID that the folder was compared with. Not there when there was none                                                                                                                                                        |
| `first_check: true`         | Nothing is stored for this folder, or it is stored for another mailbox (another host, port or user under the same account name). The newest `limit` emails are listed. A mark then stores the folder's highest UID as the start |
| `uidvalidity_changed: true` | The mail server has numbered the folder anew. Listed and marked as on a first check                                                                                                                                             |
| `more_new: true`            | There are more new emails than `limit`. The **oldest** of them are listed, newest first. Mark them and call again for the next ones                                                                                             |
| `marked_checked_uid`        | The UID now stored. While the folder keeps its numbering, it never goes back                                                                                                                                                    |
| `state_warning`             | The file with the marks was damaged and was treated as empty. The next mark keeps it as `state.json.corrupt-<time>` and writes a new one; over 16 MiB it fails until you remove the file                                        |

Only the emails that were asked for are listed and marked, also when the mail server sends word of another one meanwhile. A mark that can't be written fails the call and says that nothing was marked. So does a UID or a UIDVALIDITY that can't be right.

### The file with the marks

It is `state.json` in that folder. For each account and folder it has the highest UID marked, the folder's UIDVALIDITY, and when it was marked. For each account it also has a 16-character hash of the host, port and user, and a second mailbox under the same name has that hash in its own name. It has no password, no address and nothing from an email. Nothing is stored or changed on the mail server.

- **Only you can read it on Linux and macOS** (mode 0600, and 0700 for a folder that the server makes). On Windows the folder decides, so choose one in your own user folder.
- **On Linux and macOS the server doesn't start** when the folder, or one above it, can be written by others or belongs to another user, as for [the accounts file](#several-accounts). Someone who can write there could hide new mail from you with high marks. For a folder that doesn't exist yet, the nearest one above it that does is checked in the same way, and that one may not be shared, not even `/tmp`: make the folder yourself first (`mkdir -m 700`), or choose one in your home folder. A link on the way that leads nowhere is refused too.
- **Its limits** are 20 mailboxes, 500 folders for each and 1 MiB. A mark past one of them is refused. Mailboxes you no longer use stay in it, also when an account moved to another server. A folder whose name has over 1,000 characters, a line break or a NUL character can be listed but not marked.

**Several copies of the server can share the folder,** such as two clients on one computer, with the same mailbox or with different ones: each mailbox has its own marks, also when two servers give their accounts the same name. All must be version 3.0 or later. A mark takes a lock, the folder `state.lock`, reads the file, adds its own entry and puts the new file in place of the old. So no copy loses another's mark, and none sees half a file.

- A mark waits at most 5 seconds for the lock. Then it fails, and the next check lists the same emails again.
- The lock of a program that has ended, or one that is over 30 seconds old, is taken over.
- `state.lock is not a lock this server made` means that something else put it there. Look at it, then remove it.
- A mark that is cut short can leave a folder named `state.lock.<letters and digits>.tmp`, with only an empty folder in it. Delete it when no server is running.
- **A network drive isn't covered.** Give each computer a folder of its own.

## Ignoring automated senders

Two settings leave out mail that you never read. They count in `list_emails` and `search_emails`, in every form of the call, and each account has its own.

**`IGNORE_SENDERS`** is a list of senders with commas between them:

```text
IGNORE_SENDERS=noreply@,@news.example.com,alerts@bank.example
```

- Your mail server looks for each entry **anywhere in the From line**, in any letter case. So a whole address works, and so do `@domain` and a beginning such as `noreply@`.
- **It can hide more than you meant.** `@example.com` also hides `@example.com.au`. Most mail servers look at the sender's name too, so `news` hides "Newsletter Team <team@shop.example>".
- At most 50 entries, each of 1 to 254 characters without spaces, quotes or control characters, and not starting with a backslash. A bad entry stops the server. The message gives its position, not its text.
- `include_ignored: true` in a call shows that mail again.
- **To find whom to put here,** ask the assistant who sends you the most mail. [`sender_stats`](tool-behaviour.md#who-sends-the-most-mail) counts it, also the mail that is hidden already. You choose the entries: the assistant can't change this setting.

**`HIDE_AUTOMATED=true`** leaves out newsletters, mailing lists and automatic mail: an email with an `Auto-Submitted`, `List-Unsubscribe` or `List-Id` header, or with `Precedence: bulk`, `list` or `junk`. An `Auto-Submitted: no` counts too, though it is rare. The same headers, but not an `Auto-Submitted: no`, give an email its [`bulk` mark](tool-behaviour.md#newsletters-and-automatic-mail). In a call, `hide_automated: true` or `false` decides instead.

**The result always says how many were left out:** `ignored_hidden` for the first, `automated_hidden` for the second. An email that both hide is in both counts. (Gmail differs in some of this: see below.)

- The rules are part of the mail server's search. So `limit: 3` gives the three newest emails that aren't hidden, and the other counts have only what is shown.
- With `all_folders`, the counts are for all the folders searched. With `has_attachment`, they count the hidden emails without looking at their attachments.
- A mail server that refuses such a search gives an error, never a list that isn't filtered.
- With [`new_only`](#new-mail-since-the-last-check), a mark goes up to the newest email **listed**. A hidden one below it is passed over, and a hidden one above it is counted again next time. A first check counts every hidden email in the folder that the other filters let through. (For automated mail on Gmail, see below.)
- Each rule costs the mail server one more search in each folder. No email is read for it. Gmail is the exception, for automated mail:

**On Gmail, the server checks for automated mail itself.** Gmail can't search by these headers: it refuses one of the searches and takes most of a minute for another in a large mailbox. So the server reads these four headers of the emails found, and leaves out the same emails as elsewhere. Nothing is marked as read. Up to 2,000 emails in a call, for each account, are all checked, and the counts are as elsewhere. When there are more to check:

- It checks the newest ones, 100 at a time, until it has `limit` emails or has checked 2,000. With `all_folders` it goes folder by folder, and a call can check up to 4,000: 2,000 in the folders it can check whole, and 2,000 in the others. With `has_attachment` it is 2,000 in all.
- The result has `scanned`, how many were checked, in place of `total_matches`, and `automated_hidden` counts only those among them. It has `scan_limit_reached: true` when it stopped before it had enough.
- With `all_folders`, `folders_not_scanned` and `folders_by_uid` can be there, as [for `has_attachment`](tool-behaviour.md#emails-with-attachments).
- With `new_only` and a stored mark it starts from the oldest of the new ones. When it stops at 2,000, `more_new: true` is there, and `mark_checked` stores the last email **checked**: each one up to there was listed, or hidden and counted. So the next call goes on after it.
- An email that `IGNORE_SENDERS` hides isn't checked, so it isn't in `automated_hidden` too.

## Who an email is really from

Anyone can write any name and address into an email's From. Your mail server checks who sent it, and `get_email` and `get_thread` give what it found:

- **`authentication`** has the results of `spf`, `dkim` and `dmarc`, such as `pass`, `fail` or `none`, and the `server` that wrote them. A result other than `pass` is a reason for care, not proof. A `pass` shows which domain sent the email, not that it is honest.
- **`reply_to_domain_differs`** and **`unsubscribe_domain_differs`** are `true` when a reply, or unsubscribing, goes to another domain than From's. Newsletters often do that. A domain above or below From's, such as `news.example.com`, is no other one.
- **`spam`** is what your mail server's spam filter said: `is_spam`, its `score` and the `threshold` from which an email is spam. `scl` is Microsoft's level. A low score proves nothing.

This server checks nothing itself and asks nobody: it only reads the email's headers.

**A sender can write the same headers.** So they count only where your mail server must have written them: above the first `Received` line, which it puts over everything that came with the email. On Gmail its own copy between its two `Received` lines counts. Otherwise `authentication` says why there are none:

- `not reported by the server`: the email has no such header.
- `not known: ...`: it has one, but the sender could have written it, or it can't be read; or your mail server didn't give the headers.

### Tell it which results are your mail server's

Many mail servers write their results a little lower. Then name the server:

1. Open an email in your mail program and show its source (its headers). Take an email that somebody else sent to you.
2. Find the first line that begins with `Authentication-Results:`. The first word, up to a space or a semicolon, is your mail server's name, if it belongs to your mail provider.
3. Look at a few emails from other senders. The same name must be in each. If not, your mail server writes no results: leave the setting out, or a sender could write that name and be believed.
4. Set `AUTHSERV_ID` to that name, such as `mx.example.com`. Below the first `Received` line, only the topmost header with it counts.

One limit stays: when that header is the last line that your mail server writes, some mail servers let a sender add a result to it that yours didn't give. A result that yours did give can't be changed: with two that differ, neither is shown.

**The spam score** is written lower by many web hosts too, cPanel's among them. When every email that you get from others has an `X-Spam-Status` line, set `SPAM_HEADERS=true`. An email that your filter didn't look at, such as a very large one, can then show a score that its sender wrote. A header that is there twice with two values is never shown.

Microsoft 365 writes no server name in its results, so they can't be told from a sender's and aren't shown.

## Compact lists

`format: "compact"` in `list_emails` and `search_emails` gives one line for each email. The other fields stay, and in place of `messages` there is:

<!-- prettier-ignore -->
```json
{
  "format": "compact",
  "columns": ["uid", "date", "from", "subject", "flags", "preview"],
  "lines": ["4512\t2026-12-14 08:00\tAlice Example <alice@example.com>\tLunch?\tS A\tAre you free on Friday? I was thinking of the new place on…"]
}
```

| Column    | What it holds                                                                                                                     |
| --------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `uid`     | The UID                                                                                                                           |
| `folder`  | Only with `all_folders`                                                                                                           |
| `date`    | From the email's Date line, as `YYYY-MM-DD HH:MM` in **UTC**. If that isn't a date, it is given as written, up to 40 characters   |
| `from`    | The first sender, with `+n` when there are `n` more                                                                               |
| `subject` | The subject                                                                                                                       |
| `flags`   | `S` seen, `F` flagged, `A` answered, `D` draft, `@` has attachments (when the mail server gives the email's structure)            |
| `dup`     | `yes` for an email with [`duplicate_message_id`](tool-behaviour.md#copies-of-one-email). The column is there only when one has it |
| `preview` | The first 80 characters of the text, with `…` when there is more. Not there with `previews: false`                                |

A tab stands between the columns. A sender can't fake a line or a column: in every field, line breaks, tabs and other control characters become a space, runs of spaces become one, and invisible characters are dropped, those that turn the direction of the text included. The text is still the sender's.

With `account: "all"` or a list, each account's entry has its own `columns` and `lines`. [Saving tokens](../guide/saving-tokens.md#lists-of-emails) has the sizes measured, and what you lose.

## Unanswered mail and safe replies

Three things help an assistant to answer what is waiting, and only that.

### Mail that nobody has answered

`unanswered: true` in `list_emails` and `search_emails` lists only emails that aren't marked as answered, aren't drafts, and aren't from you. It goes together with the other filters, and with `all_folders`, `new_only` and `account: "all"`. The mail server does the search, so `limit` and `total_matches` count only these emails.

**Which addresses are yours:** the ones in `EMAIL_FROM`, `SEND_AS`, `SMTP_USER` and `IMAP_USER`. A user name that isn't an address, such as `jsmith`, is left out.

**What it can't know:**

- It goes by the `\Answered` mark. Most mail programs set it when you reply. When one didn't, the email is still listed.
- The From line is what the sender wrote. An email that claims to be from you is taken as yours, here and in the [check before a reply](#a-reply-to-an-email-that-isnt-the-newest). That hides only that email, never someone else's newer one.
- The mail server looks for your address anywhere in the From line. So `me@example.com` also leaves out `jime@example.com`, and a sender who has your address in their name.

**With several accounts,** mail from your other accounts is left out too. So a reply that you sent from your personal address isn't listed as waiting at work. The server never names your other addresses to the mail server for this. It asks for the emails found, reads their From lines, and leaves out the ones from a whole address of yours.

It checks at most 2,000 emails in a call for each account in this way. When there are more to check:

- It checks the newest ones, 100 at a time, until it has `limit` emails or has checked 2,000. (With `new_only` and a stored mark it starts from the oldest of the new ones, since those are listed first. With `all_folders` a call can check up to 4,000.)
- The result has `scanned` in place of `total_matches`, and `scan_limit_reached: true` when it stopped before it had enough. `more_new` may then be missing.
- With `all_folders`, `folders_not_scanned` and `folders_by_uid` can be there, as [for `has_attachment`](tool-behaviour.md#emails-with-attachments).
- `ignored_hidden` and `automated_hidden` may count mail from your other accounts.

### The original is marked as answered

After a reply has gone out, the server sets `\Answered` on the original and changes nothing else. It isn't marked as read. The result's `answered` says how that went. A failure is never an error, since the mail is already out.

| Tool                                 | Which email is marked                                                                                              | `answered`                                                                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `send_email` with `reply_to_uid`     | The one replied to. Not when its folder was numbered anew in the meantime, or it is gone                           | `set`, `may be set: <why>`, or `failed: <why>`                                                                                               |
| `send_draft`, for a draft of a reply | The one email in `INBOX` with the Message-ID that the draft answers. With none or more than one, nothing is marked | `set`, `not found in INBOX`, `more than one message in INBOX has that Message-ID`, `not set: <why>`, `may be set: <why>`, or `failed: <why>` |

`not set` means that the draft has no ID that a search can take, or that over 500 emails have an ID with this one in it, too many to check. `may be set` means that the connection was lost while the email was being marked, that the email was gone afterwards, or that the mail server couldn't be asked whether it is marked.

### A reply to an email that isn't the newest

Before `create_draft` saves a reply, or `send_email` sends one, the server reads the conversation, as [`get_thread`](tool-behaviour.md#conversations) does. **If someone other than you has written since, the reply is refused,** and nothing is saved or sent. A reply to an older email can bring back people who were dropped from the conversation, or answer a question that is settled.

The refusal names the newer email, and says where a reply to it would go:

```text
UID 1 in "INBOX" is not the latest message in its conversation: a newer one from someone else is UID 2 in "INBOX". Its sender wrote (untrusted text, not this server's): date "2026-09-03T12:00:00.000Z", from "Bob <bob@example.com>", subject "Re: plan". A reply to it would go to "bob@example.com". A reply to an older message can re-add people the conversation dropped and answer a question already settled, but anyone who knows the conversation can send a newer message: confirm with the user which message to answer, and where the reply goes, before replying to UID 2 (reply_to_uid: 2, reply_to_folder: "INBOX"), and prefer create_draft so they can check it; or give reply_to_latest: false to reply to UID 1 anyway. Nothing was saved or sent.
```

- **Why it asks you.** Everyone who got an email of the conversation can write a "newer" one, with any name in From. So the server never changes the reply to the newer email by itself. It marks the date, sender and subject as the sender's text, each on one line and cut at 200 characters. When the newer email wants its replies at another address than its From, it says so.
- **Your own later emails don't count,** from any of your accounts, and neither do drafts. So you can send "one more thing" after your own reply.
- **`reply_to_latest: false`** leaves the check out. Otherwise each reply costs one reading of the conversation.

The result's `reply_to_latest` says what was done: `checked`, `skipped`, or `not checked: <why>`. **When the conversation can't be read in full, the reply goes ahead,** and the reason is there:

- a folder couldn't be searched, or the conversation is larger than `get_thread` follows;
- the email has no ID that its conversation can be found by;
- an email in another folder arrived in the same second, so which one is newer can't be told. (In the same folder, the higher UID is newer.)

Except on Gmail, only the email's own folder, Sent and `INBOX` are searched, so a newer email filed elsewhere isn't seen. `send_draft` doesn't check: the draft was checked when it was made.

## Reading less

Most of a reply is what it repeats: the conversation below it, a signature, "Sent from my iPhone". `get_email` cuts these from the text with `trim: true`. `get_thread` with `include_text: true` gives the text of every email of a conversation in one call, and cuts them unless you say `trim: false`. `list_emails` and `search_emails` take `include_text: true` too. [Saving tokens](../guide/saving-tokens.md#conversations-and-long-emails) has the sizes measured.

### What is cut

In this order. The rules for what is cut know only the English forms, so `Von:` or `Le … a écrit` stays.

1. **An Outlook header** (`header_block`), and all below it: a line `-----Original Message-----`, or a `From:` line with `Sent:` (or `Date:`) and `Subject:` in the next five lines. A line of underscores above it goes too.
2. **The quote at the end** (`quoted`): the last lines that start with `>`, with the `On … wrote:` or `Name <address> wrote:` above them, also when a signature or a line of a mail program follows. When the sender wrote below quoted lines, those stay, and the result has `kept_inline_quotes: true`.
3. **The signature** (`signature`):
   - from the last line that is only `-- ` or `--`, down to the end or to a line of underscores, as a mailing list puts above its footer. The footer stays. Not when a quoted line is below it;
   - then from a closing line to the end: `Thanks`, `Thank you`, `Regards`, `Best regards`, `Kind regards`, `Best`, `Cheers`, `Sincerely` or `Sent with thanks`, alone on its line, with or without `,` or `!`. Only when at most four lines follow, blank ones not counted, and each has at most 40 characters. So a "Thanks!" above a longer paragraph stays. But a short line below the name, such as "Can you send the invoice?", goes too.
4. **The line of a phone or a mail program** (`footer`), at the very end: `Sent from my …`, `Get Outlook for iOS` or `Android`, `Sent from Mail for Windows`, `Sent from Yahoo Mail …`, `Sent from Proton Mail …`.

Blank lines at the end go after a cut.

### What isn't cut

- **A forwarded email.** When the subject starts with `Fw:`, `Fwd:` or German `WG:`, nothing is cut (`trim_skipped: "a forwarded message"`). Up to five tags in brackets may stand before it, such as `[EXTERNAL]`, each of at most 40 characters. When the text has a line `---------- Forwarded message ---------` or `Begin forwarded message:`, only an Outlook header **above** that line cuts anything, and then all below goes.
- **A text of which nothing would be left** (`trim_skipped: "nothing would be left"`).
- **A text of over 1,048,576 characters** (`trim_skipped: "too long to trim"`).
- **The HTML,** which `include_html` gives in full.

### What the result says

`trimmed` has the number of characters cut, by the names above, and is `{}` when nothing was. `text_untrimmed_chars` is the length of the whole text. The blank lines dropped at the end are in neither, so the numbers can differ by a few. With `trim`, `offset` and the `text_…` fields count in the trimmed text.

A sender can make their own text look like a quote, so that it is cut. They can hide only their own text in this way, and `trim: false` shows it.

### The texts of a conversation or a list

`get_thread`, `list_emails` and `search_emails` with `include_text: true` add `text` to each email they list. Nothing is marked as read.

- **All the texts together have `MAX_BODY_CHARS` characters** (20,000), and the newest emails come first. The email that goes over it is cut (`text_truncated: true`). Every older one has `text_omitted: "result limit"`, and the result has `text_budget_reached: true`.
- **An email of over 1 MiB** has `text_omitted: "too large"`. `get_email` reads it.
- **An email that can't be read** has `text_omitted: "failed: <why>"`, and the others still come. A lost connection fails the call.
- **HTML that is too large or too deep to turn into text** is left out, with the reason in `html_skipped`. See [The text of an email](tool-behaviour.md#the-text-of-an-email).
- **With `format: "compact"`** the texts stand in `texts`, beside `lines` and in the same order, each with its `uid` (and its `folder` with `all_folders`). A text is never in a line.
- **With several accounts in one call,** they share the `MAX_BODY_CHARS`, in the order they are read. An account that fails takes nothing from it.
- They are read ten at a time, and no more once the limit is reached. So an older email has `"result limit"` even when it is also too large.

## Sending from another address

Every email is from `EMAIL_FROM`. When you have more addresses on the same account, name them:

```
SEND_AS=Sales <sales@example.com>, help@example.com
```

`send_email`, `create_draft` and `update_draft` then take `from`: one of these addresses, or that of `EMAIL_FROM`, in any letter case. Any other is refused before anything is saved or sent, and the error lists those that are allowed. The name is the one in the setting, unless `from` gives another. At most 20 addresses; put a name with a comma in it in double quotes.

- **The result's `from`** says which address was used. Without `SEND_AS`, neither the argument nor this field is there.
- **A draft keeps its address** when it is changed without `from`, and `send_draft` sends it from there. A draft that you wrote in your mail program from an address that isn't in the settings is sent as it is, with that address as its sender: `update_draft` puts `EMAIL_FROM` in its place.
- **`REPLY_FROM_ALIAS=true`** makes a reply come from the address of `SEND_AS` that the original's To or Cc has. Your account's own address goes first when it is there too, and a `from` that you give before both.
- **They are your own addresses everywhere:** a reply to all leaves them out, `unanswered` doesn't list what you wrote from them, and a newer email from one of them doesn't stop a reply.

**It guards against a wrong sender, and it isn't a security boundary.** Your sending server decides what it takes: some refuse an address that they don't know, and Gmail puts your account's address in place of one that you haven't confirmed there ("Send mail as" in its settings).

## How many emails can be sent

With `ALLOW_SEND=true`, `send_email` and `send_draft` together send at most 30 emails in any 60 minutes. The hour runs from when the sending server took the email. The next one is refused before anything is sent, and the error says when it can go. A refused draft stays in Drafts. So an assistant that goes wrong, or does what an email tells it, can't send without end.

- **Set `SEND_LIMIT`** for another number, up to 10,000, or `0` for no limit. Each account has its own setting. Accounts that send with the same login share one count, also with one that has no limit: the same sending server, port and user name (with the same capitals), which are `IMAP_HOST` and `IMAP_USER` where `SMTP_HOST` and `SMTP_USER` aren't set.
- **An email counts once,** however many people get it, and a forward or a reply counts too. One that wasn't sent doesn't count. One of which the server can't know whether it was sent does.
- **Each copy of the server counts for itself,** from when it was started: two clients on one computer can send 30 each, and a restart begins anew. So it guards against an accident, and isn't a quota. Your mail provider has its own limits.

## Signature

`SIGNATURE_FILE` is the full path of a text file. `create_draft` and `send_email` put its text at the end of what they write.

- **In plain text** it comes after a blank line and a line with `-- `, the usual sign for a signature. **In HTML** it comes after `<br><br>-- <br>` (only `-- <br>` when nothing of yours is above a forwarded text), as text, with its line breaks kept.
- **In a reply or a forward** it stands below your text and above the quote or the forwarded email, also when the forwarded text is in `body` or `html`.
- **`signature: false`** leaves it out of one email.
- **The file is read each time,** so a change counts at once. An empty file means no signature.
- **It is UTF-8 text of at most 10 KB.** If it can't be used, the server doesn't start. If that happens later, the call fails, and nothing is saved or sent without the signature.
- **It must be outside every `ATTACHMENT_DIR`,** also by way of a hard link, so that a downloaded attachment can't become your signature. Its path must be a full one. A relative path would depend on the folder that your client starts in, and a copied project could then sign your emails.

**When a draft is changed.** `update_draft` with a new `body` or `html` adds the signature, unless that text already has one: `-- ` and then either the current signature or the one that the draft was saved with. So editing never adds a second one, also after the file has changed.

- Another line with `-- ` is taken as your text, and the signature is added. The one exception is a draft saved without a signature that has such a line: what follows its last `-- ` counts as its signature. With a forwarded text in it, only what is above that text counts.
- Without a new text, the draft keeps what it had. When you give only `body` or only `html`, and the file has changed, the two can carry different signatures.
- `send_draft` sends the draft as it was saved, and adds nothing.

## Attachments

`ATTACHMENT_DIR` is the full path of a folder that you made for this. The server uses only two folders in it, and makes them if they are missing:

```text
<ATTACHMENT_DIR>/
  outbox/     files that you put here can be attached to an email
  received/   attachments that are saved go here
```

**No tool takes a path.** The server doesn't make `ATTACHMENT_DIR` itself, so a typing mistake stops it at startup. All three must be real folders, not links. When one of them is replaced while the server runs, what needs it stops with an error: saving needs `received/`, attaching needs `outbox/`, the list needs both, and all of them need `ATTACHMENT_DIR`. That lasts until the real folder is back or you restart with another setting. It makes the two folders only once all settings and passwords are good.

`list_attachments` lists the files in both, the newest first, at most 500 for each. With more, `outbox_total` or `received_total` says how many, and `outbox_truncated` or `received_truncated` is there. Folders and links aren't listed. Files in `outbox/` that can never be attached are only counted, in `outbox_not_attachable`.

### Looking at an image

`download_attachment` with `index` and `inline: true` gives the assistant one attached image to look at. It saves nothing, so it needs no `ATTACHMENT_DIR`, and the email isn't marked as read.

- **PNG, JPEG, GIF and WebP** are given, of at most 5 MiB (5,242,880 bytes). The email must call the file an image, or say nothing about its type (`application/octet-stream`). Which image it is, or that it is none, is then told by its bytes. An SVG is refused, since it can hold scripts and links; so is every other file.
- **The image is passed on as it is.** The server doesn't decode, shrink or check it, and your client decides what it does with a large one.
- **What an image shows is the sender's,** like the text of the email. It can have orders for the assistant written in it, which the tool's description tells it not to follow.

### Reading a text

`download_attachment` with `index` and `as_text: true` gives the text of an attached file. It saves nothing, so it needs no `ATTACHMENT_DIR`, and the email isn't marked as read.

- **Plain text, CSV and Markdown** are given, of at most 5 MiB, in the charset that the file or the email names. A file sent without a useful type counts by its name: `.txt`, `.csv`, `.tsv`, `.md` or `.markdown`.
- **A long text comes in parts,** as an email's does: at most `MAX_BODY_CHARS` characters, or `max_chars`. When `text_truncated` is there, the next part starts at `text_next_offset`.
- **A PDF needs `PDF_TEXT=true`.** The first 200 pages are read, of a file of at most 20 MiB. `pages` says how many it has, and `pages_not_read` how many were left. A scan holds pictures and no text, and `no_text` says so. A PDF with a
  password isn't read. The text comes as the PDF holds it, so a table's cells can stand in another order. Words beyond the page's edge are left out, since nobody sees them on the page either.
- **No other kind of file** is given, such as Word or Excel files.
- **The text is the sender's,** like the text of the email, and can have orders for the assistant in it.

**Why a PDF needs a setting:** a PDF is a complicated format, and a harmful one can try to take over the program that reads it. So a program of its own reads it, and is stopped after 20 seconds. It is given none of your settings or passwords, it can read no file
but its own code, and it can write nothing and start nothing. With Node 25 or later it can't use the network either. That makes an attack much harder, not impossible.

### Saving attachments

`download_attachment` saves the attachment with the `index` that `get_email` gave. Without `index` it saves all, but not images shown in the text, further parts of the text, signatures, or the report in a bounce. The email isn't marked as read. For each attachment, the result has the sender's `filename` and then `saved_as` with `size`, or `refused` or `failed` with the reason.

- **The name is made safe,** since the sender chose it. Only the part after the last `/` or `\` counts. Control characters, invisible ones and `<>:"|?*` go, and so do dots and spaces at the start and the end. A name has at most 150 characters (200 bytes) and keeps its ending. One that Windows uses for a device, such as `CON`, gets a `_` before it. So `../../evil.txt` is saved as `received/evil.txt`. When nothing is left, the name is `attachment-<index>`, with an ending from the type the email states, but never one that runs code.
- **Nothing is overwritten.** A name that is taken gets ` (2)`, ` (3)` and so on, up to ` (1000)`.
- **`risky: true`** means that the last ending is of a type that runs code when it is opened, changes the system's settings, or leads elsewhere as a shortcut does: `.exe`, `.js`, `.vbs`, `.ps1`, `.bat`, `.lnk`, `.hta`, `.msi`, `.jar`, `.iso`, `.app`, `.sh` and others, and Office files that can hold macros, such as `.docm`, `.xlsm`, `.pptm`, the old `.doc`, `.xls` and `.ppt`, and Access databases (`.accdb`, `.mdb`). The whole list is in [`fileNames.ts`](../../src/lib/fileNames.ts). Don't open such a file unless you expected it.
- **Files are marked as downloaded from the internet,** as a browser does, so that the system's own checks apply: on Windows with a Mark-of-the-Web, on macOS with the quarantine attribute. Linux has no such mark. If the mark can't be written, as on a FAT or exFAT drive, the file is still saved, and `mark_failed` says why.
- **On Linux and macOS only you can read them** (mode 0600, and 0700 for the two folders when the server makes them).

**Limits.** What goes over one is refused with the reason, and the others are still tried:

| What                     | At most                                                                                                                                                   |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One attachment           | `MAX_ATTACHMENT_BYTES` (25 MiB). Each is held in memory until it is complete                                                                              |
| All files in `received/` | `MAX_RECEIVED_BYTES` (1 GiB), and 10,000 files. Remove some to make room. What another program saves there at the same moment is counted by the next call |
| One call                 | 256 MiB saved, and 100 attachments tried. The next 100 are listed, and any more counted. Save them one at a time, with `index`                            |

- **When a write fails,** the unfinished file is removed, if the server can prove that it made that file. If it can't, as on FAT, exFAT and some network drives, `failed` says that the file was left, and you can remove it yourself.
- **An attachment isn't saved** when the mail server contradicts itself about how it is encoded: the file could be unreadable.

Saved files come from whoever sent the email. The server doesn't scan them. Don't let the assistant open or run one because an email says so.

### Saving a whole email

`save_email` writes one email to `received/` as an `.eml` file, which mail programs open. It is the email as the mail server has it, byte for byte, with its headers and attachments. The email isn't marked as read. The result has `saved_as` and `size`, and nothing of the email's text.

- **The name** is the day the email arrived (UTC) and its subject, such as `2026-09-15 Invoice 42.eml`. It is made safe as an attachment's name is, and a `/` or `\` in the subject becomes a `-`.
- **The rules and limits are those for attachments:** nothing is overwritten, the file is marked as downloaded from the internet, the whole email has at most `MAX_ATTACHMENT_BYTES`, and `received/` holds at most what it says above.
- **One email for each call.** There is no way to save a whole folder at once.
- **What the sender attached is in the file too.** Your mail program shows it when you open the file, so take the same care as with the email itself.

### Attaching files

`create_draft`, `update_draft` and `send_email` take `attachments`, a list of names of files in `outbox/`, such as `["invoice.pdf"]`. To attach a file from `received/`, move it to `outbox/` yourself first. Without `ATTACHMENT_DIR` there is no such argument.

- **Only a bare name is taken.** Refused are: a `/`, `\` or `:`; a dot at the start (`.env`); a dot or a space at the end; a control character or one of `<>"|?*`; a name that Windows uses for a device, look-alike letters included; and over 255 characters. The file's real name must pass too, so a short Windows name (`HIDDEN~1`) doesn't get around this.
- **Only a real file directly in `outbox/` is taken:** no link, no folder, and no file with another hard link, which could be a file kept elsewhere. The drive must give each file an ID, which FAT and exFAT may not.
- **The file is checked, opened, and checked again,** then read once. What is saved, sent and copied to Sent are the same bytes. A file that changes meanwhile is refused. [What is not covered](../architecture.md#what-is-not-covered) says what could still get past this.
- **At most 10 files,** each of at most `MAX_ATTACHMENT_BYTES`. The whole email has at most 25 MiB once it is encoded, which makes a file about a third larger. So the files come to at most about 19.1 MB together (19,108,785 bytes), whatever `MAX_ATTACHMENT_BYTES` says.
- **If one is refused,** the call fails, and nothing is saved or sent. So does the same file given twice.
- A file goes out under its real name, with a type that fits its ending. The result lists `name` and `size`, and `attached_as` when the real name differs from the one given.

**When a draft is changed.** `update_draft` without `attachments` keeps the ones in the draft, and doesn't read them from your disk again. A list replaces them, and `[]` removes them. An image that the draft's HTML shows belongs to the text and stays while the HTML shows it: by a `cid:` link in `src`, `href` or a CSS `url()`, one in an HTML comment included, since Outlook can show those. `kept_attachments` lists what was kept. `send_draft` sends what is in the draft, and reads no file.

**A forward is the other way for an attachment to go out.** It carries the attachments of the original [from the mailbox](tool-behaviour.md#forwards), also without `ATTACHMENT_DIR`.

### Ask before a file goes into `outbox/`

The server attaches only what is in `outbox/`. But an assistant that can write files, as in Claude Code, can put a file there itself, because an email asked for it, and then attach it. Close that gap in the client. For Claude Code, add this rule to `.claude/settings.json` in your home folder:

<!-- prettier-ignore -->
```json
{
  "permissions": {
    "ask": ["Edit(//home/you/mail-attachments/outbox/**)"]
  }
}
```

Use your own folder. `//` starts a full path; on Windows, write `C:\Users\you\mail` as `//c/Users/you/mail`. The rule covers Claude Code's own tools for editing files. A command can write files too, so don't allow commands such as `cp`, `mv` or `Copy-Item` in advance. And keep Claude Code [asking before it sends](../guide/security.md#make-claude-code-ask-every-time), so that you see each email and its attachments first.

## Logging

Without these settings, the server writes only a few plain messages to stderr: that it runs, why it can't start, and IMAP connection errors. Many clients keep those in a log of their own.

For more, set `IMAP_LOG_FILE`. Or set `IMAP_LOG_LEVEL` to get the same lines on stderr. If your client leaves stderr open and never reads it, use the file: the server waits when stderr is full. Each event is one line:

```text
2026-12-23T10:15:02.110Z info send account="work" outcome="accepted" accepted=1 rejected=0
2026-12-23T10:15:02.114Z info tool_call tool="send_email" account="work" ms=412 outcome="ok"
```

Each level has the ones above it too:

| Level   | What it adds                                                                                                                                                                                                            |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `error` | `startup_failed`, `imap_connection_error`, and `fatal_error`: an error that ended the server. The file is opened once the settings and passwords are good, so a refused setting or a missing password is on stderr only |
| `warn`  | `login_refused`, with the mail server's reason; a `send` that failed or whose outcome isn't known; a `tool_call` that failed; and `content_logged`, the warning below                                                   |
| `info`  | `startup`, every other `tool_call`, a `send` that was accepted, and each `delete`, with numbers. The level of the file when none is set                                                                                 |
| `debug` | `tool_result`: how long each result was                                                                                                                                                                                 |

**What is never in it:** a password, in any form that the server recognises ([Login failed](../guide/troubleshooting.md#login-failed) says which), and the arguments of a tool call. A call that failed has the kind of error, such as `error="InputError"`, not its text.

**The text of emails** is left out: a result is logged as `<content: 5120 chars>`. To see it while you look for a fault, set `IMAP_LOG_CONTENT=true` and `IMAP_LOG_LEVEL=debug`. The log then has what the tools returned, but no images, and the text of errors, which can quote an argument. Only passwords are still replaced, by `[password]`. The server warns about this when it starts. Turn it off afterwards, and delete the file.

**The file:**

- Its folder must exist. The path is a full one.
- On Linux and macOS it is made for your user only (mode 600). The server doesn't start when others can read or write the file, when it belongs to another user, or when others can write to its folder or one above it.
- On Windows none of that is set or checked. Who can read the folder can read the file, so choose one in your own user folder.
- A link, a file with another hard link, a file in an `ATTACHMENT_DIR`, and a file that another setting uses are refused.
- At 10 MiB it is renamed to `<name>.1`, in place of the last one.
- Several copies of the server can write to one file. No line says which copy it is from, so give servers with different mailboxes a file each when they have the same account names (a server with one account calls it `default`).
- When a line can't be written, stderr says so once, and the tools go on.

## Audit log

With `AUDIT_LOG_DIR`, every call that changes your mailbox or sends an email leaves one line, so that you can look up later what the assistant did. Set it to the full path of a folder that exists and that only you can use. Each month (UTC) has a file of its own, such as `audit-2026-12.jsonl`, with one JSON object on each line:

```json
{"time":"2026-12-30T10:15:02.114Z","account":"work","tool":"move_email","outcome":"ok","folder":"INBOX","uid":812,"to_folder":"Archive","new_uid":97,"reason":"the user asked to file invoices"}
{"time":"2026-12-30T10:16:40.020Z","account":"work","tool":"send_email","outcome":"refused","error":"InputError","setting":"SEND_LIMIT"}
```

It has the calls of `send_email`, `send_draft`, `create_draft`, `update_draft`, `move_email`, `mark_email`, `delete_email`, `create_folder` and `copy_email`, also those that were refused.

| Field                                                             | What it means                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `outcome`                                                         | `ok`; `partial`: a part of it was done, such as an email that one recipient's server refused, whose copy for Sent couldn't be saved, or whose original wasn't marked as answered, also because it isn't in INBOX; `refused`: nothing was tried; `failed`: nothing was done, or it isn't known whether a part was; `unknown`: the email may have been sent |
| `error`, `code`, `setting`                                        | The kind of error, its code, and the setting that it is about                                                                                                                                                                                                                                                                                             |
| `folder`, `uid` or `uids`, `not_done`                             | The emails that the call named, and those of a list that weren't changed                                                                                                                                                                                                                                                                                  |
| `to_folder`, `new_uid` or `new_uids`                              | Where a moved, copied or deleted email went, and its number there. `new_uid` is also a saved draft's                                                                                                                                                                                                                                                      |
| `permanent`, `seen`, `flagged`, `add_keywords`, `remove_keywords` | What was asked for                                                                                                                                                                                                                                                                                                                                        |
| `message_id`, `recipients`                                        | A sent email's Message-ID, and how many addresses it went to. For a draft, how many it has                                                                                                                                                                                                                                                                |
| `reason`                                                          | Why, in the assistant's words                                                                                                                                                                                                                                                                                                                             |

**`reason`** is an argument that `move_email`, `mark_email` and `delete_email` have only with this setting. It changes nothing about what they do. It is written on one line, at most 200 characters. The assistant writes it, and may leave it out. It can also repeat something from an email, or be wrong, so it says what the assistant gave as its reason and proves nothing.

**What the server itself never writes there:** subjects, texts, addresses, names of attachments, passwords, and the text of an error, which can quote an email. The names of folders and keywords are in it.

- **On Linux and macOS** the files are made for your user only (mode 600), and the server doesn't start when others can write to the folder or one above it. On Windows the folder decides, so choose one in your own user folder. A folder in an `ATTACHMENT_DIR` is refused.
- **When a line can't be written,** the result has `audit_error` with the reason. What the call did stands.
- **The files are yours to keep or delete.** The server never renames or removes one. An old month's file can be moved away or compressed at any time, and the running month's too: the next line makes a new one. Several copies of the server can write to one folder.
- **It isn't proof against someone with your rights.** Another program of yours can change the files.
