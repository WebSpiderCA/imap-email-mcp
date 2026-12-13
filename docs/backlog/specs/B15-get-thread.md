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

## Docs

README tools table (`get_thread`), Features list.

## Review
