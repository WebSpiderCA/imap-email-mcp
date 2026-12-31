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
