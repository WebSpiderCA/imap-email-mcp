# B78: sender statistics

**Size:** S. **Decision:** D45. In 3.1. **Base:** B77.

A read-only tool, `sender_stats`, in the `read` group: the 50 senders with the most emails in a folder, or in all that `search_emails` searches with `all_folders`.

## How

- **`src/lib/senderStats.ts`** searches each folder for the days asked for and reads the envelopes and arrival dates of what it finds, 1,000 at a time. It opens folders
  read-only.
- **At most 10,000 emails in a call,** the highest UIDs first, and with `all_folders` folder by folder, INBOX first. When not all were counted, the result has `scanned` and
  `scan_limit_reached` in place of `total_matches`, and `folders_not_scanned` names the folders not reached.
- **A sender** is the first address in From, in lower case, or its domain with `group_by: "domain"`. Emails without one are counted in `no_sender`.
- **Of senders with the same count,** the one whose newest email arrived last comes first. `newest` is the arrival, not the Date header, which the sender writes.
- **Copies count once with `all_folders`:** the same Message-ID, From, Subject and Date (`duplicates_skipped`). In one folder every email counts.
- **A folder that fails** counts for nothing and is in `folders_failed`.
- **Several accounts** can be counted in one call, each for itself.
- **`IGNORE_SENDERS` and `HIDE_AUTOMATED` don't hide anything here:** the counts are there to find whom to hide. The configuration page says how to use them for that.
- **No `outputSchema`:** it would double the size of the result.

## Tests

`test/senderstats.test.ts`, and the lists of tools and arguments in the other tests.
