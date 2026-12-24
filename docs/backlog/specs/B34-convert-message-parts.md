# B34: Convert `messageParts` to TypeScript (D37)

## Goal

Convert `src/lib/messageParts.js` (417 lines) to `src/lib/messageParts.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b34-convert-message-parts` off `b33-convert-message-ids`,
against `b33-convert-message-ids`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `./format`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/messageParts.js src/lib/messageParts.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./messageParts.js` / `../messageParts.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b33-convert-message-ids:src/lib/messageParts.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b33-convert-message-ids`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/messageParts.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B34 Status cell.

## Step 0

Checked against `b33-convert-message-ids` at 0f2a9c2 on 2026-12-16 (Windows, Node 22.22.3). The spec matches the
code: 417 lines (the plan's table says 402), one local import (`./format.ts`, already converted) and one of imapflow's
(`imapflow/lib/tools.js`: `mergeFetchRows`, `packMessageRange`, typed by imapflow's own declarations), 13 exports:
three constants (`PREVIEW_CHARS`, `PART_NUMBER`, `CHARSET`) and ten functions (`fetchByUid`, `messageParts`,
`notAttachment`, `hasAttachments`, `decodedSize`, `attachmentList`, `previewText`, `fetchPreviews`, `htmlLinks`,
`shownInHtml`); `PREVIEW_BYTES`, `SIGNATURE_TYPES`, `NAMED_ENTITIES`, `HTML_ATTRIBUTE`, `STYLE_CLOSE` and the decoders
are module-private.

**Import form:** `git grep -n "messageParts\.js" -- src test` listed 12 importers before (`attachments`, `compose`,
`message`, `search`, `send`, `thread`; `tools/attachments`, `tools/common`, `tools/drafts` through `../messageParts.js`;
`test/attachments.test.js` once and `test/read.test.js` twice through `../src/lib/messageParts.js`) and none after;
each now names `messageParts.ts`. `dist/lib/messageParts.js` imports `./format.js` and `imapflow/lib/tools.js`; the
nine importers in `dist/` import `./messageParts.js` (`../messageParts.js`). **One config line named the file:**
`eslint.config.js`'s `no-control-regex` exception (the preview's control-character class) listed
`src/lib/messageParts.js`; it now lists `.ts`, in the rename commit (the pre-commit hook's ESLint refused the renamed
file without it). README's module list still says `messageParts.js`, as it still says `validation.js` (README
unchanged).

**No type added to `src/types/index.ts`.** Module-private types at the top of `messageParts.ts`, written from what the
code returns: `BodyPart` (a body leaf: `part`, `type`, `encoding` and `charset` always present, `string | undefined`;
`size?` and `flowed?: true | "delsp"`), `PartAttachment` (an attachments entry: `filename`, `size`, `encoding`,
`disposition` present but possibly undefined, `embedded: boolean`, `charset?`, `body_part?: true`, `signature?:
true`), `MessageParts` (`text`/`html` `BodyPart | null`, `attachments`), `PreviewBody` (`type`, with `encoding` and
`charset` optional, as the tests pass them), `ParsedAttachment`, `ParsedListing` and `ListedAttachment`
(attachmentList's two shapes: `ParsedListing[] | ListedAttachment[]`, so only the structure's list has `index`),
`CidAttachment` (`{ cid?: string | undefined }`, what shownInHtml reads of keptAttachments' entries), `FetchClient`
(`Pick<ImapFlow, "fetchAll">`) and `AttributeEntity`. compose, attachments, search and tools/attachments read these
shapes but name none of them; when they are converted they derive them (`ReturnType<typeof messageParts>`, AGENTS.md).
The honest types will ask those conversions to narrow: compose.js's `TRANSFER_ENCODINGS.has(body.encoding)` and
`body.size > MAX_QUOTE_SOURCE_BYTES`, attachments.js's `Math.ceil(a.size / 3)`, read values that can be undefined.

**Library types:** imapflow's `MessageStructureObject`, `FetchMessageObject`, `FetchQueryObject` and `ImapFlow`, and
mailparser 3.15.5's own `Attachment` (mailparser now ships declarations), all `import type`. messageParts and
attachmentList take `MessageStructureObject | undefined` (fetchPreviews and message.js pass `bodyStructure`, which
may be missing); fetchByUid takes `readonly number[]` and a `FetchQueryObject` and resolves to `FetchMessageObject[]`;
fetchPreviews takes `Pick<FetchMessageObject, "uid" | "bodyStructure">[]` and resolves to `Map<number, string>`;
shownInHtml's `html` is `unknown` (it checks `typeof html`). The structure is the sender's: imapflow's parser sets
`type` always, every parameter value as a string (`libmime.decodeWords`) and `size` as a number, and bounds nesting to
100 levels (`MAX_NODE_DEPTH`) and part-number cost to 4,000,000; messageParts' own runtime checks (`!node || typeof
node !== "object"`, `String(...)` on type, disposition and encoding, `typeof … === "string"` on the attachment
charset, the CHARSET test) are all kept, so a hand-made or malformed structure behaves as before. Index signatures
read as `string | undefined` (`noUncheckedIndexedAccess`).

**Narrowing without changing a result** (type-checker aids; the code-only diff below shows them as the only runtime
change):
- `isSafeInteger` and `isFiniteNumber`, module-private type guards making the same `Number.isSafeInteger` /
  `Number.isFinite` call, so a size that passed reads as a number (the body leaf's size; decodedSize).
- `!` only right after a `has()`/`set()` that guarantees the value (fetchByUid's and fetchPreviews' maps, AGENTS.md).
- Four `as string` assertions with a comment: a capture group the pattern always fills (HTML_ATTRIBUTE's name;
  `hex` when `dec` (decodeEntities) or `ch` (decodeCssEscapes) isn't set) and `html[j]` under `j < html.length`;
  one `as AttributeEntity` where the pattern
  matched one of the five names. `NAMED_ENTITIES` is `Record<string, string>`; decodeCharset's decoder is
  `InstanceType<typeof TextDecoder>` (Node's global; the project has no DOM types).

**No `any`, no `no-explicit-any` warning.** TSDoc: every export and helper has one, with each fact of the old JSDoc
kept (messageParts' long "Returns …" paragraph is its `@return`), what each throws, and the untrusted-content rule;
the constant groups (`NAMED_ENTITIES`) have a comment. No logic moved.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b34/probe.ts`, not committed) uses each export
as its callers do today, with the types they hold: search.js's has_attachments, scan batch, `LIST_FETCH` literal,
sort and previews; thread.js's sizes, capped sources and previews of `FetchMessageObject`s; send.js's envelopes;
message.js's `attachmentList(msg.bodyStructure, parsed.attachments)` with mailparser's `ParsedMail`; compose.js's body
leaf (charset, flowed, size) and forwarded attachments; attachments.js's decodedSize and CHARSET; tools/attachments'
index; tools/common's PREVIEW_CHARS; tools/drafts' keptAttachments entries and any `html`; the tests' literals. `tsc`
passes, and sixteen `@ts-expect-error` lines hold (a type string as the structure, `text.part` unnarrowed, an
attachment's size or charset as always set, `flowed === "yes"`, string UIDs, a client without fetchAll, text instead
of bytes, a preview body without type, `htmlLinks(undefined)`, a numeric cid, decodedSize as always a number,
`index` on the structure-less list, a preview map entry as always set, `notAttachment({})`, a message without uid).
A copy with the first one removed fails `tsc`.

**Found and left as it is (for its own item; D50: no fix in a conversion):** previewText's entity decoding
(`entityText`) looks names up in a plain object literal, so `&constructor;` (in any case: the name is lower-cased)
finds `Object.prototype.constructor` instead of `undefined`, and a preview of a message whose HTML holds it shows
"function Object() { [native code] }" where the reference should be left as written. Harmless (the text is only shown)
but wrong; the fix is a `Map` or `Object.hasOwn`. No other prototype name is reachable (`[a-zA-Z]+` admits no `_`, and
the others are camelCase). Also as today, TSDoc now says so: messageParts throws TypeError for a hand-made structure
whose type can't be made a string or whose childNodes can't be iterated, and RangeError past the stack (200,000 levels),
which imapflow's 100-level bound keeps out of reach.

**No behaviour change:** a code-only diff (`.run/tmp/b34/codediff.mjs`: both files through `ts.transpileModule` with
comments removed, then Prettier) differs only in the two guard wrappers. The exported names, from
`.run/tmp/b34/compare.mjs` importing `git show b33-convert-message-ids:src/lib/messageParts.js` (its `./format.ts`
import pointed at `src/lib/format.ts`) and `messageParts.ts` through Node's type stripping, are the 13 above before and
after (functions with the same name, length and kind, async included; regexps with the same source and flags;
`PREVIEW_CHARS` 160). The script compares **233,877 results, all identical** (the value, with Maps, Sets, Buffers,
undefined, NaN and key order kept, or the error's class and message; for the async exports also every fetchAll call's
range, query and options): messageParts and attachmentList on 449 structures (null, scalars, arrays; upper-case,
missing, numeric, throwing and Symbol types; childNodes null, a string, a number, holding nulls; multipart/related and
signed nesting; dispositions in any case; filenames empty, `0` and path-like; sizes NaN, ±Infinity, 2^53, fractional,
negative and text; charsets non-string, 40 and 41 characters, with CR LF; a JSON `__proto__`; chains 100, 2,000 and
200,000 deep (RangeError, both); 20,000 leaves wide; 300 × 300; 400 seeded random malformed trees), attachmentList with
10 mailparser lists; notAttachment and decodedSize on 114,278 entries; previewText on 68 buffers × 19 bodies (QP and
base64 cut mid-escape, unknown/blank/numeric/multibyte charsets, entities including `&constructor;`, unclosed
comments, scripts and tags, bidi and zero-width characters, 4,096 random bytes, astral text past 160 code points);
htmlLinks on 2,037 HTML strings (hand-made hostile ones, 5,000 nested parentheses, 20,000 open tags, 2,000 seeded fuzz
strings); shownInHtml on 675 pairs; fetchByUid with a scripted client on 288 cases (unsolicited, UID-less, null, split
and duplicated rows, 3,000 rows for 1,500 UIDs, a rejecting and a throwing fetchAll) and fetchPreviews on 12. A mutant
(`.run/tmp/b34/mutant.ts`: size `> 0`, no pgp-signature, PREVIEW_BYTES 4095, `<img/src` dropped, CHARSET 40) shows 55
differences, so the script sees a change. The built `dist/lib/messageParts.js` gives the same 233,877 results.

## Review

### B34 review (PR #46), step 1

omp (DeepSeek V4.1 Flash) on 2d80dad, 2026-12-16 20:44:22 to 20:48:53; 76,672 input, 23,523 output and 1,858,176
cache-read tokens; $0.0199; 28 turns, no flagged tool calls, every command within its allowlist. Verdict: no blocking
findings; one minor documentation finding and one nit.

### B34 review (PR #46), step 2

| Finding | Outcome |
|---|---|
| Minor: `messageParts`' TSDoc names the TypeError but not the RangeError a hand-made structure nested past the stack throws, though Step 0 says TSDoc records it | Fixed: the `@return` note names the RangeError (about 200,000 levels); attachmentList's "Throws as messageParts does" covers it |
| Nit: Step 0 says three `as string` assertions and the PR body four `as` assertions; the code has four `as string` (`m[1]`, `html[j]`, `hex` in decodeEntities and in decodeCssEscapes) and one `as AttributeEntity` | Fixed: Step 0 and the PR body give the right count |

### B34 review (PR #46), fix check 1

omp on 013e515, 2026-12-16 20:51:18 to 20:52:25, 11 turns, 12,951 input, 5,871 output and 233,216 cache-read tokens,
$0.0037; no flagged tool calls, every command within its allowlist. **Verdict: CONFIRMED.** Both findings are fixed;
no new finding, no defect, no nit (its `format:check`, `lint` and `tsc --noEmit` clean). Gate on 013e515 in the main
checkout: 766 tests (762 pass, 4 skipped), `tsc --noEmit`, `lint`, `format:check`, `build` clean, `npm audit
--omit=dev` 0. CI on 013e515 green (pull_request 49970935163, push 49970933131).
