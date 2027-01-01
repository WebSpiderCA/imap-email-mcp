# B118, B119, B126 and B131: checking the account, counting and finding

**Size:** M. **Decisions:** D97, D102, D106. In 3.1.1. **Base:** `backlog-v3.1.1` with B138.

The points are in [the plan](../PLAN-3.1.1.md#b118-sender_stats-from-b78), with those of [B139](../PLAN-3.1.1.md#b139-what-the-shared-tests-found-b129) about reading. Each was made to happen on 3.1.0 first.

## A folder that is rebuilt during a call (B119, B126, B139)

A mail server gives a folder that is made anew another UIDVALIDITY, and its UIDs then name other emails. `openFolder` keeps the UIDVALIDITY of each folder that a connection opened. Each call has its own connection, so when a folder is opened again
with another one, the UIDs found before are worthless, and the call fails: call again. Every tool that opens a folder twice has it from there, also `get_thread` (B117). The error is a `RebuiltError`: where another error costs a listing only a part, such as the texts, this one fails the call. `update_draft` and the reply's original compare it themselves, since something is done by then (`isCompared`).

## An email that is gone before it is read (B118, B139)

It was found by the search, and the server gives nothing for it. It isn't counted any more, in `total_matches`, `scanned` or a sender's `messages`. When it is gone after its headers are read and before its preview, it is left out of the list too. An email that the server gives no preview for
is asked for once more, so one that is there and has no text stays listed. `search_emails` with `all_folders` and `get_thread` take the next copy of an email whose first one is gone (`src/lib/listedPreviews.ts`). What a search found beyond the listed emails, copies too, counts as it was found. An email that is gone takes nothing from `sender_stats`' limit of 10,000.

## `sender_stats` (B118)

- `newest` is only ever the server's date, and the latest of an email's copies. 1 January 1970 is a date too. Without one it is missing, and never the sender's own.
- The domain of an address in brackets is what follows the last `@` outside them.
- An `OK` without the answer to the search is an error (`strict`), and no empty folder. A search that the server cut short sets `scan_limit_reached`.

## An email by its Message-ID (B119, B139)

- An ID that looks like an encoded word is given as it is written, so that it is found by what is shown.
- A search that the server cut short (RFC 9738, `MESSAGELIMIT`) names the folder in `folders_failed`.
- The error for an ID that isn't found says why the first folder couldn't be searched.

## `check_account` (B131, B139)

- `imapflow` gives a refusal, a silent server and a lost connection all as "no quota". A lost connection is a problem now, and a refusal or a request to wait is in `quota_unavailable`. A limit of 0 is given.
- The SMTP login runs on a connection of its own, which is closed at the time limit, so no login can follow.
- `STARTTLS` has no more time than `IMAP_CONNECTION_TIMEOUT`.
- A server without `EHLO` has no login. Sending fails there too, so it is still a problem, and the text says which.
- A folder from a setting is named as the server has it.

## Tests

A test for each point in `test/checkaccount.test.ts`, `test/senderstats.test.ts`, `test/messageid.test.ts`, `test/read.test.ts` and `test/tls.test.ts`. 29 lines are out of `KNOWN` in `test/thingsgowrong.test.ts`: none of the faults of reading is left there.

## Review

**First review** (61fb441): six defects and four nits, all fixed. `get_thread` listed an email that was gone before its preview, and gave old numbers of a folder made anew without previews; an email without a text wasn't looked for again; a copy didn't stand in for an email that was gone; emails that were gone used up `sender_stats`' limit; and the connection for the SMTP check stayed open when the server didn't answer `QUIT`. `pi` read the same version before: two nits, one of them the same, both fixed.

**Check 1** (bead1c5): not approved, with two defects, both fixed: in `get_thread` no copy stood in for the email that was asked for when another one has its Message-ID, and the shared fault test took missing headers for an answer to a folder made anew.

**Check 2** (aafa91c): approved.

**Second review** (aafa91c, another model): fourteen defects and two nits, most of them with a server that breaks the standard or a folder made anew at a certain moment. Ten are fixed whole, each with a test that fails without the fix: a folder that has a UIDVALIDITY at one opening only, `update_draft`'s `new_uid`, a folder made anew while a conversation is looked up (no reply is saved then), a request to wait instead of sorting, a part of the emails given for all, an email gone while the order by arrival is made, a changed flag taken for a preview, a copy's place in `get_thread` and Gmail's All Mail, an ID in a comment, and the SMTP connection at the time limit. Four are fixed in part, and the rest of each is kept (D108): a search without an answer, a source shorter than its size, `check_account`'s answer for another folder, and for the space. Both nits are fixed.

**Check 3** (bea5b94): not approved, with three defects, all fixed: an email that was gone at the second search by date was still counted, a comment inside another one in a Message-ID still gave its ID, and the rest of a part wasn't asked for when the emails were named one by one.

**Check 4** (df83485): not approved, with one defect, half of it new, fixed: `get_email` gave the ID in a comment before the email's own. `mailparser` puts angle brackets around such a header, so it is read as it is written. The test goes through the tool now.

**Check 5** (db4af94): approved.
