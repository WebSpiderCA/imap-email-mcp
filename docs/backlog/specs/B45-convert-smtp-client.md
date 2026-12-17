# B45: Convert `smtpClient` to TypeScript (D37)

## Goal

Convert `src/lib/smtpClient.js` (125 lines) to `src/lib/smtpClient.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b45-convert-smtp-client` off `b44-convert-imap-client`,
against `b44-convert-imap-client`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `./config`, `./constants`, `./errors`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/smtpClient.js src/lib/smtpClient.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./smtpClient.js` / `../smtpClient.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b44-convert-imap-client:src/lib/smtpClient.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b44-convert-imap-client`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/smtpClient.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B45 Status cell.

## Step 0

Checked against `b44-convert-imap-client` at e6085d1 on 2026-12-17 (Windows, Node 22.22.3, TypeScript 6.0.3,
nodemailer 10.6.7, smtp-server 3.21.12). The spec matches the code: 125 lines (the plan's table says 117); local
imports `./config`, `./constants`, `./errors` (all converted), plus `nodemailer`; one export, `sendMessage` (used by
tools/send.js and test/send.test.js). nodemailer 10 ships its own declarations (`dist/esm/*.d.ts`), so no local
declaration and no `@types/nodemailer` were needed.

**Import form:** `git grep -nE "(^|[^.A-Za-z_])smtpClient\.js\b" b44-convert-imap-client -- src test scripts .github
eslint.config.js .prettierignore package.json tsconfig.json` listed 5 lines before: 1 static import in
tools/send.js, 1 in test/send.test.js, and 3 comments (constants.ts, errors.ts, types/index.ts). After, it lists
nothing: each names `smtpClient.ts`. No dynamic `import()` or `readFileSync` of the source, and no config or script
names the file, so the rename commit holds only the rename. The tests' change is that one import line (`git diff -U0
test/`). README line 822 still says `smtpClient.js`, as it names the modules converted before (README unchanged, as
the spec says). `dist/lib/smtpClient.js` imports `./config.js`, `./constants.js` and `./errors.js`;
`smtpClient.d.ts` imports `AccountConfig` from `../types/index.js` (fix-dts-imports: 30 paths in 17 of 31 `.d.ts`
files). No `dist/` `.js` or `.d.ts` imports a `.ts` path (CI's grep, run here).

**No type added to `src/types/index.ts`.** Module-private: `ErrorFields` (`Record<string, unknown> | null |
undefined`: a caught send failure's fields read as unknown; the same form and name as imapClient.ts's, kept private in
each, since the two clients don't import each other and sharing it would change imapClient.ts: a refactor after B58)
and `SmtpTransporter` (`Transporter<SMTPSentMessageInfo, SMTPTransportOptions>`, what smtpTransport returns and
smtpSend takes). nodemailer's types are used as they are: `SendMailOptions` (the message), `SMTPSentMessageInfo` (the
result), and the `use("stream", …)` plugin's MailMessage and MimeNode by inference (`createReadStream`'s rest
parameters and `Readable.pipe`'s signature come from the assignments). `sendMessage(config: AccountConfig, mail:
SendMailOptions): Promise<SMTPSentMessageInfo>`; smtpSend, smtpLoginError, smtpTransport and smtpRequiresStartTls
take the AccountConfig; outcomeUnknown takes `ErrorFields` and a boolean, smtpLoginError a non-null `Record<string,
unknown>` (the EAUTH check narrows it); sendUnknown's `reason` is unknown (an error's `message`, or `String` of it).

**nodemailer's result type carries an index signature** (`SentMessageInfo`'s `[key: string]: any`, which
`SMTPSentMessageInfo` extends): a field it doesn't declare reads as `any` for a caller (the probe shows
`info.outcomeUnknown` type-checks as a number). This module writes no `any`, and its callers read only the declared
`messageId`; narrowing the result (a `Pick` of the declared fields) would be a new type of the export's, so it is left
to the refactor after B58. No `no-explicit-any` warning.

**Narrowing, and every runtime change** (`.run/tmp/b45/codediff.mjs`, B40's: both files through
`ts.transpileModule` with comments removed, then Prettier): smtpSend's catch and sendMessage's catch each gain `const
failure = err;` (the assertion to ErrorFields, erased) and read `failure.*` (and pass `failure`) where they read
`err.*`; `throw err` is unchanged. The same fields in the same order and number (the comparison reads them through a
Proxy). The rest is line breaks Prettier made. **Assertions, exactly** (`.run/tmp/b45/assertions.mjs`, a TypeScript
AST count): `err as ErrorFields` twice (a caught value is unknown). No `!`, no `satisfies`, no `any`.

**TSDoc:** every fact of the old JSDoc kept (B5's requireTLS before AUTH, ETLS and the ESOCKET/CONN certificate
case, D13 and the 354 to DATA, ESTREAM, 2.3 audit AC2 and serverText's echo forms, the unbounded "Invalid login"
before); added for smtpTransport, every parameter and result, `ErrorFields`, `SmtpTransporter`. What throws, each claim
run (`.run/tmp/b45/claims.mjs`, 16 claims hold): smtpSend rejects with TypeError when sendMail's error is ESOCKET on
CONN with an `originalCode` that can't be made text (an object with no prototype), STARTTLS required or not (a symbol
or an object with `toString` is made text), or, for the "STARTTLS failed" error, when its `message` is a symbol or an
object with no prototype (the "did not offer" error doesn't read it); sendUnknown throws TypeError for such a
`reason`; smtpLoginError for such a `message` when it is the text used (a symbol is made text); the transport is closed
once, last, whatever happens; NO_CONTENT_ACCESS wins over the message's own switches; a refused part (a path or URL)
arrives as nodemailer's ESTREAM with `originalCode` EFILEACCESS or EURLACCESS, after DATA, so the ESTREAM rule is what
keeps it "not sent" (the local-server cases below show it).

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b45/probe/probe.ts`, not committed) calls
sendMessage as tools/send.js does (send_email's mailFromArgs object with NO_CONTENT_ACCESS, files as compose's
attachments, a forward's prepared X-Forwarded-Message-Id header, `info.messageId` as text; send_draft's `{ raw,
envelope: { from, to } }`) and as test/send.test.js does (parts as `{ path }` and `{ href }`, `raw: { path }`, a text
message; its `loadConfig` Config narrowed to the single account's); `tsc` passes, and 10 `@ts-expect-error` lines hold
(a ServerConfig; loadConfig's Config unnarrowed, as the JavaScript tests pass it today, which B62 will narrow; the
tests' `{ smtp: { host } }`; no message; the raw text as the message; an unknown field in a literal; numeric envelope
recipients; the promise as the info; `messageId` as a number; `envelope.to` as text). A copy with the first one
removed fails `tsc`.

**Found and left as it is (notes, not defects; D50):** (1) A STARTTLS upgrade that fails for a reason other than a
certificate (a server that answers STARTTLS 220 and then sends something that isn't TLS) reaches the caller as
nodemailer's ESOCKET on CONN as it is (`ERR_SSL_WRONG_VERSION_NUMBER`, OpenSSL's "wrong version number"), not as
"STARTTLS ... failed, so neither the password nor the message was sent": nodemailer 10 raises ESOCKET, not ETLS, for
that handshake, and smtpSend matches ESOCKET only for a certificate code. Nothing was sent (the password neither), so
only the wording is lost. For the owner: an item could report any ESOCKET during a required upgrade that way, telling
it apart from a refused connect (also ESOCKET on CONN). (2) The result type's index signature above.

**No behaviour change:** `.run/tmp/b45/compare.mjs` imports `git show b44-convert-imap-client:src/lib/smtpClient.js`
(its local imports pointed at the same `src/lib/*.ts`) twice (a run against itself, to show the cases are
deterministic), the new module through Node's type stripping and the built `dist/lib/smtpClient.js`, with `nodemailer`
replaced for each by a scripted fake (a `module.registerHooks` resolve hook, `.run/tmp/b45/hooks.mjs`) that hands the
real nodemailer on for the local-server cases, and compares **2,627 results, all identical** for all three (the
value with undefined, -0, NaN, Buffers and hidden fields kept apart, or the error's class, message and own fields,
`outcomeUnknown` among them; the call log: the options given to createTransport, the plugin's step, the message given
to sendMail, createReadStream's and pipe's arguments and pipe's result, `done`, close; for Proxy-wrapped errors the
fields read in order; for local-server cases the server's log). **Scripted (2,523):** 89 error kinds (ETLS refused
with a reply, an empty or numeric reply, another or no command; ESOCKET on CONN with each certificate code and near
misses, no, null, numeric, symbol, null-prototype and object `originalCode`, on another command; EAUTH with the reply,
each echo form of a password with quotes, a backslash and a line break, 301 code points, breaks, an empty or numeric
reply, Missing credentials, empty, missing, symbol, null-prototype and object messages, a plain object; EENVELOPE at
MAIL FROM and RCPT TO, EMESSAGE 554 and 451, EPROTOCOL 421, responseCode 0, NaN, text and null; ECONNECTION,
ETIMEDOUT (also SOCKET_TIMEOUT), ESTREAM with and without a reply code, EFILEACCESS, EURLACCESS, EABORT; a TypeError,
messages of every kind, a string, empty string, numbers, false, null, a symbol, `{}`, `[]`, null-prototype objects)
and the same through Proxies, each × 4 handover stages (none, stream created, piped, piped twice) × 3 TLS modes
(secure, STARTTLS required, plain); a thrown undefined, a synchronous throw and resolved values (info, undefined,
null, false, text) for each; 576 option combinations (secure, requireTls, the certificate check, user, password, name,
host) and 36 loose ones; the login error for 8 hostile configs × 4 replies; 13 messages (switches off, raw, path
parts, undefined, null, empty, text, a list, a hidden field, a symbol key, a throwing getter, `__proto__`); 5 hostile
configs. **Local servers (104, real nodemailer, 127.0.0.1 only; no real SMTP server, no real mail):** smtp-server in
4 TLS kinds (secure, STARTTLS required, STARTTLS opportunistic, plain) × 16 phases: success; the connect refused
(421) or dropped; AUTH refused (535 echoing the password) or dropped; MAIL FROM refused or dropped; RCPT TO refused,
one of two refused, or dropped; dropped when the server's data handler starts (nodemailer reports the connection
closed before it started writing: not handed over), during the data (4 MiB, at 64 KiB), after the data before the
reply; refused after the data (554, 421); dropped after the 250; and per TLS kind a text path, an html URL,
an attachment path and URL, a raw path. Also an untrusted certificate (secure, STARTTLS required, opportunistic),
STARTTLS required and not offered, secure against a plain server, no password, no user or password; a scripted
server dropping at the DATA command, answering it 451, dropping right after 354 and after the data, and accepting;
STARTTLS answered 454, answered 220 and then not TLS, or dropped, each with and without SMTP_REQUIRE_TLS; a closed
port (plain and secure). D13 holds in every one: "unknown whether it was sent" (with `outcomeUnknown`) exactly for
drops during or after the data before the reply (10 of the 104: 4 TLS kinds × 2, and the scripted drops right after
354 and after the data), never for a drop before nodemailer writes the data, a reply, a refused part, or a drop after
the 250. Of the reference results 164 are
TypeErrors, 696 outcome-unknown, 386 login errors and 147 STARTTLS errors. The exported names and each function's
name and length are identical (`.run/tmp/b45/exports.mjs`: `sendMessage`, 2). Mutants show the script sees a change:
the ESTREAM check dropped, 356 differences; the handover set at createReadStream instead of pipe, 466 (13 of them
local-server cases: nodemailer creates the stream before MAIL FROM, so drops at MAIL FROM, RCPT TO and the DATA
command would read as "unknown"); an empty STARTTLS reply counted as a refusal, 20; STARTTLS required with
SMTP_SECURE=true too, 862.

## Review

### B45 review (PR #57), step 1

omp (DeepSeek V4.1 Flash) on dfacc57, 2026-12-17 03:37:47 to 03:47:57; 59,519 input, 36,081 output and 1,538,688
cache-read tokens; $0.0210; 24 turns, every command within its allowlist (no flagged call; no probe script, no
connection other than the test suite's own local servers). **Verdict: APPROVED** (no defect, no minor, no nit). It
found `9eb21fb` a pure rename, the only runtime difference `const failure = err;` in the two catch blocks (the same
fields read in the same order, `throw err` unchanged, so D13's handover at `pipe` and the ESTREAM and `responseCode`
checks are as before), every importer naming `smtpClient.ts`, exactly two `err as ErrorFields` assertions and the
TSDoc claims matching the code. Its checks: `tsc --noEmit`, `format:check`, `lint`, `build` (fix-dts-imports: 30
paths in 17 of 31 files; no built file imports a `.ts` path), `test/send.test.js` (14 pass), `npm test` (766: 762
pass, 4 skipped) and `npm audit --omit=dev` (0), all clean.

| Finding | Outcome |
| --- | --- |
| 1. `SMTPSentMessageInfo`'s `[key: string]: any` index signature lets a caller read an undeclared field as `any` (observation, already in Step 0) | Recorded for after B58 (D37); no change |
| 2. A non-certificate STARTTLS failure (220, then not TLS) passes nodemailer's ESOCKET/CONN text without the "neither the password nor the message was sent" wording (observation, already in Step 0) | Recorded for after B58 (D37); no change |

No step 2 code change or fix check was needed.
