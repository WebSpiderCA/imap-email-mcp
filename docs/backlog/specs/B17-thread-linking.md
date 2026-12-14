# B17: `get_thread` finds long Outlook conversations

## Goal

B15's header path follows message IDs for at most 5 rounds (`THREAD_ROUNDS`). Outlook writes only the parent's ID in
`References`, so a reply points one step back and a 10-message Outlook conversation needs about 10 rounds: it is cut
short (`links_not_followed: true`). D32: gather candidates by subject and by the thread's root ID, then keep only the
messages linked to the start message through message IDs. Found by comparing with ph33nx/claude-code-email-skill
(MIT; its `thread_refs`), 2026-12-13. The Gmail path (X-GM-THRID) is unchanged.

## Behaviour (servers without X-GM-EXT-1, and the Gmail fallbacks)

- **Candidates**, in each folder D30 searches (the message's folder, Sent, INBOX, each once):
  - the existing ID searches (Message-ID, In-Reply-To, References, `X-Forwarded-Message-Id` of the known IDs);
  - messages whose References or In-Reply-To holds the thread's **root** ID (the first ID in the start message's
    References, else its own Message-ID);
  - messages whose **normalized subject** equals the start message's: leading `Re:`, `Fwd:`, `Fw:`, `AW:`, `SV:`,
    `Antw:` (any case, repeated, with spaces) removed, whitespace collapsed, compared without case. Found with an IMAP
    `SUBJECT` search for the normalized text (a substring match), then filtered to exact equality. An empty
    normalized subject skips this source.
- **Kept:** the connected component around the start message over ID links: a candidate joins when its Message-ID,
  In-Reply-To, References or `X-Forwarded-Message-Id` shares an ID with a message already kept, repeated until
  nothing joins. A same-subject message of another conversation (no shared ID) is never kept.
- **No round limit.** `THREAD_ROUNDS` goes; the ID searches repeat while they find new IDs, bounded by the existing
  caps (500 IDs, 1,000 messages) and a cap on searches per folder (step 0 names it). Hitting any cap sets
  `links_not_followed: true`, as today.
- **Bounded candidates:** at most 1,000 subject candidates' headers are fetched per folder (newest first by UID);
  more sets `links_not_followed`.
- Every subject and ID from the mail is untrusted: IDs pass `extractMessageIds` and B15's ID filter; the subject
  reaches the search only through imapflow's search object (quoted by it), with CR, LF and other control characters
  removed first, and at most 200 characters.
- Results, ordering, the 50-message window, `folders_failed` and read-only behaviour are B15's.

## Tests (plain layout unless noted)

- A 10-message Outlook-style conversation (each reply's References holds only its parent's ID), split across INBOX
  and Sent: all 10 found from the first message, from the last, and from the middle; `links_not_followed` absent.
- Another conversation with the same subject and no shared ID: not included.
- A reply whose subject was changed but whose References holds the root: included.
- A subject with a CRLF or quotes in it: the search is not broken (the control characters are removed).
- Subject candidates over the cap: `links_not_followed: true`.
- B15's tests pass unchanged except where they pinned `THREAD_ROUNDS` (say which).
- Gmail layout: unchanged (B15's tests).

## Step 0 (the spec against the code)

To be filled in by the build stage: the per-folder search cap's value and why; whether hoodiecrow's SUBJECT search is
a case-insensitive substring match as RFC 3501 says.

Checked 2026-12-13 against `b16-tool-list` (80a2dde):

- **Per-folder search cap: 100 ID searches** (`MAX_THREAD_SEARCHES`), besides the one SUBJECT search. Each ID is
  searched for once, ten to a search (`THREAD_ID_GROUP`), so the 500-ID cap needs at most 50 searches a folder when the
  IDs come in together; 100 leaves room for a chain the subject search doesn't gather (changed subjects, or a server
  whose SUBJECT search misses encoded subjects or refuses it), found one round at a time: about 100 messages a folder.
  Without it a chain of single new IDs could cost 500 searches a folder.
- **hoodiecrow's SUBJECT search** is a substring match that ignores ASCII case only (`asciiLowerCase` and `indexOf`
  in `lib/commands/handlers/search.js`), on the raw, unfolded header: an RFC 2047 encoded subject isn't decoded, so it
  matches only plain-ASCII subjects. Real servers (Dovecot, Exchange, Gmail) decode. The tests use plain subjects for
  the candidates, and the encoded one (CRLF, BEL, quotes) only as the start message. The search sends the subject's
  case (only the comparison ignores it), so a server that folds only ASCII case still matches.
- **The root ID** (the first ID in the start message's References) is already one of the start message's IDs, so the
  first ID search finds the messages citing it; B17 only makes it one of the first three IDs, so the 500-ID cap never
  drops it.
- **The SUBJECT search is best effort:** a server that refuses it (a non-ASCII subject is sent with `CHARSET UTF-8`,
  which a server may not support) leaves that folder's subject candidates out, not the folder: the ID searches, now
  without a round limit, find the same linked messages, with more searches. A folder that can't be opened, or whose
  ID search fails, is in `folders_failed` as in B15.
- **Caps:** `MAX_THREAD_SCAN` (1,000) bounds both the messages kept and those the ID searches read (B15's test of a
  root with 1,001 replies still lists 1,000); the subject candidates have their own 1,000 a folder (the newest by UID).
  The SUBJECT search is skipped when the start message has no ID (nothing could link to it), so B15's test of a
  message with no IDs still runs no search.
- **B15 tests changed:** "follows links for 5 rounds, then says links_not_followed" (pinned `THREAD_ROUNDS`) is
  replaced by "follows a chain linked only by In-Reply-To to both ends"; two pinned the searches sent, now counted
  without the new SUBJECT search: "follows at most 500 of the start message's IDs" (150 HEADER searches, plus 3
  SUBJECT) and "a Message-ID with a quote or a backslash ... never reaches a search" (the SUBJECT search is
  `SUBJECT other`). The others, and the Gmail layout's, are unchanged.

## Docs

README `get_thread` row and the tool description (how a conversation is found; Outlook); PLAN-2.2's B15/B17
sections.

## Review

### B17 review (PR #23), step 2

omp review of d017333: 2026-12-13 20:56:35 to 21:07:01 (10 min 26 s), 54,033 input, 81,951 output (75,567
reasoning) and 3,402,496 cache-read tokens, $0.0394. Verdict: no blocking defects; two low findings and four nits.

| Finding | Outcome |
|---|---|
| F1 (low): the B15 1,001-reply test passed through the SUBJECT search and the kept cap, so nothing proved the 1,000 read-by-ID bound (step 0's Caps line claimed it) | Fixed: the replies get their own subjects, so the ID search reads them, and the test counts the UIDs fetched for linking headers: 1 + 999, not 1 + 1,001. Fails with the read-by-ID slice removed (the total alone can't tell: the kept cap gives the same 1,000) |
| F2 (low): a reply citing an ID in another case (`<K-0@…>` for `<k-0@…>`) was found by the ID search (SEARCH HEADER ignores case, RFC 3501) but left waiting, never kept, with no `links_not_followed` | Fixed: a message an ID search finds is kept (it carries a kept ID as the server compares them), whether it is new or already a same-subject candidate. New test "get_thread keeps what an ID search finds, whatever the case of the ID": all three from each message; fails on d017333, and with either new line removed |
| N1: B15's spec still describes the 5-round limit (`B15-get-thread.md:21`, `:73`) | Fixed: both lines note that B17 removed it |
| N2: README's Threads feature bullet omits the same-subject source | Fixed |
| N3: `MAX_THREAD_SEARCHES` untested | Fixed: new test "get_thread runs at most 100 ID searches a folder": a 102-message chain linked by In-Reply-To only, distinct subjects, from its root lists 101 with `links_not_followed`, 200 HEADER searches (INBOX and Sent); fails with the cap lifted |
| N4: B15's leftover nit N3 (the bounds explained only in the header path's text) | Not changed: B15's recorded leftover, for the 2.2 nits sweep |

Gate after the fixes: `npm test` 454 tests, 452 pass, 0 fail, 2 skipped (POSIX-only, Windows); `npm audit --omit=dev`
0 vulnerabilities; `node --check` server.js, test/server.test.js ok.

### B17 review (PR #23), fix check 1

omp fix check 1 of 8b0d7e2: 2026-12-13 21:11:50 to 21:18:51 (7 min 1 s), 37,867 input / 54,299 output (44,150
reasoning) / 2,371,840 cache-read tokens, $0.0266. Verdict: F1, F2, N1-N3 fixed, N4 unchanged as recorded, no new
finding in the fix commit; no defect, no failing gate: **confirmed**. omp total for B17: 17 min 27 s, $0.0660.

#### Leftover nits (fix check 1)

- N1: `test/server.test.js:6758`: the read-by-ID test counts the UIDs fetched, not which ones, so a slice taking the
  wrong end of the ascending `fresh` would still pass; asserting a message ID at the boundary would pin it.
