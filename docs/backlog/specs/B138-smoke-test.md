# B138: the smoke test

**Size:** S. **Decisions:** D97, D100, D101. In 3.1.1. **Base:** B122, B123 and B124.

The points are in [the plan](../PLAN-3.1.1.md#b138-the-smoke-test-npm-run-smoke-from-b89). Only `scripts/smoke.js` and its tests change, and nothing in the server. The [spec of B89](B89-smoke-test.md) has the rest.

- **What is its own.** An email counts as the test's by its Message-ID and its whole subject. The five that it writes have IDs of its own. A draft is found on the test's own connection, as the one that wasn't in Drafts before the call and has just the
  subject asked for. A sent email's ID is the one in the tool's answer, and counts only with the subject that was asked for. So an answer to a test email stays where it is.
- **What it sends.** `send_draft` gets the draft that `create_draft` saved just before, and only when To, Cc and Bcc together are the account's own address. The UID in `create_draft`'s answer must be that draft's. The copy in Sent is looked for when the answer says that there is one. Only the server's whole refusal at `SEND_LIMIT` counts as one.
- **What it prints.** No words of a tool's or a mail server's error, at the start too: the kind of the error, its code, and the settings that it names. The last line has the word that is in every subject, to look for what is left.
- **An error without words** fails the check.
- **Moves and copies** are checked in both folders, by the subjects of what is in them.
- **Folders:** one that `create_folder` made without saying so is named at the end and left. After a deletion the test looks whether the folder is gone. The output has the folder's own name, without what the mail server puts before it.
- **Drafts:** after `update_draft` the draft as it was must be gone or flagged as deleted, and the new one still has the file.
- **The clean-up** looks for what it moved in Trash, by how many there are of each Message-ID. An email with a subject of the test whose Message-ID no tool said, such as after a lost answer, is counted in the output and left.

## Not done

A mail provider that gives a sent email another Message-ID: the test then says that it isn't in the INBOX, and leaves it there. Taking it by its subject alone is what this task ends.

Two things between one command and the next, a few milliseconds (D107): the mail server numbers Drafts anew after the test has looked at the draft and before the tool gets its UID, or someone files an email in the test's folder after it was seen to be empty and before it is deleted. No tool takes more than a UID, and IMAP can't delete a folder only if it is empty.

## Tests

`test/smoke.test.ts`, with fourteen more faults in `test/support/wrongServer.ts`: an earlier draft's UID, a draft to someone else, a move that only copies, an error with private words, one without any, a folder made without a word, a draft that was only added, one without its file or with another one, a clean-up into another folder, also of the INBOX alone, a lost answer to a send, another error at the limit, and a copy in Sent that isn't there. Two more are in the mail server: a deletion that is only
said, and a refused login with an address in it. An answer arrives with each sent email, and must stay. Each test fails with the script as it was.

## Review

**First review** (0e2aca4): three defects and two nits, all fixed. The last line has the run's word when all passed too. A folder that the mail server refuses to delete is named. When the test's emails can't be found, the tools that change them aren't tried, and the last checks still run.

**Check 1** (2f231c1): approved.

**Second review**, by another model (2f231c1): eight defects and a nit. Six defects and the nit are fixed, and two stay as they are (D107). The fixed ones: the clean-up said "in Trash" without looking; `update_draft` passed when it only added a draft; an email whose send had no answer was left without a word; a failed copy in Sent passed; any error with `SEND_LIMIT` in it passed as the limit; and a folder was printed with the prefix of the mail server, which can have the user's name in it.

**Check 2** (ad95c99): not approved, with two gaps in the new checks, both fixed: an email that is in two folders hid that one of the two went elsewhere, and the draft's file was known by its name only.

**Check 3** (1e3f239): approved.
