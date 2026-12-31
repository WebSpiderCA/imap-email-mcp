# B79: keywords

**Size:** S to M. **Decisions:** D45, D46. In 3.1. **Base:** B78.

`mark_email` takes `add_keywords` and `remove_keywords`, `list_emails` and `search_emails` take `keywords` (any of them) and `without_keywords` (none of them), and
`list_folders` takes `keywords: true`.

## How

- **`src/lib/keywords.ts`** has what the tools share. A list has 1 to 20 words of up to 225 characters, Gmail's longest label. Quotes, backslashes and control characters
  are refused before any connection, and so are system flags.
- **Two forms.** On a server with `X-GM-EXT-1` the words are labels (`X-GM-LABELS`), elsewhere IMAP keywords, which must be atoms. `keywords_as` in the result says which.
- **Before a change:** a word to add that isn't in the folder's `PERMANENTFLAGS`, which has no `\*`, is refused with those that the folder takes. Nothing is sent, not even
  `seen` or `flagged` of the same call.
- **After a change** the emails are fetched once more. With one `uid`, a keyword that wasn't kept is an error. With `uids`, that UID is in `not_updated`, with a `reason`.
- **On Gmail** two changes are refused, since they are moves: one of its own folders (`INBOX`, `[Gmail]/...`), and taking away the open folder's label.
- **The search on Gmail** is `X-GM-RAW` with each label in quotes, which can't be left, since a quote is refused. The plan said `X-GM-LABELS`. Tried read-only: Gmail answers
  `NOT X-GM-LABELS` with no email at all, also for a label that doesn't exist, while `-label:` finds them all.
- **`list_folders`** gives the `FLAGS` that the server lists as it opens a folder read-only. The plan said `PERMANENTFLAGS`, but those are empty for a folder that is open
  read-only (on Gmail, and by the IMAP standard), and opening it to be changed can take away `\Recent`. At most 100 folders are opened. On Gmail none is.
- **`mark_checked`** is refused with either filter, as with the others: it would pass over new mail that was left out.

## Tried on the owner's mail servers

On Gmail and on a cPanel web host, 2026-12-30, with test emails in test folders. No other email changed.

- A keyword (on Gmail a label) is added, found with `keywords`, left out with `without_keywords`, and removed from several emails.
- **Gmail makes a label that doesn't exist yet,** and the email is found by it. The web host's Dovecot keeps a new keyword too.

## Tests

`test/keywords.test.ts`, the lists of arguments in `test/schemas.test.ts`, and on two real Dovecots `test/integration/organise.test.ts`.

## Review

**omp's full review** (8be7f89): four defects and four nits, all fixed.

- With `keywords`, the counts of hidden mail (`ignored_hidden`, `automated_hidden`) were those without that filter: a search has only one `or`, which the hiding rule took.
- `list_folders` went on asking when the server asked to wait before a shared folder was opened.
- With one `uid`, `keywords_added` and `keywords_removed` also named changes that were refused. They have only those that were made now.
- A keyword that wasn't kept was no error when another change of the call was refused.
- Nits: `mark_checked`'s description, Gmail in the documents, and the wording of two errors.

**Check 1** (79623a1): one defect left, fixed. A refused change was still named in `keywords_added` or `keywords_removed` when the email was that way already.

**Check 2** (fd0542b): approved.
