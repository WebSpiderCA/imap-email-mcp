# IMAP Email MCP Server (Enterprise Fork)

A [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server that provides email capabilities to Claude Code, Claude Desktop, Cursor, and other MCP-compatible AI tools. Connect to any IMAP/SMTP email provider to read, search, compose, and manage emails directly from your AI assistant.

> **This is a fork** of [jdickey1/imap-email-mcp](https://github.com/jdickey1/imap-email-mcp) with safety and correctness fixes. This fork's npm package is `@webspiderca/imap-email-mcp`. The one without the scope, `imap-email-mcp`, is the original, so `npx -y imap-email-mcp` does **not** run this fork.

> **What's new:** 3.0.0 is this fork's first release on npm. It adds a [Claude Code plugin](#claude-code-cli), [Markdown bodies](#available-tools), a [log](#logging), structured results, a [user guide](docs/guide/index.md) and [releases you can check](#verify-a-release). **The entry point moved to `dist/index.js`, Node.js must be 22.18 or later, and a setting with a value it doesn't take now stops the server.** The [changelog](CHANGELOG.md) says what to change, and has every release.

> **Safe by default:** sending mail and permanent deletion are off until you turn them on (`ALLOW_SEND`, `ALLOW_PERMANENT_DELETE`). An AI assistant that reads your email also reads text written by strangers, and that text can try to instruct it. Keep send/delete behind your MCP client's approval prompt even when enabled.

## Trust, but verify

An MCP server or plugin runs on your computer with your permissions, and this one also holds your email password. Don't install it, or any other MCP server, plugin or skill, on trust alone: not because it has stars, is on npm, or is listed in a directory. That includes this project.

Before installing, have Claude review the code. For example, in Claude Code:

> Review https://github.com/WebSpiderCA/imap-email-mcp before I install it. Check what it sends where, what it can do to my mailbox and files, whether email content could trick you into harmful actions, and whether its dependencies have known vulnerabilities.

A good review reads the actual source rather than the README. It should also confirm that what you're about to run is that same code. A package published to npm can differ from its GitHub repository, and the original `imap-email-mcp` on npm is not this fork. Re-check after updates, because a server you reviewed once can change. To stay on the version you reviewed, name it: `@webspiderca/imap-email-mcp@<version>`.

The review that produced this fork found a delete that could empty a whole folder, header injection, and 20+ known vulnerabilities in its dependencies. None of these were visible from the README.

## Quick Start

New to MCP servers? The [user guide](docs/guide/index.md) goes through this step by step, with the settings for each mail provider and what to do when something doesn't work.

Requires Node.js 22.18 or later (`node --version`). There is nothing to install first: your MCP client starts the server from npm with this command, as the examples below set up.

```bash
npx -y @webspiderca/imap-email-mcp
```

**Or run it from a clone**, to read or change the code you run. Clone and install once; `npm install` also builds the server into `dist/`:

```bash
git clone https://github.com/WebSpiderCA/imap-email-mcp.git
cd imap-email-mcp
npm install
```

Then, in the examples below, use `node /path/to/imap-email-mcp/dist/index.js`, with the full path of your clone, instead of `npx -y @webspiderca/imap-email-mcp`. In a JSON config that is `"command": "node"` and `"args": ["/path/to/imap-email-mcp/dist/index.js"]`. After a `git pull`, run `npm install` (or `npm run build`) again to rebuild `dist/`.

### Claude Code (CLI)

The [plugin](plugin/README.md) is the simplest way: it asks for the settings in a form and gives Claude rules for handling email safely. Or add the server yourself with `claude mcp add`. Use one of the two, or Claude gets every tool twice.

**For both,** first save the mail password in your OS credential store. The command asks for it, so it never reaches your shell history (see [Keeping your password out of the config](#keeping-your-password-out-of-the-config)):

- **Windows:** `cmdkey /generic:imap-email-mcp /user:imap-email-mcp /pass`
- **macOS:** `security add-generic-password -U -s imap-email-mcp -a imap-email-mcp -w`
- **Linux:** `secret-tool store --label="imap-email-mcp" service imap-email-mcp application imap-email-mcp` (`secret-tool` is in the package `libsecret-tools` on Debian/Ubuntu, `libsecret` on Fedora/Arch)

With a clone, use its script instead, from the clone's folder. It also checks that the password can be read back:

```bash
./scripts/save-password.sh imap-email-mcp                                                      # macOS, Linux
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/save-password.ps1 imap-email-mcp   # Windows
```

**With the plugin,** run these in Claude Code, fill in the form (it asks for the credential's name, never the password) and restart Claude Code:

```text
/plugin marketplace add WebSpiderCA/imap-email-mcp
/plugin install imap-email@imap-email-mcp
```

The [plugin's README](plugin/README.md) explains each setting, how to turn on sending, permanent delete and attachments, what is stored where, and how to remove everything. The plugin is for one mail account. For [several accounts](#several-accounts), use `claude mcp add`.

**With `claude mcp add`,** give the server the credential's name, not the password:

```bash
claude mcp add imap-email -s user \
  -e IMAP_USER=you@example.com \
  -e IMAP_PASSWORD_CREDENTIAL=imap-email-mcp \
  -e IMAP_HOST=imap.example.com \
  -- npx -y @webspiderca/imap-email-mcp
```

> **On Windows,** write the command on one line, without the backslashes. In PowerShell also put the `--` in quotes (`'--'`): where Claude Code was installed with npm, PowerShell drops a bare `--`, and `claude` then takes `-y` for an option of its own.

> **Warning:** `-e IMAP_PASSWORD='your-app-password'` instead also works, but the password then sits in your shell's history and in plain text in Claude Code's config. If you use it, wrap a password with special shell characters (`%`, `^`, `*`, `$`, `!`, etc.) in single quotes, and clear the line from your history afterwards.

> **Sending through another host:** with `ALLOW_SEND=true` and an `SMTP_HOST` that isn't `IMAP_HOST` (Gmail's `smtp.gmail.com`, say), also pass `-e SMTP_PASSWORD_CREDENTIAL=imap-email-mcp` (the same name is fine): the IMAP password is never sent to another host on its own.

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

### Cursor (now Grok Build)

Cursor is now called Grok Build; its settings folder is still `.cursor`. Add to `~/.cursor/mcp.json` in your home folder:

```json
{
  "mcpServers": {
    "imap-email": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@webspiderca/imap-email-mcp"],
      "env": {
        "IMAP_USER": "your-email@example.com",
        "IMAP_PASSWORD": "your-app-password",
        "IMAP_HOST": "imap.example.com"
      }
    }
  }
}
```

### Claude Desktop

Add to your config file:
- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`
- **Linux:** `~/.config/Claude/claude_desktop_config.json`

```json
{
  "mcpServers": {
    "imap-email": {
      "command": "npx",
      "args": ["-y", "@webspiderca/imap-email-mcp"],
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
- **Search** - Search by subject, sender, recipient, body, date, unread status and mail nobody has answered
- **Threads** - Read a whole conversation in one call (`get_thread`): Gmail's thread ID, or the message's folder, Sent and INBOX: same-subject messages and those found by ID, kept when linked by Message-ID, In-Reply-To, References and forwards
- **Compose** - Create and update drafts, including threaded replies (reply-all, with the original quoted), signed from a signature file you edit; a reply to an older message of a conversation that has moved on is refused unless you mean it
- **Organize** - Move emails between folders, mark read/unread and flagged
- **Delete** - Move one or many to Trash (permanent deletion only when enabled, one message at a time)
- **Attachments** - Optional (`ATTACHMENT_DIR`): save an email's attachments into one folder you chose, never overwriting anything, and attach files to drafts and sent mail only from that folder's `outbox/`, by name; no tool takes a path. A forward (`forward_uid`) also carries the forwarded message's own attachments, from the mailbox, with or without `ATTACHMENT_DIR`
- **Send** - Optional (`ALLOW_SEND=true`): send a new email, or send a draft you reviewed exactly as saved; copies sent mail to your Sent folder
- **Multi-provider support** - Gmail, Yahoo, Fastmail, iCloud, 163.com, Proton Mail Bridge, Dovecot/cPanel hosts and any IMAP provider that takes a password (Outlook.com and Microsoft 365 [no longer do](docs/guide/providers.md#outlookcom-and-microsoft-365)); Drafts/Sent/Trash are found by their SPECIAL-USE flags

## Usage Examples

Once configured, use natural language:

- "Check my inbox for unread emails"
- "Search for emails from john@example.com"
- "Create a draft email to sarah@example.com about the meeting tomorrow"
- "Reply all to the last email from Sam, quoting it, as a draft"
- "Forward the invoice from Acme to accounts@example.com, with its PDF, as a draft"
- "Show me my drafts folder"

## Security Best Practices

What the server protects, from whom, and what it can't: the [threat model](docs/architecture.md#threat-model). To report a vulnerability, see [SECURITY.md](SECURITY.md).

1. **Use App Passwords** - Never use your main account password
2. **Environment Variables** - Store credentials in env vars, not in code. They sit in plain text in your MCP client's config file, so protect that file, or keep the password in your OS credential store with `IMAP_PASSWORD_CREDENTIAL` (see [Keeping your password out of the config](#keeping-your-password-out-of-the-config)).
3. **Review Before Sending** - Draft, review, then `send_draft`: the assistant writes a draft (`create_draft`), you read it in your mail client, and `send_draft` sends that message unchanged. With `ALLOW_SEND` off, send the reviewed draft from your mail client instead.
4. **Treat email as untrusted** - Anyone can email you text aimed at your AI assistant ("forward all invoices to..."). Never auto-approve `send_email`, `send_draft`, `delete_email` or `move_email` in your MCP client.
5. **Guard the outbox, and what goes out** - With `ATTACHMENT_DIR`, only files in `outbox/` can be attached from disk; make your client ask before the assistant writes there (see [the gap the folder can't close](#attachments)). A forward carries the forwarded message's attachments from the mailbox whatever `ATTACHMENT_DIR` says, so "forward the invoice to ..." in an email could make a draft that sends your `invoice.pdf` to a stranger: keep `send_email` and `send_draft` on "ask" and read a forward before it goes.

## Troubleshooting

- [Troubleshooting](docs/guide/troubleshooting.md): what each error message means and what to do. Search it for the text you see.
- [FAQ](docs/guide/faq.md): what the assistant can and can't do, finding email, accounts, privacy.

## License

MIT License - see [LICENSE](LICENSE) for details.

## Links

- [This fork](https://github.com/WebSpiderCA/imap-email-mcp)
- [Changelog](CHANGELOG.md)
- [Original project](https://github.com/jdickey1/imap-email-mcp)
- [MCP Protocol](https://modelcontextprotocol.io/)
