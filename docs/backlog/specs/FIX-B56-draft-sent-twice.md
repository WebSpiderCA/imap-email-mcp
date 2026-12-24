# FIX-B56: a sent draft is never sent a second time

**Size:** S. **Order:** after FIX-B37, before FIX-LOWS. **Kind:** bug fix (B56's findings 1 to 3, D37). In 2.3.0 too.

## The bug

After `send_draft` sends a draft it removes or flags it. When that fails (the server refuses the flag, Drafts can't be
reopened, or its UIDVALIDITY changed) the draft stays in Drafts looking unsent. A second `send_draft` call sends it again.
Only the first result's "do not retry" text stands in the way, and an assistant can lose that text from its context.

## What to build

1. `send_draft` remembers every draft whose send was accepted and that may still be in Drafts unflagged, for as long as the
   process runs. A later call for the same draft is refused before anything is sent, with an InputError that says it was
   already sent by this server, when, and that the copy left in Drafts can be deleted.
2. **What "the same draft" means:** the SHA-256 of the draft's source as read, with the account's host, port and user. Not the
   UID: after a UIDVALIDITY change the same draft has another UID, and its old UID may name another draft, which must still
   be sendable. Flags aren't in the source, so they don't matter. Editing the draft (`update_draft`) makes new bytes, so an
   edited draft can be sent.
3. The hash is recorded as soon as the SMTP server has accepted the message, before anything else can fail, and is dropped
   only when the draft is known to be gone or flagged \Deleted. A send refused by the server records nothing.
4. Findings 2 and 3: after an accepted send the call never rejects. A caught `null` or `undefined` is reported in the result
   like any other failure, in `send_draft` and `send_email`; so is a `close()` that throws after a failed LOGOUT.

## Rules

- `draftsInFlight` and `draftsOutcomeUnknown` keep doing what they do.
- What a successful send returns doesn't change, nor any existing refusal's text or order. The new refusal comes after the
  existing checks on the draft and before the send.
- No new setting, no file written. A restarted server doesn't remember: say so in the comment and in the README line.

## Tests (each fails on the old code)

- The flag refused, the reopen failed, UIDVALIDITY changed: a second call is refused and the SMTP server has one message.
- After a UIDVALIDITY change: the same draft under its new UID is refused; another draft under the old UID is sent.
- The draft edited with `update_draft` after such a send: it is sent.
- A send refused by SMTP, then a second call: it is sent.
- Two accounts holding byte-identical drafts: each can be sent once.
- Findings 2 and 3: the result says `sent: true` with the failure beside it.

## Docs

CHANGELOG `### Fixed`. README: one line where send_draft's behaviour after a failed removal is described, if it is.

## Open questions

None.

## Step 0

Checked against `fix-b37-repeated-headers` at 20d9d33 on 2026-12-23 (Windows, Node 22.22.3, imapflow 2.12.4, nodemailer
10.6.7). The spec matches the code. All three findings were reproduced on it by the new tests.

**The record.** `draftsSent` in `src/lib/tools/send.ts`: a Map from `contentKey` (`host:port:user:<SHA-256 of the source as
read>`) to the Date the draft was sent with, which the refusal shows. It is set in the statement after `sendMessage` resolves,
before the Sent copy, and deleted only when `removeOne` says `removed` or `flagged-deleted`; a state that couldn't be read is
`not-flagged`, so the draft stays recorded.

**One rule of this spec is replaced** (the coordinator, 2026-12-23, after the first version of the PR): `draftsInFlight` and
`draftsOutcomeUnknown` no longer stay as they were. Keyed by UID, both missed a draft that a UIDVALIDITY change had given
another UID.
- **In flight:** the claim by UID before the first await is as it was. A second claim, by `contentKey`, is made right before the
  send with no await between the checks and the claim, and released in the same `finally`, only by the call that made it. The
  refusal has the existing words. So two byte-identical drafts are never being sent at the same time: the second is refused,
  and can be sent once the first is gone. The UID claim is still needed: a second call that had read the draft before the
  first removed it would pass every check afterwards.
- **Unknown outcome:** keyed by content alone. The question was whether the UID could be dropped, since after a UIDVALIDITY
  change it may name another draft, which was then refused. Every existing test's refusal holds without it (its text, and
  nothing sent), so it is dropped. What it costs: the refusal now comes after connecting and reading the draft. If that fails, or
  the draft is gone, flagged or has no recipients, the call gives that error instead; nothing is sent either way. The review
  put the UID back beside the content, within one UIDVALIDITY only (see Review).
- **The limit of a content key:** a server that gave other bytes for the same draft at each FETCH would not be recognised. None
  was seen; the mock servers give the stored bytes. Since the review such a draft is still known by its UID, until the
  UIDVALIDITY changes.

**When `removed` is said.** Read in imapflow: `messageDelete` gives true only after an OK to both STORE and UID EXPUNGE, and a
refused or lost FETCH throws rather than looking like "no such message". So a draft isn't forgotten on a guess.

**The refusal** comes last, after the recipients check and right before the send, so every existing refusal keeps its text
and order. A byte-identical copy of a recorded draft is refused too: it can't be told from the draft that was sent.

**After an accepted send** (findings 2 and 3), three things beyond the spec's list, for the same reason:
- `failureText` gives every caught value's text and never throws. For anything but null and undefined it is the text as before.
- `sentCopySkipped` and `markAnsweredById` in `send_draft` are inside a `try` too.
- `sendMessage`: `transporter.close()` in its `finally` could have turned an accepted send into a rejection. Its error is now
  dropped, since the outcome is already known. nodemailer's doesn't throw today.

**A close() that throws** is reported in a new field, `disconnect: "failed: <why>"`, in both tools and only then. No existing
field fits: the copy, the draft and \Answered each have their own outcome by then. It isn't `partial`. `send_email` used to say nothing about it.

**Also changed:** `send_draft`'s tool description says such a draft is refused. README: the "not removed" entry under
Troubleshooting.

**Tests** (`test/send.test.js`, 20). On the base's files 16 fail; on the PR's first version (ecadebd) the two for the gaps and the
one for identical drafts at the same time do. Four pass on the base, as they must: a draft whose send was refused is sent on
a second call (so a refused send releases the content claim), a draft that was removed or flagged can be saved and sent again
(one per layout), and a UID being sent is refused before connecting. 32 wrong versions of the fix each fail at least one test
in `send.test.js` or `tools.test.js`: among them recording before the send; never or always forgetting; the key by UID, by
subject or without the mailbox; the content claim not checked, not made, never released, released early or by the refused
call; the unknown outcome kept by UID. Recording after the Sent copy isn't among them: the content claim, held until the call
ends, now covers that time too. `startSmtp`'s `rejectData` may now be a function and `onMessage` is awaited.

**Everything else unchanged.** B56's comparison (`.run/tmp/fix-b56/`), the base's whole `src/` against this `src/` and
`dist/`: results, arguments read, client calls, SMTP commands, bytes sent and folders. No unexplained difference.
- Scripted imapflow, 2,386 cases. No difference in the 487 of the gate, arguments, draft, email and big parts.
  Those that differ, each matched by a rule in the script:
  - 588 of 972 after a draft's send: the base sent the same draft twice, now the second call is refused. In 204 of them, and
    in 68 more, a thrown null or undefined (or an unreadable value) made the base's first call reject.
  - 50 of 841 after an email's send, all a thrown null or undefined: 20 rejected on the base; 12 said "Cannot read properties
    of null" and now say "null"; 18 replies skipped \Answered because of it and now set it, or say why not.
  - 6 of 38 with SMTP failures: a draft with an unknown outcome is refused after it is read, no longer before connecting. Same
    results, bytes, folders and changes; only connecting and reading are added.
  - All 48 whose close() throws: `disconnect` is there; the 24 of `send_draft` rejected on the base.
- Real imapflow, 108 cases: 8 differ, the flag refused (alone and with the copy), the reopening refused and the UIDVALIDITY
  changed, in both layouts: the second call is refused. 2 more, an unknown outcome in each layout, differ as above.
- No case of `src/` or `dist/` rejects after an accepted send or sends one draft twice.
- The tool list differs in `send_draft`'s description only. Another host, port or user is another mailbox (`keys.mjs`).

**Open questions:** none.

## Review

### FIX-B56 review (PR #74), step 1

omp (DeepSeek V4.1 Flash) on 5344d2b, 2026-12-23, 15:19 to 15:25: no defect, one minor and one nit, both in the documentation.
50,778 tokens in, 37,638 out, 1,838,720 from the cache, $0.0214. The review stage's own read found the other four; each was
reproduced by a test that fails on 5344d2b.

| # | Finding | Outcome |
|---|---|---|
| 1 | omp, minor: `SendEmailResult`'s comment says nothing else is wrong when `disconnect` is there; the Sent copy may have failed too | Fixed |
| 2 | omp, nit: `disconnect` isn't in the tool descriptions | Fixed: in the note both share, saying the message was sent; README Troubleshooting has an entry |
| 3 | Own, defect: two accounts for one mailbox whose `IMAP_HOST` differs only in letter case had different keys: both could send the same draft, at once or one after the other. The same for `IMAP_USER` where the server ignores its case | Fixed: `mailboxKey` is in lower case. On a server where the user's case matters this can only refuse too much |
| 4 | Own, defect: a sent draft left in Drafts was sent again on a server that gives other bytes at each read | Fixed: `draftsSent` has `storedKey` (mailbox, folder, UIDVALIDITY, UID) beside `contentKey`; either refuses |
| 5 | Own, defect: the same for an unknown outcome, which 2.3.0 did refuse, by UID | Fixed the same way |
| 6 | Own, defect: when the send ended "unknown whether it was sent" and closing the IMAP connection then threw, the call gave only the close's error (the base too) | Fixed: the send's error is the one given |

**Whether the UID check mattered (4, 5).** Dropping it lost a protection: the content key alone depends on the server giving the
same bytes twice, and nothing in `send_draft` checks that it does. The UID needs no such trust: within one UIDVALIDITY it never
names another message (RFC 3501, 2.3.1.1), so it can't refuse the wrong draft, and once the UIDVALIDITY changes the
content key is what is left. It is a second key in the same set and map, so both are kept, for a sent draft as well.

**Recorded, not changed:**
- Another name or port of one server (`imap.gmail.com` and `imap.googlemail.com`, 143 and 993) counts as another mailbox.
- A draft flagged \Deleted after its send and unflagged by the user can be sent again: no tool here takes the flag off. A
  test now pins it.

Tests: 5 new, 4 of which fail on 5344d2b and one pins what stays. 43 wrong versions of the fix (32 as before, 11 new) each
fail at least one test, and so do the older versions of the files. `npm test`: 794, 790 pass, 0 fail, 4 skipped. The
comparison of Step 0, run again on `src/` and `dist/`: the same counts, no unexplained difference.

### FIX-B56 review (PR #74), step 3

omp's fix check 1 on 134bd23, 2026-12-23, 15:31 to 15:34: **confirmed**, both of its findings fixed, no new defect and no nit.
35,088 tokens in, 17,089 out, 711,936 from the cache, $0.0106.
