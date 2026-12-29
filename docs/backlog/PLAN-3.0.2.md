# Backlog 3.0.2: plan

**Focus:** fixes only: what `pi` found when it read 3.0.1 and the four older releases of the same day (2.3.2, 2.2.1, 2.1.2, 2.0.2). A patch release after
3.0.1 and before 3.1. No new feature, and no change to a tool's arguments.

**State:** released on 2026-12-29. Opened for planning on 2026-12-28 (D76). The four bugs are built together, in one pull request, so that they are reviewed once (D77). `omp` approved them. The nits came after it, and `pi` approved the whole. `pi` has read all five
versions, in 14 parts. It approved 13; the one that it didn't is 2.1.2's first, for B111.

**Base:** branch `backlog-v3.0.2`, cut from `main` at 3.0.1. **Reviews:** the rules in [CONTRIBUTING.md](../../CONTRIBUTING.md#how-a-change-is-reviewed), run as
[REVIEWS.md](REVIEWS.md) says. A task's branch is made once the one before is approved ([D69](PLAN-3.0.1.md#decisions)). The gate is [3.0's](PLAN-3.0.md#gate-every-item).

## Bugs

Each was run against the tests' mock servers, in all five versions.

| Item | What goes wrong | Severity | Versions | Status |
|---|---|---|---|---|
| **B111** | An email can be copied twice when Microsoft 365 asks to wait and the client gives up first | Medium | 3.0.1, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | Approved, #122 |
| **B112** | A reply to all can leave someone out when the original's `To` is malformed | Low | 3.0.1, 2.3.2, 2.2.1, 2.1.2 | Approved, #122 |
| **B113** | A search of all folders can leave out an email that is in two folders | Low | 3.0.1, 2.3.2, 2.2.1, 2.1.2 | Approved, #122 |
| **B114** | `mark_email` can report a failure after the email was marked | Low | 3.0.1, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | Approved, #122 |

- **B111.** To `Request is throttled. Suggested Backoff Time: 60000 milliseconds`, `imapflow` waits that long before it gives the error, up to half of
  `IMAP_SOCKET_TIMEOUT` (2.5 minutes). A client that stops waiting before then never sees "do not retry". When the copy was made already and the wait came with the next command, a
  second `move_email` makes a second copy. 3.0.0, 2.2.0, 2.1.1 and 2.0.1 do the same. First idea: a shorter wait for the commands that change something, as
  `shortenTimeout` does after a send.
- **B112.** `To: Ann <ann@example.com> Bob <bob@example.com>`, without a comma: `reply_all` writes to Ann only, and nothing says so. `To: Bob, cat@example.com` adds
  `Bob@missing_domain`, which the sending server refuses. A draft made as a reply has the same recipients. `get_email` shows such an entry as one text already. 2.2.0 does the same. Mail servers
  read such a line in their own ways, so try it on the test suite's real servers too.
- **B113.** Two copies of an email arrived at different times. The older copy is kept, and its age decides the place in the list, so with a small `limit` the email isn't listed,
  and `duplicates_skipped` doesn't count it. 2.2.0 and 2.1.1 listed it; 3.0.0 didn't. First idea: keep the older copy, and sort by the newest one.
- **B114.** The flag is set, and then the server refuses to give the email's flags: the call fails and advises reading again. First idea: say that the change was made and that the
  flags couldn't be read.

## Nits

One sweep, after the bugs. The second to the sixth are done. The first stays as it is: a test refuses such an address on purpose, and the rule for
recipients is to add no exceptions ([AGENTS.md](../../AGENTS.md#working-on-this-project)). The last is for 2.3's own branch, should there be another 2.3 release.

- A recipient with another address in a closed comment, `ann@example.com (see <bob@example.com>)`, is refused. It is safe, but it stops an email that could be sent. All five versions.
- A quoted name with a line break in it is refused as a quote out of place, also as the first in a group. All five versions.
- `get_email` and `get_draft` give no date when an empty `Date:` comes before the real one; the lists do. All five versions.
- A picture written into HTML of over 512 KB leaves `[data:image/png;base64,]`, without `[left out]`. All five versions.
- When a server asks to wait at the end of a bulk move, `source_message` has its words, but not "try again in a few minutes". All but 2.0.2, which has no bulk move.
- [The reference](../reference/tool-behaviour.md) names `forwarded_attachments_not_listed`, which can never be there: a forward has at most 100 files. 3.0.1 only.
- In 2.3.2 only: a comment in `src/lib/errors.js` names `describeError`, which that version doesn't have.

The nits that 3.0.1's own reviews left are in [3.1's plan](PLAN-3.1.md#leftover-nits-from-301s-and-302s-reviews-d75).

### Leftover nits

From `pi`'s read of the version, which it approved in both parts:

- `To: Dr. ann@example.com <ann@example.org>`, without quotes around the name: a reply to all is refused, since the address in the name counts as a recipient. Without the `Dr.` it is taken as a name. It is safe: give `to`. 3.0.1 wrote to `ann@example.org`.
- An email with two `From` lines (which no mail program should write): someone who can't be read in the second is left out of a reply without a word. 3.0.1 does the same.
- When a mail server gives an encoded word as an address, a second address that it lacks in that header isn't noticed. The comment in `missedIn` could say so.
- The comment above `mark_email` doesn't say that `flags` can be `null`.

## For the owner to decide

- Whether the older lines get another release. [SECURITY.md](../../SECURITY.md) and [D70](PLAN-3.0.1.md#decisions) say that no more are planned.

## Decisions

| # | Date | Decision |
|---|---|---|
| D76 | 2026-12-28 | The owner ("Lets open a 3.0.2 branch"): `backlog-v3.0.2` is opened from 3.0.1. |
| D77 | 2026-12-28 | The owner ("Please start on the plan"): all of this plan is built. After the first review only defects are fixed, and it stops once a review returns only nits. |

## Close

Started by the owner on 2026-12-29 ("Release 3.0.2"), with pull request [#124](https://github.com/WebSpiderCA/imap-email-mcp/pull/124), after `omp` and `pi` had approved it.

As [3.0.1's](PLAN-3.0.1.md#close), with the version 3.0.2.
