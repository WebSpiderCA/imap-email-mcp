# B92: a class for the drafts a process has sent or is sending

**Size:** S. **Comes from:** B62d's list (D50 (2), D58). No behaviour change.

## Goal

`tools/send.ts` keeps three collections for the whole process: `draftsInFlight`, `draftsOutcomeUnknown` and `draftsSent`.
Together they are the rule that a draft is never sent twice, but `send_draft` works on them by hand in ten places of a
handler of about 150 lines, with three kinds of key. One class holds them and is the only code that can change them, so the rule can be
read, and tested, in one place.

## What moves

To a new `src/lib/sentDrafts.ts`, a class `SentDrafts`:

- the three collections, private, and `mailboxKey`, `contentKey` and `storedKey`, which only it needs;
- the claim by UID, before the first await; the claim by content with its three refusals (being sent, outcome unknown, already sent),
  in one method without an await in it; the release of both;
- what the send found out: outcome unknown, sent (with its Date), and forgotten once the draft is gone or flagged `\Deleted`.

The module makes **one instance and exports it**; `send_draft` uses that one.

## What stays

In `tools/send.ts`: the tools' definitions and handlers, the order of the steps, `SENT_DRAFT_MESSAGES`, and every text of a result.
`send_email` never touches the class.

## Step 0 (2026-12-24)

Checked against `tools/send.ts` at 70c0836: the three collections and three keys are as described, and only `send_draft` touches them.
Decided there:

- **The refusals' texts move with the checks.** "Every text of a result" stays in `tools/send.ts`; the three refusals are errors, thrown by
  the claims, and `claimContent` can only be one method without an await if it throws them itself.
- **A claim is a value, not a state of the class.** `claimUid` gives the claim on the UID (with the mailbox's key), `claimContent` takes it and
  gives the claim on the draft (its two keys). `release` and the records take them, so a call can only release what it was given:
  one refused for its content has no second claim to release.
- **The test of the class alone comes with the move,** not before it: there is no class to test until then. The tests through two servers come
  first, and pass on the old code.
- **`src/lib/sentDrafts.ts` is in the "Mailbox work" box** of `docs/architecture.md`: `tools/send.ts` imports it, and it imports only
  `errors` and types.
- **No CHANGELOG line:** nothing a reader of the release can see changes.

## Traps

- **One instance for each process, not for each server.** The collections are the process's today. An instance made in
  `createServer` or for each config would pass `send.test.ts` and protect less: two servers in one process could send one draft twice.
- The UID claim comes before the first await, and no await may come between the content checks and the content claim.
- Only a call's own claims are released. A call refused for its content must not free the claim of the call it met.
- "Sent" is recorded before anything that can fail, under both keys, and forgotten under both.
- The refusals name the draft's UID, never a key: a key holds the user and the host.

## Tests to add first

- One mailbox's draft sent through two servers in one process, at the same time and one after the other: sent once. No test does this
  today; it passes on the code as it is, and fails with an instance for each server.
- For the class alone: a claim refused for its content leaves the other call's claim in place.

Covered already: `send.test.ts` ("a sent draft is never sent again by the same process", CS5, D13) and `tools.test.ts` (two calls at
the same time; without the UID claim it still passes, but two tests of `send.test.ts` fail).

## Touches

`src/lib/tools/send.ts` only; in `docs/architecture.md` the modules (the diagram and the table name each one) and the links that lead
to what moved.

## Record (2026-12-24)

- **Tests first:** `send.test.ts`, "one mailbox's draft, sent through two servers in one process": refused by the second server while the
  first is sending, once it has sent, and when its outcome is unknown. All three pass on the old code and fail with an instance for each server.
- **The class alone:** `sentdrafts.test.ts`, 7 tests. No existing test changed.
- **Not only moved or renamed:** the key claimed by UID is made in `claimUid`; `refuseInFlight` is a method and takes the UID; the two keys
  travel as `{ content, stored }` instead of a list. The checks, their order, the texts and the moments of each record are the old ones.
- **34 breaks,** each a safety rule undone in a copy (`sentdrafts`, `send` and `tools` run). 31 are caught. The keys' host, user and folder are
  caught by `sentdrafts` only. The other three, none of which can be seen from outside as the code is:
  - *The UID claimed after an await that reads nothing:* the claim is still one step. Claimed after connecting, it is caught.
  - *"Sent" recorded only after the Sent copy, or only at the end:* no test fails. Until the call ends its two claims refuse the draft, and
    nothing after the send throws. The early record is a second guard, for a later change to either; keep it first.

## Review

### B92 review (PR #97), step 1

omp on 49fa854, 2026-12-24, 01:44 to 01:46 (2.5 minutes; 36.7K tokens in, 882K cached, 10.5K out; $0.01): **no issues found**. Nothing to fix.

The review stage's own reading, the old handler against the new line by line: no finding either. The three breaks no test catches can't be
seen from outside: `withImap` waits for its callback before `finally` releases the claims, and every step after the send is caught, so no
call ends between the send and the late record.
