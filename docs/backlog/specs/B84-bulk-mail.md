# B84: newsletters and automatic mail are marked

**Size:** S. **Decisions:** D89. In 3.1. **Base:** B86.

`bulk: "newsletter"` or `bulk: "automated"` in the lists (also `list_drafts`, which shares their code), `get_email` and `get_thread`, by the email's headers; `unsubscribe` in `get_email`.

## How

- **`src/lib/automated.ts`** has the rules: the headers and `isAutomated` for `hide_automated`, and `bulkKind` for the mark. `bulkMail` in `senderChecks.ts` is for `get_email`. An email with a mark is always one that `hide_automated` hides. The other way round there is one
  exception, `Auto-Submitted: no` (D89).
- **The lists** ask for four more headers in the FETCH that they make already. The headers are dropped as soon as they are read, since a call can hold the emails of 100 folders.
- **A conversation** is found by the message IDs in its headers. `List-Id` and `List-Unsubscribe` have angle brackets too, so only the headers that link are read for IDs: else all emails of a mailing list would be one conversation.
- **The unsubscribe address** is taken from the header by the function that B76 compares its domain with. Only `https:` and `mailto:` are given, in plain characters, up to 2,000. A longer one is left out, not cut. White space in it is ignored, as RFC 2369 says.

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

## Review

**Full review** (ce7358c): not approved, with two defects and four nits. All are fixed but one half of the first.

- **White space in an unsubscribe address** was dropped from the address, which the review called a made-up address. Dropping it is right: RFC 2369 2 says that internal white space is ignored. But the comparison of the domains read the address as written, so the two could differ.
  Now both read it without.
- **`Auto-Submitted: (a comment) no`** was marked as automated. A comment before the word is allowed (RFC 3834 5).
- The nits: the documents didn't name `Auto-Submitted: no` as the exception; the test on `List-Id` would have passed without the filter; what one-click needs was put loosely; and `list_drafts`, which has the mark too, wasn't in this spec.

**Check 1** (c365485): approved, with nothing new. A comment within a comment before the `no` is still not understood: rare, and it only gives a mark too many.
