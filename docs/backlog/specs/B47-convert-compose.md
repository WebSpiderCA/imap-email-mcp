# B47: Convert `compose` to TypeScript (D37)

## Goal

Convert `src/lib/compose.js` (715 lines) to `src/lib/compose.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b47-convert-compose` off `b46-convert-move`,
against `b46-convert-move`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `./attachments`, `./constants`, `./errors`, `./format`, `./message`, `./messageIds`, `./messageParts`, `./signatureFile`, `./validation`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/compose.js src/lib/compose.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./compose.js` / `../compose.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b46-convert-move:src/lib/compose.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b46-convert-move`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/compose.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B47 Status cell.

## Step 0

Checked against `b46-convert-move` at 4b0966a on 2026-12-17 (Windows, Node 22.22.3, TypeScript 6.0.3, imapflow
2.12.4, mailparser 3.15.5, nodemailer 10.6.7). The spec matches the code: 715 lines (the plan's table says 664); nine
local imports (`./attachments`, `./constants`, `./errors`, `./format`, `./message`, `./messageIds`,
`./messageParts`, `./signatureFile`, `./validation`, all converted) and mailparser's `simpleParser`, nodemailer's
`MailComposer` and `addressparser`; 22 exports (`attachFiles`, `blockLine`, `buildRaw`, `checkMessageSize`,
`composeSignature`, `forwardContext`, `forwardOptions`, `fromOwner`, `htmlHasSignature`, `mailFromArgs`,
`MAX_FORWARDED_ATTACHMENTS`, `MAX_QUOTE_CHARS`, `oneMessageId`, `ownAddresses`, `ownSearchAddresses`,
`replyContext`, `replyGiven`, `replyOptions`, `signatureOption`, `storedSignatureBlocks`, `textHasSignature`,
`withSignature`), used by tools/common.js, tools/drafts.js, tools/send.js, search.js (`ownSearchAddresses`),
thread.js (`fromOwner`, `ownAddresses`), test/config.test.js (`ownAddresses`, by dynamic `import()`) and
test/send.test.js (`buildRaw`).

**Import form:** `git grep -nE "(^|[^.A-Za-z_])compose\.js\b" b46-convert-move -- src test scripts .github
eslint.config.js .prettierignore package.json tsconfig.json` listed 14 lines before: the 5 static imports
(search.js, thread.js, tools/common.js, tools/drafts.js, tools/send.js), test/send.test.js's import and
test/config.test.js's two dynamic `import()`s, and 6 comments (constants.ts 2, errors.ts, format.ts 2, thread.js).
After, it lists nothing: each names `compose.ts`. No `readFileSync` of the source, and no config or script names the
file, so the rename commit holds only the rename. The tests change only in those three import lines. README line 822
still says `compose.js`, as it names the modules converted before (README unchanged, as the spec says).
`dist/lib/compose.js` imports `./attachments.js` … `./validation.js`; `compose.d.ts` imports types from imapflow,
mailparser, `nodemailer/lib/mail-composer`, `../types/index.js`, `./attachments.js` (`outboxAttachments`, for the
files' type) and `./signatureFile.js` (`readSignature`, for the config's type) (fix-dts-imports: 37 paths in 20 of 31
`.d.ts` files; 34 in 19 on the base). No `dist/` `.js` or `.d.ts` imports a `.ts` path (CI's grep, run here); `node
dist/index.js` starts.

**No type added to `src/types/index.ts`.** Module-private types at the top of `compose.ts`, written from what the
code returns and its callers pass: derived ones (`OutboxFiles` = `ReturnType<typeof outboxAttachments>`,
`MessageParts`, `BodyPart`, `PartAttachment` from messageParts' result, `FetchedAttachment` from fetchAttachment's,
`SignatureConfig` = readSignature's parameter), `OwnConfig` (`from`, `smtp.user`, `imap.user` of AccountConfig),
`ComposeConfig`, `ErrorFields`, `Recipient` (`{ name, address }`), `Recipients` (`string | Recipient[]`: the
caller's text, or structured), `QuotedText`, `ReplyTarget` (UIDVALIDITY a `bigint`, as imapflow gives it),
`ReplyContextOptions`, `ReplyContext`, `ForwardOptions`, `ForwardContextOptions`, `ForwardedAttachment`,
`ForwardContext` (its date `Date | string | undefined`), `ForwardBlock`, `ReplyRecipients`,
`ReplyRecipientsOptions`, `MessageBody`, `Quote`, `SignatureBlocks`, `EscapedChar`, `ReplyFlags`, `ReplyOptions`,
`BuildOptions`, `ForwardedEntry` (`risky?: true`), `ReplyToDiffers` and `ComposedMail` (mailFromArgs' message: the
enumerable fields MailComposer and the SMTP send read, NO_CONTENT_ACCESS's two `true`s, `attachments` and `headers`
only when set, and the read-only, non-enumerable `forwardedAttachments` and `replyToDiffers`). When tools/common.js,
tools/drafts.js and tools/send.js are converted they derive what they need (`ReturnType<typeof mailFromArgs>`,
`Awaited<ReturnType<typeof replyContext>>`); common.js adds `replyToLatest` and `replyTarget` to the message then.

**Library types**, `import type`: imapflow's `ImapFlow` (as `Pick`s of the methods each function calls),
`FetchMessageObject`, `FetchQueryObject`, `MessageAddressObject`, `MessageEnvelopeObject` and
`MessageStructureObject`; mailparser's `ParsedMail`; nodemailer's `MailComposerAttachment` and
`MailComposerOptions` (buildRaw takes the latter, so a ComposedMail, a draft's message and the tests' objects all
fit). nodemailer's `addressparser` with `{ flatten: true }` gives `MailboxAddress[]`, whose address is always a
string. Where the types needed narrowing, each keeps today's results (the code-only diff below shows them as the only
runtime changes):
- **From B34: `body.encoding`, `body.size`, `a.size`.** `TRANSFER_ENCODINGS` is typed `ReadonlySet<string |
  undefined>`, so `.has(body.encoding)` type-checks with a missing encoding and answers false as before: no runtime
  change. `body.size > MAX_QUOTE_SOURCE_BYTES` is now `(body.size !== undefined && body.size > …)`: `undefined > n` was
  false. An attachment's `a.size` is read only by attachments.ts's `leastSize`, which takes `number | undefined`
  already (0 for a missing size): no change here. The comparison's structures without a size (`plainNoSize`,
  `noSizeAttach`) and mutant 1 below show it.
- **imapflow's `fetchOne` resolves `FetchMessageObject | false`**, and tsc refuses `row?.bodyParts` and
  `msg?.source` on `false` (TS2339). quotedText now reads `row && row.bodyParts ? … : undefined` and `if (!msg ||
  !msg.source)`, and the size tests `msg && msg.size !== undefined && msg.size > …` (a source without a size, also
  `msg.size !== undefined && …` below it): for every falsy row (`false`, `null`, `undefined`) `?.` and `&&` give the
  same falsy result, and a missing size was never over. The comparison's `false`, `null`, `undefined`, no-size,
  `null`-size and text-size fetch results and mutant 2 show it.
- **mailparser and imapflow addresses:** an envelope entry's `address` is optional, so envelopeAddresses' filter is a
  type predicate, `(a): a is MessageAddressObject & { address: string } => Boolean(a.address)` (it read
  `a.address`; filter coerces either to the same boolean). Mutant 3 (keeping "" addresses) shows the case is covered.
- **Type-only:** `const env: MessageEnvelopeObject = msg.envelope || {}` (twice), `const query: FetchQueryObject`,
  `let data: FetchedAttachment`, `const own: Set<string>`, `const out: ReplyFlags`, `const params: string[]`, the
  forwarded entry's return type `ForwardedEntry`, and `fwd?: ForwardContext` (mailFromArgs' length stays 5).

**Assertions, exactly four** (`.run/tmp/b47/assertions.mjs`, a TypeScript AST count), each erased to the expression it
wraps, so none is a runtime change: `parts as MessageParts` (forwardContext: with `attachments` the check above threw
when `parts` is null; tsc doesn't relate the two values), `ccList as string` (replyRecipients: the branch above
returned or threw for a list, so an explicit cc is text here), `c as EscapedChar` (escapeHtml: the pattern matches only
the five characters its table names) and `(err as ErrorFields).message` (composeSignature: readSignature throws
Errors; a caught value is unknown; read without `?.`, so a thrown null or undefined still throws TypeError, as
before). No `!`, no `satisfies`, no `any`, no `no-explicit-any` warning.

**TSDoc:** every export, helper, type and constant group, each fact of the old JSDoc kept (B12's CO6 quote reading,
B14's forward rules, D12/D19's refusal and its advice, D15's signature blocks, D21's per-message cap, R2.2's SE4,
SE8, CS1, CS2, CS3, CS5, CS7 and CO9, 2.1.1's CO9, CO10 and CS4, B25's target and unanswered, RFC 2045 §2.8, RFC 2046,
RFC 5322 §3.6.4); added for every parameter and result, and for reSubject and escapeHtml, which had none. What each
throws or rejects, every claim run (`.run/tmp/b47/claims.mjs`, 24 claims, holding for src, dist and the base's file):
checkMessageSize's InputError (files or forwarded attachments over MAX_SEND_BYTES only); buildRaw rejects, never
throws, for a file path or URL; replyContext's InputError and imapflow's errors; quotedText's "" and undefined and
its sizes; oneMessageId; forwardOptions' eleven refusals; forwardContext's three InputErrors; forwardedAttachments'
six refusals and imapflow's error; fitsEightBit's 998/999-byte, NUL and bare-CR rules; ownAddresses; fromOwner;
replyRecipients' refusals and the Cc that moves to To; signatureOption; composeSignature's message (naming no path);
withSignature; storedSignatureBlocks (the block runs to the end, past a forwarded block); the two has-signature
tests; replyGiven and replyOptions' order; blockLine; mailFromArgs' refusals, one-line fields, quote, non-enumerable
fields; attachFiles.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b47/probe/probe.ts`, not committed) uses every
export as tools/common.js (draftFromArgs, latestCheck's blockLine, the descriptions' constants), tools/drafts.js
(create_draft; update_draft's signature check on a `ParsedMail`), tools/send.js (send_email, smtpClient.ts's
`sendMessage` taking the ComposedMail), search.js, thread.js and the tests do, on withImap's `ImapFlow`; `tsc`
passes, and 24 `@ts-expect-error` lines hold (a text UID; no `quote`; clients without fetchOne or download; no budget;
forwardOptions' null; a numeric folder; buildRaw without keepBcc; raw as text; a forward's date, a reply's From and
text as always set; uidValidity as a number; a numeric signature; htmlHasSignature with null; a stored block as always
set; mailFromArgs without options; assigning forwardedAttachments; `risky` as false; `to` as always text;
`reply_all` on replyOptions' result; ownAddresses indexed; fromOwner without the owner's set; MAX_QUOTE_CHARS as text).
A copy with the first one removed fails `tsc`.

**Found and left as it is:** no bug. B37's repeated To/Cc/Bcc finding does not reach this module: replies and
forwards read imapflow's envelope (the server's parse), and storedSignatureBlocks reads only a draft's text and HTML.
A reply's subject taken from the original's envelope is not put through oneLine (mailFromArgs does that only for the
caller's subject), but nodemailer writes every CR and LF in a header value as a space, so the comparison's encoded
`Hi\r\nBcc: …` subjects stay one header line.

**No behaviour change:** the code-only diff (`.run/tmp/b47/codediff.mjs`, B40's: both files through `ts.transpileModule` with
comments removed, then Prettier) differs only in the narrowings above (quotedText's five tests, envelopeAddresses'
`Boolean(a.address)`) and the layout of replyContext's query. The exported names (`.run/tmp/b47/exports.mjs`: each
function's name, length and kind, async included, and both constants' values) are the 22 above, identical for the
base's file, `src/lib/compose.ts` through Node's type stripping and the built `dist/lib/compose.js`. Two scripts
import `git show b46-convert-move:src/lib/compose.js` (its local imports pointed at the same `src/lib/*.ts`) twice
(a run against itself, to show the cases are deterministic), the new module and the built one, and compare each
result (the value with undefined, -0, NaN, Maps, Sets, Buffers by hash and non-enumerable keys kept apart, or the
error's class, message and own fields; a Date made during the call as "now"):
- **Scripted, `.run/tmp/b47/compare.mjs`: 108,291 cases, 433,164 results, all identical.** mailFromArgs for 18
  reply contexts (plain, only the owner's addresses with and without others in To/Cc, a Reply-To that differs and one
  that differs only in case, none at all, no quote, an empty cut text, 60,000 characters, an astral character at the
  50,000 bound, exactly 50,000, hostile names (CR/LF and `Bcc:`, `"Boss <boss@co>, Eve"`, bidi overrides), no date
  or From, only a Cc left, `RE:`, blank and bidi subjects) × 6 forward contexts × 6 configs (EMAIL_FROM with a
  group, an `@` in a quoted name, a no-break space; logins that aren't addresses; signature files LF, CRLF, BOM,
  missing, relative) × reply_all, each with seeded random arguments drawn from to, cc, bcc, subject, body, html and
  signature values (blank, header injection with CR/LF and NUL, `<`, `,` and `@` in display names, bidi and
  U+2028, a 2,000-character subject, a 300 KB body, non-text values, `{ path }` and `{ href }`), plus every pairing
  with six fixed argument sets and 5 MiB and 2 MiB bodies with quotes at the bounds; each message is then attached
  files from outbox/ (none, [], one), size-checked, and built with the module's own buildRaw both ways: **13,572 raw
  messages** compared byte for byte (sha-256 of the normalised bytes, and their head), normalising only the top Date
  and Message-ID and MailComposer's boundary values. buildRaw on 16 hostile messages × keepBcc (header injection in
  subject, To and Bcc; names with `<`, `,`, `@`; NUL and bidi; file and URL content; an .eml with a 2,000-byte
  line; a prepared header; a 1 MiB body with the access switches set false; `raw`); checkMessageSize at, under and
  over MAX_SEND_BYTES × 5 file lists × 6 forwarded counts; oneMessageId and blockLine on 21 values; 20,000 seeded
  argument sets (deduplicated) for forwardOptions, replyOptions, replyGiven and signatureOption, and inherited
  arguments; ownAddresses, ownSearchAddresses and fromOwner (8 envelopes) for each config; composeSignature on 13
  signature configs (unset, "", LF, CRLF, BOM, empty, over 10 KB, not UTF-8, missing, a directory, relative, inside
  ATTACHMENT_DIR, inside another account's) and null; withSignature, textHasSignature, htmlHasSignature and
  storedSignatureBlocks on 11 texts × 6 HTMLs × 7 signatures (forwarded drafts with the sender's own `-- `). Then
  replyContext (9,000 seeded cases, deduplicated) and forwardContext (9,000) on a fake ImapFlow that records every
  call and flags any FETCH or download that isn't one UID with `uid: true` and any folder opened read-write: 4 open
  outcomes, 8 envelopes (missing, empty, addresses without `address`, a text and an invalid Date, a 950-byte and a
  double Message-ID, only the owner's), 7 References headers (Outlook's commas and folding, 30 IDs, a 950-byte ID,
  lower case), 18 structures (none, sizes missing and over 2 MiB, flowed, HTML only, alternative, attachment only,
  part numbers `1.0` and `TEXT`, an unknown encoding and a quoted charset, every attachment kind, 100 and 101
  attachments, part 0, 40 MiB, no size), 13 text-part results (`false`, `null`, no map, an empty map, at and one
  over the 2 MiB cap, base64, QP HTML, flowed, garbage, a rejection), 12 source results (sizes missing, null, text and
  over; no source; `false`; `undefined`; a rejection), 8 download behaviours (an encoding mismatch, null, no
  content, an empty part, a rejection, 600 KB parts against budgets down to 0), message sizes at and over
  MAX_READ_BYTES, as text and NaN; each context then composed and built as above. **Not one forbidden form** in any
  module's run.
- **Mock server, `.run/tmp/b47/server.mjs` (the real imapflow, the tests' hoodiecrow on 127.0.0.1): 98 cases, 392
  results, all identical.** 15 real messages (Reply-To with Outlook-style References, QP latin-1 and HTML, HTML only,
  every attachment kind, a text part over 2 MiB, only the owner's addresses, an unparsable Date, 101 attachments,
  encoded CR/LF and bidi in names and subject and a name holding `<`, `,` and `@`, format=flowed DelSp, base64
  UTF-8, attachment only, 30 References and a 950-byte Message-ID, 60,000 characters with an astral character at the
  bound, a sender's `-- ` line) and a missing UID: replyContext with and without quote (each built twice, 228 raw
  messages compared) and forwardContext four ways (attachments with the full cap, with outbox files, a 200-byte
  budget, none); of the 96, 86 succeed, 2 refuse the missing UID to reply and 4 to forward, 3 refuse 101 attachments
  and 1 the budget; a missing folder for each. All 1,148 commands the server got were EXAMINE and BODY.PEEK fetches:
  no SELECT, STORE, EXPUNGE, APPEND or FETCH without PEEK.

Mutants show the scripts see a change (each against the base; scripted / server differences): a text part's missing
size counted as over the cap, 339 / 0; a source's missing size counted as over, 142 / 0; envelope entries with an
empty address kept, 1,340 / 0; blockLine keeping U+202A-U+202E, 1,277 / 4; a computed reply no longer dropping the
owner's addresses, 1,232 / 28. `npm test`: 766 tests, 762 pass, 4 skipped, as on the base; the startup tests against
`dist/index.js`: 207, 204 pass, 3 skipped.

## Review

### B47 review (PR #59), step 1

omp (DeepSeek V4.1 Flash) on 627666c, 2026-12-17 08:25:45 to 08:31:54; 95,115 input, 26,721 output and 3,614,848
cache-read tokens; $0.0278; 45 turns, every command within its allowlist (one flagged call, the review file's own
write; one probe script, `.run/tmp/codediff.mjs`, importing only typescript and prettier and writing only under
`.run/tmp/`; no connection other than the test suite's own local servers). **Verdict: APPROVED** (no defect; two
documentation nits). Its own code-only diff (both files through `ts.transpileModule` without comments, then Prettier)
shows only quotedText's five narrowings, envelopeAddresses' `Boolean(a.address)` and the layout of replyContext's
query, each giving today's result for a `false`, `null` or `undefined` row and a missing or `null` size; the four
assertions erased; every importer naming `compose.ts`; `ComposedMail` fitting nodemailer 10.6.7's options. Its checks:
`format:check`, `lint`, `tsc --noEmit`, `build` (fix-dts-imports: 37 paths in 20 of 31 files; no built file imports
a `.ts` path), `node --check dist/lib/compose.js`, `npm test` (766: 762 pass, 4 skipped) and `test/entry.test.js`
against `dist/index.js`, all clean. The review stage checked too: blockLine's class reads
`؜‎‏‪-‮⁦-⁩` as escapes (the only non-ASCII characters in the file are `§` in
comments); buildRaw still builds only with MailComposer; recipients and the quoted original are unchanged.

| Finding | Outcome |
| --- | --- |
| 1. checkMessageSize (`void`) has `@return Nothing. Throws InputError …`; AGENTS.md: leave out `@return` for plain `void` (nit) | Fixed: the throw sentence moved into the description, `@return` removed |
| 2. quotedText's `@return` says the text is undefined only "without a structure"; it is also undefined when the body text part's number fails PART_NUMBER (`TEXT`, `1.0`) and the source FETCH gives no source (nit) | Fixed: the `@return` names both ways the whole source is read |

Both are comment-only changes (no code line differs), so the comparison and the tests need no rerun beyond the gate.

### B47 review (PR #59), fix check 1

omp on dc80e98, 2026-12-17 08:34:47 to 08:35:53 (66 s); 12 turns, 24,789 input, 3,924 output (1,472 reasoning) and
374,272 cache-read tokens; $0.0047; every command within its allowlist (read-only git and text tools, format:check,
lint and tsc; it wrote only its review file, ran no probe and opened no connection). It checked both TSDoc changes
against the code and PART_NUMBER's pattern and found dc80e98 changes only those two comments and the spec. **Verdict:
CONFIRMED**: both findings fixed; no new finding, no defect and no failing gate.


**From B34 (PR #46):** imapflow's and mailparser's own types (now used by `messageParts.ts`) allow `body.encoding`, `body.size` and an attachment's `a.size` to be undefined; where this module reads them, narrow explicitly in a way that keeps today's behaviour for a missing value, and show it in the comparison.
