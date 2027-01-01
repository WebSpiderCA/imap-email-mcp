# B89: live smoke test

**Size:** M. **Decisions:** D95. In 3.1. **Base:** B110.

## What it does

`npm run smoke` starts the built server over stdio, as a client does, and tries every tool against one real mailbox. A person runs it before a release; CI never does. [CONTRIBUTING.md](../../../CONTRIBUTING.md#the-live-smoke-test) says how.

## How

- **`scripts/smoke.js`** finds the account that `SMOKE_ACCOUNT` names with the server's own code, and gives the server that account's settings alone. Permanent delete is always off. Sending is off without `SMOKE_SEND=true`, and `SEND_LIMIT` is 2 with it.
- **It writes only what is its own:** two folders with the time in their names, five emails written with IMAP's APPEND, one draft, and with sending two emails to the account's own address. Each has a random word in its subject. The clean-up takes only the emails that are its own by their Message-ID and whole subject ([B138](B138-smoke-test.md)).
- **It doesn't trust the server that it tries.** A folder must have the name that was asked for, and a draft must be seen in Drafts with the test's word in its subject, before a tool gets it. The account's own Drafts, Sent and Trash are looked up by the script itself.
- **It checks with a connection of its own,** read-only, where a tool's own answer wouldn't prove anything: that an email is in one folder and no longer in the other, that a file has the same bytes.
- **It can't forget a tool:** the last checks compare the tools it called with those the server lists, and the audit log with the calls that change something.
- **Results** have no address and no text of an email. Of an error only the kind, its code and the settings that it names are printed ([B138](B138-smoke-test.md)). Only the test's own two folder names are printed.

A mail server without MOVE leaves each moved email in its folder, flagged as deleted. The test can't remove those, nor its draft in Drafts, so it leaves them and says so.

## Tried

On Gmail and a cPanel web host, 2026-12-31, without sending and with `SMOKE_KEEP_FOLDERS=true`: all checks passed on both, in about 61 and 17 seconds. With sending: only against the mock servers so far.

## Tests

`test/smoke.test.ts` runs the script against mock mail servers: the mailbox is as it was, two emails go to the account alone, nothing is sent unasked, a failing tool is named and all is still cleaned up, and nothing happens without `SMOKE_ACCOUNT`. `test/support/wrongServer.ts` is the server with one fault at a time, such as a wrong folder or draft in an answer: the script must find it and leave all that is the owner's alone.

## Review

**Full review** (1243199): not approved, with nine defects and one nit. All are fixed.

- **It trusted the answers of the server that it tries.** With a wrong folder in an answer it would have written into a folder of the owner's and, if that was empty, deleted it; with a wrong draft it would have changed the owner's draft, or sent it to whom it was for. The server gives no such answers: the reviewer made one that does.
- **Three checks passed with a broken tool:** `mark_email` without the flag, an INBOX listing with nothing in it, and a clean-up that couldn't find the folders. A fourth like them was found while fixing: `delete_email` wasn't looked for in Trash.
- **What was left wasn't always said:** emails that a mail server without MOVE keeps, marked as deleted, in Drafts and Sent.
- **Settings in small letters** reached the server on Windows.
- **On a mail server without UIDPLUS** the sending checks failed, and the email that tests the limit was sent.
- The nit: the test of the settings had only one of those that are left out. It has all of them now.

**Check 1** (5794868): approved, with one nit. But CI failed once on Windows: these tests all ran at the same time there, which starved a test of the state lock that measures time. They run two at a time now.

**Leftover nits (fixed in the sweep):** a folder's name in an answer may have anything before the name that was asked for, where only a prefix with its separator is right; and the deletion doesn't look at the name again. Now the script works out the whole path on its own connection, and takes no other. The deletion only ever gets a path that was taken so.
