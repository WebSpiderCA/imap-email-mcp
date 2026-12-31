# Several accounts

This page goes from nothing to three mailboxes in one server: `home`, `work` and `club`. The same steps work for two, and for up to 20.

You need Node.js and an MCP client. If you have never set up this server, read steps 1 and 2 of [Getting started](getting-started.md) first: they check that it runs, and say which values you need from each mail provider.

**If you already have one account in your client,** you will replace its settings in [step 4](#4-tell-your-client). The password you saved for it stays where it is, and you can use it again under its name.

**One assistant can then use all the mailboxes.** What it reads in one can end up in an email it writes from another, and an email in one can try to steer it in the others. If two mailboxes must never meet, use [separate servers](#one-server-or-several).

## 1. Choose the names

Give each account a short name. You and the assistant use it from then on. A name has lower-case letters, digits, `_` and `-`, and starts with a letter or a digit. `all` isn't allowed, since it means every account.

## 2. Save one password for each account

Make an app password for each mailbox at its provider. [Mail providers](providers.md) says where. Then save each one under a name of its own. The names here are `imap-email-mcp-home`, `imap-email-mcp-work` and `imap-email-mcp-club`.

`imap-email-mcp` without an ending also stands in each line. Leave that as it is: it marks the password as one that this server may read.

**Windows**, in PowerShell:

```powershell
cmdkey /generic:imap-email-mcp-home /user:imap-email-mcp /pass
cmdkey /generic:imap-email-mcp-work /user:imap-email-mcp /pass
cmdkey /generic:imap-email-mcp-club /user:imap-email-mcp /pass
```

**macOS**, in Terminal:

```bash
security add-generic-password -U -s imap-email-mcp-home -a imap-email-mcp -w
security add-generic-password -U -s imap-email-mcp-work -a imap-email-mcp -w
security add-generic-password -U -s imap-email-mcp-club -a imap-email-mcp -w
```

**Linux**, in a terminal (it needs `secret-tool`, see [Getting started](getting-started.md#3-save-the-password)):

```bash
secret-tool store --label="imap-email-mcp-home" service imap-email-mcp-home application imap-email-mcp
secret-tool store --label="imap-email-mcp-work" service imap-email-mcp-work application imap-email-mcp
secret-tool store --label="imap-email-mcp-club" service imap-email-mcp-club application imap-email-mcp
```

Run the lines one at a time. Each asks for a password: paste the one for that account and press Enter. Nothing shows while you paste.

## 3. Write the accounts file

Make a new text file with the name **imap-accounts.json** in your own user folder, and put this in it. Change the servers and the user names to yours.

<!-- prettier-ignore -->
```json
{
  "accounts": {
    "home": {
      "IMAP_HOST": "imap.gmail.com",
      "IMAP_USER": "you@gmail.com",
      "IMAP_PASSWORD_CREDENTIAL": "imap-email-mcp-home"
    },
    "work": {
      "IMAP_HOST": "imap.example.com",
      "IMAP_USER": "you@example.com",
      "IMAP_PASSWORD_CREDENTIAL": "imap-email-mcp-work"
    },
    "club": {
      "IMAP_HOST": "imap.fastmail.com",
      "IMAP_USER": "you@fastmail.com",
      "IMAP_PASSWORD_CREDENTIAL": "imap-email-mcp-club"
    }
  }
}
```

- The settings have the same names as for one account. If [your provider's part](providers.md) lists more, add them to that account.
- In this file, write numbers, `true` and `false` **without** quotes: `"IMAP_PORT": 143`, `"IMAP_TLS": false`. In your client's own file they need quotes.
- **Never put a password in it.** The server refuses a file that has one.
- **Only you should be able to change this file,** because it says which server each password goes to. On Windows, your own user folder is a good place. On macOS and Linux, run the line below. The server checks this there, and doesn't start if others can write the file or a folder above it.

```bash
chmod go-w ~/imap-accounts.json
```

Now see whether the server can read it. Use the full path of your file. On Windows you can write it with `/`, as here.

In PowerShell:

```powershell
$env:IMAP_ACCOUNTS_FILE = "C:/Users/you/imap-accounts.json"
npx -y --allow-remote=root https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.0.2/webspiderca-imap-email-mcp-3.0.2.tgz
```

On macOS and Linux (on a Mac, your user folder is `/Users/you`):

```bash
IMAP_ACCOUNTS_FILE=/home/you/imap-accounts.json npx -y --allow-remote=root https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.0.2/webspiderca-imap-email-mcp-3.0.2.tgz
```

**What you should see:** one line that names your three accounts, and then the server waits:

```text
IMAP Email MCP Server (Enterprise Fork) <version> running on stdio, 3 accounts: home (send and permanent delete disabled), work (send and permanent delete disabled), club (send and permanent delete disabled)
```

Press Ctrl+C to stop it, and close this terminal.

**If you don't:** the message names the account and the setting that is wrong. Search [Troubleshooting](troubleshooting.md#the-accounts-file-cant-be-used) for it. A mistake in one account stops the whole server, so that you notice.

This test doesn't log in anywhere yet. That happens in [step 5](#5-try-it).

## 4. Tell your client

The client needs only one setting now: where the file is. **Take out every other setting for the mailbox,** such as `IMAP_HOST` and `IMAP_USER`. With both, the server doesn't start.

**Claude Code.** If the server is already there, remove it first with `claude mcp remove imap-email -s user`. If you use the [plugin](../../plugin/README.md), which is for one account, remove it with `claude plugin uninstall imap-email@imap-email-mcp`. Then, on Windows in PowerShell:

```powershell
claude mcp add imap-email -s user -e IMAP_ACCOUNTS_FILE=C:/Users/you/imap-accounts.json '--' npx -y --allow-remote=root https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.0.2/webspiderca-imap-email-mcp-3.0.2.tgz
```

On macOS and Linux:

```bash
claude mcp add imap-email -s user -e IMAP_ACCOUNTS_FILE=/home/you/imap-accounts.json -- npx -y --allow-remote=root https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.0.2/webspiderca-imap-email-mcp-3.0.2.tgz
```

**Claude Desktop, Cursor and others with a JSON file:**

<!-- prettier-ignore -->
```json
{
  "mcpServers": {
    "imap-email": {
      "command": "npx",
      "args": ["-y", "--allow-remote=root", "https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.0.2/webspiderca-imap-email-mcp-3.0.2.tgz"],
      "env": {
        "IMAP_ACCOUNTS_FILE": "C:/Users/you/imap-accounts.json"
      }
    }
  }
}
```

[Getting started](getting-started.md#4-add-the-server-to-your-client) says where each client keeps this file. Restart the client. Do that after every change in the accounts file too, since the server reads it only when it starts.

**If it doesn't connect:** Claude Code says only that it failed, or `Connection closed`, and not why. Do the test at the end of [step 3](#3-write-the-accounts-file) again: that shows the reason. When it is fixed, choose the server in `/mcp` and then **Reconnect**, or restart the client.

## 5. Try it

Ask:

> List the mail folders of all my accounts.

**What you should see:** three lists, one for each account. Then try:

> Show the three newest emails in each of my accounts.

**If one account fails,** the others still answer, and the assistant is told which one failed and why. An account that can't be read is never shown as an empty inbox. `Login failed for account "work"` means that the user name or the password of `work` is wrong: save the password again, and restart the client.

**From now on, say which account you mean:** "draft a reply from work", "search home for the invoice". The assistant has to name an account in every call. If it leaves the name out, the server refuses the call and lists the names. It never guesses.

- The tools `list_folders`, `list_emails`, `search_emails`, `sender_stats` and `check_account` can read all accounts in one call.
- Every other tool works on one account at a time, so one call never changes two mailboxes.
- A call for all accounts lists at most 100 emails together. With the usual 20 for each account, at least five accounts are read. The result says which weren't: ask for fewer from each, or for those by name.

## 6. Let one account send, if you want

Each account has its own switches, and all are off until you set them. To let `work` send, change its part of the file to this. The others stay as they are:

<!-- prettier-ignore -->
```json
"work": {
  "IMAP_HOST": "imap.example.com",
  "IMAP_USER": "you@example.com",
  "IMAP_PASSWORD_CREDENTIAL": "imap-email-mcp-work",
  "SMTP_HOST": "smtp.example.com",
  "SMTP_PASSWORD_CREDENTIAL": "imap-email-mcp-work",
  "ALLOW_SEND": true
},
```

**`ALLOW_SEND` lets the assistant send email in your name to anyone, from this account, and the server doesn't ask you first.** Keep your client's question on for `send_email` and `send_draft`. [Security](security.md) has the other settings of this kind, and what each one opens.

**What you should see** after a restart: the assistant now has the tools `send_email` and `send_draft`. For `home` and `club` they are refused, with `Sending is not allowed for account "home"`.

Your client sees one tool for all accounts. If you tell it to always allow `send_email`, expect that to hold for every account that can send.

## What stays apart, and what is shared

| Each account has its own                                                                                                                                                                                                                                                                                                           | All accounts share                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mail servers, user name and password. A password goes only to its account's server                                                                                                                                                                                                                                                 | The assistant, and what it has read in this conversation                                                                                                                                                 |
| Switches for sending, permanent delete, saving attachments and the text of PDFs                                                                                                                                                                                                                                                    | The list of tools. A tool is there when at least one account allows it, and is refused for the others. Attached images and text files are given for every account, a PDF's text only with its `PDF_TEXT` |
| Attachments folder: `ATTACHMENT_DIR`, with its own `outbox/` and `received/`                                                                                                                                                                                                                                                       | `IMAP_TOOLS`, which leaves tools out for all accounts                                                                                                                                                    |
| Signature, sender name, the addresses to send from (`SEND_AS`), the one that a reply is from (`REPLY_FROM_ALIAS`), how many emails in an hour (`SEND_LIMIT`; accounts with the same sending login are counted together), folders for Drafts, Sent and Trash, and the folders that emails may be moved or copied to, `MOVE_TARGETS` | The folder for new-mail checks, `IMAP_STATE_DIR`. It has one file, which keeps each account's folders apart                                                                                              |
| Senders to leave out: `IGNORE_SENDERS` and `HIDE_AUTOMATED`. Whose checks count: `AUTHSERV_ID` and `SPAM_HEADERS`                                                                                                                                                                                                                  | The logs: `IMAP_LOG_FILE` and `AUDIT_LOG_DIR`. Their lines name the account                                                                                                                              |
| Timeouts, and the size limit of `received/`                                                                                                                                                                                                                                                                                        | The limits `MAX_BODY_CHARS` and `MAX_ATTACHMENT_BYTES`                                                                                                                                                   |

The settings on the left go in the accounts file. Those on the right go in the client, beside `IMAP_ACCOUNTS_FILE`.

Good to know:

- **Attachments.** `ATTACHMENT_DIR` lets the assistant save attachments and whole emails on your disk and attach the files you put in `outbox/`. Two accounts can't use the same folder, or one inside the other: the server doesn't start with that.
- **Your other addresses in a reply.** A `reply_all` from `work` leaves out the addresses of `work`. If your `home` address is also on the email, it stays, and the others see it.
- **Mail between your own accounts.** With `unanswered: true`, email that you wrote from another of your accounts isn't listed as waiting for an answer.

You can also do without the accounts file and put everything in the client, with numbered settings such as `IMAP_1_HOST` and `IMAP_2_HOST`. The [configuration reference](../reference/configuration.md#several-accounts) shows how. Use one way or the other: the server doesn't start with both.

## One server or several?

You could also add this server to your client several times, each with one account and a name of its own.

**One server for all accounts** is the better start. You ask one question about every inbox, the client loads one list of tools, and it uses much less memory.

**Separate servers are better when:**

- **an assistant or a job should reach only one mailbox.** With one server, it can use all of them.
- **the accounts need different tools.** `IMAP_TOOLS` counts for the whole server. For example, a [job that runs without you](security.md#jobs-that-run-without-you) should have the reading tools only.
- **your client should ask for one account and not for another.** A client's "always allow" is usually for a tool of a server, whichever account the assistant names.
- **a mistake in one must not stop the others.** One wrong setting, or one password that isn't in the store, stops the whole server.

Such servers can share one `IMAP_STATE_DIR`: each mailbox keeps its own marks there.

### Memory

Measured with ten accounts, as the memory that the programs use for themselves:

| How the server is started           | One server, ten accounts | Ten servers, one account each |
| ----------------------------------- | ------------------------ | ----------------------------- |
| With `npx`, as in this guide        | 179 to 230 MiB           | 1,743 to 2,267 MiB            |
| With `node` from a copy of the code | 54 to 85 MiB             | 520 to 814 MiB                |

One server with one account used about as much as one with ten: 174 to 211 MiB with `npx`, 79 to 83 MiB with `node`. So an account costs next to nothing, and a server costs the same each time. With `npx`, more than half of that is `npx` itself, which keeps running beside the server.

**How it was measured:** on 2026-12-23, on Windows 11 Pro for Workstations (build 26300) with a Core i9-13900K and 64 GB, with Node.js 22.22.3, npm 10.9.8 and version 2.3.0 of the server with the changes made for 3.0. The mailboxes were ten small test mailboxes on the same computer. A script started the servers, listed 10 emails from every mailbox, waited three seconds, and added up the private memory of each server and of every program it had started. It did this 6 times with `node` and 3 times with `npx`; the table has the lowest and the highest. The range is wide because Node.js gives memory back at moments of its own. Another system gives other numbers, and reading large emails or attachments takes more for a while.
