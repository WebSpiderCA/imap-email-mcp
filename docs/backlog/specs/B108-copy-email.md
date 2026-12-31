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

## Not tried on a real mailbox

That needs the owner's yes, and test emails. Two real Dovecots test it on GitHub.

## Tests

`test/copy.test.ts`, and `test/integration/organise.test.ts` on Dovecot.
