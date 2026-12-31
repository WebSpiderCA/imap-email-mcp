# B108: copy an email

**Size:** S. In 3.1. **Base:** B105.

`copy_email` copies one `uid`, or up to 200 `uids`, from `folder` to `target_folder`. It is in the `organise` group.

## How

- **`src/lib/copy.ts`** sends one UID COPY for each email, and no other command that changes something.
- **Refused before a folder is opened:** the email's own folder, by any spelling; Trash and Spam, by their special use, by the names that imapflow knows, or for Trash by
  `IMAP_TRASH_FOLDER`, and what is inside them; a folder that isn't listed or can't hold mail. `MOVE_TARGETS` is checked before the connection.
- **On Gmail** `copied_as` is `gmail_label`: one email with one more label. A copy out of Trash or Spam is refused, since Gmail takes the email out of it. So is one to
  the folders under `[Gmail]`, which goes beyond the plan: to All Mail it would do nothing, and to Starred it would mark the original.
- **A refused copy** has the server's words. In a list, the rest go on. When the server asks to wait, the rest are `not_attempted`.
- **A lost connection** says that the copy may be there, and not to copy again before looking: a second copy would be one more email.
- **Folders that others share** are left to the server, which says what may be done there.

## Tried on the owner's mail servers

On Gmail and on a cPanel web host, 2026-12-30, with test emails in test folders. No other email changed.

- One and several emails are copied and the originals stay. A UID that isn't there is in `not_found`, and a copy to Trash is refused.

## Tests

`test/copy.test.ts`, and `test/integration/organise.test.ts` on Dovecot.

## Review

**omp's full review** (ecbc3ae): two defects in the code, three in the documents and five nits. All are fixed but one.

- A copy that was never sent, since the connection was already lost, counted as one that may be there. It is `not_attempted` now, and with one `uid` the error says that nothing
  was copied. When the server closes the connection at the same moment as it answers the copy before, the next one is on its way already, and it still may be there.
- When the connection was lost while imapflow waited as the server had asked, the copy counted as one that may be there. The server had refused it, so nothing was copied.
- `copy_email` was missing from the lists of tools to ask the user about, and from "Many emails at once".
- Nits: the `folder` argument, `failed` and `new_uids` in the description, places that said that `MOVE_TARGETS` is only for moving, and the messages in "Troubleshooting".

Not changed: `saving-tokens.md` has the old number of tools. It says that its sizes are those of 3.0.0, and they are measured again for the release.

**Check 1** (1442f26): approved.
