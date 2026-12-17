# B40: Convert `credentials` to TypeScript (D37)

## Goal

Convert `src/lib/credentials.js` (315 lines) to `src/lib/credentials.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b40-convert-credentials` off `b39-convert-accounts`,
against `b39-convert-accounts`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: nothing local. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/credentials.js src/lib/credentials.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./credentials.js` / `../credentials.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b39-convert-accounts:src/lib/credentials.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b39-convert-accounts`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/credentials.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B40 Status cell.

## Step 0

Checked against `b39-convert-accounts` at 6e4de56 on 2026-12-17 (Windows, Node 22.22.3, TypeScript 6.0.3). The
spec matches the code: 315 lines (the plan's table says 291), no local import (only `node:child_process`, `node:fs`
and `node:path`), nine exports (`CREDENTIAL_TIMEOUT_MS`, `MARKER`, `SECRET_TOOL_PATHS`, `WINDOWS_NAME_VAR`,
`WINDOWS_SCRIPT`, `credentialCommand`, `parseMacPassword`, `readCredential`, `resolvePasswords`).

**Import form:** `git grep -n "credentials\.js\b" -- . ':!docs/backlog'` listed 12 lines before: three importers
(`src/index.js` through `./lib/credentials.js`, `test/accounts.test.js` and `test/credentials.test.js` through
`../src/lib/credentials.js`), comments in `src/lib/config.js`, `src/types/index.ts`, `scripts/save-password.ps1` and
`test/credentials.test.js`'s header, three README lines and two CHANGELOG lines. After, every importer names
`credentials.ts`, and so do the comments in `config.js`, `types/index.ts` and `save-password.ps1` (its CRLF kept). Left
as they are: README (unchanged, as it still says `validation.js` and `accounts.js`), CHANGELOG (2.x history) and
the test's header comment (so each test's change is its import line only). No `.js` import of this module is left.
**No config names the file** (not `eslint.config.js`, `.prettierignore`, `package.json`, `tsconfig.json`, `scripts/`;
`ci.yml` names only `test/credentials.test.js`), so the rename commit holds only the rename. `dist/lib/credentials.js`
imports only `node:child_process`, `node:fs` and `node:path`; `credentials.d.ts` imports `../types/index.js` (type
only); `fix-dts-imports` rewrites 12 paths in 9 of 31 `.d.ts` files (11 in 8 on the base). No `dist/` `.js` or `.d.ts`
imports a `.ts` path.

**No type added to `src/types/index.ts`:** nothing outside this module (index.js and the tests aside) uses its shapes.
`MarkExecFile` there is attachments.js's execFile (no output read, other options), so it isn't shared. Module-private
types at the top of `credentials.ts`: `CredentialExecOptions` (timeout, windowsHide, maxBuffer, `encoding: "buffer"`,
`env`), `CredentialCommand` (`{ file; args; options }`), `CredentialCommandOptions` and `ReadCredentialOptions`
(`platform?: NodeJS.Platform`, `env?: NodeJS.ProcessEnv`, `exists?` / `execFile?`), `CredentialExecFile` (Node's
signature, the callback's three values `unknown`: the code checks each before reading it, and a stand-in may give
text, bytes or nothing), `ReadPassword` and `ResolvePasswordsOptions`, `PasswordConfig` (`Pick`s of AccountConfig's
`imap` and `smtp`: what resolvePasswords reads and sets) and `ErrorField`. resolvePasswords is generic
(`<T extends PasswordConfig>(config: T, …): Promise<T>`), so index.js's AccountConfig comes back as itself.
`SECRET_TOOL_PATHS` is annotated `readonly [string, ...string[]]` (never empty, so `[0]` is a string) rather than
`as const`: credentials.test.js calls `SECRET_TOOL_PATHS.includes(file)` with a string, which a tuple of literals
refuses. The array is the same at runtime (not frozen).

**Narrowing, and every runtime change** (a code-only diff, `.run/tmp/b40/codediff.mjs`: both files through
`ts.transpileModule` with comments removed, then Prettier; nothing else differs):
- failureReason: a module-private `getErrorField(err, "code" | "killed" | "signal")` replaces `err && err.code` (and
  `.killed`, `.signal`): `Reflect.get` on an object or function (own, inherited and getter fields alike), undefined for
  a falsy value and a primitive, as the old gave unless a primitive's prototype were patched. The exit code is read
  once into `code` and narrowed by `typeof` (the old read `err.code` twice there, for `typeof` and for the value). That
  is the only difference, and only a getter or Proxy sees it: the compare's 120 logging-Proxy errors give the same
  outcomes, and 64 of them (every error whose `code` is a number) show one `code` read fewer.
- parseMacPassword: `MACOS_PASSWORD_LINE.exec(line)?.[1]` with a Defensive `return null` when undefined (the line
  passed `.test` of the same regex, which has no `g` flag, and its group always takes part; the old would throw
  TypeError there); the hex digits group is read once into `digits` and tested `!== undefined` instead of the match
  being truthy (the group always takes part when the pattern matches).
- resolvePasswords: the `.catch` callback's reason is typed `Error` (read's contract: readCredential rejects only with
  Errors), with no check, so any other reason behaves as before (null: TypeError; an object with no message:
  `undefined` in the text); the compare's 439 TypeError rejections show it. `cache.get(name)!` right after
  `has()`/`set()`.
- `env || {}` (envGet, childEnvironment) stays for a JavaScript caller's null environment; `String(stderr)` stays in
  parseMacPassword though its parameter is now a `string`.
- **Assertions, exactly** (`.run/tmp/b40/assertions.mjs`, a TypeScript AST count): one non-null `!` (above); no `as`
  (the two in the imports are renames), no `satisfies`, no `any`, no `no-explicit-any` warning.

**TSDoc:** every fact of the old JSDoc kept (B8; the three platforms' commands and why `-g` not `-w`; the marker,
2.1.1 CR1 and CR10; no PASSWORD variable in the child, 2.3 audit AC5; no secret in a log, error, result or command
line; the script's exit codes; SecurityTool's output forms), with each parameter and result, and what throws:
credentialCommand TypeError for null `options` or a non-function `exists` (Secret Service only); parseMacPassword
nothing; readCredential TypeError (synchronously, before any promise) for null `options`, otherwise a rejection with
an Error naming the credential, never the value or output, and with no `cause`; resolvePasswords rejects with
`<VARIABLE>: <read's message>` or TypeError for a null config, `imap`, `smtp` or options.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b40/probe.ts`, not committed) calls every export
as index.js (resolvePasswords on an AccountConfig, the result used as one), accounts.test.js (a stand-in read from a
table) and credentials.test.js (credentialCommand on each platform with `env` and `exists`, the options' env read by
WINDOWS_NAME_VAR, the encoded script decoded, `SECRET_TOOL_PATHS.includes`, readCredential with Node's execFile, a
recording fake like the tests' and one that throws, parseMacPassword, reads that record or throw) do; `tsc` passes,
and 21 `@ts-expect-error` lines hold (a numeric name; platform "plan9"; `exists` on a number; null options; a numeric
environment value; an unknown option; another encoding; a numeric argument; writing SECRET_TOOL_PATHS; an empty one;
an execFile with a numeric file; readCredential with null options; the password as a number; parseMacPassword on a
Buffer; its result unnarrowed from null; resolvePasswords on a ServerConfig, on null, with a sync read, a read by
number, its result as a ServerConfig, a numeric passCredential). A copy with the first one removed fails `tsc`. As
written, accounts.test.js's stand-in (`creds[name]` from a table) gives `string | undefined`, which `tsc` would refuse
when the test is converted; the probe reads it with `String(…)`.

**Found and left as it is (notes, not defects; D50):** (1) On Linux (and other Unix) the Secret Service's output is
decoded as UTF-8 with replacement: a stored value that isn't UTF-8 becomes U+FFFD characters and is sent as the
password, where macOS refuses non-UTF-8 and Windows non-UTF-16. save-password.sh stores UTF-8, and only items marked
for this server are read, so only a hand-made item can hit it. (2) Any error with `killed` or a `signal` is reported as
"it took longer than 30 s", including a child killed by a signal from elsewhere. For the owner to decide whether either
is an item.

**No behaviour change:** the exported names and values, from `.run/tmp/b40/compare.mjs` importing `git show
b39-convert-accounts:src/lib/credentials.js` and `credentials.ts` through Node's type stripping, are the same: the
nine above (each function's name and length, each constant's JSON) and WINDOWS_SCRIPT's text exactly. **No credential
store is touched:** the script replaces child_process's functions with a guard that throws and counts (synced into the
ESM bindings with `syncBuiltinESMExports` before either module is imported), replaces `process.env` with a fake one,
gives every readCredential call a fake execFile and every resolvePasswords call a fake read, and uses placeholder
passwords (`fake-pass-…`). The guard is hit 16 times, all on purpose (8 for readCredential's default execFile on four
platforms, 6 for options 0, "x" and [], 2 for resolvePasswords with no options): each is a rejection, as before. The
script compares **7,260 results, all identical** (the value, or the error's class, code, message, whether it has a
`cause` and its own keys; for readCredential also every call the fake got: file, arguments and options with the
child's environment in order): credentialCommand 2,812 (12 names: quotes, `$(…)`, line breaks, U+2028, non-ASCII,
`%SystemRoot%`, `-g`, NUL, 10,000 characters; × 10 platforms × 22 environments: SystemRoot as a drive path, upper,
lower and both cases, relative, UNC, root-relative, forward slashes, "", `C:`, a number, null, an object, inherited,
`__proto__` and null-prototype; every PASSWORD variable in any case beside look-alikes; stale name variables; undefined
values; key order; plus 6 non-object environments, 7 `exists`, defaults, 9 option values, 18 non-text names and a
logging-Proxy environment per platform, whose reads are the same); parseMacPassword 74 (19 passwords and 7 byte strings
through SecurityTool's forms, with newlines, quotes, backslashes, non-ASCII, NUL, a BOM, invalid UTF-8, an encoded
surrogate, overlong, 32 KiB of line breaks, 80,000 hex digits and a 70,000-character quoted value; no line, several
lines, CRLF, case, spacing, odd and bad hex, the quoted copy, unterminated, and 10 non-texts); readCredential 1,481 on
win32, darwin, linux and freebsd (33 errors: every exit code's meaning, 0, -1, NaN, 2.5, "2", 2n, ENOENT, EACCES, the
max buffer, a timeout, killed or a signal alone, no code, inherited and getter codes, a thrown text, number, true,
function, plain object and array; 19 stdouts × 13 stderrs: a trailing newline, CRLF, a newline alone, quotes and
newlines, non-ASCII, invalid UTF-8, a BOM, NUL, empty, 64 KiB and one byte more, text, undefined, null, 0, an object, a
Uint8Array, and macOS output with and without the marker; falsy errors; the callback sync, twice and never; 8 thrown
values from execFile; 4 non-functions; every environment and name; the default execFile and environment; 120
logging-Proxy errors); resolvePasswords 2,889 (10 reads: resolving, rejecting with an Error, null, text or an object,
throwing at once, empty, undefined, a non-promise; × IMAP and SMTP credentials null, "", a name and a shared name ×
passwords unset, "" and set × sharesImapPassword: 2,880 configs, each with the config afterwards and the reads in
order; and 9 bad calls), and the same object returned. No message holds a placeholder password. Every failure reason
is covered (each listed in the script's tally). The built `dist/lib/credentials.js` gives the same 7,260. Mutants show
the script sees a change: `.run/tmp/b40/mutant.ts` (PASSWORD matched in upper case only, Linux's exit 1 as 2, macOS's
not-found exit as 45) 212 differences; `mutant2.ts` (the quoted form's closing quote kept, a 64,000-byte buffer, a
blank value taken as empty) 4,119. **Not run here:** the real commands. `npm test`'s own Windows round-trips
(uniquely named `imap-email-mcp-test-*` credentials, deleted afterwards) run the real PowerShell reader on this build,
and CI's ubuntu jobs run save-password.sh's Linux path with stand-ins.

## Review

### B40 review (PR #52), step 1

omp (B40-review-1) reviewed 075d932: 2026-12-17 00:12:23 to 00:16:17, 50,316 input, 14,471 output and 891,776
cache-read tokens (10,198 reasoning), $0.0118. Verdict APPROVED with one naming nit. Its gate in its worktree: tsc,
lint, format:check and build clean; credentials and accounts tests alone, then `npm test`: 766 tests, 762 pass, 4
skipped; audit 0; node --check clean. Every call on its allowlist (read-only git and text tools, the checks, scratch
only under `.run/`; no probe script; no credential store touched outside `npm test`). It named the two pre-existing
edge cases (Linux non-UTF-8 values; any killed/signal error reported as the 30 s timeout) as recorded, not defects:
pre-existing, recorded for after B58 (D37).

### B40 review (PR #52), step 2

| Finding | Outcome |
| --- | --- |
| 1 (nit) the new helper `errorField` is not verb-first (AGENTS.md: functions verb-first, `get…` derives a value) | Fixed: `getErrorField`, its TSDoc summary imperative ("Read a field of …"); Step 0 above names it |

A rename only: no runtime change, so no new test (the compare in Step 0 stands; the gate reruns).

#### Leftover nits (step 2)
- `src/lib/accounts.ts:414` (B39): the same helper, `errorField`, is not verb-first either; outside this PR, for the
  nits sweep.

### B40 review (PR #52), fix check 1

omp on 7486955, 2026-12-17 00:18:24 to 00:19:08 (44 s); 9 turns, 8,292 input, 2,713 output (1,197 reasoning) and
162,048 cache-read tokens; $0.0021; every command within its allowlist (read-only git, cat and grep, tsc, lint and
format:check; edits only to its review file). **Verdict: CONFIRMED**: the nit fixed (`getErrorField` at every call,
TSDoc summary imperative, no stale name in credentials.ts), no new finding; tsc, lint and format:check clean. PR CI on
7486955 green (run 49999481443). No leftover nits from the fix check.
