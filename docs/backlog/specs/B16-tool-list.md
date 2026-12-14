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

To be filled in by the build stage.

## Docs

README Configuration row and a short "Fewer tools, fewer tokens" note under Configuration, with the measured sizes;
`.env.example`.

## Review
