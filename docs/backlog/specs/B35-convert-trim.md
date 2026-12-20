# B35: Convert `trim` to TypeScript (D37)

## Goal

Convert `src/lib/trim.js` (288 lines) to `src/lib/trim.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b35-convert-trim` off `b34-convert-message-parts`,
against `b34-convert-message-parts`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: nothing local. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/trim.js src/lib/trim.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./trim.js` / `../trim.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b34-convert-message-parts:src/lib/trim.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b34-convert-message-parts`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/trim.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B35 Status cell.

## Step 0

Checked against `b34-convert-message-parts` at 786e179 on 2026-12-16 (Windows, Node 22.22.3). The spec matches the
code: 288 lines (the plan's table says 282), no import at all, three exports: `MAX_TRIM_CHARS` (1,048,576) and two
functions (`trimText`, `trimFields`); the other bounds, the patterns and the helpers (`blank`, `quoted`, `footer`,
`rowsOf`, `charsOf`, `headerBlockStart`, `signOffStart`, `delimiterAbove`, `trailingQuote`) are module-private.

**Import form:** `git grep -n "trim\.js" -- src test` listed 3 importers before (`message.js` through `./trim.js`,
`tools/read.js` through `../trim.js`, `test/trim.test.js` through `../src/lib/trim.js`) and none after; each now names
`trim.ts`. `dist/lib/trim.js` and `dist/lib/trim.d.ts` import nothing; `dist/lib/message.js` and
`dist/lib/tools/read.js` import `./trim.js` (`../trim.js`); `fix-dts-imports` rewrites 2 paths in 2 of 31 files, as on
the base. **No config names the file** (`git grep "trim\.js"` outside `docs/backlog/` finds nothing: not
`eslint.config.js`, `package.json`, the workflows or README), so the rename commit holds only the rename.

**No type added to `src/types/index.ts`.** Module-private types at the top of `trim.ts`, written from what the code
returns: `CutKind` (the four rule names, a string-literal union), `TrimCut` (`Record<CutKind, number>`),
`TrimSkipReason` (the three `trim_skipped` texts), `TrimResult`, a discriminated union on `trim_skipped`: the trimmed
text (`kept_inline_quotes: boolean`, `trim_skipped?: never`) or the text whole (`cut: Record<CutKind, 0>`,
`kept_inline_quotes: false`, `trim_skipped: TrimSkipReason`), as `whole()` builds it; `TrimOptions` (`{ subject?:
unknown }`), `TrimFields` (`trimmed: Partial<TrimCut>`, `kept_inline_quotes?: true`, `trim_skipped?:
TrimSkipReason`), `Row` (`{ raw, line }`) and `QuoteSpan` (`[start, end]`). message.js is the only caller of both
functions and spreads `trimFields`' result into get_email's and get_thread's results; when it is converted it derives
the shapes (`ReturnType<typeof trimFields>`, AGENTS.md).

**`unknown` where the code reads any value:** `trimText(text: unknown, …)` (`typeof text === "string" ? text : ""`)
and the subject (`String(subject ?? "")`); message.js passes mailparser's `text || ""` and `subject` (`string |
undefined`), the tests strings. No library type is involved (the module imports nothing), so none needed narrowing.

**Indexed access under `noUncheckedIndexedAccess`:** the JavaScript read `rows[i].line` at 21 places (two of them as
`const { line } = rows[i]`), every index kept in `0 <= i < rows.length` by its loop. They now read through one
module-private helper, `lineAt(rows, i)`, which holds the module's **one `as` assertion** (`(rows[i] as Row).line`,
with a `Defensive:` comment); no `!`, no other assertion (`new Set<number>()` is a type argument). It is the only
runtime change: an index past the end would still throw TypeError reading `line` (unreachable; only the two
destructuring sites' message would differ, and only then).

**No `any`, no `no-explicit-any` warning.** TSDoc: every export and helper has one, each fact of the old JSDoc kept
(trimText's rule list and result shape, now its summary and `@return`; rowsOf's `{ raw, line }`; each search's
bounds), the bounds and the untrusted-content rule each function keeps, and what each throws: `trimText` throws
TypeError for null options (it destructures them) or a subject `String()` can't convert (`Object.create(null)`), and a
subject's own throwing `toString` throws its error; `trimFields` throws nothing for a trimText result. Every regex,
bound and loop is as before, character for character; no logic moved.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b35/probe.ts`, not committed) uses each export
as its callers do: message.js's `trimText(parsed.text || "", { subject: parsed.subject })` with mailparser's
`ParsedMail` and `trimFields(result, text.length)`; tools/read.js's `MAX_TRIM_CHARS.toLocaleString("en-US")`; the
tests' calls (no options, `{ subject }`, `undefined`) and reads (`cut.*`, `kept_inline_quotes`, `trim_skipped`,
`MAX_TRIM_CHARS / 2`); a skipped result narrowed by `trim_skipped` reads its counts as `0` and `kept_inline_quotes`
as `false`. `tsc` passes, and eleven `@ts-expect-error` lines hold (null options, an unknown reason, a count as text,
a fifth kind in `trimmed`, a `trimmed` count as always present, the fields' `kept_inline_quotes` as `false`, a text
or a text length as trimFields' arguments, a trimmed result's count as `0`, assigning `MAX_TRIM_CHARS`,
`kept_inline_quotes` as text). A copy with the first one removed fails `tsc`.

**Found and left as it is:** no bug.

**No behaviour change:** a code-only diff (`.run/tmp/b35/codediff.mjs`: both files through `ts.transpileModule` with
comments removed, then Prettier) differs only in `lineAt`: its definition and the 21 reads. The exported names, from
`.run/tmp/b35/compare.mjs` importing `git show b34-convert-message-parts:src/lib/trim.js` and `trim.ts` through
Node's type stripping, are the three above before and after (the functions with the same name and length;
`MAX_TRIM_CHARS` 1048576). The script compares **17,272 results, all identical** (8,623 of trimText, 8,649 of
trimFields; the value with key order kept, or the error's class and message): trimText, then trimFields on its
result, on every fixture in `test/fixtures/trim/` (the 11 `.txt` files and the 10 outlook-thread texts) as LF, CR LF,
lone CR, mixed endings, without a final newline and with trailing blank, tab and NBSP lines, each under 13 option
forms (none, `undefined`, `{}`, subjects undefined, null, a reply, forwards with and without tags, six tags, a number,
an array, an object with `toString`); 10 values that aren't strings; 9 hostile option forms (null and a subject of
`Object.create(null)`: TypeError in both; a throwing `toString`: its RangeError in both; a Symbol; 100,000-tag and
200,000-space subjects); 67 hand-made edges, each as LF and CR LF under 7 option forms (bounds at 40/41, 67/68 and
396/397 characters, 4 and 5 lines below a sign-off, a header block's Sent:/Subject: in and past its 5 lines, a
forward marker below a header block, five signatures under a quote, bidi, astral, full-width, lone-surrogate and NUL
text); 28 huge or regex-hostile texts (at the 1 Mi cap and one over it, 1 Mi of newlines, CR LF, quotes, sign-offs,
delimiters; 500,000 dashes or underscores, a 500,000-character attribution, 150,000 `<a@`, 200,000 to 500,000 spaces
or tabs after `wrote:`, `thanks`, `Regards` or `Get Outlook for iOS`, 20,000 signatures, 300,000 astral characters);
6,000 seeded fuzz texts of marker-like lines; and 35 hand-made trimFields arguments. Timing is the same order of
magnitude throughout (the slowest, 1 Mi of newlines, 187 ms before and 198 ms after). A mutant
(`.run/tmp/b35/mutant.ts`: 3 sign-off lines, 4 header lines, a 399-character attribution, no Proton footer, the cap
one less) shows 51 differences and a different `MAX_TRIM_CHARS`, so the script sees a change. The built
`dist/lib/trim.js` gives the same 17,272 results.

## Review

### B35 review (PR #47), step 1

omp (DeepSeek V4.1 Flash) on cb7532d, 2026-12-16 21:08:50 to 21:11:04; 35,377 input, 9,483 output and 736,256
cache-read tokens; $0.0084; 19 turns, no flagged tool calls, every command within its allowlist. **Verdict:
APPROVED** (no findings: no defect, no minor, no nit). Its checks: `tsc --noEmit`, `lint`, `format:check`, `node
--check` on the three changed `.js` files, `npm test` (766 tests: 762 pass, 4 skipped), `test/trim.test.js` (55
pass) and `build` (no built file imports a `.ts` path), all clean. No step 2 or fix check was needed.
