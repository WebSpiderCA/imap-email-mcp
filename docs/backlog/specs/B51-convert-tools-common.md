# B51: Convert `tools/common` to TypeScript (D37)

## Goal

Convert `src/lib/tools/common.js` (291 lines) to `src/lib/tools/common.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b51-convert-tools-common` off `b50-convert-send`,
against `b50-convert-send`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `../attachments`, `../compose`, `../constants`, `../errors`, `../format`, `../message`, `../messageParts`, `../thread`, `../validation`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/tools/common.js src/lib/tools/common.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./common.js` / `../common.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b50-convert-send:src/lib/tools/common.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b50-convert-send`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/tools/common.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B51 Status cell.

## Step 0

Checked against `b50-convert-send` at 4fb2739 on 2026-12-17 (Windows, Node 22.22.3, TypeScript 6.0.3, imapflow
2.12.4). The spec matches the code: 291 lines (the plan's table says 279); nine local imports (`../attachments`,
`../compose`, `../constants`, `../errors`, `../format`, `../message`, `../messageParts`, `../thread`, `../validation`,
all converted) and no third-party one; 19 exports (`attachmentsProp`, `composeProps`, `draftFromArgs`, `flaggedHint`,
`folderProp`, `forwardedResult`, `forwardProps`, `limitProp`, `LISTED`, `partialHint`, `previewsProp`, `quotedKey`,
`replyProps`, `replyResult`, `requireDraftFlag`, `signatureProp`, `uidProp`, `UNTRUSTED`, `windowProps`), used only by
the five JavaScript tool groups (tools/attachments.js, drafts.js, organise.js, read.js, send.js); no test imports it.

**Import form:** `git grep -nE "(^|[^.A-Za-z_-])common\.js\b" b50-convert-send -- src test scripts .github
eslint.config.js .prettierignore package.json tsconfig.json` listed 8 lines before: the 5 static imports (`./common.js`
in each tool group) and 3 comment lines naming the module (validation.ts:27 and :113, test/support/mcp.js:75); all 8
now name `common.ts`, and the same grep lists nothing after. No dynamic `import()`, no `readFileSync` of the source,
and no config or script names `tools/common.js`, so the rename commit (67afa25, 100% similarity) holds only the rename
and the only test change is mcp.js's comment line. README line 822 still says `common.js` (README unchanged, as the
spec says; recorded for after B58). `dist/lib/tools/common.js` imports `../attachments.js` … `../validation.js`;
`common.d.ts` imports types from imapflow, `../../types/index.js`, `../attachments.js`, `../compose.js`,
`../format.js` and `../thread.js` (fix-dts-imports: 60 paths in 22 of 31 `.d.ts` files; 55 in 22 on the base). No
`dist/` `.js` or `.d.ts` imports a `.ts` path (CI's grep, run here); every `dist/` `.js` passes `node --check`.

**No type added to `src/types/index.ts`.** Module-private types at the top of `common.ts`. The schema pieces are typed
as the JSON they are, literal `type`s included, with no assertion (the annotation keeps each literal): `IntegerProp`
(`{ type: "integer"; minimum; description }`: uidProp, offset, html_offset), `BoundedIntegerProp` (with `maximum`:
limitProp, max_chars; B32's consumer reads `limitProp.maximum` as a number), `TextProp`, `BooleanProp`,
`AttachmentsListProp`, and `WindowProps`, `ComposeProps`, `ReplyProps`, `ForwardProps` naming each field; attachmentsProp
returns `{ attachments: AttachmentsListProp } | { attachments?: never }` (`{}` without ATTACHMENT_DIR). The configs
are `Pick`s of types/index.ts's `ToolConfig` (the tool list's: an account's config or several accounts' ToolView), so
`attachmentDir` is `string | null | boolean`. The rest derive from the modules they come from: `DraftConfig`
(mailFromArgs' config & newerInThread's), `ForwardRequest` (forwardOptions'), `OutboxFiles` (outboxAttachments'),
`ReplyContext`/`ForwardContext`/`ReplyTarget` (compose.ts's), `ReplyStatus` (newerInThread's status), `LatestStatus`
(that or `"skipped"`), `ComposedMail` (mailFromArgs') and `DraftMail` (that with `readonly replyToLatest?` and
`readonly replyTarget?`, draftFromArgs' result). replyResult takes `DraftMail`, not a `Pick` of it: a type whose only
field is optional is a weak type, which create_draft's `attachFiles(...)` result (a `ComposedMail`) would fail to
match. replyResult and forwardedResult return discriminated `{ field } | { field?: never }`. The client is imapflow's
`ImapFlow` (newerInThread takes the whole of it); requireDraftFlag's flags are hasFlag's (`Iterable<string> | null |
undefined`). When the tool groups are converted (B52-B56) they read the mail as `Awaited<ReturnType<typeof
draftFromArgs>>`; organise.js's `flaggedHint("moved", ...SOURCE_FLAGGED)` spreads a plain array, which TypeScript takes
only as a tuple (`as const`): a note for B53.

**Library types and narrowing:** none needed but one `noUncheckedIndexedAccess` read: quotedKey's `split(" (")[0]` is
`string | undefined` to tsc, so it is now `split(" (")[0] ?? ""` with a `Defensive` comment: split always gives at
least one part, so the default never applies (mutant 21, the default changed to `"xx"`, gives no difference). The
destructured `{ status, newer }` of newerInThread narrows as it is (`if (!newer) return status`). The code-only diff
(`.run/tmp/b51/codediff.mjs`, B40's: both files through `ts.transpileModule` with comments removed, then Prettier)
shows that default as the only runtime change. **Assertions: none** (`.run/tmp/b48/assertions.mjs`: no `as`, `!`,
`satisfies` or `any`); no `no-explicit-any` warning. searchUids isn't called here, so the From-B44 rule doesn't apply.

**TSDoc:** every export, type and constant; uidProp, folderProp, limitProp, previewsProp, windowProps, composeProps,
signatureProp, replyProps, UNTRUSTED, replyResult's and forwardedResult's parameters and results, which had none or
only a line, have one; every fact of the old JSDoc kept (UIDPLUS and MOVE, partial: true, B25, RS2, MAX_REFUSAL_QUOTE,
CS1, the non-enumerable properties). Every claim run (`.run/tmp/b51/claims.mjs`, 31 claims, holding for the base's
file, src and dist): quotedKey's cut; the hints' leading space; uidProp's, folderProp's, windowProps' and
attachmentsProp's new object per call, key order and defaults; attachmentsProp's `{}` for each falsy ATTACHMENT_DIR and
`{ attachments }` for any truthy one, its extra, the cap at most MAX_ENCODED_FILE_BYTES; draftFromArgs always a promise,
nothing read without a reply or forward, replyOptions' refusal before anything is read (a forward too), an invalid
reply_to_uid or reply_to_folder refused before anything is read, the original read only read-only through the
validated UID and folder, replyContext's rejection, replyToLatest checked / not checked / skipped (the check not run),
both properties not enumerable, a newer message refused with at most 5 addresses then "and <n> more" and "Nothing was
saved or sent.", the check's refusal before mailFromArgs', a forward never also a reply, the forward's budget
(MAX_SEND_BYTES less the files: 1,000 bytes left carries the attachment, 999 refuses it), then mailFromArgs'
refusal; replyResult; forwardedResult with `[]`; requireDraftFlag in any case, and its InputError (null and undefined
have none); and, on the tests' hoodiecrow with the real newerInThread, a config without `smtp` or `imap` rejecting with
TypeError and a real newer message refused.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b51/probe/probe.ts`, not committed) uses every
export as the tool groups do: the tool lists as `ToolDefinition`s on `ToolConfig` and `AccountConfig` (list_drafts,
get_draft, create_draft, update_draft with attachmentsProp's extra, move_email with SOURCE_FLAGGED as a tuple,
get_email), create_draft's `attachFiles(await draftFromArgs(c, config, args, forwardOptions(args),
outboxAttachments(config, args)), files)` into buildRaw, checkMessageSize, append and the result (replyResult,
forwardedResult, replyToDiffers), update_draft's requireDraftFlag on readMessage's flags and send_draft's on fetchOne's,
and send_email's draftFromArgs-or-mailFromArgs mail into sendMessage, markAnswered (its replyTarget) and buildRaw;
`tsc` passes and 24 `@ts-expect-error` lines hold (a description that isn't text; windowProps without MAX_BODY_CHARS;
attachmentsProp without ATTACHMENT_DIR; limitProp's type as "string" and its maximum as text; a UID schema's maximum;
attachments read without ATTACHMENT_DIR; composeProps' type as "integer"; a forward UID as text; the files as text; a
config with only EMAIL_FROM; a client that isn't imapflow's; replyToLatest compared with another text, read as always
set, written; replyTarget read as always set; replyResult's and forwardedResult's fields read as always set;
requireDraftFlag with a UID as text, flags as a number, its result used; quotedKey of undefined; flaggedHint with three
texts or a plain list spread). A copy with the first removed fails `tsc`.

**From B32:** the two `Cannot find name 'description'` errors in the generated `common.d.ts` are gone: a consumer
(`.run/tmp/b51/consumer`, as B32's: `module`/`moduleResolution` NodeNext, no `allowImportingTsExtensions`,
`skipLibCheck` false) importing `dist/lib/tools/common.js`, `dist/lib/validation.js` and `dist/types/index.js`
type-checks with no error; it reads `limitProp.maximum` as a number, `uidProp().type` as `"integer"`, windowProps'
`max_chars.maximum`, attachmentsProp's `attachments?.maxItems`, draftFromArgs' type and replyResult's, and its two
`@ts-expect-error` lines (limitProp.maximum as text, requireDraftFlag with a UID as text) are used; a copy without one
fails.

**Found and left as it is:** nothing in this module. (A budget of NaN would pass forwardedAttachments' checks, but
outboxAttachments' sizes always come from `statSync`, so no call reaches it.)

**No behaviour change:** the exported names (`.run/tmp/b51/exports.mjs`: each function's name, length and kind, async
included, and each constant's value as JSON) are the 19 above, identical for the base's file, `src/lib/tools/common.ts`
through Node's type stripping and the built `dist/lib/tools/common.js`. Two scripts load `git show
b50-convert-send:src/lib/tools/common.js` (its local imports pointed at the same `src/lib/*.ts`) twice (two instances,
to show the cases are deterministic), the new module and the built one, and compare each result or error (class,
message and own fields; B47's snapshot, non-enumerable keys marked) together with every call the module made:
- **Scripted, `.run/tmp/b51/compare.mjs`: 10,231 cases, 40,924 results, all identical.** The schema pieces and hints
  as JSON strings (key order included): uidProp, folderProp, partialHint, quotedKey and flaggedHint on 14 odd values
  (none, "", quotes and backslashes, CR/LF, bidi, 5,000 characters, null, numbers, true, objects) and 12 messages;
  limitProp, previewsProp, composeProps, signatureProp, replyProps, forwardProps, LISTED, UNTRUSTED; identity (a
  constant the same object, a builder a new one each call); windowProps for 14 MAX_BODY_CHARS values and none;
  attachmentsProp for 12 ATTACHMENT_DIR values × 14 MAX_ATTACHMENT_BYTES values (0, 1, at and past
  MAX_ENCODED_FILE_BYTES, 1e9, negative, NaN, Infinity, text) × 6 extras; and the tool lists' spreads for 4 configs.
  replyResult and forwardedResult on 17 values (hidden, inherited, empty, null, text); requireDraftFlag on 23 flag
  containers (\Draft in any case, padded, `\Drafts`, a Set, an array, a Map, a string, an object, a number, a custom
  iterable, NUL, a dotted capital I) × 7 UIDs. draftFromArgs against a scripted client (mailboxOpen, fetchOne,
  download; any other property read recorded) with the real compose.ts, and B25's newerInThread scripted through a
  resolve hook (`hooks.mjs`, `fake-thread.mjs`; every call recorded with its client, config, folder and UID): 24
  scripts (checked, not checked, neither, a newer message whose Date, From and Subject carry CR/LF, U+2028/9, NUL,
  bidi, 500 characters, exactly 200 and 201 code points, astral characters at the cut, quotes and `</script>`; no date,
  an empty one, no From or Subject, no folder; own-only, no address, Reply-To differs, 5, 6 and 40 hostile addresses; a
  UID 0; a TypeError rejection; a throw) × 27 switch sets × 3 argument sets × 2 UIDVALIDITYs on the valid reply; 22 UID
  forms (numbers, text, `1:*`, `*`, `2,3`, 2^32, true, `[2]`, `{}`, CR/LF, padded, 1e21, NaN) × 9 folders (CR/LF, NUL,
  a number, "", null, non-ASCII) × 4 server worlds (a failing open or FETCH, a null open) with drawn scripts;
  replyOptions' refusals with and without a forward; forwards of 10 originals (two attachments, one risky; no
  structure; over MAX_READ_BYTES; one attachment near the cap; an empty part; one over MAX_SEND_BYTES by its structure
  alone; 101 attachments; a reply original; a missing UID) × include_attachments × 2 folders × 13 outbox file sets
  (none, null, [], 0 bytes, and sizes leaving 500,000, 400,000, 399,999, 1,300 and 1,400 bytes, none or less) × 5
  argument sets; odd configs and null args. Each result with the descriptors of replyToLatest, replyTarget,
  forwardedAttachments and replyToDiffers, its keys and JSON. **Not one forbidden call** in any module's run (an open
  that isn't read-only, a FETCH or download of any UID but the validated one, any other client property read,
  replyToLatest or replyTarget enumerable or writable, a refusal without "Nothing was saved or sent." or with a raw
  control or bidi character).
- **Mock server, `.run/tmp/b51/server.mjs` (the real imapflow, the real compose.ts and thread.ts, the tests'
  hoodiecrow on 127.0.0.1, one connection per module): 2,016 cases, 8,064 results, all identical**, each result with
  every command the server got. Replies to every UID (and 9999) in INBOX, Archive, Sent and a missing folder × 2
  configs × reply_to_latest × quote_original × reply_all × to; forwards × include_attachments × 4 outbox file sets × 3
  argument sets. The messages: a conversation whose newer message from someone else has an unparsable Date with bidi,
  an encoded From and Subject carrying CR/LF, NUL, bidi and 400 characters, and a Reply-To of seven addresses unlike
  its From; a newer message whose Reply-To is only the owner's; the owner's own later reply in Sent; no Message-ID;
  forwards with a PDF and an .exe, with a 300,000-byte attachment, and an encoded subject with CR/LF and two
  Message-IDs. **No forbidden command** (any SELECT, STORE, EXPUNGE, APPEND, COPY, MOVE, or a body FETCH without
  PEEK); 27,108 commands recorded (LIST, EXAMINE, UID FETCH, UID SEARCH only).

Mutants show the scripts see a change (`.run/tmp/b51/mutants.mjs`, each one change to `src/lib/tools/common.ts`,
against the base; scripted / server differences): the forward's budget ignoring the outbox files, 280 / 9; outbox read
as given for 0 bytes, 40 / 0; replyToLatest enumerable, 1,743 / 238 (and 3,486 forbidden); replyTarget writable, 1,743
/ 238 (1,743 forbidden); MAX_REFUSAL_QUOTE one more, 460 / 32; six addresses named, 234 / 32; the quote not through
blockLine, 463 / 32 (231 refusals with a raw control or bidi character); the quote not JSON-quoted, 2,235 / 48;
"Nothing was saved or sent." dropped, 2,235 / 48 (2,235 forbidden); no refusal (a newer message passes as checked),
2,347 / 48; \Draft matched with case, 28 / 0; reply_to_folder not through parseFolder, 480 / 0; reply_to_uid not
through parseUid, 1,297 / 0 (672 forbidden FETCHes of unvalidated UIDs); uidProp's minimum 0, 20 / 0; limitProp's
keys reordered, 5 / 0; attachmentsProp's cap without the encoded bound, 253 / 0; UNTRUSTED's wording, 5 / 0; the check
run with reply_to_latest: false, 1,408 / 160; the quote read without quote_original, 1,493 / 432; a forward taken only
without a reply, 2 / 0 (2 forbidden FETCHes). The control (quotedKey's default changed) gives 0 / 0, as expected. The
server run drives only draftFromArgs with valid UIDs and folders, so the schema, requireDraftFlag and validation
mutants show in the scripted run only. `npm test`: 766 tests, 762 pass, 4 skipped, as on the base; the startup tests
against `dist/index.js`: 207, 204 pass, 3 skipped.

## Review

### B51 review (PR #63), step 1

omp (DeepSeek V4.1 Flash) on 7d7c1f5, 2026-12-17 11:46:05 to 11:49:00; 49,944 input, 11,674 output (7,860
reasoning) and 1,020,800 cache-read tokens; $0.0113; 20 turns, 33 tool calls, every command within its allowlist (one
flagged call, a false positive: `target:` in a grep pattern; read-only git and text tools, the checks,
`node scripts/fix-dts-imports.js`, logs under `.run/logs/`, removed at the end; no probe script, no connection other
than the test suite's own local servers). **Verdict: APPROVED** (no blocking finding, no nit). It found `67afa25` a
pure rename (100% similarity) and the conversion's logic, order of operations, messages, schema key order and the two
non-enumerable properties unchanged, with no assertion, `any` or `satisfies`; quotedKey's `?? ""` never applies;
every export, type and constant has TSDoc; no importer left naming `common.js` (README:822 deferred by the spec); the
built `common.d.ts` has no `Cannot find name 'description'` error. Its checks: `tsc --noEmit`, `lint`,
`format:check`, `build` (fix-dts-imports: 60 paths in 22 of 31 files; a rerun rewrites 0; no built file imports a
`.ts` path) and `npm test` (766: 762 pass, 4 skipped), all clean; it did not run `npm audit --omit=dev` (no dependency
changed; the build stage's run reported 0). The review stage checked too: draftFromArgs, latestCheck,
replyResult, forwardedResult and requireDraftFlag are the base's code token for token once the types are removed
(parseUid/parseFolder before replyContext, the budget `MAX_SEND_BYTES - outbox`, `enumerable: false` on both
properties, blockLine then a MAX_REFUSAL_QUOTE (200) code-point cut and JSON quoting, at most 5 addresses, "Nothing
was saved or sent.", `hasFlag(flags, "\\Draft")`); the build's tsc probe covers each export as the five tool groups
use it (the tool lists' spreads, attachmentsProp with update_draft's extra, create_draft's
`attachFiles(draftFromArgs(...))`, send_email's union of draftFromArgs and mailFromArgs, the replyTarget and
replyToLatest reads, both requireDraftFlag calls, organise.js's SOURCE_FLAGGED spread).

| Finding | Outcome |
| --- | --- |
| 1. DraftMail's replyToLatest and replyTarget are optional though draftFromArgs sets both for a reply (note, not a finding) | By design: a non-reply mailFromArgs result must fit DraftMail (send_email assigns either); B52-B56 narrow before use |
| 2. `npm audit --omit=dev` not run (note) | No change: no dependency changed; the build stage's run reported 0 vulnerabilities |

No step 2 code change or fix check was needed.


**From B32 (PR #44):** the declarations tsc generates for `common.js` have two errors today (`Cannot find name 'description'` in `dist/lib/tools/common.d.ts`, lines 125 and 130 at B32). Once this module is TypeScript they must be gone: show a consumer probe (as B32's, NodeNext, `skipLibCheck` false) importing `dist/lib/tools/common.js` with no errors.
