# B57: Convert `server` to TypeScript (D37)

## Goal

Convert `src/lib/server.js` (393 lines) to `src/lib/server.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b57-convert-server` off `b56-convert-tools-send`,
against `b56-convert-tools-send`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `./accounts`, `./attachments`, `./config`, `./constants`, `./tools/attachments`, `./tools/drafts`, `./tools/organise`, `./tools/read`, `./tools/send`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/server.js src/lib/server.ts` in a commit of its own (so history follows the file), then the conversion
   in the next commit.
2. **Types, from what the code does today:** every function and method gets explicit parameter and return types
   (`void` and `Promise<void>` included); shared shapes come from `src/types/index.ts` (add a type there only if another
   module will need it, and say which); module-private types stay at the top of the file. `type` only, no `interface`
   or `enum`; string-literal unions for fixed value sets; discriminated unions for results with variants; `unknown`
   narrowed explicitly for external data (imapflow, mailparser, nodemailer results, JSON, the environment); `null` for
   "searched, not found" and `undefined` for "not set", exactly as the code returns them today. **No `any`**: a
   library type that forces one gets a narrowing helper or a local type, and any remaining `no-explicit-any` warning
   has a comment saying why.
3. **TSDoc on every function, constant group and exported type (D29):** what it does, each parameter, the result
   (what `null`/`false` mean), what it throws, and the safety rule it keeps (single validated UIDs, bounded loops,
   validate before side effects, email content untrusted, no secrets in results or logs) where it keeps one. Keep
   every fact the existing JSDoc states; move `{types}` out of the comments into the signatures. Tags as `AGENTS.md`
   writes them: `@param name What it is for` (no hyphen) and `@return` (not `@returns`).
4. **Importers:** every `./server.js` / `../server.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b56-convert-tools-send:src/lib/server.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b56-convert-tools-send`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/server.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B57 Status cell.

## Step 0

Checked against `b56-convert-tools-send` at 4644e79 on 2026-12-23 (Windows, Node 22.22.3, TypeScript 6.0.3, MCP SDK as
locked). The spec matches the code: nine local imports, all converted; four exports (`ACCOUNT_RESULT_LIMIT`,
`toolDefinitions`, `handlers`, `createServer`).

**Import form:** `git grep -nE "server\.js\b"` over src, test, scripts, `.github` and the config files listed 36 lines
before, 12 of them imports in eight files: `src/index.js` and, in `test/`, accounts, attachments (one static, one dynamic),
config (one static, three dynamic), entry, multiread, read and `support/mcp.js`. After it, 2 lines are left, both the title
of a test (`config.test.js:35`, `credentials.test.js:614`: "SERVER_SETTINGS names every variable server.js reads"), kept so
the tests have the same names. The comments that named this file or `tools/*.js` (constants.ts, the five tool groups,
types/index.ts, index.js:6, `ignore.test.js:702`) name `.ts`. README lines 820 and 822 still say `server.js` (README
unchanged; recorded for after B58).

**No type added to `src/types/index.ts`.** Used from it: `Config`, `AccountConfig`, `ToolArgs`, `ToolDefinition`,
`ToolHandler`, `AccountRead` and `ToolName` (its comment now says what this file uses it for). `handlers` is a
`Record<ToolName, ToolHandler>`, so a tool without a handler is a type error; its results are therefore `unknown` to an
importer. `toolSelection`'s result is inferred from config.ts, never written out (B43). Module-private types at the top:
`MultiAccountTool`, `AccountSwitch`, `OneAccountProp`, `SeveralAccountsProp`, `Refusal`, `ChosenAccount`,
`ChosenAccounts`, `AccountResult`, `AccountEntry`, `AcrossResult`, `AcrossOptions`, `ListedMessages` and `ErrorFields`. The
SDK's `CallToolResult` and `ListToolsResult` type the two request handlers' results.

**Runtime edits** (types and comments stripped from both files, then compared: these are the only differences, layout
aside; each gives the same result for every input):
- `hasOwnKey` (the same `Object.prototype.hasOwnProperty.call`, for `handlers` and `SEND_DISABLED`) and
  `isMultiAccountTool` (the same `MULTI_ACCOUNT_TOOLS.includes`): type guards, so a name from outside is a tool's name only
  once it was checked.
- `"error" in chosen` and `across && "error" in across` for `chosen.error` and `across?.error`: only a refusal has the
  key, and its text is never empty.
- acrossError tests `` `${message}` `` where RegExp.test made the same text itself (a Symbol throws the same TypeError).
- `failure`, `listing` and chooseAccounts' `account` name a value that was read in place.

**Assertions: eight `as`, no `!`, no `any`;** three `satisfies ToolName[]`, so a misspelt tool in the switches' lists is a
type error:
- `accounts[0] as AccountConfig`, twice in chooseAccount: reached only with fewer than two accounts, and the server never
  starts with none. With none (a config made by hand) the call still fails as before.
- `accounts[i] as AccountConfig` in chooseAccount and in chooseAccounts: `i` was found in the accounts' own names.
- `err as ErrorFields`, three times: a caught value may be anything, so the type includes null and undefined.
- `data as ListedMessages` in readAccounts: a read's result is unknown; both fields are read with `?.` and `Array.isArray`.

**Found and left as it is** (cosmetic): an unknown `account` over 40 characters is cut by UTF-16 units, so an emoji at the
cut shows as an escaped half (`\ud83d`) in the refusal.

**No behaviour change.** `.run/tmp/b57/compare.mjs` and `server.mjs` load the base's file, `src/lib/server.ts` and the built
`dist/lib/server.js` and compare every result's text (key order included), every error, and what each handler and read was
given: **83,368 cases, 250,104 results, no difference.**
- The tool list, 3,672 cases: one and two accounts with every combination of ALLOW_SEND, ALLOW_PERMANENT_DELETE and
  ATTACHMENT_DIR per account, 15 forms of IMAP_TOOLS, 11 of accountResultLimit, IMAP_STATE_DIR, IGNORE_SENDERS and
  MAX_BODY_CHARS; 1, 3 and 20 numbered accounts; odd configs; and through the SDK's client.
- Calls, 38,232 cases on the handler createServer registers and 3,186 through the SDK's client: 27 names (every tool,
  "constructor", "__proto__", "", other letter case, none) with 17 forms of the arguments and 50 of `account`, on 12
  configs; the SDK's client with those of them it can send.
- The per-account switches, 22,528 cases: every tool, for every combination of two accounts' switches, with 11 forms of
  `permanent` and `attachments`.
- What a handler gives or throws, 6,976 cases: 33 values given and 38 thrown or rejected, for every tool, with one account
  and two.
- Reads across accounts, 8,289 cases: every one of those values for each of the three tools with seven pairs of timeouts,
  then 6,000 drawn calls of 1 to 20 accounts with limits and caps around each other. No two reads were open at once, and no
  account's config was changed.
- Real runs, 485 calls: the SDK's client, the mock IMAP servers and a capturing SMTP server, with one account, two, one
  that refuses the login, one that stops answering, and a low cap. Every command each server got and every message sent
  are compared too.

**Mutants:** 79 of 81 broken copies of `server.ts` are caught. The other two change nothing: filtering the list by
IMAP_TOOLS' `requested` instead of `names` (the list already holds only allowed tools), and leaving `stopped ||` out of
the cap's test (once the cap is passed the count no longer changes). A tsc probe with eight `@ts-expect-error` lines is
clean, and seven of eight type mistakes put into a copy are refused by tsc; the eighth, another `not_read` text, is not,
since an account's result may hold any field. The comparison catches that one.

## Review

### B57 review (PR #70), step 1

omp (DeepSeek V4.1 Flash) on a9234d8, 2026-12-23, 08:38 to 08:42: no defect, three minor observations. 42,388 tokens in,
17,328 out, 1,168,000 from the cache, $0.0127. The last two rows are the review stage's own.

| Finding | Outcome |
|---|---|
| `shownAccount`'s TSDoc says "40 characters"; the cut is by UTF-16 code units | Comment fixed: it says so, and what an emoji split there shows as. The code stays (Step 0) |
| `chooseAccount`, `chooseAccounts` and `singleAccountOnly` call `Object.hasOwn`, not `hasOwnKey` | By design: unchanged from the base; `hasOwnKey` is there for its type guard, which they don't need |
| `handlers`' results are `unknown` to an importer | By design (Step 0) |
| A read that throws a value with no text (an object without a prototype, a Symbol as `message`) fails the whole read across accounts, not only its own account's part | The same on the base (D37), and nothing here throws one: every library error is an Error. The comments of acrossError and readAccounts said "whatever the error"; they now name this. Recorded for its own item, after B58 |
| A comment line of chooseAccount is over 120 characters | Fixed |

### B57 review (PR #70), step 3: fix check 1

omp on e29a547, 2026-12-23, 08:44 to 08:46: **confirmed**, no defect, one nit. 38,963 tokens in, 15,915 out, 908,160 from
the cache, $0.0112.

#### Leftover nits (fix check 1)

- `src/lib/server.ts:416`, acrossError's TSDoc: with the code ETIMEOUT a `message` that can't be made text is not made
  text, so nothing is thrown there; the comment says it throws.


**From B43 (PR #55):** type `toolSelection`'s result as `ReturnType<typeof toolSelection>` (config.ts), not a hand-written copy.
