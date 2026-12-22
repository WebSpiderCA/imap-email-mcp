# B55: Convert `tools/drafts` to TypeScript (D37)

## Goal

Convert `src/lib/tools/drafts.js` (304 lines) to `src/lib/tools/drafts.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b55-convert-tools-drafts` off `deps-audit-2026-12-22`,
against `deps-audit-2026-12-22`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `../attachments`, `../compose`, `../constants`, `../errors`, `../format`, `../imapClient`, `../message`, `../messageIds`, `../messageParts`, `../move`, `../search`, `../validation`, `./common`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/tools/drafts.js src/lib/tools/drafts.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./drafts.js` / `../drafts.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show deps-audit-2026-12-22:src/lib/tools/drafts.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `deps-audit-2026-12-22`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/tools/drafts.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B55 Status cell.

## Step 0

Checked on branch `b55-convert-tools-drafts` against `deps-audit-2026-12-22` (Windows, Node 22.22.3, TypeScript 6.0.3,
eslint 8.76.0, imapflow 2.12.4, mailparser 3.15.5, nodemailer 10.6.7). `src/lib/tools/drafts.js` is 304 lines at the
base; `drafts.ts` is 495 now (the plan's table says 291; the spec's Goal says 304). Two exports, `draftTools` and
`draftHandlers` (its methods `list_drafts`, `get_draft`, `create_draft`, `update_draft`); `git grep -n "draftTools\|draftHandlers" HEAD -- src`
lists only `src/lib/server.js:35` (the import), `:72` (the tool list) and `:335` (the handlers spread), plus the module
itself, so no other module takes them. No test imports the module (`git grep -nE "tools/drafts" -- test` lists nothing;
the tests reach the drafts through the server), and `git diff --stat deps-audit-2026-12-22...HEAD -- test/` is empty.

**Import form:** `git grep -nE "tools/drafts\.js\b|/drafts\.js\b" deps-audit-2026-12-22 -- src test scripts .github
eslint.config.js .prettierignore package.json tsconfig.json` listed 4 lines before: server.js's static import (`./tools/drafts.js`)
and 3 comment lines naming the module (`constants.ts:37`, `types/index.ts:33` and `:54`). The same grep on HEAD lists
0 lines, so no `.js` import of this module remains (B28's missed-import trap does not apply). The rename commit `ab982a5`
is a 100% rename (`git show --stat` shows `{drafts.js => drafts.ts} | 0`): the old file's 13 local imports already named
`.ts` modules and none names a `.js` one, so the copy needed no import fix and the rename commit holds only the rename.
`git diff --stat deps-audit-2026-12-22...HEAD` shows only `drafts.ts`, `server.js` (that one import line), `constants.ts`
and `types/index.ts` (the 3 comment lines renaming the module) and this spec. README:822 still says `drafts.js` — README
unchanged as the spec says, as B52 and B54 left their own, recorded for after B58. `npm run build`: `fix-dts-imports: 90 .ts
paths rewritten in 23 of 31 .d.ts files`; the CI grep for a `.ts` import in `dist/` lists 0 lines; `node --check` passes on
`dist/index.js` and `dist/lib/tools/drafts.js`.

**No type added to `src/types/index.ts`; five of its types used:** `AccountConfig` (each handler's `config`), `ToolArgs`
(each handler's `args`), `ToolDefinition` (`draftTools`' result element), `ToolConfig` (`DraftToolsConfig` is a `Pick` of
its `maxBodyChars`, `attachmentDir` and `maxAttachmentBytes`), and `OriginalState` — its re-export of move.ts's `SOURCE_MESSAGES`
keys, now used by `OldDraftState`. Module-private types at the top of `drafts.ts`, in the order the code uses them: `DraftToolsConfig`,
`OldDraftState = OriginalState | "not-opened" | "unknown"` (so `OLD_DRAFT_MESSAGES: Record<OldDraftState, string>` is a
compile error when a state has no sentence — proved with a temporary `"bogus"` state, `TS2741: Property 'bogus' is missing
… but required in type 'Record<OldDraftState, string>'`, file then restored); `RecipientField`, `DraftRecipientHeader`,
`UpdatedDraftMail` (its `attachments` and `headers` are nodemailer's `MailComposerAttachment[]` and `MailComposerOptions["headers"]`),
`KeptDraftAttachment`, `ListedDrafts`, `DraftMessage`, `ReplyToDiffers`, `CreatedDraft`, `UpdatedDraft`. The results are derived
where the feature module already states them — `ListedDrafts = { folder: string } & Awaited<ReturnType<typeof listMessages>>`,
`DraftMessage = ReturnType<typeof publicMessage>`, `ReplyToDiffers = NonNullable<Awaited<ReturnType<typeof draftFromArgs>>["replyToDiffers")]`,
`CreatedDraft = {…} & ReturnType<typeof replyResult> & ReturnType<typeof forwardedResult> & { attachments?: ReturnType<typeof attachedList> }`.
`draftHandlers` is left unannotated, so each method keeps its own result type (B54's form).

**Library types narrowed, and how:**
- imapflow's `client.mailbox` (typed `MailboxObject | false`, false once no folder is open): a module-private `uidValidityOf(mailbox: MailboxObject | false): bigint | undefined` = `mailbox ? mailbox.uidValidity : undefined`, read at the two places the old file wrote `client.mailbox?.uidValidity`. `?.` reads the same value for `false`, `null`, `undefined` and a folder whose server reported no UIDVALIDITY, but does not type-check: `false` has no `uidValidity`. Step 1 first wrote `typeof mailbox === "object" ? …`, which reads `null.uidValidity` and throws for a null mailbox (`typeof null` is `"object"`); the ternary was put in at `acd7be5`.
- mailparser's address headers: `keptAddresses(value: AddressObject | AddressObject[] | null | undefined): EmailAddress[] | undefined` walks each header's `obj?.value` and, for an RFC 2822 group, its `group: EmailAddress[]` members in place of the group; `const NO_ADDRESS_OBJECTS: AddressObject[] = []` stands for the empty receiver the old file wrote as `[]`.
- `const p: ParsedMail = old._raw` names message.ts's own `_raw` type (it is already `ParsedMail`) so reading `p.to`, `p.cc`, `p.replyTo`, `p.headers` is checked.
- nodemailer's MailComposer: the message object is `UpdatedDraftMail`, whose `attachments` and `headers` fields are nodemailer's own types; `NO_CONTENT_ACCESS` (constants.ts, `as const`) is spread in, which types its two switches as the literal `true`.
- `withImap`'s callback is annotated `async (client: ImapFlow): Promise<…>` at all four handlers.
- No `any`, no `no-explicit-any` warning left, no `@ts-*`, no eslint-disable, no `satisfies`.

**Runtime lines that differ** (`.run/tmp/b55/codediff.mjs`, both files through `transpileModule` with `removeComments: true`, ESNext, blank lines and comments dropped: 232 vs 239 code lines, 15 differing lines, 4 groups; each gives the same result for every input):
1. `[].concat(value || [])` → `NO_ADDRESS_OBJECTS.concat(value || [])`: the same empty array, named; `concat` only reads its receiver, and the module never mutates it, so a missing header still walks nothing.
2. `client.mailbox?.uidValidity` → `uidValidityOf(client.mailbox)`, twice: the ternary returns `undefined` for exactly the values `?.` did, and the union type is what makes the helper exist (see above).
3. get_draft's `readMessage(client, folder, uid, { maxChars, offset, htmlOffset, includeHtml: true })` is written over lines: the same keys in the same order, whitespace only.
4. no import or export line differs, and the imports resolve identically. The order of the imports is the base's.

**Assertions: no `as`, 9 prefix `!`, all of them the base's.** `.run/tmp/b55/assertions.mjs` removes the comments and
strings first, then prints every `as` word and every `!` that is not part of `!=` or `!==`, with its line. Run on the base's
file and on `drafts.ts` it gives the same result: 6 word-`as` matches, all inside the tool-description strings ("saved as a
draft", "as in get_email", "as saved") in both files, and 9 prefix `!` in both — `!msg`, `!res` (create_draft), `!old`,
`!textHasSignature`, `!htmlHasSignature`, `!res` (update_draft), `!writable`, `!removed`, `!client.usable`. (Step 1's report
lists 9 `!` too but counts `!==` among them and one `!res`; the code has both `!res` throws and no `!==`.) No `as` and no
`!` was added, and none was changed.

**TSDoc:** every function, method, constant, type and handler; `draftTools`, `draftHandlers` and each of the four handlers state
in order which argument is refused with which error and which refusals come before connecting. Every fact the old JSDoc
stated is kept and `{types}` moved into the signatures. Two comment corrections came out of the check of step 1 (commit
`acd7be5`): `UpdatedDraft`'s comment said `kept_attachments` is given only with new files, where the handler gives it whenever
a stored attachment was kept (`attachments` is the one given only with files) — the comment now says so; and one comment
line about `uidValidityOf` claimed `?.` threw on a null mailbox, which it never does. The check of step 2 raised the same
claim again, so the whole comment was rewritten (commit `5ced14b`) to four lines that state what it returns and that `?.`
only fails the type check on imapflow's `MailboxObject | false`. `5ced14b` changes no code — every line of its diff is
inside that doc comment. `acd7be5` changes one line of code, `uidValidityOf`'s `typeof mailbox === "object"` ternary, plus
comments.

**Found and left as it is** (for its own item if wanted, both low; neither is the conversion's doing):
1. `update_draft` keeps a stored draft's group members but re-saves them as a flat list: the group name does not survive
(`To: Team: Ann …, Bob …;` is saved as `To: Ann …, Bob …`), and a header whose only entry is an empty group (`Cc:
undisclosed-recipients:;`) keeps no address and so no header. The old module does the same — the addresses are what RFC 2822
means by the group, and the name and the empty-group marker are lost.

**No behaviour change** (`.run/tmp/b55/{shared,compare,codediff,mutants}.mjs`; the old file is copied beside the new one
as `src/lib/tools/drafts-old-b55.tmp.js` for the run and deleted after, and the case fixtures are `.run/tmp/b55/work-<n>`,
not `os.tmpdir()`). `compare.mjs` runs the base's file, `src/lib/tools/drafts.ts` and the built `dist/lib/tools/drafts.js`
over the same mock IMAP server and the same arguments, and for every case compares the result's JSON, the exact list of
client calls with their arguments, and the mailbox read back after the case; dates, Message-IDs and MIME boundaries are
normalised on both sides. **13 parts (tools, args, read, fields, fields2, signature, attachments, failA, failB, validity,
mailbox, create, groups): 148 cases, 864 comparisons, 0 differences**, and the safety rule checked inside every case — a
rejected run made no STORE, MOVE, COPY, EXPUNGE or flag call and every such call named exactly one UID: **0 faults**.
Results and a mailbox read back keep their object key order; only a recorded client call's arguments are sorted, where the
order is imapflow's. The cases: six tool configs (byte-identical JSON), nine bad `uid` values × four handlers, eleven
`limit` values, eight bad windows, seven wrong-type args, the read path, every recipient/subject/body/html field kept,
replaced and set to `""`, a stored draft with quoted names and two To headers, one with real address groups (see below),
signature true/false with body, html, both, neither and a body that already has one, attachments left out, `[]`, one file,
an embedded image the HTML shows, APPEND refused/thrown/false, the second open refused, UIDVALIDITY changed, removeOne's
"removed", "flagged-deleted" and "not-flagged", `client.mailbox` put to false/null/undefined/an object without UIDVALIDITY,
and create_draft new, reply, forward, no Drafts folder, APPEND refused.
- the groups part (step 3): a stored draft with `To: Team: Ann <ann@example.com>, Bob <bob@example.com>;, Cy <cy@example.com>`
and `Cc: undisclosed-recipients:;`, updated with nothing given and with only a new subject: 2 cases, 12 comparisons, 0
differences, and a check run against the old module holds in both — the one draft left under that subject lists Ann, Bob and
Cy in order, lists no Cc address, and is still flagged `\Draft`.
- `mutants.mjs` (a broken copy of `drafts.ts` against the base over all 13 parts): **9 of 9 caught** — no-`\Draft`-check (failA),
swapped `new_uid`/`old_uid` (args), a changed `\Deleted` sentence (failB), the UIDVALIDITY comparison dropped (validity),
"unknown" read as "removed" (failB), every stored attachment kept (attachments, 4), the `partial` flag dropped (failA),
`folder` moved before `updated` in the result (args, 1), and `keptAddresses` skipping a group (`if (a.group) continue;`,
caught in the groups part, 2). The last two are the ones the step-2 proof could not see: a result whose keys are in another
order and a group member dropped out of a kept recipient.
- `npm test`: 766 tests, 762 pass, 0 fail, 4 skipped (Windows-only), as on the base; the CI `dist` job's form
(`IMAP_MCP_ENTRY=dist/index.js`, the five startup tests): 207 tests, 204 pass, 0 fail, 3 skipped.
- `npx tsc --noEmit` clean, `npm run lint` 0 problems, `npm run format:check` clean, `npm run build` clean.

## Review

### B55 review (PR #68), step 1

omp on 4e964bc: no defect, four low findings.

| Finding | Outcome |
| ------- | ------- |
| 1. `create_draft`'s `@return` puts `draftFromArgs` and `checkMessageSize` before connecting | Fixed: it now follows the handler — before connecting `forwardOptions`, then `outboxAttachments`; after connecting `draftFromArgs` (its switches, the original it reads, then `mailFromArgs`' fields), `requireSpecialFolder`, `buildRaw`, `checkMessageSize`, the APPEND. |
| 2. The "every argument is checked before anything is read" claim is stronger than the code | Fixed: `draftHandlers`' and `update_draft`'s comments now say nothing is saved or changed before every check, and name what is checked after connecting and reading (update_draft's `subject`, `to`, `cc`, `bcc`; the message's fields for a reply or a forward); `update_draft`'s `@return` names that refusal too. `list_drafts`' unclear `@param` was rewritten, and its `@return` had omitted the pre-connect refusals. |
| 3. `uidValidityOf`'s TSDoc lacks `@param` / `@return` | Fixed: both tags added in the other helpers' multi-line form; the comment's own facts kept. |
| 4. Module-private types are not grouped at the top of the file | Fixed: all 11 types moved into one block after the imports, in the order they are used; the constants and the two helpers were moved below them unchanged. |
| Found by this step (item 5): `UpdatedDraftMail`'s comment calls `text` and `html` "optional fields", and `create_draft`'s inline comment says `outboxAttachments` runs "before anything else" | Fixed: only `headers` and `attachments` are optional (`text` is always given, `html` is undefined when the draft has none), and the inline comment now says the files are read before connecting, which `forwardOptions` is not. |

### B55 review (PR #68), fix check 1

omp on b770058: confirmed, no defect; the running code is identical to 4e964bc's.

#### Leftover nits (fix check 1)

All in `src/lib/tools/drafts.ts`, comments only:

- `UpdatedDraftMail` (74–80): says only `headers` and `attachments` are set after the message is made, but the signature block
  also replaces `text` and `html`.
- `create_draft`'s `@return` (356–358): "leaves nothing saved" is certain only when the server refuses the APPEND; on a lost
  connection the draft may have been saved.
- `list_drafts` (298–303): `previews: null` counts as not given; it is not refused.
- `update_draft`'s `@return` (407–411): leaves out that `body`, `html` and a `signature` that isn't a boolean are also refused before
  connecting.
