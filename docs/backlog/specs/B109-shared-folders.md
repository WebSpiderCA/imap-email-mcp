# B109: folders outside the account's own tree

**Size:** M. **Decision:** D73. In 3.1. **Base:** B75.

A server can have folders beside the account's own: another user's that are shared with it, and shared or public ones (NAMESPACE, RFC 2342). Where it keeps the
account's own under a prefix such as `INBOX.`, `imapflow` lists only what is under the prefix and puts the prefix before every other name, so none of the others
could be listed or opened.

## What changes

- **`list_folders`** gives them last, with `owner`: `other_user` or `shared`. They have no `special_use`.
- **Every tool that takes a folder** takes their path as listed.
- **`search_emails` with `all_folders`** leaves them out, also on servers without a prefix, where they were searched until now. `shared_folders: true` adds them after
  the account's own, without their Trash and Junk. `shared_folders_skipped` counts those left out that the server listed by itself.
- **The account's Trash, Drafts and Sent** are never one of them, unless a setting names it: mail must not land in a folder that others see.

## How (Step 0)

`src/lib/sharedFolders.ts`, called once in `withImap` after the login:

- **Nothing is changed for a server without other namespaces:** the same commands, the same results.
- **Without a prefix** the list has the shared folders too, and `imapflow` gives each special use to one folder of all. A shared folder flagged `\Trash` comes before
  an own one that is only named so, so `keepUsesOwn` gives the use back to the account's own.
- **With a prefix and other namespaces** `imapflow`'s prefix is set to nothing on that connection, and the six operations that take a folder (`list`, `mailboxOpen`,
  `status`, `append`, `messageCopy`, `messageMove`) get the path from `resolveFolder`. No code of `imapflow` is changed.
- **`resolveFolder`:** INBOX in any case; a name with the prefix as it is; a name that no other namespace starts like gets the prefix, without asking the server.
  For any other the server is asked whether it has that folder (one `LIST`, once for each name).
- **The account's own list stays the one it was** (`LIST "INBOX." "*"`), and each other namespace is listed by itself, so a shared folder can't take over a role.

## A name that means two folders

`shared.team` can be a shared folder, and the account's own `INBOX.shared.team` named without its prefix. The plan had the own one win. It is refused instead, before
anything is opened: `list_folders` shows `shared.team` as the shared folder's path, so opening another one by it would read, move or delete the wrong mail. The error
gives the own folder's whole path, which always works. In the list the shared one has `selectable: false`. Since 3.1.1 that is so too when the shared one can't be opened
([B115](B115-B120-shared-folders.md)).

## A right that is missing

Reading works. The server refuses the move or the delete with `NO`, and the error has its words and says that nothing changed, as for any refusal.

## Tests

`test/sharedfolders.test.ts` on the mock server, with and without a prefix, and one in `test/integration/read.test.ts` with a public folder on a real Dovecot.

## The review

`omp` read it once at e674a11: four defects and three nits, all fixed.

1. Without a prefix, a shared folder could take the special use from the account's own Trash, Drafts or Sent: then `all_folders` searched the own Trash, and a delete
   didn't find one with a name in another language.
2. `IMAP_TRASH_FOLDER` naming a shared folder didn't keep it out of `shared_folders: true`.
3. A server that lists `shared` itself for `LIST "shared." "*"` had it shown, but it couldn't be opened, or the account's own `INBOX.shared` was opened. That answer
   breaks the protocol: it is left out now, so `shared` always means the account's own.
4. A shared folder that can't be opened because its path means two was searched all the same, and reported as failed.

The first check of the fixes found the third one open on a server without a prefix: there the account's own folder `shared` was taken for a shared one. Now only what is
under a namespace's prefix belongs to it.

The nits: the texts didn't say that a shared Trash and Junk are left out, what `shared_folders_skipped` counts, and one `LIST` too many before each folder was opened.

## Tried on the owner's mail servers

Read-only, on Gmail and on a cPanel web host, 2026-12-30.

- Neither account has folders of others. The listing and `search_emails` with `shared_folders: true` work, on Gmail and with the web host's prefix.
