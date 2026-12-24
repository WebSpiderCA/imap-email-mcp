# B56: Convert `tools/send` to TypeScript (D37)

## Goal

Convert `src/lib/tools/send.js` (319 lines) to `src/lib/tools/send.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b56-convert-tools-send` off `b55-convert-tools-drafts`,
against `b55-convert-tools-drafts`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `../attachments`, `../compose`, `../constants`, `../errors`, `../format`, `../imapClient`, `../move`, `../send`, `../smtpClient`, `../validation`, `./common`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/tools/send.js src/lib/tools/send.ts` in a commit of its own (so history follows the file), then the conversion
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
  (`git show b55-convert-tools-drafts:src/lib/tools/send.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b55-convert-tools-drafts`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/tools/send.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B56 Status cell.

## Step 0

Checked on `b56-convert-tools-send` against `b55-convert-tools-drafts` (d8e1865) on 2026-12-23 (Windows, Node 22.22.3,
TypeScript 6.0.3, imapflow 2.12.4, nodemailer 10.6.7, mailparser 3.15.5). The spec matches the code: 319 lines
(`send.ts`: 448), eleven local imports, all converted, plus mailparser; three exports (`SEND_DISABLED`, `sendTools`,
`sendHandlers` with `send_email` and `send_draft`), imported only by `src/lib/server.js`; no test imports the module.
pi made the conversion; Claude read it whole against the old file and made the proof below.

**Import form:** `git grep -nE "tools/send\.js\b|\./send\.js"` outside `docs/` listed 4 lines on the base: server.js's
import and three comments (constants.ts, types/index.ts twice). All four now name `send.ts` and the grep lists nothing.
The rename commit is a 100% rename; `git diff --stat b55-convert-tools-drafts -- test/` is empty. No `dist/` `.js` or
`.d.ts` imports a `.ts` path.

**No type added to `src/types/index.ts`; five of its types used:** `AccountConfig`, `ToolArgs`, `ToolConfig`,
`ToolDefinition` and `OriginalState`. Module-private types at the top of `send.ts`: `SendToolsConfig`, `SentMail`,
`ErrorFields`, `SentCopyResult`, `EmailAnswered`, `DraftAnswered`, `SendEmailResult` and `SendDraftResult`, most derived
from the functions that make the values. `SENT_DRAFT_MESSAGES` is `Record<OriginalState, string>`: a state without a
sentence is a compile error (TS2741), and so is a sentence without a state (TS2353); both tried. `sendHandlers` isn't
annotated, so each method keeps its own result type (B52's form). The two Sets stay module-level (D50).

**The running code differs in two lines** (both files through `transpileModule`, comments removed):
- `meta.size > MAX_SEND_BYTES` is now `meta.size !== undefined && meta.size > MAX_SEND_BYTES`: undefined compared was
  false already.
- `!msg?.source` is now `!(msg && msg.source)`: `msg` may be `false`, which has no `source` for tsc.

**Values assigned inside callbacks:** `sentCopy` and `answered` are declared with their full types, which was enough.
`mail` is assigned from `withImap`'s result, not inside its callback, so it needed nothing.

**Assertions: six `as`, all `(err as ErrorFields)` on a caught value** (lines 286, 293, 294, 398, 411 and 427), to read its
`message` or `outcomeUnknown`. `ErrorFields` is `Record<string, unknown>`, without null or undefined: `.message` of a
caught null or undefined throws, as in the JavaScript. send.ts's form (`?.message || String(err)`) isn't used: it gives
another text for a thrown string and for an Error without a message. No `!`, `any`, `satisfies` or directive.

**Comments corrected by this stage:** send_draft's said a draft is never sent twice by this process, which isn't so (finding 1
below); two said the flagged draft's sentence must keep its text for the description to stay true, but the description is
made from it; send_email's refusals left out replyOptions', and send_draft's left out assertExists', the open's and the
FETCH's; an SMTP host is SMTP_HOST, else IMAP_HOST.

**Found and left as it is** (the base does the same; each for its own item after B58):
1. **A sent draft that stays in Drafts unflagged is sent again by a second send_draft call.** When the server refuses to flag
   it, the folder can't be reopened or its UIDVALIDITY changed, the result says "do not retry", but the process doesn't
   remember the draft, so only that text prevents a second send. Reproduced with real imapflow in both layouts. Fix:
   remember it as `draftsOutcomeUnknown` does. Medium: a mail can't be taken back.
2. **A caught null or undefined after the send makes the call reject, though the message went out**, because `.message` throws
   inside the catch. send_draft: from the Sent copy, the reopening or the removal. send_email: only from the connection
   made after the send. The claim is then released, so a retry sends again. imapflow rejects with Errors, so low. Fix:
   `err?.message`. The comments "Nothing below throws" hold for every other thrown value tried.
3. **send_draft also rejects after the send if imapflow's `close()` throws** once LOGOUT has failed (withImap's `finally`);
   send_email reports it. imapflow's `close()` isn't meant to throw, so low.

**No behaviour change** (`.run/tmp/b56/`): the base's file, `src/` and the built `dist/` run on the same cases, and each
result (key order included) or error (class, message, own fields) is compared with the arguments read, every client call
with its arguments, the SMTP commands, the bytes sent and the folders afterwards. The clock is fixed; generated Message-IDs
and boundaries become numbered tokens. Every send went to a server on localhost.
- **Exports:** names, kinds, lengths and async-ness identical for the three.
- **Tool list:** 15 configs, byte-identical JSON.
- **Scripted imapflow** (`compare.mjs`; its prototype replaced, so the real withImap, compose.ts, send.ts and move.ts run; the
  base's file also runs a second time, to show the cases are deterministic): **2,386 cases, 7,158 comparisons, 0
  differences.** Sending off and no SMTP host (96); arguments (175); the draft's flags, size, source, recipients and a
  failure at each step before the send (167); SMTP refusals, a connection lost before and after the data, the retry, two
  calls at once and two accounts on one mailbox (38); what follows a draft's send (972) and an email's (841): each Sent
  copy, reopening, removal and \Answered outcome, with 12 kinds of thrown value; a connection that fails to close (48);
  outbox files, one rewritten during the send (44); 25 MiB messages at and over the bound (5).
- **After an accepted send** the only rejections are findings 2 and 3, the same on the base, `src/` and `dist/`.
- **Real imapflow** (`real.mjs`; hoodiecrow, a fresh server per case, both layouts): **108 cases, 216 comparisons, 0
  differences**: replies, forwards, files, groups, refused commands, a changed UIDVALIDITY. No sent bytes hold a Bcc, the
  Sent copy keeps it, every STORE and EXPUNGE names one UID, and another draft flagged \Deleted is never purged.
- **Broken copies** (`mutants.mjs`): **39 of 39 caught.**
- One case, two different drafts sent at once, is compared without the order between the two calls: it varies by run.
- `npm test`: 766 tests, 762 pass, 0 fail, 4 skipped, as on the base. The CI `dist` job's form: 207 tests, 204 pass, 3
  skipped. Type check, lint, format check and build clean; `npm audit --omit=dev`: 0 vulnerabilities.

## Review

### B56 review (PR #69), step 1

omp on 836bbd2 (6.4 min, $0.0278): approved, no defect, three nits. Claude read the whole diff too, against the old file and the
functions the comments describe, and found nothing more. The bugs in Step 0's list stay as recorded, for their own PR.

| Finding | Outcome |
| ------- | ------- |
| 1. `send_email`'s `@param config` leaves out the Sent folder's override | Fixed: named. The Sent copy and the reply_to_latest check read it. |
| 2. `send_email`'s `@return` gives an order that holds only for a new message | Fixed: it follows the handler, a reply or forward and a new message named apart. |
| 3. `sent_copy`'s type includes `null`, which no result has | Fixed: `SentCopyResult` has no null, and the variables are `SentCopyResult \| null`. `send_draft` needs nothing more; `send_email` has a seventh `as` (on the result's `sent_copy`), since tsc doesn't follow an assignment in a callback. |

Comments and types only: the JavaScript made from `send.ts`, comments removed, is identical to 836bbd2's, so Step 0's proof holds.

### B56 review (PR #69), fix check 1

omp on 51eb9fe (1 min, $0.0041): confirmed, the three findings fixed, nothing new. No nits left.
