# B12: the open 2.1 items (CO6, CO5, CO12, B3 N4)

## Goal

Close the four items 2.1.1 left: two it left as they were (CO6, CO12), one it only documented (CO5), and B3's leftover
nit N4, which was the owner's call (D19: suggest `reply_all`). Source: the 2.1.0 audit (`R2.1.1-audit-fixes.md`'s
table, rows CO5, CO6, CO12; its reasons for leaving them) and `B3-reply-all-quote.md`'s N4.

## CO6: the quote marked cut off when it wasn't

Today `replyContext` fetches at most `MAX_QUOTE_SOURCE_BYTES` (2 MiB) + 1 of the whole source and sets `textCut` when
the source is longer, so a short email with a 3 MiB attachment is quoted whole with "[quoted text truncated]".

- Read the text from the message's body structure: fetch the plain-text body part (the one `get_email`'s `text` comes
  from: the first `text/plain` leaf that `messageParts` doesn't count as an attachment; else the HTML part, turned to
  text as mailparser does) by its part number, decoded, at most `MAX_QUOTE_SOURCE_BYTES` + 1 bytes of it.
- `textCut` is true only when that part itself is longer than what was read. A message with no structure (the server
  gives none) keeps today's behaviour.
- The 2 MiB limit and `MAX_QUOTE_CHARS` are unchanged.

## CO5: `all_folders` picks each folder's newest by UID

Today `folderMatches` takes each folder's newest `limit` matches by UID, and the merge sorts those by INTERNALDATE, so
older mail moved into a folder (new UIDs, old dates) crowds out newer mail.

- With SORT (RFC 5256) on the server: `UID SORT (REVERSE ARRIVAL)` with the same criteria, the first `limit`.
- Without SORT: fetch INTERNALDATE for the folder's matches and take the newest `limit`; the matches fetched count
  against the existing scan budget, and a folder over it is listed in `folders_not_scanned` as today.
- `search_emails`' description and README lose the "newest by UID" note added in 2.1.1.

## CO12: folders created before the password check

Today `validateConfig` runs `prepareAttachmentDir` (creates `outbox/` and `received/`) before `resolvePasswords`, so a
startup that then fails on its credential leaves two new folders.

- Startup order: validate everything (ATTACHMENT_DIR checked as today, nothing created), resolve the passwords, then
  create the subfolders. A failure before the last step creates nothing. Keep `validateConfig` and `createServer`'s
  contracts for the tests: step 0 says how (for example `prepareAttachmentDir` called from the point after the passwords).
- The audit's "startup banner nit": step 0 checks `index.js`'s startup message against the configuration it reports;
  if nothing is wrong there, record "none found".

## B3 N4: the "no one to reply to" error

When a reply's computed recipients are empty but the original's To or Cc has other addresses than the user's own, the
error adds: "or give reply_all: true to reply to the original's other recipients". When reply_all is already true, or
To/Cc hold only the user's addresses, the error is unchanged. Pin both wordings with tests (N4: the reply_all wording
was unpinned).

## Tests (both layouts unless noted)

- CO6: a 3 MiB message (short text, a large attachment) quoted whole with no marker; a message whose text part is over
  2 MiB is cut with the marker; a message with no body structure: today's behaviour.
- CO5: a folder where an old message was appended after newer ones (higher UID, older INTERNALDATE): `all_folders`
  with `limit: 1` returns the newer message. With SORT and without (hoodiecrow's `SORT` plugin on one run).
- CO12: a startup with ATTACHMENT_DIR set and a credential that can't be read creates neither subfolder; a good
  startup creates both.
- N4: both wordings, and reply_all: true unchanged.

## Step 0 (the spec against the code)

To be filled in by the build stage.

## Docs

README: the `search_emails` row (CO5 note removed); CHANGELOG is the sweep's.

## Review
