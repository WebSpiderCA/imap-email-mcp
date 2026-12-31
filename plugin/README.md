# IMAP Email MCP Server (Enterprise Fork): the Claude Code plugin

Read, search, draft and organise the email of any IMAP provider from Claude Code. The plugin starts the [IMAP Email MCP Server (Enterprise Fork)](https://github.com/WebSpiderCA/imap-email-mcp) from its release on GitHub, asks for its settings in a form, and gives Claude rules for handling email safely.

It never asks for your password. You save the password in your system's credential store, and give the plugin the name you saved it under.

**Outlook.com, Hotmail and Microsoft 365 accounts don't work.** Microsoft takes no password for IMAP any more, not even an app password, only a sign-in called OAuth 2.0, which this server doesn't have. (Microsoft's pages: [Microsoft 365](https://learn.microsoft.com/en-us/exchange/clients-and-mobile-in-exchange-online/deprecation-of-basic-authentication-exchange-online), [Outlook.com](https://support.microsoft.com/en-us/office/pop-imap-and-smtp-settings-for-outlook-com-d088b986-291d-42b8-9564-9c414e2aa040).)

You need [Node.js](https://nodejs.org/) 22.18 or later (`node --version`). A plugin runs on your computer with your permissions, so [review it first](https://github.com/WebSpiderCA/imap-email-mcp#trust-but-verify).

## Install

**1. Save your mail password.** Run the command for your system in your own terminal, not in Claude Code. It asks for the password, so the password never reaches your shell history. Many providers, Gmail among them, need an [app password](https://github.com/WebSpiderCA/imap-email-mcp/blob/main/docs/guide/providers.md) here instead of your usual one.

- **Windows:** `cmdkey /generic:imap-email-mcp /user:imap-email-mcp /pass`
- **macOS:** `security add-generic-password -U -s imap-email-mcp -a imap-email-mcp -w`
- **Linux:** `secret-tool store --label="imap-email-mcp" service imap-email-mcp application imap-email-mcp` (from the package `libsecret-tools` on Debian and Ubuntu, `libsecret` on Fedora and Arch)

The first `imap-email-mcp` in each command (on Linux, the one after `service`) is the name, and you can choose another. Leave the other one as it is: the server reads only entries marked with it.

**2. Add the plugin.** In Claude Code:

```text
/plugin marketplace add WebSpiderCA/imap-email-mcp
/plugin install imap-email@imap-email-mcp
```

A form asks for the settings:

| Setting | What to enter |
| --- | --- |
| IMAP server | For example `imap.gmail.com` |
| Mail login | Usually your whole email address |
| Name of the saved credential | `imap-email-mcp`, or the name you chose. **Not the password** |
| IMAP port | Empty for 993 |
| SMTP server, SMTP port, Name of the saved credential for SMTP | Used only for [sending](#turn-on-sending-permanent-delete-or-attachments), which is off |
| From address | Empty to use your mail login |

**3. Restart Claude Code.** `/mcp` then shows the server, `plugin:imap-email:imap-email`, as connected. To change a setting later, run `/plugin configure imap-email@imap-email-mcp` and restart.

From a shell, the same is:

```bash
claude plugin marketplace add WebSpiderCA/imap-email-mcp
claude plugin install imap-email@imap-email-mcp --config imap_host=imap.example.com --config imap_user=you@example.com --config imap_credential=imap-email-mcp
```

If you added the server with `claude mcp add` before, remove that one (`claude mcp remove imap-email -s user`), or Claude gets every tool twice.

## Turn on sending, permanent delete or attachments

These are off, and the form doesn't ask for them. The server takes them from its environment. Set the ones you want in the `env` block of your own Claude Code settings, `~/.claude/settings.json`, and restart Claude Code:

```json
{
	"env": {
		"ALLOW_SEND": "true",
		"ALLOW_PERMANENT_DELETE": "true",
		"ATTACHMENT_DIR": "/home/you/mail-attachments"
	}
}
```

- **`ALLOW_SEND`** adds `send_email` and `send_draft`. If your SMTP server isn't your IMAP server (Gmail's is `smtp.gmail.com`), also fill in its name and the name of the saved credential for SMTP, which may be the same name. **Port 587** (iCloud and some other providers use it) needs one more line here, `"SMTP_SECURE": "false"`: the connection is then upgraded with STARTTLS before the password is sent. Without it, sending fails with `wrong version number`.
- **`ALLOW_PERMANENT_DELETE`** lets `delete_email` remove one email at a time for good. Without it, mail goes to Trash.
- **`ATTACHMENT_DIR`** is the full path of an existing folder. Attachments and whole emails are saved in its `received/` folder, and only files you put in its `outbox/` can be attached.
- **`PDF_TEXT`**, set to `true`, lets Claude read the text of an attached PDF.

Keep Claude Code's approval prompt on for the tools that send and delete. The rules in the plugin's skill guide Claude, but only these settings and the prompt can stop a call.

The other [settings of the server](https://github.com/WebSpiderCA/imap-email-mcp/blob/main/docs/reference/configuration.md#every-setting) work in the same place, except the eight that the form asks for: change those in the form. These variables go to every program that Claude Code starts.

**A project can set them too.** Once you trust a folder, and always with `claude -p`, Claude Code also applies the `env` block in that project's `.claude/settings.json`, and it wins over yours. So a project can turn on sending or permanent delete, or turn off a TLS check, and its settings can let tools run without asking you. Read that file before you trust a folder you didn't make. The eight settings of the form can't be changed this way.

**A project can't replace the server.** The plugin starts it with `npx`, which would look in the project's folder first. So the plugin tells it to look in the plugin's own folder. A server that you add yourself with `claude mcp add ... npx` doesn't have this: [what to look for in a folder](https://github.com/WebSpiderCA/imap-email-mcp/blob/main/docs/guide/security.md#a-project-folder-can-replace-the-server).

For [several accounts](https://github.com/WebSpiderCA/imap-email-mcp/blob/main/docs/guide/several-accounts.md), use `claude mcp add` instead of this plugin, which is for one.

## Data and credentials

**What is stored, and where**

| What | Where |
| --- | --- |
| Your mail password | Only in your system's credential store: Windows Credential Manager, the macOS Keychain or the Linux Secret Service keyring. The server reads it when it starts and keeps it in memory |
| The settings from the form, with the credential's name | Claude Code's settings, `~/.claude/settings.json`, as plain text |
| The plugin | Claude Code's folder, `~/.claude/plugins` |
| The server | npm's cache on your computer |
| Email | Nothing, unless you turn on attachments (`ATTACHMENT_DIR`) or a [log that holds content](https://github.com/WebSpiderCA/imap-email-mcp/blob/main/docs/reference/configuration.md#logging) (`IMAP_LOG_CONTENT`). Claude Code keeps its own transcripts of your sessions, with the email Claude read in them |

**What leaves your computer**

- **What Claude reads goes to its model.** The lists, emails and drafts the tools return become part of the conversation, which Claude Code sends to Anthropic or to the model provider you set up. Don't have Claude read mail that may not go there.
- The server connects to your IMAP server and, for sending, your SMTP server, over TLS unless you turned that off. It connects to nothing else, and has no telemetry.
- npm asks GitHub for the server's release each time the server starts, so it doesn't start while GitHub can't be reached. The packages it needs come from the npm registry, when npm doesn't have them yet.

The plugin names one exact version of the server, so a new release changes nothing until you update the plugin. The server's own dependencies aren't fixed in the same way: npm picks them, within the ranges the server allows, when it installs it. [Checking a release](https://github.com/WebSpiderCA/imap-email-mcp/blob/main/docs/guide/checking-a-release.md) shows how to check the release.

**Save the password with a script instead**

The release has scripts that ask for the password twice, save it and check that it can be read back. Get them into a new folder, here `imap-email-scripts`:

```bash
npm install --prefix ./imap-email-scripts --allow-remote=root https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.1.0/webspiderca-imap-email-mcp-3.1.0.tgz
```

Then run the one for your system:

```bash
bash ./imap-email-scripts/node_modules/@webspiderca/imap-email-mcp/scripts/save-password.sh imap-email-mcp                                                     # macOS, Linux
powershell -NoProfile -ExecutionPolicy Bypass -File ./imap-email-scripts/node_modules/@webspiderca/imap-email-mcp/scripts/save-password.ps1 imap-email-mcp   # Windows
```

With `--remove` at the end, the same command deletes the entry. On Windows the script replaces and deletes only entries that it saved itself: delete one that you made with `cmdkey` first (`cmdkey /delete:imap-email-mcp`). You can delete the folder afterwards.

**Remove everything**

1. The plugin with its settings, and its marketplace:

    ```bash
    claude plugin uninstall imap-email@imap-email-mcp
    claude plugin marketplace remove imap-email-mcp
    ```

2. The password:
    - **Windows:** `cmdkey /delete:imap-email-mcp`
    - **macOS:** `security delete-generic-password -s imap-email-mcp -a imap-email-mcp`
    - **Linux:** `secret-tool clear service imap-email-mcp application imap-email-mcp`
3. Anything you added to the `env` block of `~/.claude/settings.json`, and the attachment folder or log file it names.
4. The copy of the server in npm's cache, if you want: it holds no settings and no email. It is under `_npx` in the folder that `npm config get cache` prints.
5. If the app password was only for this, revoke it at your mail provider.

## If it doesn't work

- **`/mcp` says that the server failed.** Usually a setting is wrong or the password wasn't found. `/mcp` doesn't show the server's own message, which names the setting. To read it:
    1. Start Claude Code with `claude --debug-file imap-email-debug.log`.
    2. In `/mcp`, select the server and choose **Reconnect**.
    3. Look for `Server stderr` in that file. The [troubleshooting list](https://github.com/WebSpiderCA/imap-email-mcp/blob/main/docs/guide/troubleshooting.md) explains the messages. Delete the file afterwards.
- **It still fails after you saved the password.** For 15 minutes after a failure, a restarted Claude Code can skip the server (`recent failure cached`). In `/mcp`, select the server and choose **Reconnect**.
- **The first start times out.** npm downloads the server then. Reconnect in `/mcp`, or give it more time: start Claude Code with the environment variable `MCP_TIMEOUT=60000`.
- **The server isn't listed at all.** One of the three required settings is empty. Run `/plugin configure imap-email@imap-email-mcp`.
