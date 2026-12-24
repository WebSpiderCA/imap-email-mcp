# B53: Convert `tools/attachments` to TypeScript (D37)

## Goal

Convert `src/lib/tools/attachments.js` (155 lines) to `src/lib/tools/attachments.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b53-convert-tools-attachments` off `backlog-v3.0`,
against `backlog-v3.0`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `../attachments`, `../errors`, `../imapClient`, `../messageParts`, `../validation`, `./common`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/tools/attachments.js src/lib/tools/attachments.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./attachments.js` / `../attachments.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show backlog-v3.0:src/lib/tools/attachments.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `backlog-v3.0`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/tools/attachments.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B53 Status cell.

## Step 0

Checked against `backlog-v3.0` at 5e9e83c on 2026-12-22 (Windows, Node 22.22.3, TypeScript 6.0.3, imapflow 2.12.4).
**The base:** this spec was written when B53 was to be stacked on `b52-convert-tools-organise`; that branch was merged
into `backlog-v3.0` (PR #64) and deleted, so the spec now names `backlog-v3.0` (the same tree) as the base and the PR's
target. The spec matches the code: 155 lines (the plan's table says 146); six local imports (`../attachments`,
`../errors`, `../imapClient`, `../messageParts`, `../validation`, `./common`, all converted) and no third-party one;
two exports (`attachmentTools`, `attachmentHandlers`, its methods `list_attachments`, `download_attachment`), used only
by `src/lib/server.js`; no test imports it.

**Import form:** `git grep -nE "tools/attachments\.js\b" backlog-v3.0 -- src test scripts .github eslint.config.js
.prettierignore package.json tsconfig.json` listed 5 lines before: server.js's static import (`./tools/attachments.js`)
and 4 comment lines naming the module (errors.ts:119, types/index.ts:163, :176 and :311); all 5 now name
`attachments.ts`, and the same grep lists nothing after. No dynamic `import()`, no `readFileSync` of the source, and no
config or script names it, so the rename commit (100% similarity) holds only the rename and no test changed (`git diff
--stat backlog-v3.0 -- test/` is empty). README line 822 still says `attachments.js` (README unchanged, as the spec
says; recorded for after B58). `dist/lib/tools/attachments.js` imports `../attachments.js`, `../errors.js`,
`../imapClient.js`, `../messageParts.js`, `../validation.js` and `./common.js`. fix-dts-imports: 74 paths in 23 of 31
`.d.ts` files (B52: 69 in 22). No `dist/` `.js` or `.d.ts` imports a `.ts` path (CI's grep, run here); every `dist/`
`.js` passes `node --check`.

**No type added to `src/types/index.ts`.** Module-private types at the top of `attachments.ts`:
`AttachmentToolsConfig` (`Pick<ToolConfig, "maxAttachmentBytes" | "maxReceivedBytes" | "receivedLimit" |
"downloadCallBytes">`: ToolConfig names the field the other side lacks as never set, so both are optional here and each
`??` default stays), `AttachmentSubfolder` (from ATTACHMENT_SUBFOLDERS, as attachments.ts derives its own),
`ListedFiles` (listFolderFiles'), `AttachmentsListing` (both folders' lists required; `<folder>_total`,
`<folder>_truncated: true` and `<folder>_not_attachable` optional), `PartAttachment` (messageParts'), `SaveCall` and
`SaveResult` (saveAttachment's `call` and result; its `{ failed }` variant is also the entry for one not attempted).
attachmentTools returns `ToolDefinition[]`; list_attachments is `(config: AccountConfig) => Promise<AttachmentsListing>`
(one parameter, as before) and download_attachment `(config: AccountConfig, args: ToolArgs) => Promise<SaveResult[]>`;
`attachmentHandlers` is not annotated, so each method keeps its own result type (B52's form). The withImap callback has
an explicit `(client: ImapFlow): Promise<SaveResult[]>`.

**Narrowing:** `if (given)` is now `if (index !== undefined)`: tsc doesn't tie the boolean `given` to `index`, and
`index` is undefined exactly when `given` is false (parseWholeNumber returns a number or throws), so it is the same
branch for every input, 0 included, and `index` and `all[index]` are known without `!`. fetchOne's
`FetchMessageObject | false` narrows through `if (!msg) throw`, and `bodyStructure` through its own check. The
`_not_attachable` key is a local constant typed as a template literal, as attachments.ts writes its `Path` keys. The
code-only diff (`.run/tmp/b52/codediff.mjs`) shows those two as the only runtime changes. **Assertions: one `as`**, `const
out = {} as AttachmentsListing` in list_attachments (attachments.ts's prepareAttachmentDir has the same): the loop over
ATTACHMENT_SUBFOLDERS sets both folders' lists before the object is returned, or it throws; building it without the
assertion would change the loop that gives the result its key order. The `_total` and `_truncated` keys stay in one
`Object.assign`, whose computed keys tsc doesn't check against the type; the comparison does. No `!`, `satisfies`, `any`
or `no-explicit-any` warning. **From B34:** this module reads neither `encoding` nor `size`; it passes messageParts'
entry on to saveAttachment, which narrows both (B41), and the comparison runs every pair of 14 sizes (missing, null,
NaN, text, ...) and 8 encodings (missing and null too).

**TSDoc:** every function, method and type; attachmentTools, the handler object and both handlers, which had none, have
one, stating in order which input rejects with which error and which come before connecting. Every claim is run
(`.run/tmp/b53/claims.mjs`, 27 claims on the scripted client, each holding for the base's file, src and dist): the tool
list's order, new list and limits; ATTACHMENT_DIR needed; the listing's keys, their order and the 500 / 501 edge; the
folders' errors at the first use and later; what no index leaves out and what index counts; the refusals' order
(ATTACHMENT_DIR, uid, folder, index, received/, connect); each InputError; MAX_SAVES; the shared byte total;
FolderChanged part-way and another error part-way; hostile filenames; unknown arguments ignored.

**Found and left as it is:** no bug. One limit, for its own item if wanted: an error other than FolderChanged from
saveAttachment rejects the whole call, so files already saved are in received/ but not reported. saveAttachment turns
every failure it expects (a lost connection too) into a `failed` entry, so only a test-only setting reached it here.

**No behaviour change:** the exported names (`.run/tmp/b53/exports.mjs`: each export's kind, each function's and
method's name, length and kind, async included) are identical for the base's file, `src/lib/tools/attachments.ts`
through Node's type stripping and the built `dist/lib/tools/attachments.js`. Two scripts load `git show
backlog-v3.0:src/lib/tools/attachments.js` (its local imports pointed at the same `src/lib/*.ts`) twice (two instances,
to show the cases are deterministic), the new module and the built one, and compare each result or error (class, message
and own fields) with every call the module made, and every file and folder in ATTACHMENT_DIR and around it afterwards
(size, hash, Zone.Identifier), each case per module in a fresh folder under `.run/tmp/b53/work`:
- **Scripted, `.run/tmp/b53/compare.mjs`: 10,713 cases, 42,852 results, all identical.** withImap's own client is a
  scripted imapflow (`fake-imapflow.mjs`, through `hooks.mjs`), so the real withImap, parsers, messageParts and
  saveAttachment run; every call is recorded in order with its arguments. The tool list as JSON (key order included) for
  every combination of the four limits set, unset, null and 0 or "", for two loadConfig configs, a ToolView, none and
  null; list_attachments on 15 folder states (none, empty, some, only skipped, folders and links, 500, 501, 620 and 777
  files, a file or a junction in a folder's place), each folder or the root removed or replaced and put back, and
  ATTACHMENT_DIR missing, null, "", relative or not there; download_attachment with 38 uid, 34 index and 18 folder forms
  ("1:5", "*", 0, 1.5, " 7 ", 2^32, NaN, lists, CR/LF, a full-width digit), every combination of 8 states of received/,
  bad uid, folder and index and a refused connect, EXAMINE or FETCH (the checks' order), 12 fetchOne results (false,
  null, no structure), 12 structures (embedded only, body parts, signed, forwarded, unusable part numbers), 42 filenames
  (`../`, drive and stream names, reserved names, control and bidi characters, a number, null, missing) alone, twice, by
  index and over files already there, sizes × encodings × the server's headers, 8 download outcomes, the per-file,
  per-call, received/ bytes and files limits, 99, 100, 101 and 130 attachments, received/ or the root removed, replaced
  by a junction or a file at 3 positions (and put back), near MAX_SAVES too, and another error at 3 positions; then 8,000
  drawn messages with drawn limits, servers and changes. **Not one rule broken** in any module's run (`world.mjs`'s
  check, written from the rules): no connection with an invalid UID or without ATTACHMENT_DIR; one read-only open; every
  FETCH of the one validated UID; at most 100 downloads, each bounded by the file limit; nothing over the call's bytes;
  every file in received/, nothing written outside it or into a junction's target, no file there changed.
- **Mock server, `.run/tmp/b53/server.mjs` (the real imapflow through withImap's own connection, the tests' hoodiecrow
  on 127.0.0.1, a fresh server and folder per case per module): 285 cases, 1,140 results, all identical**, each with
  every command the server got (LOGIN not recorded) and every message's flags before and after (not on the server that refuses EXAMINE). 5 servers (gmail and
  plain layouts; refusing EXAMINE, every UID FETCH, or the FETCH of part 3) × 9 messages by 3 indexes, 16 argument forms,
  12 limits, list_attachments and no ATTACHMENT_DIR. **No forbidden command:** the folder was only ever opened with
  EXAMINE (240 times, no SELECT), no STORE, COPY, MOVE, EXPUNGE, APPEND or CLOSE was sent, every fetch was `UID FETCH <one
  number>` (1,275) with BODY.PEEK, list_attachments sent nothing, and no \Seen or other flag changed.

Mutants show the scripts see a change (`.run/tmp/b53/mutants.mjs`, each one change to `src/lib/tools/attachments.ts`,
against the base, with 600 drawn cases; scripted differences / rules broken, then server differences / forbidden
commands): received/ not checked before connecting, 16 / 0, 0 / 0; the folder opened read-write, 1,775 / 1,775, 240 /
240; one more than MAX_SAVES tried, 5 / 3, 15 / 0; FolderChanged rethrown, 50 / 0; any error stopping the rest instead
of rejecting, 10 / 0; FolderChanged not stopping the rest, 43 / 0; embedded images and signatures saved without index, 99
/ 0, 6 / 0; index 0 read as no index, 68 / 0, 21 / 0; each save with its own byte total, 24 / 4, 6 / 0;
downloadCallBytes ignored by the call, 61 / 15, 9 / 0; index null refused, 17 / 0, 5 / 0; a total given at exactly the
listed count, 17 / 0, 5 / 0; not_attachable given as 0, 18 / 0, 5 / 0; folder checked before uid, 135 / 0; index counted
without embedded images, 74 / 0, 18 / 0; the fetch by sequence number, 1,774 / 1,774, 188 / 188; the UID not validated,
413 / 545, 20 / 43; received/ checked before the arguments, 112 / 0; a missing filename given as undefined, 1 / 0; the
missing structure not refused, 8 / 0; receivedLimit "" falling back, 240 / 0; the description's call cap ignoring 0, 120
/ 0; index's maximum one more, and the schema's keys reordered, 726 / 0 each; received listed first, 18 / 0, 5 / 0.
Where only one pair is given the server run shows none: it drives no tool list, no folder changed part-way and no two
bad arguments at once. The control (`if (given)` put back) gives 0 / 0 and 0 / 0, as expected.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b53/probe/probe.ts`, not committed) uses the
exports as server.js does (attachmentTools on a ToolView, an AccountConfig and a ToolConfig pushed into
`ToolDefinition[]`; the handlers spread into `Record<string, ToolHandler>`) and reads each result as a later TypeScript
caller would, narrowing each variant; `tsc` passes and 17 `@ts-expect-error` lines hold (a total as always set,
truncated as false, a file's path, a third folder, modified as a Date, an entry as always there, a saved entry's
failure, a failed one's size, saved_as before narrowing, the results as one entry, the limits missing or text, a handler
given the ToolView, text arguments or none, a handler that doesn't exist, a result used without await). A copy with the
first removed fails `tsc`. A consumer of the built declarations (`.run/tmp/b53/consumer`, as B32's: NodeNext, no
`allowImportingTsExtensions`, `skipLibCheck` false) type-checks clean, and a copy without its `@ts-expect-error` fails.

`npm test`: 766 tests, 762 pass, 4 skipped, as on the base (B52); the startup tests against `dist/index.js`: 207, 204
pass, 3 skipped.

## Review

### B53 review (PR #65), step 1

omp (DeepSeek V4.1 Flash) on 540facb, 2026-12-22 12:56:08 to 13:06:41; 85,937 input, 54,862 output (46,803 reasoning)
and 3,868,160 cache-read tokens; $0.0359; 44 turns, 74 tool calls (56 bash, 17 read, 1 write), every command within its
allowlist (three type probes under `.run/tmp/`, compiled with `noEmit`, deleted afterwards; no connection other than the
test suite's own local servers). No defect; three documentation nits. It found the conversion faithful: only types,
TSDoc, imports and the two recorded runtime edits differ. Its checks: `tsc --noEmit`, `lint`, `format:check`, `build`,
`node --check src/lib/server.js`, `npm test` on `src/` and on `dist/index.js` (766: 762 pass, 4 skipped, each) and
`npm audit --omit=dev` (0), all clean.

The review stage checked too: with types and comments removed, attachments.ts is the base's attachments.js but for the
two recorded edits. parseWholeNumber returns a safe integer or throws, so `index !== undefined` is `given` for every
value, and the typed key is the same string. So the order (attachmentFolders, uid, folder, index, checkFolder, withImap),
the read-only open, the one validated UID, MAX_SAVES, the shared byte total and the FolderChanged handling are the base's.

| Finding | Outcome |
| --- | --- |
| 1. AttachmentsListing's TSDoc calls `<folder>_not_attachable` "the names left out"; it is a count (nit) | Fixed: "how many files were left out" |
| 2. SaveResult's TSDoc says `failed` gives "why it was not attempted"; it is also given for the save FolderChanged stopped at (nit) | Fixed: it names FolderChanged's message and the MAX_SAVES notice |
| 3. download_attachment's TSDoc gives FolderChanged only for a folder "no longer the folder found at startup", without list_attachments' "or can't be read" (nit) | Fixed: "or can't be read" added |

All three are comment-only changes: the code-only output is byte-identical to 540facb's, so the comparison needs no rerun
beyond the gate (`npm test`: 766, 762 pass, 4 skipped).

### B53 review (PR #65), fix check 1

omp on b8fe8cc, 2026-12-22 13:08:51 to 13:09:24 (33 s); 8 turns, 12,915 input, 3,322 output (1,203 reasoning) and
169,472 cache-read tokens; $0.0027; every command within its allowlist (read-only git, format:check and tsc; it wrote
only its review file, ran no probe and opened no connection). It checked the three TSDoc changes against the handler,
listFolderFiles' count and checkFolder, and found b8fe8cc changes only comments and the spec. **Verdict: CONFIRMED**:
all three findings fixed; no new finding, no defect and no failing gate.

**From B34 (PR #46):** imapflow's and mailparser's own types (now used by `messageParts.ts`) allow `body.encoding`, `body.size` and an attachment's `a.size` to be undefined; where this module reads them, narrow explicitly in a way that keeps today's behaviour for a missing value, and show it in the comparison.
