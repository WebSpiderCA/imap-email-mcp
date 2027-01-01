# B129: the shared tests

**Size:** M. **Decisions:** D99. In 3.1.1. **Base:** `backlog-v3.1.1`.

## What it does

It tries every tool with each thing that can go wrong, and compares what the answer says with what the mock server really has afterwards. Nothing in `src/` changes.

## How

- **`test/support/faults.ts`** is a mock IMAP server that does one thing wrong at one command: the connection is lost before the command, after it or, where the server sends lines about the emails first, after
  those; the server refuses, asks to wait, or asks to wait and closes the connection; another program deletes the email; the folder that is opened is rebuilt.
- **`test/support/faultCases.ts`** has a call for each way that each tool works, and the rules:
  - what is said to be done is done, and what was changed isn't left out: the whole mailbox is compared, with Gmail's labels, and so are the emails that the SMTP server took and the files that were saved;
  - each listed email is one that is there, with its own text;
  - each field of a partial answer is true for itself: where the original, the copy, the draft and the copy in Sent are, and whether the original is flagged as answered;
  - what couldn't be read is named, and isn't said not to be there;
  - an error says whether the server refused, asked to wait or closed the connection;
  - after a request to wait, a call for several emails doesn't go on, nor does `list_folders` with `counts`.
- **The steps come from the call itself:** it is made once with nothing wrong, and then once for each fault at each of its commands. So a change to a tool is tried at its new steps too. Of a
  command that comes many times, the first and the last are tried. That is about 1,600 calls in 20 seconds.
- **`test/oddfolders.test.ts`** has the folders: others' with the same names and the special-use marks, with an accent, with a prefix, listed with the account's own or only
  when asked for; a second Trash; names that differ only in capitals; one that can't be opened.
- **What is wrong in 3.1.0** is in `KNOWN` in both files, by the group that fixes it, with the step and the layouts where it happens. Both tests also fail for a line there that is no longer true.

## Not in it

- A line from the server that can't be read: `imapflow` passes over it, and every call ended as it should (tried with each tool, 1,244 calls).
- Answers that break the standard, which the "Rare" points are about. Their fixes bring their own tests.
- The steps of the login, which are the same for every tool: `tls.test.ts` and `errors.test.ts` have them. Those of the connection are tried with `list_folders`.

## Tried

With the words "may be there" taken out of `copy_email`'s error, "its state is unknown" out of the moves', and a failed text left unnamed, the tests failed for every tool that has them: 31 lines. With
others' folders taken for the account's own, six tests of the folders failed.

## Review

**Full review** (9128721): not approved, with nine defects and two nits, all in the tests and all real. All are fixed: the rebuilt folder was always the INBOX; an email that the call had moved
wasn't taken; commands that only read weren't counted after a request to wait; the fields of a partial answer, and what a send says of its copy and of the original, weren't
checked; four ways that tools work were missing; known faults stood outside `KNOWN`, and a wrong name in it passed. The stricter rules found two more faults in 3.1.0 (B139).

**First check of the fixes** (d484ef7): not approved, with one defect, fixed: "flagged \Deleted" passed for an email that another program had taken before it was flagged. The second (fbb5f43) approved it.

**Second review**, by Sol (fbb5f43): not approved, with eleven defects and two nits, all about what the tests let pass. All are fixed but for a part of the first, which is left on purpose. The largest: a file was
never looked for; Gmail's labels weren't seen, and an email deleted for good stayed in All Mail; what was left out of a partial answer wasn't missed; the folder tests saw only what
was added; and a fault in one layout hid behind the same one in another. They showed two more faults in 3.1.0 (B139). Not done: the email that disappears is still chosen by each call, and isn't
always the one that the command is about, since both happen; `send_draft` without an original tries the draft that goes.

**First check of those fixes** (95dca7b): not approved: two of the eleven were fixed in part. Now a partial answer without a word on the original fails, as does "deleted" for an email
that is only flagged; a list may not count an email that it should give and can't; and a warning counts only if the clean answer hasn't it. Left on purpose: an error is taken as
"not done" whatever else its words say, and a listed email that was read before it disappeared is accepted.

**Second check of them** (4375b1a): not approved: in the result of a list, the words on one email could be missing. Each email that was moved, or may have been, must have its own now.

**Third check of them** (7115e79): approved.
