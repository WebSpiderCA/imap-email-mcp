# B33: Convert `messageIds` to TypeScript (D37)

## Goal

Convert `src/lib/messageIds.js` (44 lines) to `src/lib/messageIds.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b33-convert-message-ids` off `b32-convert-validation`,
against `b32-convert-validation`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `./format`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/messageIds.js src/lib/messageIds.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./messageIds.js` / `../messageIds.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b32-convert-validation:src/lib/messageIds.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b32-convert-validation`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/messageIds.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B33 Status cell.

## Step 0

Checked against `b32-convert-validation` at 433fbdf on 2026-12-16 (Windows, Node 22.22.3). The spec matches the code:
44 lines (the plan's table says 40), one local import (`./format.ts`, already converted), five exports, all functions
(`extractMessageIds`, `replyableId`, `firstId`, `messageIdOf`, `copyShape`); `MAX_REPLY_ID_BYTES` is module-private.

**Import form:** `git grep -n "messageIds\.js" -- src test` listed 6 importers before (`compose`, `search`, `send`,
`thread`, and `tools/drafts` through `../messageIds.js`; `test/thread.test.js` through `../src/lib/messageIds.js`) and
none after; each now names `messageIds.ts`. `dist/lib/messageIds.js` imports `./format.js`, and the five importers in
`dist/` import `./messageIds.js` (`../messageIds.js`). No comment, README line or type in `src/types/index.ts` named
the file.

**No type added to `src/types/index.ts`.** One module-private type at the top of `messageIds.ts`: `Fetched`,
`Pick<FetchMessageObject, "envelope">` (imapflow's own type, imported with `import type`), the one field
`messageIdOf` and `copyShape` read. search.js, send.js and thread.js pass imapflow's fetched rows, which it takes as
they are; an object with only an envelope fits it too. imapflow's `MessageEnvelopeObject` types `messageId` as
`string | undefined`, `from` as `MessageAddressObject[] | undefined` and `date` as `Date | string | undefined`, which
`formatAddresses` and `isoDate` (format.ts) take unchanged. `messageIdOf`'s `String(…).trim()` is kept as written.

**Header values are `unknown`.** `extractMessageIds` and `firstId` take `value: unknown`: their callers pass
imapflow's envelope strings, a header Buffer's text, a joined list, and mailparser's `inReplyTo`, `references` (text or
a list) and `headers.get("in-reply-to")`, which arrive untyped (the project has no mailparser types), and the code reads
any value (`!value`, `Array.isArray`, `String`). `Array.isArray` is the only narrowing, as before. `replyableId` takes
a `string` (its callers filter `extractMessageIds`' result, and the tests pass literals; `Buffer.byteLength` throws on
a number or nothing). Results: `string[]`, `boolean`, `string | undefined` (none found), `string` (`''` without an
ID), `string`.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b33/probe.ts`, not committed) uses each export as
its callers do today, with the types they hold: compose.js's References text and `(msg.envelope || {}).messageId`;
send.js's mailparser values and its fetched rows compared with `===`; thread.js's text, joined list, `[0] ?? ""`,
`message_id`/`in_reply_to` from the envelope and its `Map` of shapes; drafts.js's mailparser `references` filtered and
joined; the test's literal. `tsc` passes, and nine `@ts-expect-error` lines prove the types refuse what the code can't
take or doesn't give: `replyableId(undefined)` and `replyableId(5)`, `firstId(…).length` unnarrowed,
`extractMessageIds`' result as numbers, `messageIdOf(undefined)`, `copyShape(null)`, a numeric Message-ID, a From given
as text, and `messageIdOf`'s result as `undefined`. (A copy with one `@ts-expect-error` removed fails `tsc`, so the
probe is checked.)

**No library type needed narrowing, no `any`, no `no-explicit-any` warning.** TSDoc: the long comment that sat on
`MAX_REPLY_ID_BYTES` describes `replyableId`, so it moved onto `replyableId` (every fact kept, the constant named in it)
and the constant has its own one-line comment; `extractMessageIds`, which had none, has one. No logic moved.

**Found and left as it is:** no bug. Two facts the TSDoc now states, both as today and unreachable from a header:
`extractMessageIds` throws TypeError for a value `String` can't convert (`Object.create(null)`, or an array holding
one), and `firstId`'s old one-line comment names only the 900-byte rule, though it also drops IDs with a control or
format character (it uses `replyableId`); its TSDoc says "none that replyableId passes".

**No behaviour change:** the exported names, from `.run/tmp/b33/compare.mjs` importing `git show
b32-convert-validation:src/lib/messageIds.js` (its `./format.ts` import pointed at `src/lib/format.ts`) and
`messageIds.ts` through Node's type stripping, are the five above before and after, each with the same `name` and
`length`. The script compares **262 results, all identical** (the value returned, or the error's class and message):
`extractMessageIds` and `firstId` on 82 values (the 44 IDs among them), `replyableId` on the 44 IDs and 6 non-strings, `messageIdOf` and
`copyShape` on 24 messages. Hostile IDs: at 899, 900 and 901 bytes in ASCII, two-byte and four-byte characters, and
100,000 bytes; bidi overrides and isolates (U+202E, U+2066, U+061C), zero-width and BOM (U+200B, U+FEFF), soft hyphen,
a tag character; C0 and C1 controls (NUL, BEL, ESC, DEL, U+0085, U+009F); CR LF, tab, NBSP, U+2028 and U+3000 inside an
ID; lone surrogates; quotes and backslashes; `<>`, nested and unbalanced brackets, adjacent and repeated IDs, folded
References text, 5,000 IDs in one value. Other values: nothing, null, 0, -0, NaN, booleans, numbers, a BigInt, a
Symbol, arrays (empty, with null entries, nested, of numbers, of objects), objects with `toString` (one that throws),
`Object.create(null)` (TypeError, both), a Date, a Buffer, a boxed string, a function. Messages: no envelope,
`envelope: null`, empty, white-space and padded Message-IDs, numeric, list and object Message-IDs, display names that
need quoting, an RFC 5322 group, invalid and text dates, a null subject, `from` as text or `[null]`, and `null`,
`undefined` and `5` as the message (TypeError, both). A mutant (`.run/tmp/b33/mutant.ts`: 899 bytes, `\p{Cf}` dropped,
no trim) shows 24 differences, so the script sees a change. The built `dist/lib/messageIds.js` gives the same 262
results.

## Review

### B33 review (PR #45), step 1

omp review of 243efec: 2026-12-16 20:14:51 to 20:16:47 (about 2 minutes), 14 turns, 33,415 input, 6,349 output and
381,184 cache-read tokens, $0.0063; no flagged tool calls. No blocking or correctness finding; one documentation nit.

### B33 review (PR #45), step 2

| Finding | Outcome |
|---|---|
| `firstId`'s TSDoc doesn't say it throws TypeError for a value `String` can't convert, though it passes its value to `extractMessageIds` (the spec asks TSDoc to say what it throws) | Fixed: its `@return` now says so, as in `extractMessageIds`. Comment only, so no new test; `compare.mjs` still gives 262 identical results from `src` and `dist` |

### B33 review (PR #45), fix check 1

omp on 0f2872f, 2026-12-16 20:19:15 to 20:19:40, 7 turns, 5,776 input, 2,213 output and 111,104 cache-read tokens,
$0.0015; no flagged tool calls, every command within its allowlist. **Verdict: CONFIRMED.** The finding is fixed; no
new finding, no defect, no nit (its `tsc --noEmit` and `format:check` clean). Gate on 0f2872f in the main checkout:
766 tests (762 pass, 4 skipped), `tsc --noEmit`, `lint`, `format:check`, `build` clean, `npm audit --omit=dev` 0. CI on
0f2872f green (pull_request 49966546774).
