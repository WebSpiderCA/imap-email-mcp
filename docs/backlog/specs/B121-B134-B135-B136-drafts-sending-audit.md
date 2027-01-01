# B121, B134, B135 and B136: drafts, sending and the audit log

**Size:** M. **Decisions:** D97, D102, D106. In 3.1.1. **Base:** `backlog-v3.1.1` with B118, B119, B126 and B131.

The points are in [the plan](../PLAN-3.1.1.md#b121-drafts-and-names-from-b103), with those of [B139](../PLAN-3.1.1.md#b139-what-the-shared-tests-found-b129) about drafts and replies. Each was made to happen on 3.1.0 first.

## A draft or a mark, and the connection is lost (B139)

- `saveDraft` wraps the `APPEND`. When the connection is gone afterwards and no answer came, the error says that the draft may be there. A refusal, or a request to wait, is an answer: nothing was saved.
- `setAnswered` looks for the email after its `OK`, as the server gives one for an email that is gone too. `may be set: <why>` is new beside `set` and `failed: <why>`: the connection was lost, or the email is gone now.
- The draft's In-Reply-To is read as it is written (`writtenId`), and not as `mailparser` decodes it.

## Names and addresses (B121, B134)

- A Reply-To's entry without an address makes `update_draft` refuse the draft, before anything is saved.
- `withSameLetters` leaves quoted strings and comments alone.
- `quotedSender` finds the one address outside the quotes. Quotes around a part of the name are left out, as they aren't part of it. A quote mark that belongs to the name stays.
- `storedSender` gives a draft's sender with its own local part and the setting's domain. The list only says whether it is allowed. An address that was given in a call is still written as the setting has it.
- The search for `unanswered` has an accented domain as `xn--…` too, the form in which this server sends. A setting in that form isn't searched for with its accents: some mail servers refuse such a search.
- An address in a comment of a stored draft, and `Support" Desk" <...>`, stay refused: [Left out](../PLAN-3.1.1.md#left-out).

## The limit (B135)

An email takes its place in the limit before it is sent, and its hour starts when the server has answered. Accounts without a limit are counted for those with one. The login's name is compared as it is, and the server's in lower case.

## The audit log (B136)

`auditNotes.ts` keeps what a tool knows and its result doesn't say: the Drafts folder, the count of recipients before the text is cut, and that an email was changed in part. So no result has changed.

## Tests

A test for each point in `test/audit.test.ts`, `test/drafts.test.ts`, `test/recipients.test.ts`, `test/sendas.test.ts` and `test/sendlimit.test.ts`. The last 16 lines are out of `KNOWN` in `test/thingsgowrong.test.ts`: it is empty now.

## Review

**First review** (4bb5246): two defects and six nits, all fixed. `EMAIL_FROM` with a quote mark in the name and another one after it stopped the start, which 3.1.0 took; and `update_draft` still dropped a Reply-To that is an empty group or `<>`. The audit log names Drafts now also when a draft wasn't sent, changed or made. `pi` didn't read this one: the owner ended that trial.

**Check 1** (c840e5a): approved.

**Second review** (c840e5a, another model): ten defects and a nit. Nine defects and the nit are fixed, each with a test that fails without the fix:

- `update_draft` still decoded an In-Reply-To or References that looks like an encoded word, so the changed reply could mark another email as answered.
- A connection that didn't close made an error of a draft that was saved.
- Without `SEND_AS`, `send_draft` gave the sending server the draft's letter case, not the setting's. With it, a quoted local part lost its own.
- A second Reply-To was dropped without a word.
- `answered` said `set` when the server had said `OK` and marked nothing: the flags are read now.
- `sent_copy` was unsure of a copy that the server had asked to wait for.
- The audit log took a flag that was there before for one that was made, and called a reply `ok` whose original wasn't marked.
- The error at `SEND_LIMIT` counted emails that were still being sent as sent.

Kept: a draft from an address that isn't the account's is sent as it is (D109).

**Check 2** (453ac86): three defects, all fixed. An empty Reply-To before the real one still lost that one; a reply whose original isn't in INBOX was `ok` in the audit log; and an ID like an encoded word without angle brackets was dropped.

**Check 3** (933d707): two defects, both from the fix for IDs without angle brackets, and both fixed. Words of a comment that is never closed, and other words, became IDs; and an ID with parentheses was cut. IDs are now read by `listedIds`. An address beside an ID in angle brackets isn't one (D110).

**Check 4** (a2ace32): one defect, fixed. `get_email` gave an ID with parentheses and without angle brackets that it didn't find the email by: the lookup now reads it the same way.

**Check 5** (5c6573c): approved, nothing new.
