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

**The record.** `draftsSent` in `src/lib/tools/send.ts`: a Map from `host:port:user:<SHA-256 of the source as read>` to the
Date the draft was sent with (what the refusal shows) and a count. `rememberSent` runs in the statement after
`sendMessage` resolves, before the Sent copy. `forgetSent` runs only when `removeOne` says `removed` or `flagged-deleted`; a
state that couldn't be read is `not-flagged`, so the draft stays recorded. The count is for two byte-identical drafts sent at
the same time: removing one must not forget the other.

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

**Tests** (`test/send.test.js`, 18). On the base's files 15 fail. Three pass there, as they must: a draft whose send was
refused is sent on a second call, and a draft that was removed (or flagged) can be saved and sent again (one per layout).
They guard against remembering too much. 23 wrong versions of the fix each fail at least one: among them recording before
the send, after the Sent copy or only when the draft is left; never or always forgetting; the key by UID, by subject or
without the mailbox. `startSmtp`'s `rejectData` may now be a function and `onMessage` is awaited.

**Everything else unchanged.** B56's comparison (`.run/tmp/fix-b56/`), the base's whole `src/` against this `src/` and
`dist/`: results, arguments read, client calls, SMTP commands, bytes sent and folders. No unexplained difference.
- Scripted imapflow, 2,386 cases. No difference in the 525 of the gate, arguments, draft, smtp, email and big parts.
  Those that differ, each matched by a rule in the script:
  - 588 of 972 after a draft's send: the base sent the same draft twice, now the second call is refused. In 204 of them, and
    in 68 more, a thrown null or undefined (or an unreadable value) made the base's first call reject.
  - 50 of 841 after an email's send, all a thrown null or undefined: 20 rejected on the base; 12 said "Cannot read properties
    of null" and now say "null"; 18 replies skipped \Answered because of it and now set it, or say why not.
  - All 48 whose close() throws: `disconnect` is there; the 24 of `send_draft` rejected on the base.
- Real imapflow, 108 cases: 8 differ, the flag refused (alone and with the copy), the reopening refused and the UIDVALIDITY
  changed, in both layouts: the second call is refused.
- No case of `src/` or `dist/` rejects after an accepted send or sends one draft twice.
- The tool list differs in `send_draft`'s description only. Another host, port or user is another mailbox (`keys.mjs`).

**Seen, not changed** (the spec keeps `draftsInFlight` and `draftsOutcomeUnknown`, both keyed by UID, as they are). Both need the
folder's UIDVALIDITY to change at the wrong moment:
1. While a draft is being sent (before the server has accepted it), a second call for it under its new UID isn't refused.
2. A draft whose send ended "unknown whether it was sent" can be sent again under its new UID, and another draft that got its
   old UID is refused.
Claiming and remembering these by content too would close both.

**Open questions:** none.

## Review

(Filled in by the review stage.)
