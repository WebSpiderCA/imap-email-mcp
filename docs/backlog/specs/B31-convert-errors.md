# B31: Convert `errors` to TypeScript (D37)

## Goal

Convert `src/lib/errors.js` (87 lines) to `src/lib/errors.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b31-convert-errors` off `b30-convert-format`,
against `b30-convert-format`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `./format`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/errors.js src/lib/errors.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./errors.js` / `../errors.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b30-convert-format:src/lib/errors.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b30-convert-format`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/errors.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B31 Status cell.

## Step 0

Checked against `b30-convert-format` at d3e452f on 2026-12-16 (Windows, Node 22.22.3). The spec matches the code: 87
lines (the plan's table says 85), one local import (`./format.ts`, already converted), seven exports: three classes
(`InputError`, `FolderChanged`, `EncodingMismatch`), two functions (`redactSecret`, `serverText`), a constant
(`TLS_CERT_ERROR`) and an arrow function (`certificateAdvice`).

**Import form:** `git grep -n "errors\.js" -- src test` listed 17 importers before (`attachments`, `checkState`,
`compose`, `imapClient`, `message`, `move`, `send`, `smtpClient`, `thread`, `validation`; `tools/attachments`,
`tools/common`, `tools/drafts`, `tools/organise`, `tools/read`, `tools/send` through `../errors.js`; and
`test/newsince.test.js` through `../src/lib/errors.js`) and none after; each now names `errors.ts`. `dist/` imports
`./errors.js`.

**The classes stay as they are:** `export class X extends Error {}`, no fields, no constructor, so `AGENTS.md`'s class
rules (fields at the top, explicit `public`/`private`, constructors only assign) have nothing to apply to. Each gets a
TSDoc comment (its name, then its responsibility, as `AGENTS.md` asks) saying who throws and who checks it and that
its `name` is Error's, "Error" (none sets its own). Adding a `name` field or a constructor would change `.name`,
`String(err)` and the stack's first line, so that is left to B60's typed hierarchy. `InputError` is checked with
`instanceof` only by the tests (`test/newsince.test.js`); `src/` only throws it.

**No type added to `src/types/index.ts`.** Two module-private types at the top of `errors.ts`:
- `Secret`, `{ user?: string | undefined; pass?: string | undefined }`: the `{ user, pass }` imapClient.js and
  smtpClient.js build from `config.imap` / `config.smtp` (`ImapSettings`'/`SmtpSettings`' `string | undefined`
  fields). Callers write it as an object literal, so no later module needs to name it. The exported functions take it
  as optional (`secret?: Secret`), as today's `= {}` default in secretForms allows.
- `ClientPrefix`, `"IMAP" | "SMTP"`: `certificateAdvice`'s prefix, a fixed value set (the settings
  `IMAP_TLS_REJECT_UNAUTHORIZED` and `SMTP_TLS_REJECT_UNAUTHORIZED`); the only callers pass those literals.

**`text` is `unknown`** in `redactSecret` and `serverText`, as the code takes it (`String(text)`): imapClient.js's
`'error'` listener passes `err?.message || err`, the error itself when it has no message. A `string` type would make
the clients' conversions (B44, B45) narrow before calling, a change of behaviour for a non-string value.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b31/probe.ts`, not committed) uses each export as
its callers do today, with the types they hold: imapflow's `ImapFlowError` (`message`, `responseText`, `code`),
nodemailer's `NodemailerError` (`response`, `message`, `originalCode`), an `unknown` 'error' event payload,
`AccountConfig`'s `imap`/`smtp` `user` and `pass`, both prefixes, each class thrown with a message and narrowed from
`unknown` by `instanceof`. `tsc` passes, and six `@ts-expect-error` lines prove the types refuse what the code can't
take: `certificateAdvice("POP")` and an unchecked `string` prefix, a numeric `pass`, the password given as a string
instead of `{ user, pass }`, a misspelt `password` field, and a number as an error's message.

**No library type needed narrowing, no `any`, no `no-explicit-any` warning.** No bug found.

**No behaviour change:** the exported names, from a `.run/tmp/b31` script importing `git show
b30-convert-format:src/lib/errors.js` (its `./format.ts` import pointed at `src/lib/format.ts`) and `errors.ts` through
Node's type stripping, are `EncodingMismatch`, `FolderChanged`, `InputError`, `TLS_CERT_ERROR`, `certificateAdvice`,
`redactSecret`, `serverText` before and after. The same script compares 322 results, all identical: for each class,
`instanceof` itself and `Error` (and not another of the three), `.name` ("Error", not an own property), `.message`,
`cause`, the class's `name` and `length`, its prototype chain (`Error`, `Error.prototype`), own property names,
`String(err)` and the stack's first line; `TLS_CERT_ERROR`'s source and flags and six codes; both advice texts;
`redactSecret` and `serverText` on 14 texts (non-strings and an Error among them; echoes as sent, quoted, base64 and in
another case; line breaks and separators; 400 characters and 350 surrogate pairs at the cut) times 11 secrets (none,
empty, no password, a non-string user, quotes, spacing, regular-expression characters, non-ASCII). The built
`dist/lib/errors.js` gives the same 322 results.

## Review

### B31 review (PR #43), step 1

omp on 603b903, 2026-12-16 17:17:43 to 17:19:30, 11 turns, 32,377 input, 8,073 output and 387,200 cache-read tokens,
$0.0067. **Verdict: APPROVED** (no findings: no defect, no nit). It compared the old `errors.js` with `errors.ts`
function by function (only types, `Secret`/`ClientPrefix` and comments differ), checked the types against the callers
and the class TSDoc against `git grep`, and found no importer left on `errors.js`. `tsc --noEmit`, `format:check` and
`lint` pass in its worktree, and `test/newsince.test.js` passes (27 pass, 1 POSIX-only skip). Every command it ran was
on the allowlist. No step 2 or fix check was needed.
