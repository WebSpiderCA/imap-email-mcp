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
- **Bounds:** 100 folders, and in each the 50 lowest UIDs with the ID.

## Tests

`test/messageid.test.ts`.

## The review
