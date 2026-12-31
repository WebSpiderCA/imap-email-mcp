# B84: newsletters and automatic mail are marked

**Size:** S. **Decisions:** D89. In 3.1. **Base:** B86.

`bulk: "newsletter"` or `bulk: "automated"` in the lists, `get_email` and `get_thread`, by the email's headers; `unsubscribe` in `get_email`.

## How

- **`src/lib/automated.ts`** has the rules: the headers and `isAutomated` for `hide_automated`, and `bulkKind` for the mark. `bulkMail` in `senderChecks.ts` is for `get_email`. An email with a mark is always one that `hide_automated` hides. The other way round there is one
  exception, `Auto-Submitted: no` (D89).
- **The lists** ask for four more headers in the FETCH that they make already. The headers are dropped as soon as they are read, since a call can hold the emails of 100 folders.
- **A conversation** is found by the message IDs in its headers. `List-Id` and `List-Unsubscribe` have angle brackets too, so only the headers that link are read for IDs: else all emails of a mailing list would be one conversation.
- **The unsubscribe address** is taken from the header by the function that B76 compares its domain with. Only `https:` and `mailto:` are given, in plain characters, up to 2,000. A longer one is left out, not cut.

## Tried on the owner's mail servers

On Gmail and on a cPanel web host, 2026-12-30, with the built program and reading only: all checks passed on both, none failed.

|                                                     | Gmail                                       | Web host     |
| --------------------------------------------------- | ------------------------------------------- | ------------ |
| Emails listed, each with the mark its headers give  | 100: 50 newsletters, 1 automated, 49 others | 6: 1, 0, 5   |
| Newsletters read: `https`, `mailto`, `one_click`    | 8: 8, 5, 6                                  | 1: 1, 1, 1   |
| The FETCH for them, without and with the headers    | 195 and 295 ms                              | 12 and 12 ms |

`hide_automated` left no marked email, and nothing was marked as read.

## Tests

`test/bulkmail.test.ts`; the schemas in `test/schemas.test.ts`; the commands in `test/ignore.test.ts` and `test/thread.test.ts`.
