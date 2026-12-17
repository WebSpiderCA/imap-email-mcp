# B44: Convert `imapClient` to TypeScript (D37)

## Goal

Convert `src/lib/imapClient.js` (159 lines) to `src/lib/imapClient.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b44-convert-imap-client` off `b43-convert-config`,
against `b43-convert-config`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `./config`, `./constants`, `./errors`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/imapClient.js src/lib/imapClient.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./imapClient.js` / `../imapClient.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b43-convert-config:src/lib/imapClient.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b43-convert-config`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/imapClient.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B44 Status cell.

## Step 0

Checked against `b43-convert-config` at a4fbd37 on 2026-12-17 (Windows, Node 22.22.3, TypeScript 6.0.3, imapflow
2.12.4). The spec matches the code: 159 lines (the plan's table says 151); local imports `./config`, `./constants`,
`./errors` (all converted), plus `imapflow` and `imapflow/lib/tools.js` (hasCapability, normalizePath); seven
exports (`hasCap`, `loginError`, `requireSpecialFolder`, `resolveSpecialFolder`, `sameFolder`, `searchUids`,
`withImap`; `loginError` is exported for tools.test.js). imapflow ships its own types (`dist/esm/*.d.ts`, also for
`./lib/*.js` through its exports), so no local declaration was needed.

**Import form:** `git grep -nE "(^|[^.A-Za-z_])imapClient\.js\b" b43-convert-config -- src test scripts .github
eslint.config.js .prettierignore package.json tsconfig.json` listed 16 lines before: 9 static imports (move.js,
search.js, send.js, thread.js, tools/attachments.js, tools/drafts.js, tools/organise.js, tools/read.js,
tools/send.js), 1 static import in test/tools.test.js, 1 dynamic `import()` in test/config.test.js, and 5 comments
(constants.ts, errors.ts twice, types/index.ts twice). After, it lists nothing: every one names `imapClient.ts`. No
`readFileSync` of the source and no config or script names the file, so the rename commit holds only the rename. The
tests' change is those two import lines (`git diff -U0 test/`). README line 822 still says `imapClient.js`, as it
names the modules converted before (README unchanged, as the spec says). `dist/lib/imapClient.js` imports
`./config.js`, `./constants.js` and `./errors.js`; `imapClient.d.ts` imports `AccountConfig` from
`../types/index.js`, and `types/index.d.ts` imports `SpecialFolder` from `../lib/imapClient.js`; fix-dts-imports
rewrites 29 paths in 16 of 31 `.d.ts` files. No `dist/` `.js` or `.d.ts` imports a `.ts` path (CI's grep, run here).

**From B43: `SpecialFolder` is derived.** imapClient.ts exports the type `SpecialFolder = keyof typeof SPECIAL` (a
type export only: the runtime exports are unchanged); `types/index.ts` imports it (`import type`, since the config's
`folders` uses it) and re-exports it in place of the union written out. `SPECIAL` is unchanged at runtime and has no
`as const` (only its keys make the type, and its `names` stay `string[]` for the `includes` on any folder name).
Shown: a copy of `src/` under `.run/tmp/b44/derive/` with a probe `const added: SpecialFolder = "archive"` fails
`tsc` (TS2322) as it is; with `archive` added to the copy's SPECIAL the probe passes and config.ts's `folders` then
fails (TS2741: `archive` missing, the coupling wanted); with `archive: null` added there too, `tsc` is clean.

**No other type added to `src/types/index.ts`.** Module-private: `ErrorFields` (`Record<string, unknown> | null |
undefined`: a failed connect's fields read as unknown, `AGENTS.md`'s form). imapflow's types are used as they are:
`ImapFlow` (sameFolder and hasCap, which pass the client to imapflow's own normalizePath and hasCapability),
`Pick<ImapFlow, "list">` (the special folders), `Pick<ImapFlow, "search">` (searchUids), `Pick<ImapFlow,
"capabilities">` (imapTlsError), `ImapFlow["capabilities"]` (loginError's), `SearchObject` (searchUids' query),
`IdInfoObject` (the client ID). `withImap<T>(config: AccountConfig, fn: (client: ImapFlow) => Promise<T>):
Promise<T>`; `loginError<E>(…, err: E): E | Error` (the error as it is, or a new Error); the special folders take
`Pick<AccountConfig, "folders">` and a `SpecialFolder`.

**Narrowing, and every runtime change** (`.run/tmp/b44/codediff.mjs`, B43's: both files through
`ts.transpileModule` with comments removed, then Prettier): imapTlsError and loginError each gain `const failure =
err;` (the assertion to ErrorFields, erased) and read `failure.*` where they read `err.*`: the same fields in the same
order and number (the comparison reads them through a Proxy). The rest is line breaks Prettier made.
**Assertions, exactly** (`.run/tmp/b44/assertions.mjs`, a TypeScript AST count): `err as ErrorFields` twice (a
caught value is unknown); `config.imap.user as string` once (imapflow's AuthOptions types `user` as required;
validateConfig refuses an account without IMAP_USER at startup, and a narrowing would change what a hand-built config
gives); `{ … vendor: null, "support-url": null } as unknown as IdInfoObject` once (two `as` nodes: imapflow types a
cleared field as `string | false | undefined`; the null the code passes is kept, and the comparison checks the
options object imapflow is given). No `!`, no `satisfies`, no `any`, no `no-explicit-any` warning; none in
`types/index.ts`.

**TSDoc:** every fact of the old JSDoc kept (R2.2, DG1, DG3, RFC 9051 Appendix E, RFC 2971 and the 163.com/NetEase
note, the echo forms serverText replaces), each parameter and result, and what throws, each claim run
(`.run/tmp/b44/claims.mjs`): imapTlsError throws TypeError when the error has tlsFailed, the server offered STARTTLS,
and its `message` can't be made text (a symbol, an object with no prototype) or its `code` is an object with no
prototype (a symbol `code` is made text); loginError throws TypeError for a refused login with a null or undefined
config, or a `responseText` used that is an object with no prototype (a symbol is made text); withImap rejects with
either, with `fn`'s error after logout (close when LOGOUT fails), or with the connect failure (no logout then);
resolveSpecialFolder gives an empty SPECIAL-USE path as it is, and null for an empty name-matched path;
requireSpecialFolder never gives an empty path. TSDoc added where there was none (withImap, requireSpecialFolder,
every parameter and result) and for SPECIAL, SpecialFolder and ErrorFields.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b44/probe/probe.ts`, not committed) uses every
export as the tool groups (withImap with async handlers, its result typed by the handler's), send.js, thread.js,
move.js and search.js (each query they build: `{ uid: String(uid) }`, `{ uid: uids.join(",") }`, `{ ...query, or }`,
`{ ...query, since }`, `{ header: { "message-id": id } }`, `{ threadId }`, `{ subject }`, `{ all: true }`, linkQuery's
`or` of headers) and tools.test.js (`loginError(...).message` on an Error) do; `tsc` passes, and 17 `@ts-expect-error`
lines hold (a ServerConfig to withImap; a handler that returns no promise; a handler taking a string; `archive` and
`Sent` as roles; resolveSpecialFolder's result as a string without the null; a numeric folder and capability; an
unknown query field; a numeric folder name for searchUids; capabilities as a list; the tests' `{ imap: { host } }`;
`archive` and `junk` as a SpecialFolder through both names; `config.folders.archive`; `.message` on loginError of an
unknown; searchUids' result used as a list unchecked). A copy with the first one removed fails `tsc`.

**Found and left as it is (a note, not a defect; D50):** imapflow's `search` resolves undefined when no folder is open
(its "nothing to do"; the mock-server run shows it), and searchUids passes that on, since its check is only for
`false`. Every caller searches a folder it has opened, so none sees it, but the type says so (`Promise<number[] |
undefined>`), and the callers' conversions (move, search, send, thread: they call `.filter`, `.sort`, `.includes` or
iterate the result) will have to handle it. For the owner: an item could make searchUids treat undefined as an error
too ("no folder open"), which would also let those callers keep their code.

**No behaviour change:** `.run/tmp/b44/compare.mjs` imports `git show b43-convert-config:src/lib/imapClient.js` (its
local imports pointed at the same `src/lib/*.ts`), the new module through Node's type stripping and the built
`dist/lib/imapClient.js`, with `imapflow` replaced for each by a scripted fake ImapFlow (a `module.registerHooks`
resolve hook, `.run/tmp/b44/hooks.mjs`; `imapflow/lib/tools.js` stays the real one), and compares **31,623 results,
all identical** for both (the value with undefined, -0, NaN, Maps and Sets kept apart, or the error's class, message
and `code`; the fake's call log, which holds the options given to ImapFlow, the 'error' listener count at connect and
every connect, logout, close, list and search in order; stderr; and, for Proxy-wrapped errors, the fields read in
order). The cases: the options for every combination of IMAP_TLS, IMAP_REQUIRE_TLS, the certificate check, a user
(set, unset, empty), a password (set, unset) and a name (96); connect failures × 9 capability sets (none, STARTTLS,
X-GM-EXT-1, both, null, undefined, no `has`, a non-function `has`, a `has` that throws) × 3 TLS modes × 6 hosts
(Gmail and googlemail in case and padding, a look-alike, empty, unset): 28 auth failures (each echo form of a
password with quotes, a backslash and a line break: as sent, IMAP-quoted, base64, upper case, one-line; 301 code
points; separators and NUL; "No password configured"; empty, numeric, symbol, null-prototype and object
`responseText`; non-text `message`; truthy and falsy flags; both flags), 23 TLS failures (each certificate code and
near misses; no, null, numeric, symbol, null-prototype and object codes; undefined, symbol and null-prototype
messages; a falsy flag) and 12 others (ECONNREFUSED, timeouts, a TypeError, a string, a number, null, undefined, a
symbol, `{}`, `[]`, a null-prototype object); the same through Proxies; a synchronous throw from connect and
capabilities changed during connect; 7 'error' events (with the password in their text, empty, not an Error, null)
during connect, before a failing `fn` (a mid-operation drop) and before a result; 10 `fn` outcomes (values,
rejections of every kind, a synchronous throw or value, a thenable, a late result) × 6 LOGOUT outcomes (ok, rejects,
rejects and close throws, throws synchronously, slow, a value); 14 hostile configs; loginError directly for 13
configs × 9 capability sets × 63 errors; resolveSpecialFolder and requireSpecialFolder for 6 folder configs (none,
set, empty, missing, no `folders`, null) × 10 kinds (the three roles, and outside the type `archive`, empty, `SENT`,
`__proto__`, `constructor`, `toString`, `hasOwnProperty`) × 14 LISTs (Gmail's and a plain layout, every common name in
mixed case, depth and ties, the delimiters `.`, `/`, `\`, empty, null and unset, \Noselect, missing or null flags,
empty paths, non-text names and paths, two SPECIAL-USE matches, other flags, full-width and zero-width look-alikes) or
a LIST that rejects; sameFolder for 24 × 24 names (INBOX and Trash in each case, `[Gmail]/Trash`, dotted and slashed,
empty, padded, `straße`/`STRASSE`, dotted and dotless I, the `ﬀ` ligature) × 5 namespaces × 4 LISTs, and 5 hostile
pairs; hasCap for 12 clients × 11 names; searchUids for 8 search outcomes (UIDs, empty, false, undefined, null, 0, a
rejection, a throw) × 5 queries × 4 folder names. And 10 runs against the tests' mock servers with the real imapflow
(hoodiecrow, both layouts: the three roles found and required, sameFolder on the layout's spellings, hasCap,
searchUids before and after opening INBOX; a wrong password; IMAP_REQUIRE_TLS with no STARTTLS; a STARTTLS server with
its untrusted certificate, trusted, and opportunistic; a closed port). 3,055 of the identical results are TypeErrors,
51 InputErrors, 21 have stderr. The exported names and each function's name and length are identical
(`.run/tmp/b44/exports.mjs`). Mutants show the script sees a change: LOGOUT's failure not closing, 20 differences;
the Gmail host not trimmed at its end, 714; `bin` dropped from Trash's names, 6; searchUids refusing undefined too, 64.

## Review

### B44 review (PR #56), step 1

omp (B44-review-1) reviewed d030e61: 2026-12-17 02:59:55 to 03:05:37 (6 min); 24 turns, 53,752 input, 21,330
output and 1,291,520 cache-read tokens (17,058 reasoning), $0.0153. Verdict: no blocking findings; one observation
and two TSDoc nits. It compared the base's imapClient.js with imapClient.ts line by line, checked the rename commit
and every importer, and in its worktree ran tsc, lint and format:check (clean), `node --check` on each changed `.js`,
the loginError and MOVE/UIDPLUS tests alone (10 pass) and the full `npm test` (766 tests, 762 pass, 4 skipped). Every
call on its allowlist (read-only git and text tools and the checks; it wrote only `.run/logs/` and its review file,
ran no probe, and connected to nothing but the suite's own mock servers).

### B44 review (PR #56), step 2

| Finding | Outcome |
| --- | --- |
| 1 (observation) searchUids passes imapflow's `undefined` on (`Promise<number[] \| undefined>`) | Known (Step 0, PR body). Recorded for after B58 (D37): the callers narrow it when converted; tightening searchUids comes after B58 |
| 2 (nit) resolveSpecialFolder's `@return` gives null for an empty path, but a SPECIAL-USE match with an empty path is returned as `""` | Correct. Fixed: the SPECIAL-USE path is returned as listed, an empty one too (requireSpecialFolder refuses it); null is for an empty path on the first name match |
| 3 (nit) withImap's `@return`: if LOGOUT rejects and the fallback `close()` throws, close's error replaces `fn`'s | Wrong in practice: imapflow's `close()` (dist/esm/imap-flow.js 2525) only marks the close and runs closeConnection, whose body is wrapped in try/catch, so it doesn't throw. The TSDoc stands |

TSDoc only: no runtime change, so no new test (Step 0's compare stands; the gate reruns).

### B44 review (PR #56), fix check 1

omp on c629292, 2026-12-17 03:08:01 to 03:08:43 (42 s); 8 turns, 7,289 input, 2,493 output (914 reasoning) and
135,552 cache-read tokens; $0.0018; every command within its allowlist (read-only git and text tools, tsc and
format:check; it wrote only `.run/logs/` and its review file, ran no probe). It checked the new sentence against the
code (a SPECIAL-USE match's `""` returned, an empty name match's path null, requireSpecialFolder refusing `""`) and
read imapflow's `close()` to confirm finding 3's rebuttal. **Verdict: CONFIRMED**: finding 2 fixed, finding 3 wrong
as recorded, finding 1 recorded for after B58; no new finding, no defect and no failing gate.


**From B43 (PR #55):** `src/types/index.ts`'s `SpecialFolder` union was written out by hand from this module's role table; derive it from the real values here (as B39 and B43 did for theirs) and show a value added to the source changes the type.
