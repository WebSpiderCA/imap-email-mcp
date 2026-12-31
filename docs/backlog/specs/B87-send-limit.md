# B87: send limit

**Size:** S. **Decisions:** D46, D92. In 3.1. **Base:** B90.

## What it does

`SEND_LIMIT`, for each account: the most emails that `send_email` and `send_draft` send in a rolling hour. 30 by default, `0` for no limit, at most 10,000. Over it the call is refused before anything is sent, and the error says when the next one can go.

## How

- `src/lib/sendLimit.ts`: `SendLimit` has the times of the last hour's emails for each sending login. `sendWithinLimit` counts the email, calls `sendMessage`, and takes it off the count when it wasn't sent. Counting comes before the first `await`, so calls at the
  same time share the limit.
- An email whose outcome is unknown stays counted.
- The clock is the process's own, so a change of the computer's time does nothing. The time in the error is the computer's.
- The count is in memory (D92): each copy of the server has its own.

## Tests

`test/sendlimit.test.ts`.

## Review

**Full review** (f08ee6a): approved, with no defect and seven nits, all fixed. The error and the documents said "account" where the count is by sending login. Four tests or comments were weaker than the code: the time in the error, which email a failed one takes off the count, 10,000 as the highest number, and `send_draft`'s comment. In an accounts file
`SEND_LIMIT: 1.5` was told that it must be positive, though 0 is allowed. And the backport list now says that B87 is for older versions only if the owner wants it, since it changes what a setup can do.

**Check 1** (15e5ae3): approved, with one nit left for the end of the version.

**Leftover nits (fixed in the sweep):** `configuration.md` says that accounts with the same `SMTP_HOST`, `SMTP_PORT` and `SMTP_USER` share a count. Exact would be: the same sending server and user name, which are `IMAP_HOST` and `IMAP_USER` where the `SMTP_` settings aren't given.
