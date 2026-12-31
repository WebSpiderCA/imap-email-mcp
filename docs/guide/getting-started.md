# Getting started

This page connects your AI assistant to your mailbox. You need no experience with MCP.

A few words first:

- An **MCP client** is the app you talk to the assistant in: Claude Code, Claude Desktop or Cursor, for example.
- An **MCP server** is a small program that gives the assistant tools. This one gives it tools for email. It runs on your own computer, and the client starts and stops it. You never start it yourself, except to test it.
- A **setting** is a name and a value, such as `IMAP_HOST` and your mail server's name. You write the settings in the client, and the client hands them to the server.

As this page sets it up, the assistant can read, search, sort and draft email. It can't send any, and what it deletes goes to Trash.

Before you install this or any other MCP server, read [Trust, but verify](../../README.md#trust-but-verify): it will hold your mail password.

## 1. Check that Node.js is installed

For Claude Desktop there is [an installer](#with-the-installer) that needs only step 2.

The server needs [Node.js](https://nodejs.org/) 22.18 or later. Open a terminal (on Windows, PowerShell) and run:

```bash
node --version
```

You should see `v22.18.0` or a higher number. If the number is lower, or the command isn't found, install Node.js from its website. Then open a **new** terminal and try again.

Now see whether the server itself starts:

```bash
npx -y --allow-remote=root https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.0.2/webspiderca-imap-email-mcp-3.0.2.tgz
```

The first time, this downloads the server. Then you should see:

```text
Missing required environment variables: IMAP_HOST, IMAP_USER, IMAP_PASSWORD (or IMAP_PASSWORD_CREDENTIAL)
Please set these variables before starting the server.
```

That is the right answer here. The server runs, and it has no settings yet.

If PowerShell says that running scripts is disabled, add `.cmd` to the first word of the line: `npx.cmd` here, and `claude.cmd` later on. In a client's settings, `npx` stays as it is.

The long address is the server's [release on GitHub](https://github.com/WebSpiderCA/imap-email-mcp/releases), since it isn't on npm yet. `--allow-remote=root` lets npm 12 take a package from an address, and older versions work with it too. If npm says `EALLOWREMOTE`, that part is missing from the line. Some versions of npm 11 warn about an `Unknown cli config`, and npm 12 first prints lines that start with `npm notice`. Both do no harm.

## 2. Get your mail settings

You need three things from your mail provider:

| Setting      | What it is                                               | Example            |
| ------------ | -------------------------------------------------------- | ------------------ |
| `IMAP_HOST`  | The name of the server that holds your mail              | `imap.example.com` |
| `IMAP_USER`  | Your user name there, usually your whole email address   | `you@example.com`  |
| The password | For most providers an **app password**, made for one app |                    |

[Mail providers](providers.md) has the values for Gmail, Fastmail, iCloud, Yahoo and Proton Mail, and says where to make the app password. **Outlook.com and Microsoft 365 don't work**, and that page says why.

For another provider, look in its help pages for "IMAP". If the port there isn't 993, see [Another provider](providers.md#another-provider).

## 3. Save the password

Put the password in your system's own password store. The client's settings then hold only the _name_ of the stored password.

Copy the line for your system as it is. `imap-email-mcp` in it is not a placeholder: the server reads only a password that is marked with that name.

**Windows**, in PowerShell:

```powershell
cmdkey /generic:imap-email-mcp /user:imap-email-mcp /pass
```

**macOS**, in Terminal:

```bash
security add-generic-password -U -s imap-email-mcp -a imap-email-mcp -w
```

**Linux**, in a terminal. This needs `secret-tool`, which is in the package `libsecret-tools` on Debian and Ubuntu, and `libsecret` on Fedora and Arch:

```bash
secret-tool store --label="imap-email-mcp" service imap-email-mcp application imap-email-mcp
```

The command asks for the password. Paste the app password and press Enter. Nothing shows while you paste. macOS asks for it twice.

If you get a new password later, run the same line again.

## 4. Add the server to your client

Go to the part for your client. In each example, change `imap.example.com` and `you@example.com` to your own values. If [your provider's part](providers.md) lists more settings, add those too.

### Claude Code

Run one line in a terminal.

On **Windows**, in PowerShell. Keep the quotes around `--`:

```powershell
claude mcp add imap-email -s user -e IMAP_HOST=imap.example.com -e IMAP_USER=you@example.com -e IMAP_PASSWORD_CREDENTIAL=imap-email-mcp -e ALLOW_SEND=false -e ALLOW_PERMANENT_DELETE=false '--' npx -y --allow-remote=root https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.0.2/webspiderca-imap-email-mcp-3.0.2.tgz
```

On **macOS and Linux**:

```bash
claude mcp add imap-email -s user -e IMAP_HOST=imap.example.com -e IMAP_USER=you@example.com -e IMAP_PASSWORD_CREDENTIAL=imap-email-mcp -e ALLOW_SEND=false -e ALLOW_PERMANENT_DELETE=false -- npx -y --allow-remote=root https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.0.2/webspiderca-imap-email-mcp-3.0.2.tgz
```

Each `-e` is one setting. `-s user` makes the server available in all your projects.

Sending and permanent delete are off without the last two settings too. The settings make sure that they stay off: the files of a project that you open can otherwise [turn them on](security.md#a-project-folder-can-turn-sending-on).

**What you should see:** `Added stdio MCP server imap-email`. Close Claude Code if it is open, start it again with `claude`, and type `/mcp`. The list should have `imap-email` as connected.

**If you don't:**

- `unknown option '-y'`: the `--` got lost. Use the Windows line above, with the quotes.
- The server is listed as failed: see [If it doesn't connect](#if-it-doesnt-connect).
- `claude mcp list` says `Not checked (folder not trusted…)`: that isn't an error. Run `claude` in that folder and answer its question about trusting it, or use `/mcp`.

To change a setting, remove the server and add it again with the new value. To turn on sending, for example, that is `ALLOW_SEND=true` in place of `ALLOW_SEND=false`.

```bash
claude mcp remove imap-email -s user
```

There is also a [plugin](../../plugin/README.md) for Claude Code, which asks for the settings in a form. Use it or the line above, not both, or Claude gets every tool twice.

### Claude Desktop

There are two ways. Use one, or Claude gets every tool twice.

#### With the installer

From 3.1.0 on. You need neither Node.js nor a settings file: Claude Desktop brings its own Node.js and asks for the settings in a form. The form is for one account, and has only the settings that most people need. For several, it takes an accounts file.

1. On the [releases page](https://github.com/WebSpiderCA/imap-email-mcp/releases), open the newest release and download the file whose name ends in `.mcpb`.
2. Open the file with Claude Desktop, by a double click. If that does nothing, choose **Settings**, **Extensions**, **Advanced settings**, **Install Extension…** and then the file.
3. Fill in the form: the **IMAP server**, your **mail login** and the **password**, best an [app password](providers.md). Leave the rest as it is.

**What you should see:** the extension is on, in **Settings**, **Extensions**. Ask Claude to check your mail account.

- **Your password** is kept by Claude Desktop, encrypted by your system ([Claude's help](https://support.claude.com/en/articles/10949351) says how, read 2026-12-31). Or [save it yourself](#3-save-the-password) and give the form the name of the saved credential in place of the password.
- **A password with a `$` in it** may be refused as wrong: Claude Desktop changes the signs `$$`, `$&`, `` $` `` and `$'` on the way to the server. Use an app password or a saved credential then.
- **Sending** needs **Allow sending** and, when your provider's SMTP server has another name than its IMAP server, that server and the password for it.
- **Several accounts:** make an [accounts file](several-accounts.md), choose it in the form, and leave all the rest untouched.
- **Every other setting,** such as `PDF_TEXT` or `IMAP_TOOLS`, needs the settings file below. Some can also be in an accounts file. Reading PDFs also needs Node.js on your computer: Claude Desktop doesn't lend its own for that.
- **An update** isn't automatic. Download the new version's file and open it in the same way.

[Checking a release](checking-a-release.md) shows how to see that the file was built from this project's code. It isn't signed in the file format's own way, so Claude Desktop may say that it can't tell who made it.

#### With the settings file

1. Open **Settings** from the app's own **Claude** menu (on a Mac, in the bar at the top of the screen), not the settings of your Claude account. Choose **Developer**, then **Edit Config**. This opens the settings file, **claude_desktop_config.json**. (It is in `%APPDATA%\Claude` on Windows, `~/Library/Application Support/Claude` on macOS and `~/.config/Claude` on Linux.)
2. If the file is empty or holds only `{}`, replace all of it with this:

   <!-- prettier-ignore -->
   ```json
   {
     "mcpServers": {
       "imap-email": {
         "command": "npx",
         "args": ["-y", "--allow-remote=root", "https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.0.2/webspiderca-imap-email-mcp-3.0.2.tgz"],
         "env": {
           "IMAP_HOST": "imap.example.com",
           "IMAP_USER": "you@example.com",
           "IMAP_PASSWORD_CREDENTIAL": "imap-email-mcp"
         }
       }
     }
   }
   ```

   If the file already has other things in it, keep them. See [Adding to a file that isn't empty](#adding-to-a-file-that-isnt-empty).

3. Save the file. Quit Claude Desktop completely and start it again. Closing the window may not be enough.

**What you should see:** click the **+** button (**Add files, connectors, and more**) by the message box, point to **Connectors**, and choose **Manage connectors**. The list should have `imap-email`, and clicking it shows its tools.

**If you don't:** most often there is a mistake in the file, such as a missing comma or quote. Next, look at Claude Desktop's log for this server, `mcp-server-imap-email.log`, in this folder:

```text
Windows  %APPDATA%\Claude\logs
macOS    ~/Library/Logs/Claude
Linux    ~/.config/Claude/logs
```

The server writes there why it stopped. [Troubleshooting](troubleshooting.md) explains each message.

These steps follow the [MCP project's page on Claude Desktop](https://modelcontextprotocol.io/docs/develop/connect-local-servers) (read 2026-12-23).

### Cursor

Cursor's own help now calls it Grok Build. Its settings folder is still named `.cursor`.

1. Open the file `.cursor/mcp.json` in your home folder. If it isn't there, make it.
2. Put this in it. If the file already has something in it, see [Adding to a file that isn't empty](#adding-to-a-file-that-isnt-empty).

   <!-- prettier-ignore -->
   ```json
   {
     "mcpServers": {
       "imap-email": {
         "type": "stdio",
         "command": "npx",
         "args": ["-y", "--allow-remote=root", "https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.0.2/webspiderca-imap-email-mcp-3.0.2.tgz"],
         "env": {
           "IMAP_HOST": "imap.example.com",
           "IMAP_USER": "you@example.com",
           "IMAP_PASSWORD_CREDENTIAL": "imap-email-mcp"
         }
       }
     }
   }
   ```

3. Save the file and restart Cursor.

**What you should see:** `imap-email` under **Customize**, switched on.

**If you don't:** open the Output panel with Ctrl+Shift+U (on a Mac, Cmd+Shift+U) and choose **MCP Logs** in its list. The server's reason for stopping is there.

These steps follow [Grok Build's MCP page](https://docs.grok.com/build/agents-window/mcp) (read 2026-12-23).

### Another client

Any client that can start a local MCP server will do. Such a server is also called a "stdio" server. Look in the client's help for where to add one, and give it these values:

| The client asks for   | Enter                                                                                                                                                |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name                  | `imap-email`                                                                                                                                         |
| Type or transport     | `stdio`                                                                                                                                              |
| Command               | `npx`                                                                                                                                                |
| Arguments             | Three: `-y`, `--allow-remote=root` and `https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.0.2/webspiderca-imap-email-mcp-3.0.2.tgz` |
| Environment variables | `IMAP_HOST`, `IMAP_USER` and `IMAP_PASSWORD_CREDENTIAL`                                                                                              |

Many clients read a JSON file like the one under [Claude Desktop](#claude-desktop). Some use another word than `mcpServers`, so follow your client's own example.

**What you should see:** 17 tools, `list_folders` and `list_emails` among them.

**If you don't:** on Windows, some programs can't start `npx` by that name. Then use `cmd` as the command, and put `/c` and `npx` in front of the three arguments.

### Run it from a copy of the code

You can run the server from a copy (a clone) of this project instead of a release, to read or change the code that you run. You need [Git](https://git-scm.com/):

```bash
git clone https://github.com/WebSpiderCA/imap-email-mcp.git
cd imap-email-mcp
npm install
```

`npm install` also builds the server, into the folder `dist`. Then follow the part for your client, with these changes:

- In Claude Code's line, write `node /full/path/to/imap-email-mcp/dist/index.js` in place of `npx` and all that comes after it, with the path of your copy.
- In a JSON file, write `"command": "node"` and `"args": ["/full/path/to/imap-email-mcp/dist/index.js"]`.

On Windows, write the path with `/`, as in `C:/Users/you/imap-email-mcp/dist/index.js`.

To update it, run `git pull` and then `npm install` again.

### Adding to a file that isn't empty

A file can have only one `mcpServers`. If yours has one, add only the `imap-email` part inside it, with a comma between the servers:

<!-- prettier-ignore -->
```json
{
  "mcpServers": {
    "another-server": {
      "command": "another-command"
    },
    "imap-email": {
      "command": "npx",
      "args": ["-y", "--allow-remote=root", "https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.0.2/webspiderca-imap-email-mcp-3.0.2.tgz"],
      "env": {
        "IMAP_HOST": "imap.example.com",
        "IMAP_USER": "you@example.com",
        "IMAP_PASSWORD_CREDENTIAL": "imap-email-mcp"
      }
    }
  }
}
```

If the file has other settings but no `mcpServers`, add `mcpServers` beside them, again with a comma between.

## 5. Try it

"Connected" only means that the server runs. It doesn't log in to your mailbox until a tool is used, so ask for something:

> List my mail folders.

The client may ask whether the assistant may use `list_folders`. Allow it: this tool only reads. You should get your own folders, such as INBOX and Sent. Then try:

> Show me my five newest emails.

Reading an email this way doesn't mark it as read.

**If you get an error instead:**

- `Login failed for account "default"`: the user name or the password is wrong, or your provider wants an app password. Check [your provider's part](providers.md), then [save the password](#3-save-the-password) again. Restart the client, since the server reads the password only when it starts.
- Something about a connection or a time-out: check `IMAP_HOST` for typing mistakes.
- Anything else: search [Troubleshooting](troubleshooting.md) for the message.

## If it doesn't connect

Start the server by hand, in a new terminal, with the same settings. It then tells you what is wrong.

In PowerShell:

```powershell
$env:IMAP_HOST = "imap.example.com"
$env:IMAP_USER = "you@example.com"
$env:IMAP_PASSWORD_CREDENTIAL = "imap-email-mcp"
npx -y --allow-remote=root https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.0.2/webspiderca-imap-email-mcp-3.0.2.tgz
```

On macOS and Linux:

```bash
IMAP_HOST=imap.example.com IMAP_USER=you@example.com IMAP_PASSWORD_CREDENTIAL=imap-email-mcp npx -y --allow-remote=root https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.0.2/webspiderca-imap-email-mcp-3.0.2.tgz
```

If all is well, you see this line, and the server waits:

```text
IMAP Email MCP Server (Enterprise Fork) <version> running on stdio (send and permanent delete disabled)
```

Press Ctrl+C to stop it, and close this terminal. The server can start with these settings, so the problem is in the client:

- Compare the settings in the client with the ones you just used, letter by letter.
- If you installed Node.js while the client was open, quit the client completely and start it again.
- On Linux, the client may start the server without the variable that leads to your password store. The message is then that the password wasn't found, though it is when you start the server by hand. Run the line below, and add the variable and the value it prints to the client's `env`.

```bash
echo "$DBUS_SESSION_BUS_ADDRESS"
```

If you see another message, search [Troubleshooting](troubleshooting.md) for it. `Could not read the credential` means that the password isn't in the store under that name, so go back to [step 3](#3-save-the-password).

## What to do next

**Keep the client's questions on.** Clients can ask you before the assistant uses a tool. Keep that for `move_email`, `copy_email` and `delete_email`: anyone can send you an email with text that tries to give your assistant orders. [Security](security.md) has more on this, and [Texts for the AI](for-the-ai.md) has rules you can give the assistant.

**Sending is off.** The assistant can write a draft, which you send from your own mail program. To let it send, set `ALLOW_SEND` to `true` (in Claude Code, [add the server again](#claude-code)). It can then send email in your name to anyone, and the server doesn't ask you first, so let your client ask every time. Sending also needs the settings for your provider's sending server, which are in [Mail providers](providers.md).

**Things to ask.** [Recipes](recipes.md) has prompts to paste, for example for a daily check or a reply.

**More settings.** The [configuration reference](../reference/configuration.md) describes them all, for example [attachments](../reference/configuration.md#attachments) and [a signature](../reference/configuration.md#signature).

**More mailboxes.** One server can serve them all: see [Several accounts](several-accounts.md).

**New versions.** The address in the lines on this page names one version, so your server doesn't update itself. New versions are in the [list of releases](https://github.com/WebSpiderCA/imap-email-mcp/releases). GitHub can tell you about them: on the project's page, choose **Watch**, **Custom** and then **Releases**. To change to a new version:

1. Read what the [changelog](../../CHANGELOG.md) says about it, above all under "Breaking".
2. Copy the new version's address: on its page in that list, under **Assets**, it is the link of the file that ends in `.tgz`. Put it in your client's settings in place of the old one. In Claude Code, [remove the server and add it again](#claude-code).
3. Restart the client.

**Without GitHub.** `npx` asks GitHub for the release each time the server starts, so the server doesn't start while GitHub can't be reached. [An installed copy](checking-a-release.md#an-installed-copy-with-a-full-path) does.

**Removing it.** Take the server out of the client: use the `claude mcp remove` line above, or delete the `imap-email` part from the file. Then delete the saved password, with the line for your system:

```text
Windows  cmdkey /delete:imap-email-mcp
macOS    security delete-generic-password -s imap-email-mcp -a imap-email-mcp
Linux    secret-tool clear service imap-email-mcp application imap-email-mcp
```

Last, delete the app password on your provider's website.
