# B29: Shared types and constants (D37)

## Goal

The first conversion PR (D37: "shared types and constants" first). Two things, with **no behaviour change**:

1. `src/lib/constants.js` becomes `src/lib/constants.ts`, converted as `AGENTS.md`'s "Converting JavaScript" says and as
   every later conversion PR will be (B30–B58 follow this one's pattern, so it sets the pattern).
2. A new `src/types/index.ts` holds the types that two or more modules will share once converted: written now from
   what the JavaScript does today, so each later conversion PR imports them instead of retyping them.

One PR, branch `b29-shared-types` off `b28-typescript-toolchain`, against `b28-typescript-toolchain`.

## What to build

### `constants.ts`

- `git mv src/lib/constants.js src/lib/constants.ts` (so history follows), then type it: each constant's type is what
  its initializer shows, so annotate only where it doesn't (`NO_CONTENT_ACCESS` as a `const` object; say in Step 0
  whether `as const` or an explicit type matches how nodemailer's options take it, from `@types/nodemailer` if it is
  installed or else from how `compose`/`smtpClient` spread it).
- Keep every JSDoc sentence; make each a TSDoc comment that says what the value is, where its number comes from, and the
  safety rule it keeps (D29). A group of constants gets a comment (`AGENTS.md`).
- Every importer (`.js` and test files) changes `./constants.js` to `./constants.ts` (or whatever B28's Step 0
  established as the import form for a converted module: importers name `.ts` and `tsc` rewrites them to `.js` in
  `dist/`). **Every** importer: `src/lib/*.js`, the `../constants.js` imports in `src/lib/tools/`, `src/index.js` and the
  tests. B28 found that a missed `.js` importer passes `tsc` but fails in Node at runtime, so list them with `git grep`
  before and after and show the empty "after" in the PR body.
- `VERSION` stays `"2.3.0"`, and the test that it equals `package.json`'s version still passes.

### `src/types/index.ts`

Types only (no values, nothing emitted at runtime beyond an empty module), each with a TSDoc comment naming the
module(s) that produce and consume it today:

- **Config:** the settings file type (all fields optional, as `AGENTS.md`'s config rule says) and the resolved
  per-account and server-wide config types `loadConfig` returns today (field by field from `config.js` and
  `accounts.js`: read them, don't guess; a field whose type the code doesn't settle is `unknown` with a comment, not
  `any`).
- **Accounts:** `findAccounts`'s result as a discriminated union (`{ way: "single" } | { way: "file" | "numbered";
  accounts: …; problems: … }`, with the real `way` values).
- **Tool plumbing:** the MCP tool result shape `ok`/`fail` build in `server.js`, a tool definition and handler type
  (from the MCP SDK's own exported types where they exist, imported with `import type`), and the per-item result used
  by the bulk tools (`{ uid, status, … }` with its real status strings as a union, e.g. `not_attempted`).
- **String-literal unions** for the fixed value sets several modules share (the tool group names, the special-folder
  roles, `SMTP_SAVE_SENT`'s values, the listing formats), taken from the code.

Rules: `type` only (no `interface`, no `enum`); derive rather than retype where a value already exists in a converted
module (for B29 only `constants.ts`); export only what B30–B58 will import, and list in Step 0 which planned item
imports each type (a type no later item needs is left out). Nothing imports `src/types/index.ts` at runtime yet:
`import type` only, so `verbatimModuleSyntax` erases it.

### Tests

No test changes beyond import paths. Proof of no behaviour change: the exported names of `constants` before and after
(listed in the PR body) and its values compared at runtime (a `.run/tmp/` script printing each export's
`JSON.stringify` from `backlog-v3.0`'s `constants.js` and from the new `.ts` through type stripping: identical).

### Docs

- `CHANGELOG.md`: nothing (no user-facing change).
- README's Development paragraph on the layout: add `src/types/` in one clause.
- The plan's B29 Status cell.

## Gate

The plan's gate, plus: `npx tsc --noEmit` passes with the new files; `dist/lib/constants.js` and `dist/types/index.js`
(empty) and `.d.ts` files are built; no file in `dist/` imports a `.ts` path; `node dist/index.js` starts.

## Step 0

Checked against `b28-typescript-toolchain` at a335ffc on 2026-12-16 (Windows, Node 22.22.3).

**Import form (B28's Step 0):** importers name `.ts` (`./constants.ts`, `../constants.ts`, `../src/lib/constants.ts`)
and `tsc` rewrites them to `.js` in `dist/`. `git grep -n "constants\.js" -- src test` listed 12 importers before (9 in
`src/`, 3 in two test files, one of them the dynamic `import()` in `config.test.js`) and none after.

**`NO_CONTENT_ACCESS`: `as const`.** `@types/nodemailer` is not installed and isn't needed: nodemailer 10.6.7 ships its
own declarations, where `disableFileAccess` and `disableUrlAccess` are `boolean | undefined` in MailComposer's,
the transport's and sendMail's options (`dist/cjs/mail-composer`, `mailer`, `mime-node`). The object is spread into
all three (compose.js, tools/drafts.js, smtpClient.js), so an explicit nodemailer type would have to pick one of them
and tie `constants.ts` to nodemailer's types. `as const` gives `{ readonly disableFileAccess: true; readonly
disableUrlAccess: true }`, which each of the three takes, and the literal `true` and `readonly` keep the safety rule in
the type. It emits exactly the old object. The other constants are typed by their initializers (`"2.3.0"`, `number`,
`string`), so none is annotated.

**Shared types** (`src/types/index.ts`), each checked against what the code makes: a throwaway probe (`.run/tmp/b29`,
not committed) serialized the real results of `loadConfig` (single account, a bare environment, an accounts file,
numbered variables, a conflict), `toolView`, `toolDefinitions` (one and several accounts) and `findAccounts` (all four
`way`s) into a `.ts` file typed with these types: `tsc` passes, and fails when one field is changed (a port as text, a
misspelt tool name). A second script compared `ToolName` with `TOOL_GROUPS`' names, `AccountSettingName` with
`ACCOUNT_SETTINGS`' keys and `OriginalState` with `SOURCE_MESSAGES`' keys: equal.

| Type | Made by / read by today | Imported by |
|---|---|---|
| `ToolName` | tools/*.js; config.js, server.js, index.js | B43, B51–B58 |
| `SpecialFolder` | imapClient.js; config.js, send.js, tools/drafts, organise, send | B43, B44, B50, B52, B55, B56 |
| `SaveSent` | config.js (validateConfig); send.js | B43, B50 |
| `ListingFormat` | tools/read.js; search.js, compact.js | B36, B48, B54 |
| `OriginalState` | move.js; tools/organise, drafts, send | B46, B52, B55, B56 |
| `AccountSettingName`, `AccountSettings`, `FoundAccount`, `FileId`, `FindAccountsResult` | accounts.js; config.js (`FileId` also attachments.js) | B39, B43 (`FileId` B41) |
| `AccountConfig` | config.js; nearly every module | B38–B45, B47–B58 |
| `ServerConfig`, `Config` | config.js; server.js, index.js | B43, B57, B58 (`Config` B54) |
| `ToolView`, `ToolConfig` | config.js (toolView); tools/*.js, server.js | B43, B51–B57 |
| `ToolDefinition`, `ToolArgs`, `ToolHandler` | tools/*.js; server.js | B51–B57 |
| `AccountRead` | tools/read.js; server.js | B54, B57 |
| `BulkMoveResult` | move.js (moveMany); tools/organise.js | B46, B52 |

`ImapSettings`, `SmtpSettings` and `TestSettings` are parts of `AccountConfig`, not exported: no module takes one alone.

**Design findings recorded (within the goal):**
- **Left out, as types one module uses** (`AGENTS.md`: "Single-file types stay at the top of that file"; the spec's
  own goal is types "two or more modules will share"): the accounts file's JSON type (read only by accounts.js: B39 puts
  it, all fields optional, at the top of `accounts.ts`; what it resolves into, `AccountSettings`, is shared and here);
  the tool result `ok`/`fail` build (only server.js: B57, from the SDK's `CallToolResult`); the tool group names
  (only config.js's `TOOL_GROUPS`: B43); mark_email's bulk result (only tools/organise.js: B52).
- **No per-item `{ uid, status }`:** the bulk tools report each UID in one list by outcome (`moved`, `partial_uids`,
  `not_found`, `failed` with a reason per UID, `not_attempted`), not as a status per item. `BulkMoveResult` types
  moveMany's result as it is, the one bulk shape two modules share.
- **`way` has four values:** `single`, `conflict` (more than one way set: no accounts, one problem), `numbered` and
  `file`; the spec's union named three.
- **Test-only settings on the config** (`accountResultLimit`, `attachmentScanLimit`, `dateFetchLimit`,
  `sortMessageLimit`, `maxReceivedFiles`, `downloadCallBytes`, `outboxHook`, `receivedHook`, `markOptions`): never read
  from the environment, but read by attachments.js, search.js, tools/attachments.js and server.js, so they are optional
  fields of the config type.
- **`saveSent` is `string`, not `SaveSent`:** loadOne keeps whatever SMTP_SAVE_SENT holds, and validateConfig refuses
  anything else afterwards; typing the field as the union would claim what the code checks only later. B43 can narrow
  it with a type guard.
- **`accounts?: never`** on `AccountConfig`, so the code's `if (!config.accounts)` and `config.accounts ?? [config]`
  narrow `Config` unchanged.
- **Unions written out, to derive later:** `ToolName`, `AccountSettingName` and `OriginalState` repeat values that live
  in modules not yet converted (config.js, accounts.js, move.js); B43, B39 and B46 derive them from those values
  (`keyof typeof ...`) when they convert them.
- **Nothing left unsettled:** every field's type is settled by the code (`maxReceivedBytes` in `toolView` is a number
  even with no account's ATTACHMENT_DIR: `Math.min()` of nothing is `Infinity`). No `unknown` field; handler results are
  `unknown`, since server.js only prints them.

**No behaviour change:** the exported names of `constants` are `MAX_ENCODED_FILE_BYTES`, `MAX_SEND_BYTES`,
`MAX_SEND_MIB`, `NO_CONTENT_ACCESS`, `VERSION`, before (`backlog-v3.0` at 5cf8f6f) and after. Each one's
`JSON.stringify`, printed by a `.run/tmp/b29` script from the old `constants.js` and from `constants.ts` through Node's
type stripping: identical (`19108785`, `26214400`, `"25 MiB"`, `{"disableFileAccess":true,"disableUrlAccess":true}`,
`"2.3.0"`). `dist/types/index.js` is `export {};`.

## Review

### B29 review (PR #41), step 1

omp on af9712d, 2026-12-16 14:49:23 to 14:56:33, 24 turns, 84,317 input, 37,248 output and 1,696,512 cache-read
tokens, $0.0242. Four findings: one major, two minor, one nit.

**omp ran commands outside its allowlist:** `sort` and `uniq` (`git grep -ho "config\.[A-Za-z_][A-Za-z0-9_]*" -- src |
sort | uniq -c | sort -k2`), `tr`, `sort` and `diff` (AccountSettingName's values against ACCOUNT_SETTINGS' keys, into
`.run/tmp/union.txt` and `keys.txt`) and `nl -ba` (the old `constants.js` and `constants.ts` with line numbers). All
read-only text filters inside its worktree. The review stage stopped and reported it; **the owner accepted the run**
("These commands can be added to the whitelist"). The allowlist now also allows the read-only text filters `sort`,
`uniq`, `tr`, `cut`, `diff`, `comm`, `nl`, `paste`, `echo`, `printf` (to the screen, `.run/tmp/` or `.run/logs/`), `cd`
within the checkout, and `xargs` only feeding an allowed command.

### B29 review (PR #41), step 2

Each type finding was proved with a throwaway `tsc` probe (`.run/tmp/b29-review/probe.ts`, not committed) holding the
real reads of tools/read.js's `hidingHint` and tools/attachments.js's `attachmentTools` on a `ToolConfig`, both of
toolView's results as `ToolConfig`, and `markOptions` with Node's `execFile` and the test's stand-in typed as
test/attachments.test.js uses it. Against af9712d's `src/types/index.ts` it fails with five errors (the four fields,
`__promisify__`); against the fixed file it passes.

| Finding | Outcome |
|---|---|
| 1. Major: `ToolConfig = AccountConfig \| ToolView` rejects `ignoreSenders`, `anyIgnoreSenders`, `receivedLimit`, `downloadCallBytes`, which the tool definitions read on it | Fixed: each side of the union names the other side's fields as `?: never` (as `accounts?: never` does), so reading one gives `undefined`; the TSDoc says which definitions read them. Probe fails before, passes after |
| 2. Minor: `markOptions.execFile` as `typeof execFile` rejects the test's stand-in | Fixed: a `MarkExecFile` type, the call markFromInternet makes (file, args, `{ timeout, windowsHide }`, a callback given an error with an optional `code`, result unread), which Node's `execFile` and the stand-in both satisfy. Probe fails before, passes after |
| 3. Minor: `BulkMoveResult`'s TSDoc says it is delete_email's result, which renames `to`; `new_uids` said "moved" only | Fixed (TSDoc): it is moveMany's result as it is; delete_email's is `Omit<BulkMoveResult, "to"> & { deleted_to: string }` (for B52 to write). `new_uids` holds moved and partial UIDs (move.js records `newUid` for both), null when none was given |
| 4. Nit: `AccountConfig`'s "nothing of any other account" beside `otherAttachmentDirs` | Fixed (TSDoc): "no other account's settings or password", and it knows the other accounts' ATTACHMENT_DIRs |

Gate on the fix: `npm test` 762 (758 pass, 4 skipped, 0 fail); `IMAP_MCP_ENTRY=dist/index.js` entry test pass;
`format:check`, `lint`, `tsc --noEmit`, `build` clean (`dist/types/index.js` still `export {};`); `npm audit --omit=dev` 0.

### B29 review (PR #41), fix check 1

omp on 5922a74, 2026-12-16 15:02:29 to 15:07:07, 20 turns, 47,969 input, 26,177 output and 983,040 cache-read tokens,
$0.0153. **Verdict: CONFIRMED.** All four findings fixed (its own TypeScript-API probe: the `ToolConfig` reads, both
sides assignable, Node's `execFile` and a test-style stand-in, delete_email's shape), no new finding, no defect, no nit.

**omp ran a command outside the widened allowlist:** `jq .scripts package.json` (printing package.json's scripts),
read-only, inside its worktree. The review stage stopped and reported it; **the owner accepted the run** ("Accept and
add jq"). The allowlist now also allows `jq` for reading and printing JSON.
