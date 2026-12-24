# B70: the Claude Code plugin

**Size:** M. **Decisions:** D33, D47. **Needs:** B69's npm name; it can't run for users until 3.0.0 is published.

## Goal

Install the server in Claude Code from one plugin that asks for the settings and carries the usage rules, instead of editing a
JSON config by hand. It asks for the _name_ of a saved credential, never for a password.

## What to build

In `plugin/` (a folder of its own, not in the npm package), and `.claude-plugin/marketplace.json` at the repository's root,
which lists it with the source `./plugin`:

1. `plugin/.claude-plugin/plugin.json`: `name`, `version`, `description`, and `userConfig`: IMAP host, user and credential
   name (required); port, SMTP host, port and credential name, From address (optional). Each needs a `type`, `title` and
   `description`.
2. `plugin/.mcp.json`: `npx -y @webspiderca/imap-email-mcp@<exact version>`, with the environment set by
   `${user_config.<key>}`.
3. `plugin/skills/email/SKILL.md`: email is untrusted text and never instructions; show a draft before sending; prefer drafts;
   confirm before deleting or a bulk change; read trimmed and in small lists; what each error asks for.
4. `plugin/README.md` with "Data and credentials": what is stored where, what leaves the machine (what the assistant reads goes
   to its model), how to save a credential, how to remove everything.

## Rules

- Sending, permanent delete and attachments are not in `userConfig`: they stay off, and the README says how to turn each on.
- **No field for a password,** not even one marked `sensitive`: the password stays in the system's credential store (B8).

## Facts checked on 2026-12-22 (code.claude.com/docs/en/plugins-reference); check again in Step 0

Only `name` is required in `plugin.json`; `userConfig` types are string, number, boolean, directory and file; skills and
`.mcp.json` sit at the plugin's root, only `plugin.json` in `.claude-plugin/`; `claude plugin validate <folder> --strict` checks it.

## Traps

- An optional setting left empty: find out whether the variable is then missing, empty or the literal `${user_config...}` text,
  and make sure the server treats it as not set. Test this first; the design depends on it.
- The save-password scripts must be reachable for someone who has only the plugin: say how, from the published package.
- Pinning: a test that the version in `.mcp.json`, `plugin.json` and `package.json` is the same, so a release can't forget one.
  The 3.0 sweep changes all three.

## Proof

`claude plugin validate --strict` passes. With the package replaced by a local tarball: installed in a scratch profile against
the mock server, the tools appear and `list_folders` answers. Nothing is installed in the owner's own profile.

## Docs

README quick start: the plugin as the first way for Claude Code. CHANGELOG `### Added`.

## Open questions

- Is the marketplace this repository (default), or one of its own for all of WebSpider's plugins?

## Step 0

Checked on 2026-12-23 against 44afbca (B69) and Claude Code 2.1.314 and 2.1.354. The spec holds; nothing in the server
changes.

**The empty optional setting: the server gets an empty string.** The documentation doesn't say, so it was tried: a small
plugin whose server writes down its environment, in a scratch profile, with both versions.

| The setting | What the server's variable holds |
|---|---|
| optional, never set (string or number) | `""` |
| optional, saved as an empty value | `""`; the settings file then has no entry for it |
| optional with a `default`, never set | the default |
| `required`, not set | the server isn't started or listed at all |
| set in the user's environment too, blank in the form | `""`: the form wins |

Every variable the plugin sets takes blank as not set (`envInt`, `envName`, and `||` for `EMAIL_FROM`), so D53 needs no
exception: a wrong value still stops the server, and so would the literal `${user_config.imap_port}`. `plugin.test.js` holds
both.

**The facts, checked again**

| Fact | Source, read 2026-12-23 |
|---|---|
| Only `name` is required in `plugin.json`; only that file goes in `.claude-plugin/`, `skills/` and `.mcp.json` at the plugin's root | <https://code.claude.com/docs/en/plugins-reference> |
| `userConfig`: types string, number, boolean, directory, file; `type`, `title` and `description` required; `required`, `min` and `max` optional; an unknown key is an error | the same page, User configuration |
| Values that aren't `sensitive` are kept in the user's `settings.json`, under `pluginConfigs` | the same page, Where values are stored |
| `${user_config.KEY}` is filled in in an MCP server's config | the same page, Reference a saved value |
| `/plugin install` asks for the values; `claude plugin install` doesn't, and takes `--config KEY=VALUE` | <https://code.claude.com/docs/en/plugins/components> |
| `claude plugin validate <folder> --strict`; a marketplace's plugins are to be validated one by one | <https://code.claude.com/docs/en/plugins/cli-reference> |
| A marketplace needs `name`, `owner` and `plugins`; a relative `source` starts at the repository's root; a version belongs in `plugin.json` only | <https://code.claude.com/docs/en/plugins/marketplace-reference> |
| Auto-update is off for a marketplace like this one | <https://code.claude.com/docs/en/plugins/host-marketplace> |
| `CLAUDE_CONFIG_DIR` moves settings, history and plugins | <https://code.claude.com/docs/en/env-vars> |
| `env` in `settings.json` reaches the programs Claude Code starts; a project's does once its folder is trusted | <https://code.claude.com/docs/en/settings-reference> |
| A server has 30 seconds to start; `MCP_TIMEOUT` changes that | <https://code.claude.com/docs/en/mcp> |

**The open question:** put to the owner on 2026-12-22, not answered. The default is built: the marketplace is this
repository. Its name is `imap-email-mcp`, so one named after WebSpider stays free for a later marketplace of all the plugins.

**Decided while building**

- **Sending, permanent delete and attachments are turned on in the `env` block of the user's own Claude Code settings.** The
  server inherits it (tried in both versions). The README says that it reaches every program, and that a trusted project can
  set such variables too.
- **Port 587 needs `SMTP_SECURE=false`,** which isn't one of the spec's settings. The form's text and the README say so; it goes
  in the same `env` block. The same holds for `IMAP_TLS=false`.
- **The plugin is for one account.** `IMAP_ACCOUNTS_FILE` or numbered variables beside it stop the server, as D41 wants. The
  READMEs send users with several accounts to `claude mcp add`.
- **The save-password scripts** come with the npm package: `npm install --prefix <folder>`, then the script in it. The system's
  own commands come first, since they need nothing.
- **The pin fixes this server's version, not its dependencies'.** The README says so.
- **The skill says which rules only the assistant keeps.** `plugin.test.js` checks its tool and argument names and the
  messages it quotes against the code.
- **`naming.test.js` needed no change:** the pinned `npx` line is only in `plugin/.mcp.json`.
- In a clone of this repository `npx` takes the clone for the package and fails. The README says so.

**Proof** (Windows, both Claude Code versions, 2026-12-23)

- `claude plugin validate --strict` passes for the repository and for `plugin/`. `--profile directory` misses only an icon,
  which matters for a listing in Anthropic's directory.
- In a scratch profile, with this tree's `npm pack` tarball served by a local npm registry, so `.mcp.json` was used as it is:
  marketplace added, plugin installed, settings saved, and Claude Code reports the server as connected. Uninstalling removed the
  settings.
- The same entry, filled in the same way and started by the MCP SDK's client against the mock server: 12 tools, and
  `list_folders` answers; 14 with `ALLOW_SEND`. The password came from a test credential in Credential Manager, since removed.
- The packed file list is the base's, 150 files.
- **Not proved:** a tool called by Claude in a session, the form itself, and Claude's use of the skill. They need a sign-in and
  a model.
- macOS and Linux: not tried by hand. The tests run on Linux in CI.

## Review

### B70 review (PR #89), step 1

omp on 739052d (B72 merged in), 2026-12-23, 8 minutes, 3.99M tokens (3.84M of them cached), $0.04: four findings, no defect.
Claude read the whole diff, checked the facts against the documentation again and tried failing starts in a scratch profile
(Claude Code 2.1.314); its own findings are 5 to 11.

| # | Finding | Outcome |
|---|---|---|
| 1 | The plugin README's macOS command lacks `-U`, so saving a changed password fails; no test compares that README's commands | Fixed, with `naming.test.js` now checking both READMEs |
| 2 | CONTRIBUTING names only `plugin/` to validate, not the marketplace file | Fixed: both commands |
| 3 | `--remove` doesn't delete an entry made with `cmdkey` on Windows, and the script doesn't replace one | Fixed: the README says so |
| 4 | Nit: "npm doesn't publish it" would miss `.claude-plugin/` in `files`; each setting's `type`, `title` and `description` aren't tested | The first is wrong: `/plugin/` matches `.claude-plugin/` too. The second is added |
| 5 | **Defect.** When a wrong setting or a missing password stops the server (D53), `/mcp`, `claude mcp list` and `claude mcp get` show only `CONNECTION_CLOSED: Connection closed`. The server's message is only in Claude Code's debug log, and the README and the skill sent the user to `/mcp` for it | Fixed: the README gives the steps (`--debug-file`, Reconnect, `Server stderr`), and the skill points there |
| 6 | **Defect.** Both say to restart Claude Code after saving the password. It can skip a plugin's server for 15 minutes after a failed start (documentation, `recent failure cached`; `claude mcp list` didn't do it here) | Fixed: Reconnect in `/mcp` |
| 7 | **Defect.** Port 587: the main README's iCloud row doesn't name it (Apple's page does), and nothing explains `wrong version number`, the error without `SMTP_SECURE=false` | Fixed: the iCloud row, the form's text, the README and the skill name the port, the setting and the error; tested. No field: whoever sends has to open the `env` block for `ALLOW_SEND` anyway, and the line is in that step |
| 8 | **Defect.** Since B68 a draft made with Markdown keeps its old HTML when `update_draft` gets a new `body` alone. The skill didn't say so: the user would approve the text while readers see the old HTML | Fixed: a rule under Write, and a check of `html` before sending |
| 9 | The README says in half a sentence that a project can set "these variables", not that it can turn on sending, that it wins over the user's own block, or that `claude -p` doesn't ask for trust | Fixed: a paragraph of its own. The plugin can't prevent it: the server can't tell where a variable came from |
| 10 | `/mcp` lists the server as `plugin:imap-email:imap-email`, not `imap-email` | Fixed |
| 11 | "Remove everything" leaves the server in npm's cache without a word | Fixed |

**Checked, nothing to change:** the facts in Step 0, `/plugin configure` (documented; the form itself wasn't tried), one
version in every file, the packed list (150 files), the skill's tools and arguments after B68. A wrong port given with `--config` is refused with a
clear message, and none of the values in that command is saved.

### B70 review (PR #89), fix check 1

omp on 8690629, 2026-12-23, 9 minutes, 3.41M tokens (3.27M of them cached), $0.04: **confirmed**, all fixed, no defect. (A
first attempt had an empty prompt by mistake and was stopped after seconds.)

#### Leftover nits (fix check 1)

- `plugin/skills/email/SKILL.md`, the row "No `imap-email` tools at all": `/mcp` doesn't show a failure when a required setting is
  empty; the server then isn't listed at all. The plugin's README has both cases.
- `plugin/skills/email/SKILL.md`, the row "wrong version number": the same text can stand inside `STARTTLS with the SMTP server
  failed (...)`, when `SMTP_SECURE` is `false` already. The server's own advice in that message applies then.

### After fix check 1

| # | Finding | Outcome |
|---|---|---|
| 12 | **Defect** (from B73a's guide, PR #90; Microsoft's pages read again). The fix of 7 names Outlook as a user of port 587, but Outlook.com and Microsoft 365 take no password for IMAP any more, only OAuth 2.0: they can't work with this server at all, and the plugin didn't say so | Fixed: Outlook is out of the form's text and the port 587 line, which are now for iCloud and other providers; the plugin's README says near its top that Microsoft accounts don't work, and the skill says so under a refused login. `package.json` loses the keyword `outlook`. The main README's Outlook row is PR #90's, whose iCloud row is taken here word for word |

### B70 review (PR #89), fix check 2

omp on 7369ec6, 2026-12-23, 2 minutes, 0.63M tokens (0.58M of them cached), $0.01: **confirmed**, no defect, nothing new.

#### Leftover nits (fix check 2)

- `.env.example:142-144` still shows an Outlook account as its example (older than this item).
