# B15: `get_thread`

## Goal

Show every message of the conversation an email is in, so an assistant reads a thread in one call instead of piecing
it together from searches. D22: Gmail's thread ID where the server has one, else the message's folder and Sent.

## Parameters

- `uid` (`parseUid`), `folder` (default INBOX), `previews` (as `list_emails`, default true).

## Behaviour

- **Gmail** (`X-GM-EXT-1` capability): the message's X-GM-THRID, then one `UID SEARCH X-GM-THRID <id>` in All Mail
  (the `\All` special-use folder); each found message reported with its All Mail UID and `folder` All Mail. Without an
  `\All` folder, fall back to the other path.
- **Other servers:** start from the message's Message-ID, In-Reply-To and References. Search the message's folder and
  the Sent folder for messages whose Message-ID is one of the known IDs, or whose In-Reply-To or References contains
  one (`HEADER` searches, OR-ed in groups the server accepts); add the IDs each found message carries (and B14's
  `X-Forwarded-Message-Id`); repeat until nothing new or 5 rounds. IDs are only ever used inside quoted HEADER search
  strings, after `extractMessageIds` (no raw header text reaches a command).
- At most 50 messages (`MAX_THREAD`), oldest first by date (INTERNALDATE, then UID); with more, the 50 newest and
  `truncated: true`, `total`.
- A message in both folders (the same Message-ID) is listed once, from the starting message's folder first.
- Each message as `list_emails` reports it: uid, folder, from, to, subject, date, `seen`, `flagged`,
  `has_attachments`, `preview`. Plus `message_id` and `in_reply_to`. Not whole bodies: `get_email` reads one.
- Read-only: every folder opened read-only, nothing marked read. A folder that can't be opened is in `folders_failed`,
  never shown as "no messages" (as `all_folders`).
- `get_thread` is in the read-only tool set (`annotations: { readOnlyHint: true }`).

## Tests

- **gmail layout** with hoodiecrow's `X-GM-EXT-1` and `\All`: a 3-message thread across INBOX and Sent, found from
  any of the three; a message of another thread is not included.
- **plain layout** (no X-GM-EXT-1): a reply chain (A, B replies to A, C replies to B with References A B) split over
  INBOX and Sent, found from A and from C; a message in another folder (not Sent) is not found (D22).
- A forward (B14) of a thread message is linked by `X-Forwarded-Message-Id`.
- 60 messages: 50 returned, `truncated`, `total: 60`.
- A Message-ID with quotes or a CRLF in its header text can't break the search (the ID extraction drops it).
- Nothing marked read.

## Step 0 (the spec against the code)

To be filled in by the build stage. Check that hoodiecrow's `X-GM-EXT-1` plugin answers `UID SEARCH X-GM-THRID` and
FETCH X-GM-THRID through imapflow (`threadId`), and whether its HEADER search matches inside References.

Checked 2026-12-13 against hoodiecrow-imap's plugins and imapflow 2.12.2 (a probe through imapflow, then the tests):

- **X-GM-EXT-1:** FETCH X-GM-THRID comes back as imapflow's `threadId`, and `client.search({ threadId })` sends
  `UID SEARCH X-GM-THRID <id>`, which the plugin answers. A message's X-GM-THRID is its own X-GM-MSGID unless the
  storage sets one, so the tests' fixture sets `X-GM-THRID` on each message, in INBOX, Sent Mail and All Mail alike
  (hoodiecrow's labels don't copy a message into All Mail). A folder with `special-use: \All` lists with imapflow's
  `specialUse: '\All'`. imapflow prefers OBJECTID's THREADID over X-GM-THRID for both the fetch and the search; the
  Gmail path takes only a numeric thread ID (X-GM-THRID's form), so a server with both falls back to the header path.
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
- **Bounds:** at most 500 IDs followed and 1,000 messages read per call; when a bound or the 5 rounds leave links
  unfollowed, the result says `links_not_followed: true` (messages may be missing), never silently.
- **Started in Sent:** "the message's folder and Sent" is one folder then, so a thread started from a sent message
  doesn't show the replies in INBOX (D22 as written; the owner may want INBOX added in that case).
- **Gmail fallbacks:** no `\All` folder, All Mail that can't be opened (listed in `folders_failed`) or a thread
  search that finds nothing (the message in Trash or Spam, which All Mail leaves out) falls back to the header path.
- **Result:** `folder` and `uid` (the start), `method` (`gmail_thread_id` or `headers`), `folders_searched`,
  `folders_failed` when any, `total` always, `truncated` and `links_not_followed` when true, `messages`.

## Docs

README tools table (`get_thread`), Features list.

## Review
