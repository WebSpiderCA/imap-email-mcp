# B50: Convert `send` to TypeScript (D37)

## Goal

Convert `src/lib/send.js` (193 lines) to `src/lib/send.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b50-convert-send` off `b49-convert-thread`,
against `b49-convert-thread`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `./errors`, `./format`, `./imapClient`, `./messageIds`, `./messageParts`, `./thread`, `./validation`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/send.js src/lib/send.ts` in a commit of its own (so history follows the file), then the conversion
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
4. **Importers:** every `./send.js` / `../send.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b49-convert-thread:src/lib/send.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b49-convert-thread`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/send.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B50 Status cell.

## Step 0

Checked against `b49-convert-thread` at 2495c68 on 2026-12-17 (Windows, Node 22.22.3, TypeScript 6.0.3, imapflow
2.12.4, mailparser 3.15.5, nodemailer 10.6.7). The spec matches the code: 193 lines (the plan's table says 191); seven
local imports (`./errors`, `./format`, `./imapClient`, `./messageIds`, `./messageParts`, `./thread`, `./validation`, all
converted) and nodemailer's `nodemailer/lib/addressparser`, which ships its own `.d.ts` (overloads: with `{ flatten:
true }` it returns `MailboxAddress[]`, `address: string`), as compose.ts already uses it; 9 exports (`appendSent`,
`envelopeRecipients`, `envelopeSender`, `markAnswered`, `markAnsweredById`, `restamp`, `sentCopySkipped`,
`SERVER_ID_NAME_CHARS`, `splitHeaders`), used by tools/send.js (all but the constant) and test/config.test.js
(`sentCopySkipped`, `SERVER_ID_NAME_CHARS`).

**Import form:** `git grep -nE "(^|[^.A-Za-z_-])send\.js\b" b49-convert-thread -- src test scripts .github
eslint.config.js .prettierignore package.json tsconfig.json` listed 9 lines before: the 2 static imports
(tools/send.js's `../send.js`, test/config.test.js's `../src/lib/send.js`), 4 comment lines naming this module
(config.ts:656, messageIds.ts:12, types/index.ts:33 and :40) and 3 naming only tools/send.js, another file that keeps
its name (server.js's import, constants.ts:17, types/index.ts:55; types/index.ts:33 names both). After, the same grep with `/` excluded before the
name (`[^.A-Za-z_/-]`) lists nothing, and the first form lists only the 4 lines naming tools/send.js. No dynamic `import()`,
no `readFileSync` of the source, and no config or script (eslint.config.js, .prettierignore, package.json,
tsconfig.json, scripts/, .github/) names `lib/send.js`, so the rename commit (e5d57ff, 100% similarity) holds only the
rename and the only test change is config.test.js's import line. README line 822 still says `send.js` (README
unchanged, as the spec says; recorded for after B58). `dist/lib/send.js` imports addressparser and `./errors.js` …
`./validation.js`; `send.d.ts` imports types from imapflow, mailparser, `../types/index.js` and `./compose.js`
(replyContext, for the target's type) (fix-dts-imports: 55 paths in 22 of 31 `.d.ts` files; 53 in 21 on the base). No
`dist/` `.js` or `.d.ts` imports a `.ts` path (CI's grep, run here); every `dist/` `.js` passes `node --check`.

**No type added to `src/types/index.ts`.** Module-private types at the top of `send.ts`, written from what the code
returns and its callers pass: the clients as `Pick`s of what each function calls (`AnsweredClient`: mailboxOpen,
search, messageFlagsAdd; `AnsweredByIdClient`: those and fetchAll, for fetchByUid; `AppendClient`: list, append;
`ServerInfoClient`: serverInfo, so sentCopySkipped's `client` is `ServerInfoClient | null`, default null);
`ReplyTarget` (`Awaited<ReturnType<typeof replyContext>>["target"]`, derived from compose.ts, whose `{ folder, uid,
uidValidity: bigint | undefined }` is what tools/common.js stores as the mail's replyTarget); `ErrorFields` (thread.ts's
form); `AnsweredStatus` (`"set" | \`failed: ${string}\``); `AnsweredByIdStatus` (that, `\`not set: ${string}\``, `"not
found in INBOX"` and `"more than one message in INBOX has that Message-ID"`; markAnsweredById resolves
`AnsweredByIdStatus | undefined`, undefined for a draft that is no reply); `SentCopySkip` (the two `skipped (...)`
texts; sentCopySkipped returns `SentCopySkip | null`); `SentCopyConfig` (`Pick<AccountConfig, "saveSent"> & { smtp:
Pick<AccountConfig["smtp"], "host"> }`); `SplitMessage` (`{ header: string; rest: Buffer }`); `RestampOptions` (`{
keepBcc: boolean }`, required, as send_draft passes it both ways); `RecipientHeaders` (`Pick<ParsedMail, "to" | "cc" |
"bcc">`). appendSent resolves `` `saved to "${string}"` ``; markAnsweredById's `parsed` is `Pick<ParsedMail, "headers" |
"inReplyTo">`; appendSent's and envelopeSender's configs are `Pick<AccountConfig, "folders">` and `Pick<AccountConfig,
"from">`. When tools/send.js is converted (B56) it reads the results through `Awaited<ReturnType<…>>`.

**Library types**, `import type`: imapflow's `ImapFlow` and mailparser's `AddressObject`, `EmailAddress` and
`ParsedMail`. Two places needed narrowing for `noUncheckedIndexedAccess` (a regex group reads `string | undefined`);
the code-only diff below shows them as the only runtime changes, each a default that never applies, so every result is
what it was:
- **splitHeaders:** `m[1].length` is now `(m[1] ?? "").length`, with a `Defensive` comment: group 1, `(\r?\n)`, is not
  optional, so it takes part in every match (mutant 16, the default changed to `"xx"`, gives no difference).
- **fieldName:** `exec(field)?.[1].trim()` is now `exec(field)?.[1]?.trim()`: the group takes part in every match, so
  the second `?.` never ends the chain (mutant 17, written as `!`, gives no difference). Preferred to a `!` (AGENTS.md
  allows it only after has()/set()), as accounts.ts and credentials.ts did for their groups.
- **From B44: searchUids' `undefined`** (no folder open, which no caller hits: each search follows its folder's open).
  Both calls read the result as a list: markAnswered's `.includes(uid)` and markAnsweredById's `.sort(…)`. Each is
  asserted `as number[]` (B46's form, as B48 and B49 did), so undefined still throws the same TypeError inside the same
  `try`, and the result is `failed: Cannot read properties of undefined (reading 'includes')` (or `'sort'`), as
  before. The comparison's undefined searches (56 markAnswered and 34 markAnsweredById cases) and mutants 1 and 2 show
  it.
- **Type-only:** `["to", "cc", "bcc"] as const` (so `parsed[key]` is typed) and `([] as AddressObject[])` for
  envelopeRecipients' `[].concat(...)`, which tsc types `never[]` (a widening of an empty array: the same concat, which
  spreads mailparser's array for a repeated header and appends a single object otherwise); the locals' `string[]`,
  `number[]` and `Map<string, string>`.

**Assertions, exactly 6** (`.run/tmp/b48/assertions.mjs`, B40's TypeScript AST count), each erased to the expression
it wraps, so none is a runtime change: the two `as number[]` above; two `(err as ErrorFields)?.message` (a caught
value is unknown; still read with `?.`); `as const` and `as AddressObject[]` in envelopeRecipients. No `!`, no
`satisfies`, no `any`, no `no-explicit-any` warning.

**TSDoc:** every export, helper, type and constant, each fact of the old JSDoc kept (B25, D17, the UIDVALIDITY rule,
the one-UID STORE, THREAD_ID before a SEARCH, MAX_ANSWERED_MATCHES and ANSWERED_BATCH, the bounded server ID, the Sent
copy, the latin1 split, the Bcc rule, the envelope from address objects only); providerSavesSent, appendSent,
headerFields and fieldName, which had none, have one. What each throws or rejects, every claim run
(`.run/tmp/b50/claims.mjs`, 40 claims, holding for the base's file, src and dist, each copied with its private
functions and constants exported): markAnswered's three sentences, the UIDVALIDITY compared as text (and not at all
when undefined), parseUid's refusal before anything is sent (a BigInt UID's TypeError too), the open's, SEARCH's
refusal and STORE's failures, a thrown text, null and an Error without a message, searchUids' undefined, a null or
undefined target, never a rejection; markAnsweredById's undefined (no headers, no In-Reply-To, headers null), its two
`not set` texts with nothing sent (no ID, 899 characters, a quote; 898 is searched), MAX_ANSWERED_MATCHES (500 read,
501 not), none / two / one / refused, ANSWERED_BATCH and the stop at two, the one UID stored, a duplicated or
unsolicited row, the open's, SEARCH's, FETCH's and STORE's failures, a match's UID that parseUid refuses, undefined, the
header's value without `inReplyTo`, and its TypeError rejections before anything is sent (null, undefined, headers that
aren't a Map, an In-Reply-To `String` can't convert); providerSavesSent's hosts; imapServerSavesSent's bound and
non-string names; sentCopySkipped's four results (an invalid value reads as the provider's skip) and its TypeError;
appendSent's folder, flag, date, `false` read the same, and its three rejections; splitHeaders' bytes, leading line
break (`rest` is the source itself), no blank line, TypeError; headerFields; fieldName; restamp's Date and Bcc rules and
TypeError; envelopeRecipients' order, repeated headers, groups at any depth, dedupe and TypeError; envelopeSender's
first address, its InputError text and TypeError.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b50/probe/probe.ts`, not committed) uses every
export as tools/send.js does (send_email: `sentCopySkipped(config)`, then `sentCopySkipped(config, client) ?? (await
appendSent(client, config, await buildRaw(…), mail.date))` and `markAnswered(client, reply.target)` with replyContext's
target; send_draft: `envelopeSender`, `splitHeaders(msg.source).header` after the `!msg?.source` check,
`envelopeRecipients(await simpleParser(…))`, `restamp` both ways into sendMessage's `raw` and appendSent,
`markAnsweredById(client, parsed)` into the result's `answered`) and test/config.test.js does (`SERVER_ID_NAME_CHARS -
"proton".length`, `{ serverInfo: null }`, a Proton ID), on withImap's `ImapFlow`; `tsc` passes, and 18
`@ts-expect-error` lines hold (a target without UIDVALIDITY; a UID as text; markAnswered compared with "not found in
INBOX"; markAnsweredById's result read as always set; a client without fetchAll; a config without smtp; the
several-accounts config to sentCopySkipped and to envelopeSender; sentCopySkipped's result read as always text; an ID
name that isn't text; a message as text and a date as text to appendSent; a client without append; a source as text;
restamp without options; keepBcc as text; the recipients as one string). A copy with the first one removed fails
`tsc`. config.test.js's `{ serverInfo: { name: ["proton"] } }` is a hostile value the types refuse; the test is
JavaScript (B62 converts the tests).

**Found and left as it is (for its own item; D50: no fix in a conversion):**
- **B37's repeated-header bug does not reach here.** envelopeRecipients reads every To, Cc and Bcc header, an array
  included (`[].concat`), and restamp works on the stored bytes, removing every Bcc field however often it repeats. The
  comparison's generated drafts had 719 with a repeated To, 58 a repeated Cc and 440 a repeated Bcc; mutant 9 (only
  the first of each, B37's shape) differs in 818 cases.
- **A latent one, unreachable today:** appendSent doesn't read the APPEND's result, so imapflow's `false` (given only
  when the connection isn't logged in, or for an empty path) would read `saved to "<folder>"`. appendSent runs only
  inside withImap after login, and requireSpecialFolder never returns an empty path, so no call reaches it; the TSDoc
  says so. A fix (treat `false` as a failure) is for its own item.
- markAnsweredById's "Never throws" (kept from the JSDoc) holds for every value send_draft passes (simpleParser's
  result); the TSDoc names the TypeError rejections a hand-made value gives.

**No behaviour change:** the code-only diff (`.run/tmp/b50/codediff.mjs`, B40's: both files through
`ts.transpileModule` with comments removed, then Prettier) differs only in the two defaults above (`(m[1] ?? "")`,
`?.[1]?.trim()`). The exported names (`.run/tmp/b50/exports.mjs`: each function's name, length and kind, async
included, and the constant's value) are the 9 above, identical for the base's file, `src/lib/send.ts` through Node's
type stripping and the built `dist/lib/send.js`. Two scripts import `git show b49-convert-thread:src/lib/send.js` (its
local imports pointed at the same `src/lib/*.ts`) twice (two instances, to show the cases are deterministic), the new
module and the built one, and compare each result or error (B47's snapshot) together with every call the module made:
- **Scripted, `.run/tmp/b50/compare.mjs`: 31,085 cases, 124,340 results, all identical.** A fake client
  (`.run/tmp/b50/fake.mjs`) records each mailboxOpen, search, fetchAll, messageFlagsAdd, list and append, answers
  SEARCH by UID or by HEADER Message-ID and FETCH by the packed UID set, and can resolve, refuse (`false`), give
  `undefined`, reject (with an Error, an empty Error, text or null) or throw at once. markAnswered: 23 UIDs (`"2"`, `"
  2 "`, `"02"`, 0, -1, 1.5, `"1:*"`, `"*"`, `"1,2"`, `"2\r\n"`, 2^32 - 1 and 2^32, null, undefined, NaN, true, `{}`,
  `[]`, `[2]`, a BigInt, a full-width digit) × 2 folders (one with CR/LF) × 7 UIDVALIDITYs (undefined, equal, other,
  as text, as a number, null, 0n) × 23 client behaviours, and odd targets and a null client. markAnsweredById: 21
  In-Reply-To values (two IDs, padded, trailing text, folded, adjacent, a quote, a backslash, `<>`, a space, 898 and
  899 characters, non-ASCII, NUL, CR, an encoded word, none, empty, `*`, other case) in 3 layouts (a repeated header,
  LF) parsed by mailparser, × 24 INBOX worlds (no match, one, a substring match, two, a padded copy, other case, a
  duplicated row, unsolicited rows, rows without envelope or with a numeric ID, unsorted UIDs, 100, 101, 250 with two
  exact, 500, 501, a FETCH failing at the 2nd batch or the 1st, undefined, refused or failing SEARCH, a UID 0, a failing
  open, a refused or failing STORE), and 13 hand-made values. sentCopySkipped: 18 hosts × 8 SMTP_SAVE_SENT values × 20
  clients (no ID, null serverInfo, Proton names in any case and padded, at and past the bound, "Not Proton", CR/LF, a
  100,000-character name, an array, false, a number). appendSent: 6 LIST results (SPECIAL-USE, by name, Gmail's, a
  \Noselect Sent, none, a failing LIST) × 4 overrides (a CR/LF one) × 4 APPEND results (success, false, a failure, APPENDLIMIT's) ×
  3 messages (empty, NUL) × 2 dates (an invalid one). 2,610 drafts generated from 47 header fragments (Date in any case,
  folded, repeated, after a space; Bcc in any case, folded, empty, without a colon, `Bcc :`, `bcc\t:`, encoded, with
  NUL, as a group, X-Bcc and Resent-Bcc; To/Cc with groups, nested groups, `undisclosed-recipients:;`, a display name
  that is an address, an encoded `@`, comments, `<>`, a non-ASCII address, a domain literal; folded Subject, latin1 bytes, a 2,000-byte
  line, a line without a colon, an empty name, a lone CR, NUL, a folded first line) with CRLF, LF and mixed line
  breaks, a leading line break, a blank line or none: splitHeaders, restamp (keepBcc both ways, a valid and an invalid
  Date), envelopeRecipients on send_draft's parse and markAnsweredById on each; odd values for every function; 322
  EMAIL_FROM values for envelopeSender. **Not one forbidden call** in any module's run (a STORE of anything but one
  validated UID with `\Answered` alone and uid set, a read-only open, a SEARCH without uid or with a HEADER ID THREAD_ID
  refuses, a FETCH of a UID no SEARCH gave or of more than ANSWERED_BATCH, an APPEND outside the resolved Sent folder or
  with flags other than `\Seen`), and **no Bcc left** when any restamp(keepBcc false) output is parsed again by
  mailparser (1,297 drafts had a Bcc field).
- **Mock server, `.run/tmp/b50/server.mjs` (the real imapflow, the tests' hoodiecrow on 127.0.0.1, a fresh server per
  module per case, since STORE and APPEND write): 442 cases, 1,768 results, all identical**, each result compared with
  every command the server got and every folder's messages afterwards (UID, flags, bytes, internal date).
  markAnswered on INBOX, Archive and a missing folder, 7 UIDs, the UIDVALIDITY as read, changed or undefined, and an
  already answered original; markAnsweredById for 10 drafts (In-Reply-To exact, two IDs, folded, other case, a quote,
  899 characters, no ID, empty, none, repeated) against 9 INBOXes (one match, two, substring matches only, other case,
  none, empty, 130 substring matches and one exact, 501 matches, already answered); sentCopySkipped on the connection's
  real server ID (none, Proton Mail Bridge, Not Proton, Dovecot) × SMTP_SAVE_SENT × 3 drafts × keepBcc × 4 Sent
  layouts (SPECIAL-USE, by name, an override, a missing override), then appendSent of the re-stamped draft. **No
  forbidden command** (a STORE other than `UID STORE <uid> +FLAGS (\Answered)`, an APPEND outside Sent or the
  override, any COPY, MOVE or EXPUNGE).

Mutants show the scripts see a change (`.run/tmp/b50/mutants.mjs`, each one change to `src/lib/send.ts`, against the
base; scripted / server differences): markAnswered's undefined search read as no matches, 56 / 0; markAnsweredById's, 34 / 0; MAX_ANSWERED_MATCHES one more, 34 / 5; ANSWERED_BATCH one more, 170 / 5 (and 374 forbidden FETCHes of 101); the search stopping at the first exact match, 36 / 0; a Bcc field kept when its name ends in a space (`Bcc :`), 1,658 / 21 (and 440 Bcc fields left when parsed again); the server ID read one character further, 9 / 0; recipients deduped with case, 198 / 0; only the first of a repeated To, Cc or Bcc (B37's shape), 818 / 0; group members not expanded, 547 / 0; a replaced Date always ending in CRLF, 156 / 0; UIDVALIDITY compared as values, not text, 504 / 0; the THREAD_ID check removed, 550 / 18 (and 535 forbidden HEADER criteria); the Sent copy without \Seen, 480 / 126 (480 forbidden APPENDs); providerSavesSent unanchored, 15 / 0. The two controls (splitHeaders' default changed, fieldName's `?.` written as `!`) give 0 / 0, as expected. The server run has no undefined search, no envelope recipients and no server ID past the bound, so those show in the scripted run only. `npm test`: 766 tests, 762 pass, 4 skipped, as on the base; the
startup tests against `dist/index.js`: 207, 204 pass, 3 skipped.

## Review

### B50 review (PR #62), step 1

omp (DeepSeek V4.1 Flash) on 4332cb6, 2026-12-17 11:08:09 to 11:16:41; 57,167 input, 37,363 output (30,328
reasoning) and 4,297,344 cache-read tokens; $0.0292; 61 turns, 70 tool calls, every command within its allowlist (one
flagged call, a false positive: the review file's own write; read-only git and text tools, reads of
`node_modules/mailparser` and `node_modules/imapflow`, the checks, logs under `.run/logs/` and a `git show` copy to
`.run/tmp/`, removed at the end; no probe script, no connection other than the test suite's own local servers).
**Verdict: APPROVED** (no defect, no minor, no nit). It found `e5d57ff` a pure rename and the built `dist/lib/send.js`
equal to the base `send.js` apart from the import extensions and the two defaults (splitHeaders' `?? ""`, fieldName's
`?.[1]?.`), each never applying because group 1 of `/\r?\n(\r?\n)/` and of `/^([^:\r\n]*):/` takes part in every
match; the six assertions erased, both `as number[]` throwing the same TypeError on searchUids' `undefined` inside the
same `try`; imapflow's APPEND giving `false` only when not authenticated or for an empty path; no importer left naming
`send.js`. Its checks: `tsc --noEmit`, `lint`, `format:check`, `build` (fix-dts-imports: 55 paths in 22 of 31 files;
no built file imports a `.ts` path), `node --check` on the two changed `.js` files, `npm test` (766: 762 pass, 4
skipped) and `entry.test.js` against `dist/index.js`, all clean; it did not run `npm audit --omit=dev` (no
dependency changed; the build stage's run reported 0). The review stage checked too: both STOREs are one
`messageFlagsAdd(String(uid), ["\\Answered"], { uid: true })` on a UID through parseUid, as before;
MAX_ANSWERED_MATCHES (500) and ANSWERED_BATCH (100) keep their values; the In-Reply-To ID still passes THREAD_ID
before the SEARCH; APPEND still goes only to `requireSpecialFolder(client, config, "sent")`; restamp still drops
every field named `bcc` unless keepBcc; envelopeRecipients' walk and `concat` are unchanged; send.ts has no EXPUNGE,
MOVE, COPY or delete call.

| Finding | Outcome |
| --- | --- |
| 1. README still names `send.js` (note, not a finding) | By design: the spec's Docs leave README unchanged; recorded for after B58 |
| 2. markAnsweredById's summary keeps "Never throws" while its `@return` names the TypeError rejections of a hand-made `parsed` (note, not a finding) | By design: the old doc's sentence is kept (no-change conversion) and holds for mailparser's values, the only ones send_draft passes; the rejections are documented beside it |
| 3. "its `headers` is set but not a Map" is broad: a non-Map object with a `has` method would not throw (note, wording only) | No change: the parameter's type is mailparser's `Map`; a duck-typed stand-in is outside the type, and the sentence is right for every ordinary non-Map value |

No step 2 code change or fix check was needed.


**From B44 (PR #56):** `searchUids` (imapClient.ts) now returns `Promise<number[] | undefined>`: imapflow gives `undefined` when no folder is open, which no caller hits today. Narrow it where this module calls it in a way that keeps today's behaviour exactly (what the JavaScript did with `undefined`), shown in the comparison; don't change searchUids.
