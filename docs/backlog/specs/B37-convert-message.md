# B37: Convert `message` to TypeScript (D37)

## Goal

Convert `src/lib/message.js` (118 lines) to `src/lib/message.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b37-convert-message` off `b36-convert-compact`,
against `b36-convert-compact`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `./errors`, `./format`, `./messageParts`, `./trim`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/message.js src/lib/message.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./message.js` / `../message.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b36-convert-compact:src/lib/message.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b36-convert-compact`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/message.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B37 Status cell.

## Step 0

Checked against `b36-convert-compact` at a7428c2 on 2026-12-16 (Windows, Node 22.22.3). The spec matches the code: 118
lines (the plan's table says 106), four local imports (`./errors.ts`, `./format.ts`, `./messageParts.ts`, `./trim.ts`,
all converted) and mailparser's `simpleParser`, five exports: `MAX_READ_BYTES` (50 MiB), `MAX_READ_MIB` ("50 MiB"),
`messageText`, `readMessage` and `publicMessage`; `textWindow` and `addWindow` are module-private.

**Import form:** `git grep -n "message\.js" -- . ':!docs/backlog'` listed 5 importers before (`compose.js` and
`thread.js` through `./message.js`; `tools/common.js`, `tools/drafts.js` and `tools/read.js` through `../message.js`)
and README's module list; after, it lists only README (unchanged, as B34 left `messageParts.js` there). Each importer
now names `message.ts`. No test imports the module. **No config names the file** (not `eslint.config.js`,
`package.json`, the workflows), so the rename commit holds only the rename. `dist/lib/message.js` imports
`./errors.js`, `./format.js`, `./messageParts.js`, `./trim.js`; `fix-dts-imports` now rewrites 8 paths in 5 of 31
`.d.ts` files (6 in 4 on the base): `message.d.ts`'s imports of `messageParts` and `trim` (for the result types it
derives from them). No `dist/` `.js` or `.d.ts` names a `.ts` path.

**No type added to `src/types/index.ts`.** Module-private types at the top of `message.ts`, written from what the
code returns and its three callers pass: `ReadClient` (`Pick<ImapFlow, "mailboxOpen" | "fetchOne">`), `TrimFields`
(`ReturnType<typeof trimFields>`, derived: trim.ts doesn't export it), `NoTrimFields` (the `{}` messageText gives
untrimmed), `TextSource` (`Pick<ParsedMail, "text" | "subject">`, what messageText reads; thread.js passes a whole
`ParsedMail`), `MessageTextOptions`, `MessageText`, `TextWindow`, `WindowKey` (`"text" | "html"`), `WindowFields<K>`
(the `${K}_offset`, `_total_chars`, `_next_offset`, `_truncated` and `_past_end` fields, by template-literal keys),
`ReadOptions` (`maxChars` and `includeHtml` required, as all three callers pass them; the five defaulted ones
optional), `MessageHead`, `MessageBody`, `ReadMessage` and `PublicMessage` (`Omit<ReadMessage, "_raw">`). When
tools/read.js and tools/drafts.js are converted they derive the result (`Awaited<ReturnType<typeof readMessage>>`).

**Library types:** imapflow's `ImapFlow` and `FetchQueryObject` and mailparser's `ParsedMail` and `AddressObject`,
`import type`. Three places needed narrowing that keeps today's results (the code-only diff below shows them as the
only runtime changes):
- imapflow's `size` is `number | undefined`, which tsc refuses in `msg.size > MAX_READ_BYTES` (TS18048): it is now
  `(msg.size !== undefined && msg.size > MAX_READ_BYTES)`. `undefined > n` is false, so every value (null, NaN, text,
  BigInt, an object) gives what it gave.
- mailparser's `to`, `cc` and `bcc` are `AddressObject | AddressObject[]`: `parsed.to?.text` doesn't type-check on the
  union. A module-private `addressText` gives `Array.isArray(value) ? undefined : value?.text`: an array has no `text`,
  so the result is what it was (see the bug below).
- textWindow keeps its `typeof text !== "string"` branch (now marked `Defensive:`, since readMessage passes only
  strings), which gives a window with no length, so `TextWindow`'s `total` is optional and addWindow's past-end test
  reads `w.total !== undefined && offset >= w.total`; `offset >= undefined` was always false.
- `from` and `reply_to` are single `AddressObject`s in mailparser (it keeps the first header), so `?.text` stays.

**One `as` assertion** (`return out as ReadMessage`, with a comment): `out` is built in the old order (headers, the
text window, the trim fields, the HTML window or `has_html`, the attachments, `_raw`), and tsc doesn't follow that
addWindow set `text` and that `_raw` was set; building it any other way would reorder the logic. No `!`, no `any`, no
`no-explicit-any` warning. TSDoc: every export, helper and type and the constant group, each fact of the old JSDoc
kept, the bounds (at most MAX_READ_BYTES + 1 bytes fetched, the window rules), the safety rules (read-only open and
BODY.PEEK: nothing marked read; one UID as parseUid validated it; the message is untrusted data, given back in
windows), and what each throws: readMessage rejects with InputError over MAX_READ_BYTES, imapflow's error when the
folder can't be opened or the FETCH fails, mailparser's for a source it can't parse, TypeError when the options are null
or undefined; messageText throws TypeError for a null or undefined message or null options; publicMessage TypeError for null or undefined;
the helpers nothing.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b37/probe.ts`, not committed) calls readMessage
as get_draft, get_email and update_draft do (with imapflow's `ImapFlow`), reads what update_draft reads (`old.flags`
as `string[]`, `old._raw` as `ParsedMail` and its `to`, `cc`, `bcc`, `replyTo`, `subject`, `text`, `html`, `headers`),
the window and trim fields, publicMessage's result; messageText as thread.js calls it on `simpleParser`'s result and
on hand-made values; compose.js's size test and the `MAX_READ_MIB` templates. `tsc` passes, and twenty
`@ts-expect-error` lines hold (no options, a text UID, no maxChars, no includeHtml, a text offset, trim as text, a
client without fetchOne, the result unnarrowed from null, the text as a number, the HTML and the attachments and
`text_total_chars` as always set, the flags as a Set, `has_html = false`, `_raw` on publicMessage's result,
`publicMessage(null)`, `trim: 1`, `fields.trimmed` as always set, assigning `MAX_READ_BYTES`, and `row.size >
MAX_READ_BYTES` unnarrowed). A copy with the first one removed fails `tsc`.

**Found and left as it is (for its own item; D50: no fix in a conversion):** a message with more than one To, Cc or
Bcc header gives no `to`, `cc` or `bcc` in get_email and get_draft. mailparser keeps every such header as an array of
address objects (it keeps only the first From, Reply-To and Subject), and `parsed.to?.text` on an array is undefined,
so the field is left out of the result. A sender can so hide a message's recipients from the reader (RFC 5322 allows
one To, but servers deliver messages with two). The fix is to join the array's `text`s, as mailparser's own `text`
does for one header. update_draft is not affected the same way (keptAddresses reads `p[key]`; whether it handles an
array is for that item to check).

**No behaviour change:** a code-only diff (`.run/tmp/b37/codediff.mjs`: both files through `ts.transpileModule` with
comments removed, then Prettier) differs only in the three narrowings above (`addressText` and its three uses, the
size test, the past-end test). The exported names, from `.run/tmp/b37/compare.mjs` importing `git show
b36-convert-compact:src/lib/message.js` (its imports pointed at `src/lib/*.ts`) and `message.ts` through Node's type
stripping, are the five above before and after (functions with the same name, length and kind, async included;
`MAX_READ_BYTES` 52428800, `MAX_READ_MIB` "50 MiB"). The script compares **8,136 results, all identical**: each
readMessage result with every key in order (`_raw` included, by the parts of mailparser's result the callers read),
publicMessage's result and every call the scripted fake client got (mailboxOpen's and fetchOne's arguments, so the
read-only open, the single UID and the `maxLength: MAX_READ_BYTES + 1` query), or the error's class and message.
Inputs: 27 messages (plain, empty, headers only, empty and garbage sources, astral, combining, bidi and zero-width
text, QP lone surrogates, HTML only (with and without text), text and HTML, attachment only, two attachments, a
path-like file name, a cid image (keepCidLinks both ways), two To/Cc/Bcc, two From/Reply-To/Subject, groups and
encoded words, a bad date, a folded header injection and instructions in the body, a forward, a reply with quote and
signature, quote only, 10,000-character text and HTML, prototype names) each under 11 window sizes (0 to Infinity) by
16 offsets (0 to 1e9: inside, at, one and two past the end, multi-byte characters split at the edges), 96 trim,
include_html and keepCidLinks forms and 17 hostile option sets (negative, NaN, fractional and text offsets and sizes,
null offsets, no maxChars, `{}`, truthy and falsy non-booleans, the three callers' own); 29 fetch results × 2 (false,
null, no source, sizes undefined, missing, null, 0, NaN, at and over the limit, 2^40, Infinity, as text, a BigInt, an
object, flags missing, empty, an array, a string, no structure, a text UID); a rejecting open, a rejecting and a
throwing fetchOne; options missing, null and a string; 45 folder and UID forms; sources of exactly MAX_READ_BYTES
(read, with an offset near its end; trimmed; refused by a size over it) and MAX_READ_BYTES + 1 bytes (with no size,
the size at the limit and a small size); messageText on 23 values under 9 option forms (null, non-strings, a forward, quote only, a
1,048,577-character text, 20,000 quoted lines, a Symbol subject); publicMessage on 10. A message whose Date doesn't
parse gets mailparser's parse time, so its date is masked in both. Timing is the same order (the 50 MiB read, about
1.1 s before and 1.7 s after, both mailparser's). Mutants show the script sees a change: `.run/tmp/b37/mutant.ts`
(maxLength without the + 1, an off-by-one truncation, past-end with `>`) 7,915 differences; `mutant2.ts` (past-end
with `>`, an array's first `text`) 460. The built `dist/lib/message.js` gives the same 8,136 results.

## Review

### B37 review (PR #49), step 1

omp (DeepSeek V4.1 Flash) on cdefdf9, 2026-12-16 21:50:20–21:56:06 (5 min 46 s); 36 turns, 53,825 input, 31,368
output (26,139 reasoning) and 2,312,448 cache-read tokens; $0.0213. Every command it ran was on its allowlist. Its
gate in its worktree: tsc, lint, format:check, build, audit clean; `npm test` 766, 762 pass, 4 skipped; the dist entry
test passes. Verdict: the conversion is faithful; one minor TSDoc finding.

| Finding | Outcome |
| --- | --- |
| 1. readMessage's TSDoc says TypeError "when `options` isn't an object"; destructuring throws only for null and undefined (a number, string or boolean destructures to undefined fields) (nit) | Fixed: "when `options` is null or undefined (a number, string or boolean is destructured, not refused)"; the async function rejects, as the note says. The same phrase in Step 0 above corrected. The PR body's "non-object options" is the build stage's text; corrected in the Review fixes comment |
| 1 (also). messageText's note omits that an undefined `parsed` throws too (`options` undefined takes the `= {}` default) (nit) | Fixed: "when `parsed` is null or undefined or `options` is null"; Step 0 likewise |

Fixes in 85fe295 (TSDoc and this spec only, so no new test); the gate rerun clean (`npm test` 766, 762 pass, 4
skipped; dist entry test; tsc, build, lint, format:check; audit 0).

### B37 review (PR #49), fix check 1

omp on 85fe295, 2026-12-16 21:58:01–21:59:21 (1 min 20 s); 10 turns, 18,693 input, 7,184 output (4,872 reasoning)
and 284,672 cache-read tokens; $0.0048; every command within its allowlist, no flagged call. **Verdict: CONFIRMED**:
both notes fixed (its probe: readMessage rejects with TypeError for null and undefined options and resolves for 5,
"x", true, a Symbol and 1n; messageText throws for a null or undefined message and null options), no new finding;
tsc, lint and format:check clean. PR CI on 85fe295 green (run 49979777458). No leftover nits.
