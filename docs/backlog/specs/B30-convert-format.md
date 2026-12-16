# B30: Convert `format` to TypeScript (D37)

## Goal

Convert `src/lib/format.js` (46 lines) to `src/lib/format.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b30-convert-format` off `b29-shared-types`,
against `b29-shared-types`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: nothing local. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/format.js src/lib/format.ts` in a commit of its own (so history follows the file), then the conversion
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
   every fact the existing JSDoc states; move `{types}` out of the comments into the signatures.
4. **Importers:** every `./format.js` / `../format.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b29-shared-types:src/lib/format.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b29-shared-types`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/format.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B30 Status cell.

## Step 0

Checked against `b29-shared-types` at 95ce3a2 on 2026-12-16 (Windows, Node 22.22.3). The spec matches the code: 46
lines, no local imports, six exports, 13 importers (all in `src/`, none in `test/`).

**Import form:** `git grep -n "format\.js" -- src test` listed 13 importers before (`compact`, `compose`, `errors`,
`message`, `messageIds`, `messageParts`, `move`, `search`, `send`, `thread`, and `tools/common`, `tools/drafts`,
`tools/send` through `../format.js`) and none after; each now names `format.ts`. `dist/` imports `./format.js`.

**No type added to `src/types/index.ts`.** One module-private type at the top of `format.ts`: `Address`, `{ name?:
string | undefined; address?: string | undefined }`, the shape of imapflow's `MessageAddressObject` and of compose.js's
structured recipients (`{ name, address }`). No later module needs to name it: callers pass imapflow's type or their own
objects, which it takes structurally. It is written out, not imported from imapflow, so `format` doesn't depend on
imapflow's types (B29 kept `constants` free of nodemailer's the same way).

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b30/probe.ts`, not committed) calls each export as
its callers do today, with the library types they hold: imapflow's `MessageEnvelopeObject` (`from`, `date` as `Date |
string | undefined`), `FetchMessageObject.flags` and `ListResponse.flags` (`Set<string>`), mailparser's
`ParsedMail.date`, compose.js's `{ name: string; address: string }[]`, `reply.from ? [reply.from] : []`, a draft's `to`
(text or structured) and an array of flags. `tsc` passes, and five `@ts-expect-error` lines prove the types refuse what
the code can't take (a string to `dateValue`, a number to `isoDate`, numbers as flags, `undefined` as `codePointCut`'s
text, an `undefined` entry in an address list).
- `isoDate` takes `Date | string | null | undefined`: imapflow's envelope date and mailparser's date, and the null and
  "" the code checks for.
- `displayAddresses` takes `string | Address[] | undefined`, a mutable array: `Array.isArray` doesn't narrow a
  `readonly` array out of a union, so `readonly` made the false branch fail to type. `formatAddresses` takes `readonly
  Address[] | null | undefined`.
- `hasFlag` takes `Iterable<string> | null | undefined` (imapflow's `Set`, or an array); `String(f)` kept as written.
- `codePointCut`: `text.codePointAt(i)` is `number | undefined` to the type checker, though `i < text.length` makes it a
  number; `(… ?? 0) > 0xffff` gives the same result as before for every input (`undefined > 0xffff` and `0 > 0xffff` are
  both false), with a comment. No `!` (`AGENTS.md` keeps it for after `has()`/`set()`).
- **For B36 (compact):** `firstFrom`'s `formatAddresses([list[0]])` follows a `list?.length` check, but under
  `noUncheckedIndexedAccess` `list[0]` is `T | undefined`, which the type rightly refuses (an `undefined` entry would
  throw at `a.name`); B36 narrows it when it converts compact.

**No library type needed narrowing, no `any`, no `no-explicit-any` warning.**

**Found and left as it is (a finding for its own item):** an RFC 5322 group in an envelope (`To: undisclosed-recipients:;`)
comes from imapflow as `{ name: "undisclosed-recipients", address: "" }`, and `formatAddresses` writes it as
`undisclosed-recipients <>` in listings (search.js's `summarize`). Cosmetic (no address is invented and the safety rules hold), but
a group name might read better without the empty brackets.

**No behaviour change:** the exported names, from a `.run/tmp/b30` script importing `git show
b29-shared-types:src/lib/format.js` and `format.ts` through Node's type stripping, are `codePointCut`, `dateValue`,
`displayAddresses`, `formatAddresses`, `hasFlag`, `isoDate` before and after. The same script calls both on 31 inputs
(empty and missing lists, quoted and plain names, CR/LF in a name, valid, invalid and text dates, a `Set` and an array
of flags, surrogate pairs at the cut): every `JSON.stringify` result identical.

## Review

(Filled in by the review stage.)
