# B16: choose which tools are exposed (`IMAP_TOOLS`)

## Goal

Cut the tokens the tool list costs on every request. With every setting on, the 15 tools' names, descriptions and
schemas are about 25,800 characters (6,400–8,000 tokens; measured 2026-12-13 on B12's branch). Someone who only
reads mail needs four tools, about 6,500 characters. D26: a setting lists the tools to expose. It can only narrow what
the other settings allow, never widen it.

## Setting

- `IMAP_TOOLS`: a comma-separated list of tool names and group names, spaces around entries ignored, names compared
  without case. Unset or empty: every tool the other settings allow, as today.
- Groups (each expands to the tools it names that the other settings allow):

  | Group | Tools |
  |---|---|
  | `read` | `list_folders`, `list_emails`, `get_email`, `search_emails`, `get_thread` |
  | `organise` | `move_email`, `mark_email`, `delete_email` |
  | `drafts` | `list_drafts`, `get_draft`, `create_draft`, `update_draft` |
  | `send` | `send_email`, `send_draft` |
  | `attachments` | `list_attachments`, `download_attachment` |

- **Startup errors** (the server doesn't start; the message lists the valid names and groups):
  - an unknown name;
  - a tool named one by one whose setting is off: `send_email`/`send_draft` without `ALLOW_SEND=true`,
    `list_attachments`/`download_attachment` without `ATTACHMENT_DIR` ("send_email needs ALLOW_SEND=true"). A group
    whose setting is off is no error: it adds the tools that are allowed (`send` without `ALLOW_SEND` adds none, and the
    startup message says so);
  - a list that leaves no tool.
- `ALLOW_PERMANENT_DELETE` is unchanged: it adds `permanent: true` to `delete_email` when `delete_email` is exposed.

## Behaviour

- `tools/list` returns only the exposed tools, in today's order.
- A call to a tool that isn't exposed fails as an unknown tool does today (`Unknown tool: <name>`): hidden tools are
  refused, not only left out of the list.
- Descriptions that send the model to another tool keep their text. A tool that names a hidden one (for example
  `list_emails` saying "get_email reads one") is not rewritten; step 0 lists those mentions and decides whether a
  short "(not exposed)" note is worth it.
- The startup message adds `tools: <n> of <m>` when `IMAP_TOOLS` is set.

## Tests

- `IMAP_TOOLS=read`: `tools/list` has exactly `read`'s tools; `move_email` fails as an unknown tool.
- `IMAP_TOOLS=get_email, Search_Emails`: those two (spacing and case).
- `send_email` without `ALLOW_SEND`: startup error naming `ALLOW_SEND`. `send` without it: no error, no send tools.
- An unknown name: startup error listing the valid names. A list that leaves nothing: an error.
- Unset and empty: every tool, as today (an existing test, run as is).
- `IMAP_TOOLS=organise` with `ALLOW_PERMANENT_DELETE=true`: `delete_email` has `permanent`.
- The token saving recorded in the PR: the characters of `tools/list` for the default, `read`, and everything.

## Step 0 (the spec against the code)

Checked on `b15-get-thread` (2026-12-13):

- **Sixteen tools now, not fifteen:** B15 added `get_thread`, in `read` (as the table says). Measured again on this
  branch, as the JSON of the `tools/list` result (`JSON.stringify({ tools })`): **everything** (`ALLOW_SEND`,
  `ALLOW_PERMANENT_DELETE` and `ATTACHMENT_DIR` on, 16 tools) 32,484 characters; **the default** (no setting, 12
  tools) 20,923; **`read`** (5 tools) 8,993. B13 to B15 grew the descriptions, so `read` is about 9,000 characters
  rather than the 6,500 estimated, still under a third of everything. The Goal's figures are kept as the estimate made
  when B16 was added.
- **"Fails as an unknown tool does today":** today a hidden sending tool says "Sending is disabled ..." and a hidden
  attachment tool "Attachments are disabled ...", not `Unknown tool`. Kept that way only for a tool `IMAP_TOOLS`
  names (one by one or by its group) whose setting is off, which can only be a group, since a tool named one by one
  with its setting off stops the server: `IMAP_TOOLS=read,send` without `ALLOW_SEND` still says which setting
  `send_email` needs. A tool `IMAP_TOOLS` doesn't name is `Unknown tool: <name>` whatever its setting. The refusal
  is the existing check that the tool is in `toolDefinitions(config)`, which `IMAP_TOOLS` now filters, so a hidden
  tool's handler never runs.
- **Mentions of other tools in descriptions** (in every-setting-on order): `list_emails` names `list_folders`;
  `get_email` names `list_folders`, `list_emails`, `search_emails`, `download_attachment`; `get_thread` names
  `list_folders`, `list_emails`, `get_email`, `search_emails`; `get_draft` names `get_email`, `list_drafts`;
  `create_draft` names `list_attachments`; `update_draft` names `list_drafts`, `list_attachments`; `move_email` and
  `mark_email` name `list_folders`, `list_emails`, `search_emails`; `delete_email` names those and `move_email`;
  `list_attachments` names `download_attachment`; `download_attachment` names `list_folders`, `list_emails`,
  `get_email`, `search_emails`; `send_email` names `create_draft`, `list_attachments`; `send_draft` names
  `list_drafts`. **Decision: no "(not exposed)" note.** Most mentions are of `read`'s tools, which a narrowed list
  nearly always keeps; a note would make each description depend on the setting and add tokens to a list meant to
  shrink; and a call to a hidden tool gets a plain `Unknown tool` error. This is as today without `ATTACHMENT_DIR`,
  where `get_email`'s description already names `download_attachment` though it isn't listed.
- **Where the checks run:** `loadConfig` keeps the entries as written (`config.tools`, trimmed, blank entries
  dropped; `null` when unset or blank); `toolSelection(config)` resolves them against `ALLOW_SEND` and
  `ATTACHMENT_DIR` and returns the exposed names, the names asked for, the startup problems and the groups that add
  none; `validateConfig` reports its problems, so `index.js` stops before reading a stored password, as for every
  other invalid setting. A list of only commas (`IMAP_TOOLS=","`) is set but names nothing: the "leaves no tool"
  error, not every tool. All unknown entries are reported in one line, with the groups and every tool name.
- **Startup message:** `tools: <n> of <m>` is appended to the `running on stdio (...)` line, `<m>` being the tools
  the other settings allow (what an unset `IMAP_TOOLS` would expose), then the groups that added none in brackets
  (`send adds no tool without ALLOW_SEND=true`).
- No group is named `organize`: only the spec's five groups are accepted.

## Docs

README Configuration row and a short "Fewer tools, fewer tokens" note under Configuration, with the measured sizes;
`.env.example`.

## Review

### B16 review (PR #22), step 1

omp review of f240379: 2026-12-13 20:14:46 to 20:21:38 (6 min 52 s), 54,380 input / 55,659 output / 2,378,240
cache-read tokens, $0.0287. Verdict: no blocking defect in the production code; one minor finding, two nits.

| Finding | Outcome |
|---|---|
| 1. Minor: `test/credentials.test.js:379` and `:396` spawn `index.js` with the inherited env and don't clear `IMAP_TOOLS`, so an invalid ambient value (`IMAP_TOOLS=send_email`) fails both tests | Fixed: `IMAP_TOOLS` added to both delete lists. Proof: with `IMAP_TOOLS=send_email` both tests fail on the old file and pass now |
| 2. Nit: `README.md:175` says the startup message "ends with" `tools: <n> of <m>`, but the groups that added none follow it in brackets | Fixed: "adds `tools: <n> of <m>`, then any group that added none in brackets" |
| 3. Nit: `toolAllowed` decided by comparing `TOOL_NEEDS`'s message strings, so a future gated tool missing from `TOOL_NEEDS` (or with a new string) would be treated as allowed | Fixed: `TOOL_NEEDS` maps each gated tool to its setting (`{ key, label }`); `toolAllowed` reads `config[key]` (own keys only); the messages use `label`. New test "IMAP_TOOLS agrees with the other settings on which tools exist": for each ALLOW_SEND × ATTACHMENT_DIR combination, every group exposes exactly what unset does, and every tool named one by one is a startup error for exactly the tools the settings leave out. It passes on f240379 too (a drift guard, like the group-coverage test); with `send_draft` removed from `TOOL_NEEDS` it fails |

Gate after the fixes: `npm test` 446 tests, 444 pass, 0 fail, 2 skipped (POSIX-only, Windows); `npm audit --omit=dev`
0 vulnerabilities; `node --check` server.js, test/server.test.js, test/credentials.test.js ok.

### B16 review (PR #22), fix check 1

omp fix check 1 of 5ab9f9a: 2026-12-13 20:24:38 to 20:28:06 (3 min 28 s), 25,760 input / 22,229 output / 1,163,008
cache-read tokens, $0.0125. Verdict: all three step-1 findings fixed; no defect, no failing gate: **confirmed**.
omp total for B16: 10 min 20 s, $0.0412.

#### Leftover nits (fix check 1)
- N1: `test/server.test.js:6715`: the inline comment credits the first assertion ("every group: exactly what unset
  exposes") with catching a gated tool missing from `TOOL_NEEDS`; that comparison still passes then (toolDefinitions
  already applies the settings), and it is the second assertion (the per-tool startup errors) that fails.
