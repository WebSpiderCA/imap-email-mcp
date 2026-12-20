# B36: Convert `compact` to TypeScript (D37)

## Goal

Convert `src/lib/compact.js` (102 lines) to `src/lib/compact.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b36-convert-compact` off `b35-convert-trim`,
against `b35-convert-trim`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `./format`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/compact.js src/lib/compact.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./compact.js` / `../compact.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b35-convert-trim:src/lib/compact.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b35-convert-trim`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/compact.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B36 Status cell.

## Step 0

Checked against `b35-convert-trim` at 4eb1c67 on 2026-12-16 (Windows, Node 22.22.3). The spec matches the code: 102
lines (the plan's table says 101), one import (`codePointCut`, `formatAddresses`, `hasFlag` from `./format.ts`), two
exports: `COMPACT_PREVIEW_CHARS` (80) and `compactList`; `FLAG_LETTERS`, `COMPACT_RAW_DATE_CHARS` (40) and the helpers
(`oneField`, `compactDate`, `firstFrom`, `flagLetters`, `shortPreview`) are module-private.

**Import form:** `git grep -n "compact\.js" -- src test` listed 3 importers before (`search.js` through
`./compact.js`, `tools/read.js` through `../compact.js`, `test/ignore.test.js` through `../src/lib/compact.js`) and
none after; each now names `compact.ts`. The fourth line it listed, `src/types/index.ts`'s ListingFormat comment
("made by compact.js"), now says `compact.ts`, as B32 did for validation. **No config names the file** (`git grep
"compact\.js"` outside `docs/backlog/` finds only those: not `eslint.config.js`, `package.json`, the workflows or
README), so the rename commit holds only the rename. `dist/lib/compact.js` imports `./format.js`;
`dist/lib/search.js` and `dist/lib/tools/read.js` import `./compact.js` (`../compact.js`). `fix-dts-imports` now
rewrites 6 paths in 4 of 31 files (2 in 2 on the base): `compact.d.ts`'s `import type` of `../types/index.ts`, and
three `import("../types/index.ts")` in `search.d.ts`, whose declarations tsc infers from compactList's typed result
(D51's case). No `dist/` `.js` or `.d.ts` names a `.ts` path.

**No type added to `src/types/index.ts`;** `ListingFormat` (B29's, listed there for B36) is used:
`CompactListing["format"]` is `Extract<ListingFormat, "compact">`. Module-private types at the top of `compact.ts`,
written from what search.js's `present` passes: `CompactMessage` (`Pick<FetchMessageObject, "uid" | "flags" |
"envelope">`, imapflow's own type, so the flags are its `Set<string>` and the From list its `MessageAddressObject[]`),
`CompactSummary` (summarize's `date`, isoDate's `string | undefined`; `subject`, the envelope's; `has_attachments?`),
`CompactRow`, `CompactOptions`, `CompactColumn` (the eight column names, a string-literal union) and `CompactListing`.
search.js derives them when converted (B48). `oneField` takes `unknown` (it reads any value with `String(value ??
"")`); `compactDate` and `shortPreview` take `string | undefined`, as summarize and the previews give them. No library
type needed narrowing beyond the `Pick`.

**`noUncheckedIndexedAccess` (From B30):** `firstFrom` keeps `if (!list?.length) return "";` as it was, then reads
`const first = list[0]` and a `Defensive:` guard `if (first === undefined) return "";` before
`formatAddresses([first])`: no `!`. **No `as` assertion at all** (0): the three optional columns are typed with
`satisfies CompactColumn[]` (`["folder"]`, `["dup"]`, `["preview"]`), which tsc needs because a spread's array literal
isn't contextually typed (it widens to `string[]`), and which erases to nothing. The guard is **the only runtime
change**: a From list with a length whose first entry is a hole or undefined (or an array-like `{ length: 1 }`), which
imapflow's envelope parser never builds, threw TypeError in `formatAddresses` and now gives an empty from field. An
empty list, no list and an envelope with no From give "" as before (the comparison below, identical in every option
form).

**No `any`, no `no-explicit-any` warning.** TSDoc: every export, helper, type and constant group, each fact of the old
JSDoc kept (oneField's ST5 rule list, compactDate's whole-form rule and ST6 cut, compactList's row shape and column
list), the bounds (80 and 40 code points; the patterns linear, per 2.3's RS1 audit) and the untrusted-content rule
(every field but the UID and the flags made one line and one column), and what each throws: `compactList` throws
TypeError for null options (it destructures them) or a row with no `msg` or `summary`, and as `oneField` does (a value
`String()` can't convert throws TypeError; a throwing `toString` its own error); `firstFrom` throws TypeError when the
first address's name or address can't be made text; the others throw nothing for their typed inputs. Every regex,
bound, column and format is as before, character for character; no logic moved.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b36/probe.ts`, not committed) builds rows as
search.js does (summarize written out over imapflow's `FetchMessageObject`, presentFolder's and the all-folder
search's rows, present's spread with `summary`) and calls `compactList(listed, { previews, folders })`, with only
`previews`, with none, with `[]`; reads `format` as a `ListingFormat` and as `"compact"`, `columns` as `string[]`,
`lines[0]` as `string | undefined`; the tests' hand-made rows (`flags: new Set()`); tools/read.js's
`COMPACT_PREVIEW_CHARS` in a template. `tsc` passes, and thirteen `@ts-expect-error` lines hold (null options, format
`"json"`, a ninth column name, lines as numbers, a row without its summary or its message, a text UID, a number
preview, a Date as the summary's date, `has_attachments: "yes"`, `previews: "no"`, rows as one object, assigning
`COMPACT_PREVIEW_CHARS`). A copy with the first one removed fails `tsc`.

**Found and left as it is:** no new bug. A compact line's from field shows B30's finding too (an RFC 5322 group as
`name <>`), since it is formatAddresses' text; it stays B30's finding.

**No behaviour change:** a code-only diff (`.run/tmp/b36/codediff.mjs`: both files through `ts.transpileModule` with
comments removed, then Prettier) differs only in `firstFrom`'s two added lines (`const first = list[0]`, the guard)
and `[first]` for `[list[0]]`. The exported names, from `.run/tmp/b36/compare.mjs` importing `git show
b35-convert-trim:src/lib/compact.js` and `compact.ts` through Node's type stripping, are the two above before and
after (`compactList` with the same name and length; `COMPACT_PREVIEW_CHARS` 80). The script compares **26,244
results** (the value with key order kept, or the error's class and message): 26,134 identical and 110 the guard's
(five hostile From lists, `[undefined]`, `[undefined, b]`, `[, b]`, `new Array(3)` and `{ length: 1 }`, each run twice
under 11 option forms: TypeError before, an empty from field after); **0 other
differences**. Each listing runs under 12 option forms (none, `undefined`, `{}`, previews false, folders, both,
truthy and falsy non-booleans, nulls inside, null and a string: TypeError in both for null). The listings: empty,
one, duplicates (some, all, falsy), sparse, not an array, null, a row, `msg` or `summary` null or missing; 48 texts in
the subject, folder and preview (control, bidi, zero-width and wide-space characters, CR LF and tabs, Hebrew, Arabic,
CJK, astral and lone surrogates, 79/80/81 and 39/40/41 code points with an astral character or spaces at the cut,
5,000 to 1,000,000 characters, numbers, booleans, objects, arrays, a Symbol); 60 dates (the exact ISO form, ISO-like
and full-width or Arabic-digit forms, a trailing or leading space, an ISO date then a newline, 5,000 characters); 16
flag forms times 4 has_attachments values (each flag, all, any case, other flags, an array, a string, a Map); 192 From
lists (none, null, empty, each of 16 names times 10 addresses including quotes, commas, `<>`, CR LF, bidi, astral and
a 100,000-character name, 2 to 7 and 10,000 addresses, entries missing a name or address, null entries, hostile names
and addresses); 3 hostile values (`Object.create(null)`, a throwing `toString`, a BigInt) in each field: the same
TypeError or RangeError in both; 10,000 rows; 2,000,000-character fields; 1,500 seeded fuzz listings of 0 to 5 rows.
Timing is the same order of magnitude (the slowest, a 400,001-character subject of spaces and tabs, 24 ms before and 7 ms after). A
mutant (`.run/tmp/b36/mutant.ts`: a 79-point preview, a 41-point date, no `\p{Zs}`, `+n` without its space) shows
1,835 differences and a different `COMPACT_PREVIEW_CHARS`, so the script sees a change. The built
`dist/lib/compact.js` gives the same 26,244 results.

## Review

### B36 review (PR #48), step 1

omp (DeepSeek V4.1 Flash) on 5724d14, 2026-12-16 21:27:31 to 21:29:43; 35,206 input, 10,512 output and 940,416
cache-read tokens; $0.0093; 24 turns, every command within its allowlist (one flagged call: a `git grep` for
`Defensive:` that analyze.py read as an `e:/` path, a false positive). **Verdict: APPROVED** (no findings: no defect,
no minor, no nit). It found the `firstFrom` guard the only code difference, as this spec asks. Its checks: `tsc
--noEmit`, `lint`, `format:check`, `build` (no built file imports a `.ts` path), `npm test` (766 tests: 762 pass, 4
skipped) and `node --check` on the three changed `.js` files, all clean. No step 2 or fix check was needed.

**From B30 (PR #42):** `compact.js` calls `formatAddresses([list[0]])`; under `noUncheckedIndexedAccess` `list[0]` may be `undefined`, so narrow it explicitly (a guard that keeps today's behaviour for an empty list, shown by a test or probe), not with `!`.
