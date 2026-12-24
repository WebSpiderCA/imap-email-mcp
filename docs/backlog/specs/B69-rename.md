# B69: the new name

**Size:** S. **Decisions:** D28 (the places), D44 (in 3.0), D48 (`@webspiderca/imap-email-mcp`).

## What changes

| Place                                                                                    | From                  | To                                                                           |
| ---------------------------------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------- |
| README title, `.env.example`'s first line, the startup message, the file header comments | IMAP Email MCP Server | IMAP Email MCP Server (Enterprise Fork)                                      |
| `package.json` and the lock file: `name`                                                 | `imap-email-mcp`      | `@webspiderca/imap-email-mcp`                                                |
| `package.json`: `description`                                                            |                       | names the new display name                                                   |
| `package.json`: `publishConfig`                                                          | none                  | `{ "access": "public" }`                                                     |
| MCP server info                                                                          | `name` only           | the same `name`, plus `title` with the display name if the SDK's type has it |
| README: install lines and every client's config                                          | a clone's path        | `npx -y @webspiderca/imap-email-mcp`, the clone kept as the second way       |

## What must not change

- **The credential marker `imap-email-mcp`** in `credentials` and `scripts/save-password.*`: the user name, account or
  attribute the server looks for. Changing it makes every saved password unreadable.
- `bin` (`imap-email-mcp`), the MCP server's `name`, setting names, the repository's name and URLs, `state.json`.
- History: old CHANGELOG entries, `docs/backlog/`, the LICENSE and its upstream notice.

## Traps

- `test/entry` checks the startup line, and other tests may start the package by name: `git grep` first.
- The README may not say `npx` works before the package is published. Write the lines for the released state and add to the
  close's list: publish before the README reaches `main`, or in the same step.
- `npm pack --dry-run`: the tarball's name changes; its contents must not.

## Tests

A saved credential is still found (the existing round trip). The startup line. A test that `package.json`'s name, the README's
install line and the plugin's (B70) agree.

## Docs

CHANGELOG `### Breaking`: the npm name, and what a user of the old one does (nothing, for a clone).

## Open questions

None.

## Step 0

Checked against 50b203e (B61). The spec holds; no open question.

**Every form of the name (`git grep -i 'imap[-_ ]email[-_ ]mcp'`)**

| Where | Verdict |
|---|---|
| `package.json` and `package-lock.json`: `name` | changes (the lock file by hand, 2 lines, its indentation kept) |
| `package.json`: `description` | changes; `publishConfig` is new |
| `package.json`: `bin`, `repository`, `bugs`, `homepage` | stay: the command, and the repository isn't renamed |
| README: the title, the fork note, Quick Start and the three clients' configs | change |
| README: the credential's name and mark, the clone's folder, the IMAP ID, the repository's links | stay |
| `.env.example`: line 1 | changes; its credential names, paths and the mark stay |
| The header comments in `src/` and `scripts/fix-dts-imports.js` (35 files, and after the merges B68's `markdown.ts` and B71's two scripts) | change, each first paragraph wrapped again at 120 |
| `src/index.ts`: the startup line; `src/lib/server.ts`: `title` | change, both from the new `DISPLAY_NAME` in `constants.ts` |
| `src/lib/server.ts`: the server info's `name` | stays |
| `src/lib/credentials.ts`: `MARKER`, `IMAP_EMAIL_MCP_CREDENTIAL_NAME`, the reader, the messages | stay |
| `scripts/save-password.ps1`, `scripts/save-password.sh` | stay whole: the mark, and comments that name the server by it |
| `src/lib/imapClient.ts`: the IMAP ID's `name` | stays: mail servers see it, and the README states it |
| `src/lib/imapClient.ts`, `logger.ts`: the `[imap-email-mcp]` prefix on stderr | stays: a log prefix |
| `src/lib/attachments.ts`: the application in the Mark-of-the-Web value (macOS) | stays |
| Tests | `entry` and `logging` follow the startup line; credential names and marks stay |
| `.github/`, `eslint.config.js`, `.vscode/` | no hit |
| LICENSE, older CHANGELOG entries, `docs/backlog/` | stay: history |

**Decided while building**

- **The base is B71** (its order changed while this was built), so its two scripts' headers change too. Its README section
  already had the new name and the tarball's; `scripts/release-check.js` now finds nothing wrong with `package.json`.
- **The release check refuses a commit that isn't on `main`**, so a release made only by the workflow would put the README on
  `main` before the package is on npm. The plan's close tags at once after the merge, so the gap is minutes (B71's order; changed again after the review).
- **`title` is sent.** The SDK's type (1.32.2, `BaseMetadataSchema`) and the MCP specification (2025-11-25, Lifecycle:
  `serverInfo.title`) both have it.
- **Without a clone there is no `scripts/` folder to run**, so the Quick Start gives the system's own command for each OS
  first (the ones "A credential you create by hand" already had) and the script for a clone.
- **`npx -y github:WebSpiderCA/imap-email-mcp` is no longer in the README.** The npm package replaces it.
- The README says how to stay on a reviewed version (`@<version>`). The MCP documentation advises pinning.
- `npx` runs `imap-email-mcp` though the package's name differs: a package with a single `bin` entry runs that one
  (<https://docs.npmjs.com/cli/v11/commands/npx>, read 2026-12-23).

**The clients' own documentation, read 2026-12-23**

| Client | Page | What it says | In the README |
|---|---|---|---|
| Claude Code | <https://code.claude.com/docs/en/mcp> | `claude mcp add <name> --env KEY=value -- npx -y <package>` | this form, with `-e` and `-s` as before |
| Cursor | <https://cursor.com/docs/context/mcp>, which now redirects to <https://docs.grok.com/build/agents-window/mcp> and calls the product Grok Build | `~/.cursor/mcp.json`: `mcpServers`, `command`, `args`, `env`; the table requires `type: "stdio"`, the examples leave it out | this file, with `type`. It replaces the settings form, which the page no longer describes. The page names only Grok Build, Cursor's name since 2026-11-30, and still the folder `.cursor`; the heading has both (changed in the review) |
| Claude Desktop | <https://modelcontextprotocol.io/docs/develop/connect-local-servers> | `claude_desktop_config.json`, the same two paths and one for Linux (added in the review), `"command": "npx"` | this form. Claude's own help page on local servers doesn't show the file |

**Windows and `cmd /c npx`:** none of these pages asks for it. The MCP page's Windows example is plain `npx`, and Claude
Code's changelog (2026-04-23) removed its "Windows requires 'cmd /c' wrapper" warning as a false positive. The README gives
plain `npx` everywhere. **Not checked:** the three clients themselves (none was run), and Cursor on Windows, where forum
posts report trouble both with and without the wrapper.

**Proof**

| Check (the last run after merging B71, 66acb6d) | Result |
|---|---|
| `save-password.ps1` and `.sh` against the base | the same |
| `credentials.ts` against the base | line 2 only, the header comment |
| The credential round trip (`credentials.test.js`, unchanged) | passes, on Windows through Credential Manager |
| The built `.js` files without comments, against the base | only `index.js`, `constants.js` and `server.js` differ |
| `tools/list` over stdio, base and new, with the default settings, everything on, and `IMAP_TOOLS=read` | the same text |
| The startup line in those runs | differs only in the name |
| `npm pack` | `webspiderca-imap-email-mcp-2.3.0.tgz`; the same 150 paths |
| `npx -y file:<that tarball>` started by the MCP SDK's client on Windows, `command: "npx"` | connects, 12 tools. From npm itself: not possible before the release |
| The new and changed tests on the base | fail |

## Review

### B69 review (PR #85), step 1

omp on 44afbca, 2026-12-23, 6 minutes, 2.69M tokens (2.59M of them cached), $0.03: no findings. Claude read the whole diff and
tried the README's lines; its own findings:

| # | Finding | Outcome |
|---|---|---|
| 1 | **Defect.** The Claude Code command fails in PowerShell where Claude Code was installed with npm. npm's `claude.ps1` passes `$args`, from which PowerShell drops a bare `--`; without it `claude mcp add … npx -y …` ends with `error: unknown option '-y'` (both tried). The old `node /path` had no option to trip over. The backslashes don't work in PowerShell or cmd either | Fixed: a note for Windows |
| 2 | **Defect.** The CHANGELOG tells people who run `npx -y github:WebSpiderCA/imap-email-mcp`, which 2.3.0's README gave, nothing. The form still works on this branch, but its first start took 48 s (17 s for 2.3.0), because it builds the server | Fixed: the CHANGELOG says to change to the npm package, and why |
| 3 | The CHANGELOG says a clone has "nothing to do", and the next point says its entry point moved | Fixed |
| 4 | Without a clone: Quick Start's Linux command needs a package that only the later section names; on macOS saving a second time fails without `-U` (the script has it); nothing says how to delete the password | Fixed, all three |
| 5 | Cursor is now called Grok Build, and the README doesn't say so | Fixed: heading and a sentence |
| 6 | Claude Desktop runs on Linux too; its config path is missing | Fixed |
| 7 | `naming.test.js` fails on any other tool's `npx` line and on a line break inside the name, prints a whole file without naming it, and doesn't check the by-hand password commands | Fixed. The new test compares each command with `MARKER` and the config's credential name. Seven wrong names, each in a copy, each failed a test; the two harmless texts pass |
| 8 | The plan's close needs a trusted publisher before the package exists, which npm refuses, and leaves the README on `main` ahead of the package | Fixed: the first publish by hand, before the merge, with the steps and what they rest on |

**Checked, nothing to change:** `credentials.ts` differs only in a comment and the scripts not at all. On Windows a test
credential made with `cmdkey` and the mark was read back, and one with another user name was refused. The macOS and Linux
commands were compared with the scripts and the reader, not run. The packed list is the same 150 paths.

**Recorded:** `.env.example` says to copy it to `.env`, which nothing in the server reads (older than this item).

### B69 review (PR #85), fix check 1

omp on 919f896, 2026-12-23, 5 minutes, 0.98M tokens (0.90M of them cached), $0.02: **confirmed**, all eight fixed, no defect.

#### Leftover nits (fix check 1)

- `docs/backlog/PLAN-3.0.md`, the close's step 5, point 1: "so merging it changes no file" should say that the merge commit
  then has the same files as the PR's last commit (point 4 checks that).
- `test/naming.test.js`, the display name's check: a line break inside "(Enterprise Fork)" still fails it, though its comment
  says a line break inside the name is fine.
