# B25: Unanswered mail and reply safety (D33)

## Goal

Three things an assistant needs to "answer what's waiting" safely:

1. A filter for mail nobody has answered.
2. The answered state kept true when the assistant replies.
3. A guard against replying to an old message in a conversation that has moved on. Such a reply re-adds people the
   conversation dropped, and answers a question that may already be settled.

One PR, branch `b25-unanswered-reply-safety` off `b24-ignore-and-compact`, against it.

## Step 0

Done on `b24-ignore-and-compact` at 925b38b (2026-12-14).

- Check this spec against the code:
  - `replyContext`, `ownAddresses`, `replyOptions` and `mailFromArgs` in `src/lib/compose.js`;
  - `send_email` and `send_draft` in `src/lib/tools/send.js`;
  - `create_draft` in `src/lib/tools/drafts.js` (its stored `In-Reply-To`);
  - how `get_thread` finds a conversation and its caps, in `src/lib/thread.js`;
  - how B24 merges its `not: { or: [...] }` into the query, since `unanswered` adds another `NOT`;
  - B22's `accountReads`.
- Record any design change here.

**Own addresses.** `ownAddresses(config)` is the address in `EMAIL_FROM` plus `SMTP_USER` and `IMAP_USER` as they
are; the code has no send-as setting, so those three are "the account's own addresses". A login that isn't an
address (`jsmith`) is fine for the whole-address comparison replies make, but `SEARCH FROM` matches a substring, so
it would hide every sender whose From holds it. **Change:** `unanswered` searches only the entries with an `@`
(`ownSearchAddresses`). An own address still hides an address that ends in it (`me@example.com` hides
`jime@example.com`); the README says so, as B24's README does for `IGNORE_SENDERS`.

**B24's NOT.** `shownOnly` set `query.not` outright, which would have dropped `unanswered`'s own `NOT`. **Change:** it
now keeps an existing `not` as one more operand of its OR (`NOT (OR (OR FROM a FROM b) FROM noreply@ ...)` = not
own and not hidden). `hiddenCounts` spreads the query and adds a top-level `or`, so its counts keep `unanswered`'s
`not` (the query never had a top-level `or`). The criteria are added per account in `accountReads`' `read(config)`
(`accountQuery`), so `"all"` leaves out each account's own addresses, and they reach every path (`listMessages`,
`searchAllFolders` with SORT or dates, `listMessagesAfter` for `new_only`) through the query object.

**The conversation.** `readThread` is split: `findThread` (the lookup, unchanged) returns every message found, copies
included, oldest first by INTERNALDATE (else Date), with `incomplete` (links_not_followed), `failed` and whether the
start message had no ID to link by; `readThread` dedupes and lists as before. The check (`newerInThread`) uses that
list, so `MAX_THREAD`'s truncation doesn't matter (every message found is seen); the bounds that do are the ones that
set `links_not_followed`. Design details the spec leaves open:
- "By date" is get_thread's order (INTERNALDATE, else the Date header). A message counts only if it arrived **after**
  the original, so a follow-up to one's own message in Sent, whose conversation's newest other-party message is older,
  is allowed.
- Skipped: the original and its copies (same Message-ID), messages From one of `ownAddresses` (logins compared whole),
  and messages flagged `\Draft` (Gmail's All Mail holds drafts).
- "Not checked": the lookup threw; `links_not_followed`; any folder in `folders_failed` (a newer message may be in
  it); or the original has no usable Message-ID, In-Reply-To or References (the headers path can't find anything).
- The refusal quotes the newer message's Date (an unparsable one is kept as written), From and Subject through
  `blockLine` and `JSON.stringify`, so the sender's text stays on one line of the error.
- `reply_to_latest` is checked with `reply_all` and `quote_original` in `replyOptions` (a boolean, only with
  `reply_to_uid`), so it is refused with `forward_uid` too. `create_draft`'s result carries `reply_to_latest` as
  `send_email`'s does.

**`\Answered` on `send_email`.** `replyContext` records the folder's UIDVALIDITY when it reads the original; the flag
is set on the connection that writes the Sent copy (one IMAP connection after the send, as before; opened only for the
flag when the Sent copy is skipped). The UID is checked to exist first (`STORE` on a missing UID succeeds silently),
and a changed UIDVALIDITY flags nothing (`failed: the UIDVALIDITY of "<folder>" changed, ...`).

**`send_draft`.** `create_draft` writes `In-Reply-To` from `replyContext` and `update_draft` keeps it (`firstId`), so a
draft made here has one ID. The first ID of the draft's `In-Reply-To` is taken. `SEARCH HEADER Message-ID` matches a
substring, so the matches' envelopes are fetched (the build read at most 20, more was "more than one"; the review's
F1 made it 100 at a time up to 500, more being "not set: ... too many to check") and only an exact Message-ID
counts. An ID that fails `THREAD_ID` sends no SEARCH and gives `answered: "not set: the draft's In-Reply-To is not a
Message-ID that can be searched for"` (a reason the spec didn't list). `answered` never makes the result `partial`:
the draft is sent either way and a retry wouldn't set it.

**Measured** (`.run/tmp/b25-measure.mjs`, not committed: 30 `create_draft` replies to INBOX UID 3 of the mock's
31-message INBOX, median): gmail layout 3.5 ms with `reply_to_latest: false`, 6.6 ms checked (+3.1 ms); plain 2.6 and
5.4 ms (+2.7 ms). The lookup is about a dozen IMAP round trips on the headers path (SELECT of three folders, a SUBJECT
search and the ID searches in each), so on a real server it costs that many round trips.

**Tests that can't fail on B24's head.** "Not a reply: no `answered` field" and "No `In-Reply-To`: no field" (two
per layout) pass on the base by construction, since it has no such field; they guard against the field appearing
where it shouldn't. The other 39 new tests fail on the base.

## 1. `unanswered: true`

- On `list_emails` and `search_emails`, with and without `all_folders`, and per account in B22's calls.
- Two criteria, server-side and in the query, so `limit`, the counts and paging see only these messages:
  - No `\Answered` flag (`answered: false`).
  - Not from any of the account's own addresses (`ownAddresses(config)`: the IMAP user, `SMTP_FROM` and any
    configured send-as address, as the code has them), added to the `NOT (OR FROM …)`.
- Also not `\Draft`.
- It combines with `unseen_only`, B23's `new_only` and B24's ignore list as the filters combine today.
- The README says what it can't know:
  - A reply sent from another client that doesn't set `\Answered` leaves the original "unanswered". Most clients set
    it.
  - Mail answered before the account was set up may not have the flag.

## 2. `\Answered` after a reply is sent

- **`send_email` with `reply_to_uid`:** after a successful SMTP send, open `reply_to_folder` (default INBOX)
  read-write and `STORE +FLAGS (\Answered)` on that one UID. The UID goes through `parseUid`; no range ever. This is
  the only change to the original.
- **`send_draft`:** the draft has no folder or UID for its original, so look up the draft's `In-Reply-To`
  Message-ID with `SEARCH HEADER Message-ID <id>`.
  - Search INBOX only, as the draft's original is almost always there; the README says so.
  - Exactly one match: flag it.
  - No match or more than one: nothing is flagged, and the result says why.
  - A draft with no `In-Reply-To` is not a reply, and nothing is done.
  - The Message-ID must pass the same check as `get_thread`'s IDs (`THREAD_ID`) before it reaches a SEARCH.
- **Reporting:** the result says `answered: "set"` or `answered: "<why not>"`. Reasons are "not found in INBOX",
  "more than one message in INBOX has that Message-ID" and `failed: <message>`.
  - A failure to set the flag is **never an error** after a send: the mail went out, and the result says so,
    as `sent_copy` failures are reported today.
  - The field is absent when the message wasn't a reply.
- **The send-only lock:** with `ALLOW_SEND=true` the server may already change flags (moving the draft). Setting
  `\Answered` needs no new setting. The tool descriptions say it happens.

## 3. Replying to a message that isn't the latest

- **Where:** `send_email` and `create_draft` with `reply_to_uid`, before anything is sent or saved. `send_draft`
  doesn't run the check: the draft was checked when it was made, and the draft text is the owner's to review.
- **The check:**
  1. Find the conversation of the message replied to, as `get_thread` finds it, within its caps (`MAX_THREAD`,
     `MAX_THREAD_SCAN` and the others).
  2. Take the newest message in it, by date, that is **not from the account's own addresses**.
  3. If that is not the message replied to, refuse with an `InputError`. The error names the newer message (folder,
     UID, date, from, subject) and says to reply to it or pass `reply_to_latest: false`.
- **Own messages don't count.** A follow-up to someone after the account's own reply ("one more thing") is the
  usual case, and is allowed.
- **`reply_to_latest: false`** skips the check. With `reply_to_latest: false` the result says
  `reply_to_latest: "skipped"`.
- **The check never blocks a send it can't decide:**
  - Lookup failed, or the conversation hit a cap: the reply goes ahead.
  - The result says `reply_to_latest: "not checked: <why>"`.
  - The README says so; a refusal is only ever made on evidence.
- When the check passed, the result says `reply_to_latest: "checked"`.
- **Cost:** one thread lookup per reply, on the same connection the reply already opens to read the original. The
  PR body states the extra time measured on the mock.

## Tests (each fails on B24's head)

- **`unanswered`:**
  - It hides `\Answered` mail, the account's own mail and drafts.
  - It combines with `unseen_only`, B24's ignore list and B23's `new_only`.
  - It works under `all_folders` and B22's `"all"`.
- **`\Answered` on `send_email` replies:**
  - It is set on the original, and only the original keeps its other flags unchanged.
  - A failure to set it (the mock refuses `STORE`) reports `answered: "failed: …"` with `sent: true`.
  - Not a reply: no `answered` field.
- **`send_draft`:**
  - An `In-Reply-To` found once in INBOX: set.
  - Not found: reported.
  - Two matches: reported, nothing flagged.
  - No `In-Reply-To`: no field.
  - An ID that fails `THREAD_ID`: no SEARCH sent.
- **Reply to an older message:**
  - Refused, naming the newer message.
  - `reply_to_latest: false` sends it.
  - An own later reply doesn't count.
  - A conversation at a cap: sent with `not checked`.
  - The same on `create_draft`.
  - Each case on both mock layouts.

## Docs

- README:
  - the `unanswered` filter, with its limits;
  - `\Answered` on replies;
  - the latest-message guard, with an example error.
- Tool descriptions.
- `CHANGELOG.md` under `## Unreleased`.
- `docs/backlog/PLAN-2.3.md`: B25's Status cell `PR #<n>`, Spec cell linked.

## Review

### B25 review (PR #34), step 2

omp's review of 7b03edb: 2026-12-14 08:55:23 to 09:08:50 (13 min), 92,574 input, 104,979 output (94,259 reasoning)
and 7,853,568 cache-read tokens, $0.0630. Verdict: approve the design and main paths; fix F1, document F2.

| Finding | Outcome |
|---|---|
| F1 (low/medium): `markAnsweredById` with more than 20 `SEARCH HEADER` matches (substring) reports "more than one" without reading them, so a single exact Message-ID among them is never flagged | Fixed: the matches' envelopes are read 100 at a time until two exact ones are found, up to 500 matches; past 500, `answered: "not set: more than 500 messages in INBOX have a Message-ID containing that ID, too many to check"` and nothing is flagged. Tests (both layouts): one exact among 120 containing ones is set and only it changes; 501 containing IDs plus the exact one (502 matches) give "not set" and change nothing (both fail on 7b03edb's `send.js`) |
| F1, related: a Message-ID with a comment (`<id> (comment)`) is compared raw, so it isn't found | By design: the whole Message-ID as the server's envelope gives it (`messageIdOf`) is what identifies a message in `get_thread`, the `all_folders` dedup and this check; comparing first IDs would let `<id><junk>` count as a second copy. Both ways fail safe (nothing flagged) |
| F2 (docs): the `"not set: ..."` reason isn't in the `send_draft` description or the README | Fixed: both list `"not set: <why>"` (an ID that can't be searched for, or too many matches), and the README says matches are compared whole |
| F3 (consistency): `forward_uid` with `reply_to_latest` is refused by `replyOptions`, not with the forward message | Fixed: `forwardOptions` refuses it ("forward_uid can't be used with reply_to_latest"), and the README's Forwarding sentence and the `forward_uid` description list it. Test on `create_draft` and `send_email` (fails on 7b03edb); `drafts.test.js`'s description check updated |
| F4 (test gap): the hidden counts with `unanswered` aren't told apart (the only ignored and automated messages are unanswered) | Added: an answered ignored message (11) and an answered automated one (12); `ignored_hidden`/`automated_hidden` are 1/1 with `unanswered` and 2/2 without. Coverage of code that was right: passes on 7b03edb, fails when `hiddenCounts` drops `answered` (checked on a scratch copy) |
| F5 (test gap): the guard never runs Gmail's X-GM-THRID path | Added: gmail layout with `X-GM-EXT-1` and All Mail, thread 900 (Alice, the owner, Bob) and Carol's x (thread 901, linked to the first by headers): a reply to Alice's is refused naming Bob's from All Mail, a reply to Bob's is "checked" (send_email and create_draft). Coverage: passes on 7b03edb, fails with the Gmail path turned off (scratch copy) |
| F6 (wording): "no Message-ID, In-Reply-To or References" also when the IDs exist but none passes `THREAD_ID` | Fixed: "no usable Message-ID, In-Reply-To or References", README too. Test: a message whose only Message-ID has a quote gives it (both layouts, both tools) |
| F7 (design): a failed folder makes the check "not checked" even when a newer message was found elsewhere | By design: the spec's §3 lets the reply go ahead when the lookup fails or hits a cap, so the result is the same for every partial lookup |
| F8 (minor): `startIds(start)` computed twice on the headers path | Fixed: `findThread` passes it to `threadByHeaders` |
| F9 (info): a UID expunged between the existence SEARCH and the STORE gives "set" | By design: IMAP has no check-and-store without CONDSTORE; the spec's "checked to exist first" is met, and the window is one round trip |

Gate after the fixes: `npm test` 664 tests, 661 pass, 0 fail, 3 skipped (the existing POSIX-only ones); `npm audit
--omit=dev` 0 vulnerabilities; `node --check` on every changed `.js`. Against 7b03edb's `src/` (in `.run/tmp`), 10 of
the 51 tests in `answered.test.js` fail: per layout, F1's two, F6's two (one per tool) and F3's one.

### B25 review (PR #34), step 3: fix check 1 (b643423)

omp: 2026-12-14 09:16:18 to 09:22:28 (6 min), 51,881 input, 48,535 output (43,117 reasoning) and 1,692,800
cache-read tokens, $0.0243. F1 (main), F2, F3, F6 and F8 fixed, F4 and F5 covered by tests, F1's related point, F7
and F9 accepted as by design; no new bug in b643423 (gate green in its worktree: 664/661/0/3, 0 vulnerabilities).
Confirmed: no defect and no failing gate left.

| Finding | Outcome |
|---|---|
| F6 residual (nit): `reply_to_latest`'s description and §3 of this spec still say "no Message-ID" | Nit: recorded below |
| N1 (nit): step 0's "built with at most 20" reads oddly; F1's row says "501 matches" where the test has 501 containing IDs plus the exact one | Nit: recorded below |
| N2 (nit): `MAX_ANSWERED_MATCHES` is exported but nothing imports it | Nit: recorded below |

#### Leftover nits (fix check 1)

- `src/lib/tools/common.js:138` and this spec's §3 step 0 (line 52): "no Message-ID" for the not-checked case; say "no usable Message-ID, In-Reply-To or References", as the result and README now do.
- This spec, line 66: "built with at most 20, more being ..." reads as a bound; say "the build read at most 20 (more was "more than one")"; line 180: "501 matches" is 501 containing IDs plus the exact one (502 matches).
- `src/lib/send.js:47`: `MAX_ANSWERED_MATCHES` is exported but not imported; make it a plain `const` or use it in the test's regex.
