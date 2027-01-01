# B129: the shared tests

**Size:** M. **Decisions:** D99. In 3.1.1. **Base:** `backlog-v3.1.1`.

## What it does

It tries every tool with each thing that can go wrong, and compares what the answer says with what the mock server really has afterwards. Nothing in `src/` changes.

## How

- **`test/support/faults.ts`** is a mock IMAP server that does one thing wrong at one command: the connection is lost before the command, after it or in the middle of its
  answer; the server refuses, asks to wait, or asks to wait and closes the connection; another program deletes the email; the mailbox is rebuilt.
- **`test/support/faultCases.ts`** has a call for each way that each tool works, and the rules:
  - what is said to be done is done, and what was changed isn't left out (the whole mailbox is compared, and what the SMTP server took);
  - what couldn't be read is named, and isn't said not to be there;
  - after a request to wait, a list doesn't go on, and the error says so.
- **The steps come from the call itself:** it is made once with nothing wrong, and then once for each fault at each of its commands. So a change to a tool is tried at its new steps too. Of a
  command that comes many times, the first and the last are tried. That is about 1,500 calls in 16 seconds.
- **`test/oddfolders.test.ts`** has the folders: others' with the same names and the special-use marks, with an accent, with a prefix, listed with the account's own or only
  when asked for; a second Trash; names that differ only in capitals; one that can't be opened.
- **What is wrong in 3.1.0** is in `KNOWN` in both files, by the group that fixes it. Both tests also fail for a line there that is no longer true.

## Not in it

- A line from the server that can't be read: `imapflow` passes over it, and every call ended as it should (tried with each tool, 1,244 calls).
- Answers that break the standard, which the "Rare" points are about. Their fixes bring their own tests.
- The steps of the login, which are the same for every tool: `tls.test.ts` and `errors.test.ts` have them. Those of the connection are tried with `list_folders`.

## Tried

With the words "may be there" taken out of `copy_email`'s error, "its state is unknown" out of the moves', and a failed text left unnamed, the tests failed for every tool that has them: 31 lines. With
others' folders taken for the account's own, six tests of the folders failed.

## Review
