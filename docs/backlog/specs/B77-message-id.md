# B77: get_email by Message-ID

**Size:** S. **Decision:** D45. In 3.1. **Base:** B76.

`get_email` takes `message_id` in place of `uid` and `folder`. Both forms together are refused, and so is an ID that `get_thread` wouldn't search for (`THREAD_ID`). The
angle brackets may be left out.

## How

- **`src/lib/messageLookup.ts`** searches the folders that `search_emails` searches with `all_folders`, INBOX first: `SEARCH HEADER Message-ID`, then the envelopes of what
  it finds, since a server also finds IDs that only contain this one, in any letter case.
- **All folders are searched, also when INBOX has one.** The plan could be read as stopping there. But anyone can send an email with an ID that another one has, and it
  arrives in INBOX. So the one that arrived first is read, as in `search_emails` (B20) and `get_thread`.
- **The result** has the email's `folder` and `uid` as always, so the plan's `found_in` isn't needed. `also_in` lists up to 20 others with folder and UID,
  `also_in_not_listed` counts more, and `duplicate_message_id: true` says that one of them has another From, Subject or Date.
- **Folders that weren't searched** are named (`folders_failed`, `folder_limit_reached`), also in the error when nothing is found. That error names up to 20 of the folders
  searched, and says that Trash, Junk and shared folders aren't.
- **Bounds:** 100 folders, and in each the 1,000 lowest UIDs that the server finds; `matches_not_checked` counts more.
- **The ID is the first one in the header** of at most 900 bytes, as `get_thread` gives it, or the header's first word where none is in angle brackets. So a comment after it doesn't matter. `get_email`'s own `message_id` had such a comment in it, and is
  now the ID alone. The search is without the angle brackets, since a header can lack them.
- **Measured on Gmail,** read-only: 2 seconds for nine folders, one of them with 62,000 emails.

## Tests

`test/messageid.test.ts`.

## The review

**Full review by omp** (e16ee81): four defects and a nit, all real and fixed.

1. Only the first 50 emails that the server found were checked. Fifty with a similar ID could hide the right one, and were counted as copies.
2. A header with a comment, or without angle brackets, wasn't found by the ID that `get_email` and `get_thread` give for it.
3. No description said which IDs can't be looked for.
4. The error named 20 of the folders that failed without saying that there were more.

The nit: the user's document left out the limits.

**Check 1** (81d29ac): two of the same kind were left, both fixed. A header with a comment and no angle brackets, and one that begins with an ID of over 900 bytes, still gave
an ID in `get_email` that didn't find the email.

**Check 2** (2f7634a): approved. One nit is left for the end of the version, in the plan.

## Tried on the owner's mail servers

Read-only, on Gmail and on a cPanel web host, 2026-12-30.

- 8 of 8 and 6 of 6 emails are found by their ID, on Gmail in at most 3.6 s, and also a test email after it was moved. An ID that isn't there is an error.
