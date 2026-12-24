# B59: tool schemas defined once in zod, and structured results for the list and search tools

**Size:** L; build it as two PRs if the first passes about 800 changed lines (B59a input schemas, B59b structured results).
**Decisions:** D35 (zod, the validators kept on top), D46 (`outputSchema`, `structuredContent`).

## Goal

Each tool's arguments are defined once, in zod, and both the JSON Schema a client sees and the TypeScript type of the
arguments come from that definition. The list and search tools also return their result as structured data.

## What to build

1. `zod` as a direct dependency, at the version the MCP SDK already installs (`npm ls zod` must show one copy).
2. `src/lib/tools/common.ts` and each tool group: the schema pieces (`uidProp`, `folderProp`, `composeProps`, ...) become
   zod schemas with their `.describe()` text. Those that depend on the config stay functions of it.
3. One function turns a zod object into the tool's `inputSchema` (`z.toJSONSchema`, then drop what today's schemas don't
   have, such as `$schema`). `ToolArgs` is replaced per handler by the type inferred from its schema where that is honest:
   arguments come from outside, so every field is still `unknown` until a validator has read it (see Traps).
4. `outputSchema` and `structuredContent` for `list_emails`, `search_emails`, `list_drafts` and `get_thread`, in the single
   account form, the several-accounts form and the compact format. The text content stays exactly as it is.

## Rules

- **The validators stay the authority.** The server does not parse arguments with zod at run time, so every refusal keeps
  its message and its order. A schema that says less than its validator is a defect; a test compares the two at the bounds.
- **The tool list a client sees must not change** beyond key order inside a schema and the new `outputSchema`s: compare
  old and new JSON for a spread of configs, normalised by sorting keys. Every description stays word for word.
- Keep the low-level `Server` class; don't move to `McpServer`, which would validate and word errors itself.

## Traps

- The SDK's client checks `structuredContent` against `outputSchema` and throws when it doesn't match, and a tool with an
  `outputSchema` must always return it except on an error. So a schema too strict breaks the tool: every optional field of
  every result shape must be optional there, and extra fields allowed.
- `outputSchema` must be an object at the top. `list_folders` returns a bare list for one account, so it is left out.
- zod's integers may carry safe-integer bounds into the JSON Schema: remove those unless today's schema has them.
- `structuredContent` repeats the text, and a client may show both to the model, doubling the tokens. Measure the tool
  list's size and one 20-message listing before and after, and put both in the PR.

## Tests

- The normalised tool list equals the base's for every config in the test suite's spread.
- For each of the four tools: every existing test's result validates against its `outputSchema`, and
  `JSON.parse(text)` equals `structuredContent`. An error result has none.
- For each numeric or enum argument: the schema's bounds equal the validator's.

## Docs

CHANGELOG (`### Added`: structured results). README: one line in Available Tools.

## Open questions

- If a common client is found to pass both copies to the model, should structured results sit behind a setting? Default: on
  for everyone, as D46 asks, and the measured cost goes in the PR for the owner to judge.

## Step 0

### B59a: the input schemas (points 1 to 3)

Checked against `fix-lows-conversion-bugs` at d18daa4 on 2026-12-23 (Windows, Node 22.22.3, TypeScript 6.0.3, MCP SDK
1.32.2, zod 4.6.7). The conversion alone changes about 1,000 lines, so points 4 and the structured results' tests and
docs are B59b, stacked on this.

**Dependency.** `zod` `^4.6.7`, the version already installed under the SDK; `npm ls zod` shows one copy, and
`package-lock.json` changes by that one entry.

**Design.**
- Each tool's arguments are one constant next to its group's definitions (`GET_EMAIL_INPUT`, ...), holding every argument
  the handler reads. The config only narrows or completes it: `new_only` and `mark_checked` are left out without
  IMAP_STATE_DIR, `permanent` without ALLOW_PERMANENT_DELETE, `attachments` without ATTACHMENT_DIR (`attachmentsInput`);
  the two descriptions that state a setting, `max_chars` and `attachments`, are added for the config (`windowInput`,
  `attachmentsInput`). So a tool's argument type is `ArgsOf<typeof GET_EMAIL_INPUT>`, whatever the config, and no
  argument is written twice.
- A group returns `ToolSpec`s (`input`, a zod object, in place of `inputSchema`). server.ts adds `account` with several
  accounts, then `toInputSchema` (tools/common.ts) makes the JSON Schema: `io: "input"`, so no `additionalProperties`;
  `$schema` and the safe-integer bounds removed.
- `ArgsOf` takes only the names from the schema: every value is `unknown` and may be missing, since no call is parsed with
  zod. A misspelt name is a type error, in `args.x` and in `optionalBool(args, "x")` and the like, whose `key` is now one
  of the arguments' names. `send_draft` reads `attachments`, which it doesn't take, to refuse it: written so.
- Account names are a `z.literal`, not a `z.enum`. zod keeps an enum as an object, whose whole-number keys come first: the
  accounts `work`, `10`, `9` would be listed as `9`, `10`, `work`. A test has such names.
- `uniqueItems` (a list of accounts) has no zod check; it is stated with `.meta()`. chooseAccounts refuses a repeat, as before.
- A call looks its tool up in `listedTools`, which makes no JSON Schema.

**The code that runs.** With types and comments stripped from both versions, the only differences are the definitions, the
imports and `listedTools`: no handler's body and nothing in validation.ts changes.

**The tool list is the same.** `.run/tmp/b59a/lists.mjs` compares the base's list with this one's, `src/` and `dist/`, keys
sorted: 2,672 configs (one account with every combination of ALLOW_SEND, ALLOW_PERMANENT_DELETE, ATTACHMENT_DIR,
IMAP_STATE_DIR and IGNORE_SENDERS, 15 forms of IMAP_TOOLS and three of the size limits; 1 to 20 numbered accounts, names
that are numbers among them, with their switches; three caps), some also through the SDK's client. 1,342 different lists,
45,908 tools compared, **0 differences**. Only the order of keys inside a schema differs.

**Every call's result is the same.** `calls.mjs` gives both servers the same calls and compares the results as text, for
`src/` and `dist/`: **0 differences**.
- 100,649 results of calls to a server that closes every connection, with five configs (one account and two): every tool
  and five names that are none, each argument with 51 values, and 400 drawn combinations per tool. 99,195 are errors.
- 366 results of a sequence of calls on the mock servers in both layouts (reading, searching, drafts, sending, moving,
  deleting), with every IMAP command sent, every message sent and the folders left behind.

**Tests** (`test/schemas.test.js`): every tool's schema written out, for one account and several; every whole number, set of
values, list length and text length at its bounds, against the handlers; every switch given text and a number. The file
passes on the base's code too, so what it writes out is the base's contract. Of 44 broken copies of the code all are
caught: 39 by this file, one (a description) by the list comparison only, four (a switch's argument or tool listed
without its setting) by the comparison and by the tests that were already there.

**Cost.** Medians of 40 starts of `dist/`: 340 ms to 347 ms until initialized, 342 ms to 350 ms until the tools are
listed. Making the list takes 0.9 ms (0.01 ms before), a call that is refused 0.09 ms (0.06 ms). `dist/` has the same
124 files, 1,302,231 to 1,314,545 bytes (its `.js` 638,390 to 639,779); the package has the same 132 files.

**Found and left as they are** (each would change the tool list or a result):
- The schemas say less than the validators in two places, which this item's rules both call a defect and forbid changing:
  a UID's maximum, 4294967295, and `offset`'s and `html_offset`'s, 1,000,000,000, are not stated. The test names them.
- `mark_email` with `flagged: true` and `seen: "true"` ignores `seen` without a word, and `delete_email` with
  `permanent: "true"` moves the email to Trash: these three switches count as not given when they aren't true or false,
  where every other switch refuses the call.

**Open question** (structured results behind a setting): B59b's.

### B59b: the structured results (point 4)

Built on `b66-state-lock` at 4c9e28c on 2026-12-23 (Windows, Node 22.22.3, MCP SDK 1.32.2, zod 4.6.7).

**Design.**
- A tool that returns structured results has an `output` in its `ToolSpec`: its result for one account, as a zod object
  next to its arguments. `toInputSchema` is now `toToolSchema` and makes both JSON Schemas. An `outputSchema` has no
  descriptions: the tool's own description says what the fields mean, and each word would be paid for in the tool list.
- server.ts adds the forms with several accounts (`resultSchema`): `account`, and for `list_emails` and `search_emails`
  `accounts`, `accounts_failed` and `result_limit_reached`. No field of these two is required, since a call across accounts
  returns `accounts` in place of the listing. That holds with one account too: `account: "all"` is accepted there,
  though the tool list doesn't say so, and a required `folder` would make the SDK's client refuse its result. As
  `account` isn't listed there, `accounts` isn't described there.
- `new_only`'s fields are in `list_emails`' schema only with IMAP_STATE_DIR.
- `structuredContent` is read back from the text (`JSON.parse`, 0.005 ms for 20 compact messages), so the two can't differ.
- `Fits<Result, Output>` (types/index.ts) makes a result type that doesn't fit its schema a type error. It can't see a
  field the schema leaves out; the tests do.
- `folders_failed`' `error` is any value in the schema, as its type is `unknown`: the message of whatever was thrown.

**The two fixes** B59a found went in first, a commit each: the maximums of a UID, `offset` and `html_offset` in the input
schemas (`MAX_UID` is now in constants.ts, once instead of three times), and `mark_email`'s and `delete_email`'s switches
refused before connecting when they aren't true or false.

**Nothing else changed.** B59a's comparisons, against the base's `src/`, with `src/` and `dist/`:
- Tool lists: 2,672 configs, 45,908 tools. The only differences are the maximums and the four `outputSchema`s.
- 99,583 results from a server that closes every connection, and 366 of real runs in both layouts: the text is the same.
  1,066 more calls gave a switch that isn't true or false, and are now refused.
- 1,680 results of reads with several accounts (one of them down, a cap reached) and across one account: the same text.
- Every structured copy in these runs is the text's data and passes the SDK client's check.

**Tests.** `call()` in test/support/mcp.js, which nearly every test uses, now checks every result: the structured copy equals
the text's data, the SDK's client accepts it, and the schema names every field; an error and any other tool have none. In one
run of the suite that was 542 structured results. `test/schemas.test.js` writes every `outputSchema` out. Of
130 broken copies of the code all are caught. For the 109 with one field of a schema made required or left out, the tests
other than schemas.test.js caught 77 by a result that didn't fit; schemas.test.js caught 7 more, and only the type checker
the last 25, which change nothing a client sees (server.ts makes those fields optional whatever their group says).

**Cost** (tokens as bytes / 4). Tool list: 28,652 to 33,224 bytes with default settings, 43,905 to 48,853 with every switch,
57,270 to 65,246 with three accounts. A listing of 20 messages: 10,928 bytes of text, and 8,904 more as the structured
copy; compact, 4,299 and 4,142. A client that gives the model both copies spends about 1.8 times the tokens, 2 times for
compact; one that gives only the structured copy spends 18 % fewer on a normal listing, which isn't indented there.

**What a client is told to do with both copies.** The MCP specification (2025-11-25, server/tools, "Structured Content" and
"Output Schema"): a server SHOULD also send the JSON as text, and a client SHOULD validate the structured copy. It doesn't
say which copy the model gets. The SDK's client validates, throws when the copy is missing or doesn't match, and returns
both to its caller. Two user reports say Claude Code gives the model only the structured copy (anthropics/claude-code
#59480 and #79944, read 2026-12-23; not tested here).

**Open question** (a setting): answered by the owner on 2026-12-23, "On for everyone" (D54): no setting, as built. The cost they
decided on is the one above: about 1.8 times the tokens on a 20-message listing for a client that passes both copies to the
model (2 times for compact), about 18 % fewer for one that passes only the structured copy, and about 1,140 tokens more for
the tool list.

## Review

### B59a review (PR #76), step 1

omp on 649ad02, 2026-12-23 15:43 to 15:48: 70,516 tokens in (2,803,072 more from the cache), 34,618 out, $0.03. Its verdict:
no blocking finding, three minor observations. The reviewer's own reading of the diff found no defect, and its rerun of the
comparisons gave 0 differences: the tool lists on `src/` and `dist/`, all 100,649 refused calls on `src/`, the real
runs in both layouts on `src/` and in `gmail` on `dist/`. New: 64 setups of three accounts with each switch on one of
them or none, 2,112 calls, 0 differences.

| Finding | Outcome |
|---|---|
| 1. `test/schemas.test.js` checks that each argument has a description, not its text | Fixed for the texts that say which message and folder a tool means: most come from a shared default, so a tool that needs its own could lose it unseen (the one broken copy only the list comparison caught). A new test has each one written out. The other texts are not repeated in a test: "word for word" is this item's rule, proved by the comparison with the base, and later items may reword them |
| 2. `toInputSchema` removes the safe-integer bounds by their value, so an argument's own bound of that value would go too | Fixed: a comment says no argument may state one |
| 3. `accountProp` with a single name would give a `const`, not an `enum`; it is only called with two or more | Fixed: its doc says at least two |

### B59a review (PR #76), step 3

Fix check 1, omp on 4387a38, 2026-12-23 15:50 to 15:51: 9,647 tokens in (168,320 more from the cache), 3,451 out, under $0.01.
**Confirmed:** the three observations are addressed, nothing new found, no nit left. The PRs below this one (B63a, FIX-LOWS)
were still in review then.

### B59b review (PR #80), step 1

omp on c05cb23, 2026-12-23 20:08 to 20:14: 82,962 tokens in (3,519,616 more from the cache), 36,348 out, $0.03. Its verdict:
no blocking finding, two minor observations. The reviewer's own reading of the diff found no defect. New: 2,224 calls of
the four tools to a scripted server that gives NIL or a wrong value for most of what a FETCH returns, refuses to open or
search some folders, and has SORT, Gmail's extension or no UIDVALIDITY. Every result passed the SDK's client, and its schema
named every field. Over stdio, a client of MCP 2024-11-05 that never lists the tools gets the same text, and a refused switch
opens no connection. The cost figures were measured again and are the same.

| Finding | Outcome |
|---|---|
| 1. `LIST_DRAFTS_OUTPUT`'s comment says "both counts", and there is one | Fixed: it names the two fields and why each is optional |
| 2. `strictOutput` in `test/support/mcp.js` names the tools that read several accounts itself | Fixed: it takes them from `accountReads`, as server.ts does |
| 3. (the reviewer's) three comment lines this PR changed run past 120 characters | Fixed: wrapped |

### B59b review (PR #80), step 3

Fix check 1, omp on 206caa2, 2026-12-23 20:16 to 20:18: 24,183 tokens in (470,016 more from the cache), 5,944 out, $0.01.
**Confirmed:** the findings are addressed, nothing new found, no nit left.
