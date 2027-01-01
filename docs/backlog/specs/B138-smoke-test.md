# B138: the smoke test

**Size:** S. **Decisions:** D97, D100, D101. In 3.1.1. **Base:** B122, B123 and B124.

The points are in [the plan](../PLAN-3.1.1.md#b138-the-smoke-test-npm-run-smoke-from-b89). Only `scripts/smoke.js` and its tests change, and nothing in the server. The [spec of B89](B89-smoke-test.md) has the rest.

- **What is its own.** An email counts as the test's by its Message-ID and its whole subject. The five that it writes have IDs of its own. A draft is found on the test's own connection, as the one that wasn't in Drafts before the call and has just the
  subject asked for. A sent email's ID is the one in the tool's answer, and counts only with the subject that was asked for. So an answer to a test email stays where it is.
- **What it sends.** `send_draft` gets the draft that was saved just before, and only when To, Cc and Bcc together are the account's own address. The answer's UID must be that draft's.
- **What it prints.** No words of a tool's or a mail server's error, at the start too: the kind of the error, its code, and the settings that it names. The last line has the word that is in every subject, to look for what is left.
- **An error without words** fails the check.
- **Moves and copies** are checked in both folders, by the subjects of what is in them.
- **Folders:** one that `create_folder` made without saying so is named at the end and left. After a deletion the test looks whether the folder is gone.

## Not done

A mail provider that gives a sent email another Message-ID: the test then says that it isn't in the INBOX, and leaves it there. Taking it by its subject alone is what this task ends.

## Tests

`test/smoke.test.ts`, with six more faults in `test/support/wrongServer.ts`: an earlier draft's UID, a draft to someone else, a move that only copies, an error with private words, one without any, and a folder made without a word. Two more are in the mail server: a deletion that is only
said, and a refused login with an address in it. An answer arrives with each sent email, and must stay. Each test fails with the script as it was.

## Review

**First review** (0e2aca4): three defects and two nits, all fixed. The last line has the run's word when all passed too. A folder that the mail server refuses to delete is named. When the test's emails can't be found, the tools that change them aren't tried, and the last checks still run.
