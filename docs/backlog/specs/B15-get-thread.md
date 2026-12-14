# B15: `get_thread`

## Goal

Show every message of the conversation an email is in, so an assistant reads a thread in one call instead of piecing
it together from searches. D22: Gmail's thread ID where the server has one, else the message's folder and Sent; D30
(the owner, in B15's review) adds INBOX: the message's folder, Sent and INBOX.

## Parameters

- `uid` (`parseUid`), `folder` (default INBOX), `previews` (as `list_emails`, default true).

## Behaviour

- **Gmail** (`X-GM-EXT-1` capability): the message's X-GM-THRID, then one `UID SEARCH X-GM-THRID <id>` in All Mail
  (the `\All` special-use folder); each found message reported with its All Mail UID and `folder` All Mail. Without an
  `\All` folder, fall back to the other path.
- **Other servers:** start from the message's Message-ID, In-Reply-To and References. Search the message's folder,
  the Sent folder and INBOX (D30: at most three, each once) for messages whose Message-ID is one of the known IDs, or whose In-Reply-To or References contains
  one (`HEADER` searches, OR-ed in groups the server accepts); add the IDs each found message carries (and B14's
  `X-Forwarded-Message-Id`); repeat until nothing new or 5 rounds (B17 removed the round limit: see its spec). IDs are only ever used inside quoted HEADER search
  strings, after `extractMessageIds` (no raw header text reaches a command).
- At most 50 messages (`MAX_THREAD`), oldest first by date (INTERNALDATE, then UID); with more, the 50 newest and
  `truncated: true`, `total`.
- A message in more than one of the folders searched (the same Message-ID; with D30 up to three) is listed once,
  from the starting message's folder first.
- Each message as `list_emails` reports it: uid, folder, from, to, subject, date, `seen`, `flagged`,
  `has_attachments`, `preview`. Plus `message_id` and `in_reply_to`. Not whole bodies: `get_email` reads one.
- Read-only: every folder opened read-only, nothing marked read. A folder that can't be opened is in `folders_failed`,
  never shown as "no messages" (as `all_folders`).
- `get_thread` is in the read-only tool set (`annotations: { readOnlyHint: true }`).

## Tests

- **gmail layout** with hoodiecrow's `X-GM-EXT-1` and `\All`: a 3-message thread across INBOX and Sent, found from
  any of the three; a message of another thread is not included.
- **plain layout** (no X-GM-EXT-1): a reply chain (A, B replies to A, C replies to B with References A B) split over
  INBOX and Sent, found from A and from C; a message in another folder (not Sent or INBOX) is not found (D22).
- Started from a message in Sent, its replies in INBOX are found (D30).
- A forward (B14) of a thread message is linked by `X-Forwarded-Message-Id`.
- 60 messages: 50 returned, `truncated`, `total: 60`.
- A Message-ID with quotes or a CRLF in its header text can't break the search (the ID extraction drops it).
- Nothing marked read.

## Step 0 (the spec against the code)

Checked 2026-12-13 against hoodiecrow-imap's plugins and imapflow 2.12.2 (a probe through imapflow, then the tests):

- **X-GM-EXT-1:** FETCH X-GM-THRID comes back as imapflow's `threadId`, and `client.search({ threadId })` sends
  `UID SEARCH X-GM-THRID <id>`, which the plugin answers. A message's X-GM-THRID is its own X-GM-MSGID unless the
  storage sets one, so the tests' fixture sets `X-GM-THRID` on each message, in INBOX, Sent Mail and All Mail alike
  (hoodiecrow's labels don't copy a message into All Mail). A folder with `special-use: \All` lists with imapflow's
  `specialUse: '\All'`. imapflow prefers OBJECTID's THREADID over X-GM-THRID for both the fetch and the search; the
  Gmail path takes only a numeric thread ID (X-GM-THRID's form), so on a server with both, a non-numeric THREADID
  falls back to the header path, and a numeric one is searched as THREADID in All Mail (the same ID imapflow fetched,
  so the same thread), reported as `gmail_thread_id`.
- **HEADER search:** hoodiecrow matches a substring of the unfolded field, as RFC 3501 says, so `HEADER References
  <id>` finds a message whose References holds the ID among others (folded lines too). imapflow's search compiler sends
  a value as an atom when it is one (`<a@example.com>` is: `<`, `>` and `@` aren't atom-specials, so the spec's "quoted
  HEADER search strings" are atoms on the wire), else quoted (escaping `"` and `\`) or as a literal; a value never adds
  search keys. The ID filter below keeps every ID free of spaces, CRLF, quotes and backslashes before that.
- **THREAD=REFERENCES** isn't used: it threads one folder by Subject and References, while D22 asks for two folders
  linked by message ID.

Decisions within the goal (not changing it):

- **IDs that reach a search:** `extractMessageIds`, then only `<…>` of printable ASCII without `"`, `\`, `<`, `>`, at
  most 900 characters (`THREAD_ID`). extractMessageIds already drops an ID with a CRLF or space in it.
- **What links:** each known ID is looked for in four fields: Message-ID, In-Reply-To, References and
  X-Forwarded-Message-Id, ten IDs (40 HEADER keys, OR-ed) per UID SEARCH. A found message's IDs (those four fields)
  are added for the next round. A round per hop, so a chain linked only by In-Reply-To is followed 5 messages either
  way; References usually names the root, which finds a whole conversation in a round or two.
- **Bounds:** at most 500 IDs followed (the start message's own included: its Message-ID and In-Reply-To first) and
  1,000 messages read per call, on Gmail's path too (the newest 1,000 of the thread); when a bound or the 5 rounds (none since B17)
  leave links unfollowed, the result says `links_not_followed: true` (messages may be missing), never silently.
- **Started in Sent:** "the message's folder and Sent" was one folder then, so a thread started from a sent message
  didn't show the replies in INBOX. Decided by the owner in the review (D30): INBOX is searched too.
- **Gmail fallbacks:** no `\All` folder, All Mail that can't be opened (listed in `folders_failed`) or a thread
  search that finds nothing (the message in Trash or Spam, which All Mail leaves out) falls back to the header path.
  When the search finds the thread but not the start message (it is in Spam or Trash, the rest in All Mail), the start
  message is listed from its own folder.
- **Result:** `folder` and `uid` (the start), `method` (`gmail_thread_id` or `headers`), `folders_searched` (the
  folders a search ran in; none for a message with no IDs to follow), `folders_failed` when any, `total` always,
  `truncated` and `links_not_followed` when true, `messages`.

## Docs

README tools table (`get_thread`), Features list.

## Review

### B15 review (PR #21), step 1

omp (D23) reviewed 65e5675: 2026-12-13 19:13:27 to 19:24:40 (11 min 13 s), 79 turns, 82,508 input + 103,941 output
(87,378 reasoning) tokens, 8,290,304 cache reads, $0.0630. Its gate run: 423 tests, 421 pass, 2 skipped (POSIX-only),
0 fail. Verdict: no blocking defects in the ordinary paths; 2 medium (F1, F2), 3 low (F3-F5), 4 nits (F6-F9).

| Finding | Outcome |
|---|---|
| F1 (medium) The start message's IDs bypass the 500-ID bound: 600 References IDs gave 61 searches a folder | Fixed: `startIds` takes at most 500, the start's own Message-ID and In-Reply-To first, and a cut sets `links_not_followed`; test "follows at most 500 of the start message's IDs" (both layouts; fails on 65e5675, and with the priority reversed) |
| F2 (medium-low) Gmail: a start message All Mail leaves out (Spam, Trash) is missing when the rest of its thread is in All Mail | Fixed: when the All Mail results don't hold it (by UID in All Mail, else by Message-ID), it is listed from its own folder; test "a start message All Mail leaves out (Spam) is still listed" (fails on 65e5675) |
| F3 (low) `folders_searched` names folders never searched (a message with no IDs to follow) | Fixed: it lists the folders a search ran in (a folder failing in a later round is now in both lists); test "a message with no IDs to follow" (fails on 65e5675) |
| F4 (low) The Gmail path has no 1,000-message bound | Fixed: the newest 1,000 of the thread are read, and more sets `links_not_followed`; test "Gmail: a 1,001-message thread" (fails on 65e5675) |
| F5 (low) Tests missing: `folders_failed`, the Gmail fallbacks, the bounds, no IDs | Fixed: tests for a refused search in Sent (both layouts), All Mail refused, a thread All Mail lacks (header path), the 500-ID and both 1,000-message bounds, a message with no IDs. Those of existing behaviour (refused search, All Mail refused, the header path's 1,000) pass on 65e5675 too |
| F6 (nit) The README and description don't name the Gmail fallbacks | Fixed: both say when `method` is `headers` on Gmail, and name the bounds |
| F7 (nit) The spec's step 0 kept its "To be filled in" line | Fixed: removed |
| F8 (nit) The spec says a server with OBJECTID and X-GM-EXT-1 falls back; the code doesn't check OBJECTID | Spec reworded, code unchanged: imapflow fetches and searches THREADID there, so a numeric one finds the same thread in All Mail; only a non-numeric one falls back |
| F9 (nits) Dedup without a Message-ID; All Mail in `folders_failed` on the header path; the forward test changes Sent | Dedup: by design (the spec's "same Message-ID"); the description now says one without a Message-ID may be listed twice. All Mail in `folders_failed`: by design (step 0's Gmail fallbacks). The forward test: a comment says it adds to Sent and runs after the tests that count the thread |
| D30 (owner) Started in Sent, the replies in INBOX weren't found | Fixed: the header path searches the message's folder, Sent and INBOX, each once; test "started from a sent message, finds its replies in INBOX (D30)" (both layouts; fails on 65e5675); the description, README, this spec and PLAN-2.2's B15 section and D30 row |

### B15 review (PR #21), step 3: fix check 1

omp checked fd7ee06: 2026-12-13 19:33:04 to 19:39:37 (6 min 33 s), 32 turns, 41,199 input + 56,010 output (50,229
reasoning) tokens, 1,986,048 cache reads, $0.0263. Its gate run: 435 tests, 433 pass, 2 skipped (POSIX-only), 0 fail;
`npm audit --omit=dev` 0; `node --check` clean. Verdict: F1, F3-F9 and D30 addressed; F2 fixed for Spam and Trash but
not for a start message in All Mail past the newest 1,000 (N1, a new low defect); two doc nits.

| Finding | Outcome |
|---|---|
| N1 (low, defect) Started from All Mail in a thread over 1,000, the start message is dropped: the result's map got its All Mail key twice | Fixed: a start message in All Mail that wasn't read is added to All Mail's messages, so it is always counted; the Gmail 1,000-message test also starts from the oldest message (`total: 1001`; fails on fd7ee06) |

#### Leftover nits (fix check 1)

- N2 `docs/backlog/specs/B15-get-thread.md:25`: the Behaviour bullet still says "A message in both folders"; with D30 there can be three.
- N3 `README.md:229` and `server.js` get_thread description: `links_not_followed` and the bounds are explained in the header-path clause only; the Gmail path sets it too (over 1,000 messages).

### B15 review (PR #21), step 3: fix check 2

omp checked ea2a29e: 2026-12-13 19:41:53 to 19:45:09 (3 min 16 s), 14 turns, 32,094 input + 27,050 output (24,289
reasoning) tokens, 559,488 cache reads, $0.0127. Its gate run: 435 tests, 433 pass, 2 skipped (POSIX-only), 0 fail;
`npm audit --omit=dev` 0; `node --check` clean. Verdict: N1 fixed, no new findings; N2 and N3 (recorded above; N2 also
covers the step 1 table's F2 row, which predates N1's fix) left for the nits sweep. Confirmed: no defect, no failing gate.
