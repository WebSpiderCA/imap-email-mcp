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
