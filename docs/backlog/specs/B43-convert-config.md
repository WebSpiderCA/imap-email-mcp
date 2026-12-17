# B43: Convert `config` to TypeScript (D37)

## Goal

Convert `src/lib/config.js` (477 lines) to `src/lib/config.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b43-convert-config` off `b42-convert-check-state`,
against `b42-convert-check-state`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `./accounts`, `./attachments`, `./checkState`, `./signatureFile`, `./validation`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/config.js src/lib/config.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./config.js` / `../config.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b42-convert-check-state:src/lib/config.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b42-convert-check-state`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/config.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B43 Status cell.

## Step 0

Checked against `b42-convert-check-state` at 3682129 on 2026-12-17 (Windows, Node 22.22.3, TypeScript 6.0.3). The
spec matches the code: 477 lines (the plan's table says 453); local imports `./accounts`, `./attachments`,
`./checkState`, `./signatureFile` and `./validation` (all converted), no Node or library import; nine exports
(`MAX_IGNORE_SENDERS`, `TOOL_GROUPS`, `accountName`, `accountsOf`, `loadConfig`, `prepareAttachments`,
`toolSelection`, `toolView`, `validateConfig`).

**Import form:** `git grep -nE "(^|[^.A-Za-z_])config\.js\b" b42-convert-check-state -- src test` (the pattern leaves
out `eslint.config.js`) listed 71 lines before: 18 static imports (`index.js`, `imapClient.js`, `server.js`,
`smtpClient.js`, `tools/read.js`, 12 test files and `test/support/mcp.js`), 14 dynamic `import()`s (config, attachments
and drafts tests), 2 `readFileSync`s of the source (config.test.js's and credentials.test.js's `settingsRead`, which
list the variables the module reads; they pass on `config.ts`), and 37 comments (15 in the converted modules, 17 in
`src/types/index.ts`, 5 in tests). After, it lists nothing: every one names `config.ts`. The tests' changes are those
34 lines only: each removed line, with `config.js` written `config.ts`, is its added line (a script compared them).
**No config names the file** (`eslint.config.js`, `.prettierignore`, `package.json`, `tsconfig.json`, the workflow
and `scripts/` don't), so the rename commit holds only the rename. README (lines 820, 822) and CHANGELOG (line 45, a
released entry) still say `src/lib/config.js`, as they still name the modules converted before (README unchanged, as
the spec says). `dist/lib/config.js` imports `./accounts.js`, `./attachments.js`, `./checkState.js`,
`./signatureFile.js` and `./validation.js`; `config.d.ts` imports four types from `../types/index.js`, and
`types/index.d.ts` now imports `TOOL_GROUPS` (type only) and re-exports `SaveSent` from `../lib/config.js`;
`fix-dts-imports` rewrites 19 paths in 12 of 31 `.d.ts` files (16 in 11 on the base). No `dist/` `.js` or `.d.ts`
imports a `.ts` path (CI's grep, run here); `dist/types/index.js` is still `export {};`.

**From B29: the unions are derived.**
- `ToolName` (`src/types/index.ts`) is `(typeof TOOL_GROUPS)[keyof typeof TOOL_GROUPS][number]`, through an `import
  type` of `TOOL_GROUPS` (as B39 derived `AccountSettingName`), in place of the 16 names written out. `TOOL_GROUPS`
  gets `as const` (no runtime change: not frozen, only read-only to the compiler).
- The group names: `types/index.ts` never had a union for them (B29 left it here, as only this module uses it). It is
  a module-private `ToolGroup = keyof typeof TOOL_GROUPS`.
- `SaveSent`: its values were an inline array in configProblems' check. They are now a named constant,
  `SAVE_SENT_VALUES = ["auto", "true", "false"] as const` (module-private), `config.ts` exports the type `SaveSent =
  (typeof SAVE_SENT_VALUES)[number]` (a type export only: the module's runtime exports are unchanged), and
  `types/index.ts` re-exports it (`export type { SaveSent } from "../lib/config.ts"`) in place of the union. The check
  is `isSaveSent(config.saveSent)`, a type guard doing the same `includes` on the same values through a `readonly
  string[]` view. The config's `saveSent` stays `string`, as B29 kept it (any text until validateConfig has passed).
- Shown: a copy of `src/` under `.run/tmp/b43/derive/` with a probe `const added: ToolName = "new_tool"; const value:
  SaveSent = "never"` fails `tsc` twice (TS2322) as it is, and passes once `"new_tool"` is added to the copy's
  `TOOL_GROUPS.read` and `"never"` to its `SAVE_SENT_VALUES`.
- `SpecialFolder` stays written out: the config's `folders` keys are one place its values appear, but the role table
  (`drafts`, `sent`, `trash` with their SPECIAL-USE flags and names) is imapClient.js's, so B44 derives it there.

**No type added to `src/types/index.ts`** (only the derivations above). **Module-private types** at the top of
`config.ts`: `PasswordKind` (`AccountConfig["passwordConflicts"][number]`), `ToolGroup`, `ToolSetting` (`{ key:
"allowSend" | "attachmentDir"; label }`), `ToolSelection` (toolSelection's result: `names: ReadonlySet<ToolName>`,
`requested: ReadonlySet<string>`, `problems`, `notes`; `requested` is typed as text because server.js looks a call's
name, any string, up in it; both sets are only read by their callers) and `ProblemsOptions`. index.js and server.js
can take `ReturnType<typeof toolSelection>` when B57 and B58 convert them. `env` is `NodeJS.ProcessEnv` (as
accounts.ts's findAccounts): an account's `AccountSettings` and the server-wide object loadConfig builds both fit it.
`toolView` returns `ToolConfig`; `accountName` takes `Pick<AccountConfig, "name">`; the rest take `Config`.

**Narrowing, and every runtime change** (a code-only diff, `.run/tmp/b43/codediff.mjs`: both files through
`ts.transpileModule` with comments removed, then Prettier; nothing else differs, declarations in the same order but
the two new guards before toolAllowed and `SAVE_SENT_VALUES`/`isSaveSent` after configProblems):
- configProblems takes a `Config`: validateConfig gives it a ServerConfig only with `account: false`. The three
  per-account blocks that read an account's settings are `if (account && !config.accounts)` (the `invalid` line, on
  both types, is unchanged): the same for every AccountConfig; for a ServerConfig with `account` true, which no
  caller passes, the old code threw TypeError on `config.imap.host` and the new skips the block.
- The three catches (readSignature, checkAttachmentDir, attachmentFolders) push `err instanceof Error ? err.message :
  String(err)` (`AGENTS.md`'s form, inline: the three error-field helpers in accounts.ts, attachments.ts and
  checkState.ts are module-private, and exporting one is a refactor for after B58). The same for every Error; all
  three callees throw only Errors (their own and Node's). Shown with stubs that throw each value
  (`.run/tmp/b43/stub/`): 6 of 22 results identical (Error, TypeError, an Error with a code); the 16 others are non-Errors:
  the old pushed their `message` field (undefined for a string, number, symbol or `{}`; `"m"` for `{ message: "m" }`)
  or threw TypeError for null and undefined, the new pushes `String(err)`.
- loadConfig: `found.file` is read as `"file" in found && found.file` (twice; only the file way has `file`, and `in`
  narrows to it: the same truthiness for every object); the other accounts' ATTACHMENT_DIRs filter is a type
  predicate (`!!a.attachmentDir`, the same truthiness).
- loadOne: `passwordConflicts`' `.filter(Boolean)` is `.filter((kind): kind is PasswordKind => Boolean(kind))`.
- toolView: `a.ignoreSenders?.length > 0` is `(a.ignoreSenders?.length ?? 0) > 0` (undefined > 0 and 0 > 0 are both
  false; anything else compares as before).
- toolSelection: `Object.hasOwn(TOOL_GROUPS, key)` and `all.includes(key)` moved into the guards `isToolGroup` and
  `isListedTool` (the same calls); `for (const entry of config.tools)` is `config.tools ?? []` (toolView keeps `tools`
  as it is, so it is the array just found truthy); the two messages read `TOOL_NEEDS[…]?.label`: toolAllowed is false
  only for a tool TOOL_NEEDS lists, so the old TypeError on a missing entry can't happen and the text is the same.
- **Assertions, exactly** (`.run/tmp/b43/assertions.mjs`, a TypeScript AST count): `as const` twice (`TOOL_GROUPS`,
  `SAVE_SENT_VALUES`); `limits[0] as number` once (toolView, when `limits` holds one value: an account's
  `maxReceivedBytes`; `noUncheckedIndexedAccess` types the index as possibly undefined, and any narrowing would change
  what a hand-built config without the field gives); one non-null `!`, `TOOL_NEEDS[name]!.key`, right after its
  `Object.hasOwn` check (`AGENTS.md`'s case). No `satisfies`, no `any`, no `no-explicit-any` warning; none in
  `types/index.ts`. Type predicates: `isToolGroup`, `isListedTool`, `isSaveSent` and the two filters above.

**TSDoc:** every fact of the old JSDoc kept (B12, B16, B21, B23, B24, D26, D33, D34, D41; CO12, CR7, CR10, FS2, ST7,
AC3; never naming an IGNORE_SENDERS entry's text; nothing created at validation; the narrow-only rule), with each
parameter and result, and what throws: the env readers TypeError for a value that can't be made text (outside the
type); loadConfig and loadOne TypeError for a null `env`, a value that can't be made text, or an SMTP_SAVE_SENT that
isn't text; accountsOf, accountName, toolView, toolSelection and prepareAttachments TypeError for a null or undefined
config or account (toolSelection also for a non-text entry); validateConfig TypeError for a null config, account,
`imap` or `smtp`, or a field outside its type (Node's, for a non-text IMAP_STATE_DIR); configProblems also for null
options. TSDoc added for every function that had none (`envBool`, `ignoreEntryProblem`'s result, `loadOne`, the new
guards) and for `SETTING_ATTACHMENTS`, `SAVE_SENT_VALUES` and every module-private type.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b43/probe.ts`, not committed) uses every export
as index.js (load, validate, each account's password, prepareAttachments, the startup line's `config.accounts`
branch and `accountName`, `selection.names.size`, `notes`, `{ ...config, tools: null }`), server.js (toolView's
`attachmentDir`, `allowSend`, `maxReceivedBytes`; `selection.names.has(t.name)` and `requested.has(name)` with a
string; `accountsOf(server).map(accountName)`), tools/read.js's hidingHint (`ignoreSenders` or `anyIgnoreSenders`
on a ToolConfig, `receivedLimit`), imapClient.js and smtpClient.js (`accountName(config)`) and the tests
(`loadConfig({...})`, TOOL_GROUPS' keys and flattened values, MAX_IGNORE_SENDERS) do; `tsc` passes, and 22
`@ts-expect-error` lines hold (a numeric environment; a numeric setting; validateConfig with no config; a ToolView to
validateConfig and to accountsOf; `imap` on an unnarrowed Config; accountName on null and with a numeric name; the
selection unnarrowed from null; `names.has` with a misspelt tool; `add` on `names` and on `requested`; a misspelt
ToolName; an unknown SaveSent; `push` on a TOOL_GROUPS list; a non-tool in a group; an unknown group; the problems as a
number; `anyIgnoreSenders` as text; a ToolView's `attachmentDir` as a path; an account's config as a ServerConfig). A
copy with the first one removed fails `tsc`.

**Found and left as they are (notes, not defects; D50):** (1) IMAP_TLS, SMTP_SECURE and the two
`*_TLS_REJECT_UNAUTHORIZED` switch off only for exactly `false`: `False`, `FALSE` or ` false` keep TLS (or the
certificate check) on, silently, where IMAP_REQUIRE_TLS and HIDE_AUTOMATED take any case and report a bad value. It
fails safe, but an operator who writes `IMAP_TLS=False` for a plain-text port gets a TLS error instead of the
setting's message. (2) ALLOW_SEND and ALLOW_PERMANENT_DELETE take 1/true/yes/on and treat anything else (`tru`) as
off without a report; also safe-side. (3) IMAP_CONNECTION_TIMEOUT set but blank wins over IMAP_AUTH_TIMEOUT (the
default 15000 is used, not the 1.x variable). (4) envInt takes Number's reading, so `0x10` and `1e3` are 16 and 1000.
For the owner to decide whether any is an item.

**No behaviour change:** `.run/tmp/b43/compare.mjs` imports `git show b42-convert-check-state:src/lib/config.js`
(its local imports pointed at the same `src/lib/*.ts`) and the new module through Node's type stripping, and compares
**34,696 results from 4,557 cases, all identical** (the value, with Sets, bigints, undefined, -0, NaN and Infinity
kept apart, or the error's class, `code` and message; for cases on disk, every file and folder under the fixture
afterwards; the accounts file's id compared by its fields' kinds, since each rebuild gives a new one). Each case loads
the config and runs validateConfig, toolView (and whether it returns the config itself), toolSelection, accountsOf
with accountName (and whether it returns `accounts` itself) and, on disk, prepareAttachments twice. The exported names
and values (each function's name and length, each constant's JSON) are the same. The cases: every one of the 36
variables the module reads × 54 values (unset, empty, blank, 0, 1, -1, 1.5, 1e3, 0x10, -0, +5, 05, Infinity, NaN,
2^53 + 1, a full-width digit, true/false/yes/on/off/auto in several cases and paddings, a NUL, a leading `-`, lists,
group names, the MAX_BODY_CHARS and MAX_ATTACHMENT_BYTES boundaries (99, 100, 100000, 100001, 100 MiB and one more),
hosts, relative paths, accents, emoji, 254-, 255- and 300-character text, 254 emoji) alone and on a valid single
account; 25 pairs that interact (both timeouts, a password with a credential, `-` and NUL credential names, another
SMTP host with and without its own password, SMTP_HOST in another case, blank hosts); IMAP_TOOLS in 46 forms (each
group and tool, mixed case, duplicates, blank entries, unknown names quoted, `__proto__`, `constructor`, `toString`,
dotted-I and long-s look-alikes, full-width, NUL, emoji, `;`) × 4 switch sets (with and without ALLOW_SEND and
ATTACHMENT_DIR: the narrow-only rule, D26); numbered accounts in 28 forms (switches on one account, other SMTP hosts,
IGNORE_SENDERS, different MAX_RECEIVED_BYTES, IMAP_TOOLS that would widen, the server-wide settings, bad and missing
values, conflicts with the single-account variables and the file); on disk under `.run/tmp/b43/fs` (rebuilt before
each side, deleted afterwards), SIGNATURE_FILE in 10 forms (good, empty, missing, a folder, 10 KB and one byte more,
Latin-1, inside ATTACHMENT_DIR, under a file, relative) alone and with ATTACHMENT_DIR, ATTACHMENT_DIR in 14 (good,
with its subfolders, missing, a file, outbox/ or received/ a file, a junction, outbox/ a junction, a trailing
separator, forward slashes, upper case, `..`, NUL, relative) alone and with IMAP_TOOLS, IMAP_STATE_DIR in 7, several
accounts' folders in 9 (shared, nested, missing, a file, a signature in the other's folder, different limits), and
the accounts file in 9 forms × 6 extras plus 3 paths (missing, a folder, padded); the environment's reads through a
Proxy (which keys, in which order) for 4 environments; and outside the types: 10 hostile values to each export,
non-text values (numbers, booleans, null, objects, arrays, a symbol, a bigint) in 12 variables, and 15 hand-built
configs × 5 exports (an account without `maxReceivedBytes`, NaN and -0 limits, `ignoreSenders` as text or an object,
`tools` as text or numbers, accounts without fields). 46 of the identical results are TypeErrors. The built
`dist/lib/config.js` gives the same 34,696. Mutants show the script sees a change: `.run/tmp/b43/mutant2.ts`
(send_draft allowed without ALLOW_SEND: the narrow-only rule broken) 32 differences; `mutant3.ts` (SMTP_SAVE_SENT
also `never`, an IGNORE_SENDERS entry one character shorter) 29; `mutant.ts` (both, and IMAP_PORT's default 994)
7,899. **Not run here:** real POSIX owners and modes for IMAP_STATE_DIR and the accounts file (stateDirProblem and
othersMayWrite are unchanged and called the same way; CI's Linux jobs run their tests), and a SIGNATURE_FILE FIFO.

## Review

### B43 review (PR #55), step 1

omp (B43-review-1) reviewed bd330d9: 2026-12-17 02:09:32 to 02:26:41 (17 min); 50 turns, 78,578 input, 71,510
output and 4,404,352 cache-read tokens (66,701 reasoning), $0.0417. Verdict: no blocking findings, three minor TSDoc
notes. It compared the base's config.js with config.ts, and in its worktree ran tsc, lint, format:check and build
(clean; no dist file names a `.ts` path), the full `npm test` (766 tests, 762 pass, 4 skipped), config.test.js alone
and `npm audit --omit=dev` (0), plus two probes under `.run/tmp/` (a symbol through String(); loadConfig with
IMAP_TOOLS `" , "`, ALLOW_SEND a symbol and SMTP_SAVE_SENT `false`). Every call on its allowlist (read-only git and
text tools and the checks; writes only under `.run/tmp/`, `.run/logs/`, `dist/` and its review file; no tmpdir or
mkdtemp in its probes). It left the four Step 0 notes to the owner, as recorded.

### B43 review (PR #55), step 2

| Finding | Outcome |
| --- | --- |
| 1 (minor) envBool's TSDoc gives a symbol as a value that throws TypeError; `String(Symbol("x"))` succeeds, so a symbol gives false | Correct. Fixed: the example is an object with no prototype (String() throws), and a symbol "is made text, so false" |
| 2 (minor) toolSelection's TSDoc says `tools` empty is falsy and gives null; an empty array is truthy (IMAP_TOOLS `" , "` gives `[]` and the no-tool problem) | Correct. Fixed: null only when `tools` is null (IMAP_TOOLS unset or blank); a list left empty is not null and gives the no-tool problem |
| 3 (minor) loadConfig's and loadOne's TSDoc say any non-text SMTP_SAVE_SENT throws; `(value \|\| "auto")` turns a falsy one (false, 0) into auto | Correct. Fixed in both: a truthy value other than text throws; a falsy one gives auto |

TSDoc only: no runtime change, so no new test (Step 0's compare stands; the gate reruns).

### B43 review (PR #55), fix check 1

omp on 672f7a4, 2026-12-17 02:29:28 to 02:30:45 (77 s); 9 turns, 18,113 input, 4,837 output (2,812 reasoning) and
219,648 cache-read tokens; $0.0038; every command within its allowlist (read-only git and text tools, tsc, lint and
format:check, one probe under `.run/tmp/` that it deleted; it wrote only there, `.run/logs/` and its review file).
Its probe confirmed each new sentence: a symbol gives false and an object with no prototype throws; IMAP_TOOLS
`" , "` gives `[]` and the no-tool problem; SMTP_SAVE_SENT `false` gives auto and `true` throws. **Verdict:
CONFIRMED**: findings 1 to 3 fixed; no new finding, no defect and no failing gate.


**From B29 (PR #41):** `src/types/index.ts` holds unions written out by hand from this module's values (see B29's Step 0). Derive each one from the real values here instead (for example `(typeof X)[number]` or `keyof typeof X`), make `types/index.ts` re-export or use the derived type, and show that a value added to the source would change the type.
