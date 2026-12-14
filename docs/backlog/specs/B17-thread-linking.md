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
