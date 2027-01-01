# IMAP Email MCP Server (Enterprise Fork)

[![CI](https://github.com/WebSpiderCA/imap-email-mcp/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/WebSpiderCA/imap-email-mcp/actions/workflows/ci.yml) [![CodeQL](https://github.com/WebSpiderCA/imap-email-mcp/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/WebSpiderCA/imap-email-mcp/actions/workflows/codeql.yml)

This program gives an AI assistant, such as Claude, tools for your email. It works with Claude Code, Claude Desktop, Cursor and other clients that speak the [Model Context Protocol (MCP)](https://modelcontextprotocol.io/). It runs on your own computer and uses your mailbox over IMAP, and SMTP for sending, with almost any provider that lets a program log in with a password.

**This is a fork** of [jdickey1/imap-email-mcp](https://github.com/jdickey1/imap-email-mcp). It isn't on npm yet: a package named `@webspiderca/imap-email-mcp` there isn't from here. The npm package without the scope, `imap-email-mcp`, is the original, so `npx -y imap-email-mcp` does **not** run this fork.

**Coming from 2.3 or older?** Four things can stop an existing setup from starting. The [changelog](CHANGELOG.md) says what to change, under "Breaking".

## What it can do

- **Read and search** any folder, without marking anything as read. Read a whole conversation in one call.
- **Write drafts:** new emails, replies and forwards, with your signature, from plain text or Markdown.
- **Sort:** move and copy emails, make folders, mark emails as read, flagged or with keywords of your own, and move them to Trash. On Gmail a folder is a label, so a copy adds a label, and there is still one email.
- **Check for what is new or unanswered,** with newsletters and automatic mail marked, or left out if you like. The mark is a signal, not a verdict.
- **Serve several mailboxes** from one server, each with its own password and its own permissions.

Some things are off until you turn them on:

| To let the assistant                               | Set                           |
| -------------------------------------------------- | ----------------------------- |
| Send email                                         | `ALLOW_SEND=true`             |
| Delete an email for good                           | `ALLOW_PERMANENT_DELETE=true` |
| Save attachments and emails, and attach your files | `ATTACHMENT_DIR`              |
| Read the text of an attached PDF                   | `PDF_TEXT=true`               |
| Remember which mail it has already listed          | `IMAP_STATE_DIR`              |

[Security](docs/guide/security.md#what-each-setting-opens) says what each setting opens.

And one narrows what it may do from the start: with [`MOVE_TARGETS`](docs/reference/configuration.md#where-mail-may-be-moved), it can move and copy emails only to the folders that you name. That doesn't cover `delete_email`, which moves them to Trash, nor drafts and sent emails, which have their own folders.

It can't sign in with OAuth. So **Outlook.com and Microsoft 365 don't work**: [Microsoft no longer takes a password for IMAP](docs/guide/providers.md#outlookcom-and-microsoft-365).

## Why you can give it a mailbox

An assistant that reads your email also reads text written by strangers, and that text can try to give it orders. The server is built for that:

- **It can't send, or delete for good, until you allow it.** What it deletes goes to Trash. [What it can do from the start](docs/guide/security.md#what-the-assistant-can-do-from-the-start)
- **Reading changes nothing.** The tools that read open a folder read-only. [How that is tested](docs/architecture.md#a-misled-or-mistaken-assistant)
- **A change names each email it is for.** No tool takes a range, and deleting for good takes one email at a time. [How that is tested](docs/architecture.md#a-misled-or-mistaken-assistant)
- **Your password goes only to the mail server it is for.** It can stay in your system's password store, and the server keeps it out of its results and its log. [How passwords are kept](docs/reference/configuration.md#passwords)
- **The connection must be encrypted** before the password is sent, unless you turn that off. [The network](docs/architecture.md#the-network)
- **It uses only the files and folders you name.** No tool takes a path. [Which files it reads and writes](docs/guide/faq.md#which-files-does-it-read-and-write)
- **It connects to your mail servers and to nothing else.** [Where your email goes](docs/guide/faq.md#where-does-my-email-go)
- **A setting with a value it doesn't take stops the server,** and the message names the setting. It never guesses at a value. [The settings](docs/reference/configuration.md)

**What no setting prevents:**

- **An assistant that is fooled by an email can use every tool that is on.** The server can't tell your wish from an email's. So keep your client's question on for `send_email`, `send_draft`, `delete_email`, `move_email` and `copy_email`, and read before you say yes.
- **What the assistant reads leaves your computer.** It goes to the AI model that your client uses. An assistant that also has a browser or can run commands can carry it elsewhere.
- **The sender's name proves nothing.** The server shows it as written, and doesn't check who really sent an email. It only shows [what your mail server found out](docs/reference/configuration.md#who-an-email-is-really-from).

[Emails that give orders](docs/guide/security.md#emails-that-give-orders) has more on this. The [threat model](docs/architecture.md#threat-model) lists who might attack, what stops them, and [what is not covered](docs/architecture.md#what-is-not-covered).

## Trust, but verify

An MCP server or plugin runs on your computer with your permissions, and this one also holds your email password. Don't install it, or any other MCP server, plugin or skill, on trust alone: not because it has stars, is on npm, or is listed in a directory. That includes this project.

Before installing, have Claude review the code. For example, in Claude Code:

> Review https://github.com/WebSpiderCA/imap-email-mcp before I install it. Check what it sends where, what it can do to my mailbox and files, whether email content could trick you into harmful actions, and whether its dependencies have known vulnerabilities.

A good review reads the actual source rather than the README. It should also confirm that what you're about to run is that same code: a package can differ from the repository it is said to come from. [Checking a release](docs/guide/checking-a-release.md) shows how. Check again after an update, because a server you reviewed once can change. The address in the quick start below names one version, so you stay on the one you reviewed until you change it.

The review that produced this fork found a delete that could empty a whole folder, header injection, and 20+ known vulnerabilities in its dependencies. None of these were visible from the README.

## Quick start

This is the short way, for Claude Code. [Getting started](docs/guide/getting-started.md) has every step for each client, with what you should see and what to do when you don't.

**1. Check Node.js.** You need version 22.18 or later:

```bash
node --version
```

**2. Get an app password** from your mail provider. Many want one instead of your usual password. [Mail providers](docs/guide/providers.md) says where to make it, and which server names to use.

**3. Save the password** in your system's password store. The command asks for it, so it doesn't end up in your shell's history:

- **Windows:** `cmdkey /generic:imap-email-mcp /user:imap-email-mcp /pass`
- **macOS:** `security add-generic-password -U -s imap-email-mcp -a imap-email-mcp -w`
- **Linux:** `secret-tool store --label="imap-email-mcp" service imap-email-mcp application imap-email-mcp` (from the package `libsecret-tools` or `libsecret`)

**4. Add the server,** with your own values for `IMAP_HOST` and `IMAP_USER`. The address at the end is version 3.1.1 on GitHub. [How to change to a new version](docs/guide/getting-started.md#what-to-do-next)

On Windows, in PowerShell:

```powershell
claude mcp add imap-email -s user -e IMAP_HOST=imap.example.com -e IMAP_USER=you@example.com -e IMAP_PASSWORD_CREDENTIAL=imap-email-mcp -e ALLOW_SEND=false -e ALLOW_PERMANENT_DELETE=false '--' npx -y --allow-remote=root https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.1.1/webspiderca-imap-email-mcp-3.1.1.tgz
```

On macOS and Linux:

```bash
claude mcp add imap-email -s user \
  -e IMAP_HOST=imap.example.com \
  -e IMAP_USER=you@example.com \
  -e IMAP_PASSWORD_CREDENTIAL=imap-email-mcp \
  -e ALLOW_SEND=false \
  -e ALLOW_PERMANENT_DELETE=false \
  -- npx -y --allow-remote=root https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.1.1/webspiderca-imap-email-mcp-3.1.1.tgz
```

Sending and permanent delete are off anyway. The two `false` lines keep them off when [the settings of a project folder](docs/guide/security.md#a-project-folder-can-turn-sending-on) try to turn them on. To turn one on later, remove the server (`claude mcp remove imap-email -s user`) and add it again with `true`. Sending also needs the settings of your provider's sending server, from [Mail providers](docs/guide/providers.md).

**5. Restart Claude Code** and ask it to list your mail folders.

**Another way for Claude Code** is the [plugin](plugin/README.md), which asks for the settings in a form and brings rules for handling email. It can't hold the two `false` lines. Use one of the two ways, or Claude gets every tool twice:

```text
/plugin marketplace add WebSpiderCA/imap-email-mcp
/plugin install imap-email@imap-email-mcp
```

**Other clients:**

- [Claude Desktop](docs/guide/getting-started.md#claude-desktop): an installer that asks for the settings in a form (from 3.1.0 on), or a few lines in its settings file.
- [Cursor](docs/guide/getting-started.md#cursor), now called Grok Build: the same, in another file.
- [Any other MCP client](docs/guide/getting-started.md#another-client) that can start a local ("stdio") server.
- [From a copy of the code](docs/guide/getting-started.md#run-it-from-a-copy-of-the-code), to read or change what you run.

## The tools

| Group         | Tools                                                                                                      | There when                                                                              |
| ------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `read`        | `list_folders`, `list_emails`, `get_email`, `search_emails`, `get_thread`, `sender_stats`, `check_account` | Always                                                                                  |
| `drafts`      | `list_drafts`, `get_draft`, `create_draft`, `update_draft`                                                 | Always                                                                                  |
| `organise`    | `move_email`, `mark_email`, `delete_email`, `create_folder`, `copy_email`                                  | Always                                                                                  |
| `send`        | `send_email`, `send_draft`                                                                                 | `ALLOW_SEND=true`                                                                       |
| `attachments` | `list_attachments`, `download_attachment`, `save_email`                                                    | `ATTACHMENT_DIR` is set; `download_attachment` always, to look at images and read texts |

`IMAP_TOOLS` leaves out the groups or tools you don't need, which [saves tokens](docs/guide/saving-tokens.md). The [tool reference](docs/reference/tools.md) has every argument and result, and [How the tools work](docs/reference/tool-behaviour.md) has the rules behind them.

You use them by asking. For example:

- "Which emails from this week still need an answer from me?"
- "Reply all to the last email from Sam, quoting it, as a draft."
- "Forward the invoice from Acme to accounts@example.com, with its PDF, as a draft."

[Recipes](docs/guide/recipes.md) has longer ones to paste, such as a daily check of every inbox.

## What makes it enterprise

Not the name. Each line links to something you can check:

- **Strict TypeScript.** The compiler's strict checks are on, and more ([`tsconfig.json`](tsconfig.json)).
- **Tested on every push and pull request,** on Linux and Windows and with several versions of Node.js. The run fails when the tests cover less of the code than a set floor ([`ci.yml`](.github/workflows/ci.yml)).
- **Tested against real mail servers** too, not only stand-ins: Dovecot for IMAP and Mailpit for SMTP ([`test/integration/`](test/integration)). Each tool was also tried on a Gmail account and on one at a web host, with [a script that anyone can run](CONTRIBUTING.md#the-live-smoke-test).
- **Scanned by CodeQL,** GitHub's search for security flaws, on every pull request and every week ([`codeql.yml`](.github/workflows/codeql.yml)).
- **Releases you can trace.** GitHub Actions builds each release from its tag. It signs a statement of where the package was built, and one with the list of its dependencies, an SBOM ([`release.yml`](.github/workflows/release.yml), [how to check them](docs/guide/checking-a-release.md)).
- **A threat model that names its tests.** For each attack it says what stops it and which test shows that, and then what isn't covered ([threat model](docs/architecture.md#threat-model)). A test fails when a test it names is gone ([`docs.test.ts`](test/docs.test.ts)).
- **Documented code.** The build fails for a class, a type or a declared function in `src/` without a comment ([`eslint.config.js`](eslint.config.js)). CI makes an API reference from the comments.
- **Reference pages tied to the code.** The [tool reference](docs/reference/tools.md) is written from the tools' definitions, and CI fails when it is out of date. [Troubleshooting](docs/guide/troubleshooting.md) has every message that stops the server at startup, compared with the code by a test.
- **A log without secrets,** if you turn it on. One line for each tool call, send and delete, with no password and, unless you ask for it, no email text ([logging](docs/reference/configuration.md#logging)).
- **A plain support policy.** It says which versions get security fixes, what counts as a vulnerability, and how to report one in private ([SECURITY.md](SECURITY.md)).

## Documentation

- **[User guide](docs/guide/index.md):** getting started, mail providers, security, several accounts, recipes, texts for the AI, saving tokens.
- **[Troubleshooting](docs/guide/troubleshooting.md):** search it for the message you see. The [FAQ](docs/guide/faq.md) has the other questions.
- **[Configuration](docs/reference/configuration.md):** every setting.
- **[Tool reference](docs/reference/tools.md)** and **[How the tools work](docs/reference/tool-behaviour.md).**
- **[Architecture and threat model](docs/architecture.md).**
- **[Changelog](CHANGELOG.md):** every release.

## Security

Found a vulnerability? Please report it in private, as [SECURITY.md](SECURITY.md) says. To set the server up safely, start with [Security](docs/guide/security.md) in the guide.

## Contributing

Pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) says how to set up, test and send a change.

## License and thanks

MIT: see [LICENSE](LICENSE).

This project began as [imap-email-mcp](https://github.com/jdickey1/imap-email-mcp) by [jdickey1](https://github.com/jdickey1). Thank you.
