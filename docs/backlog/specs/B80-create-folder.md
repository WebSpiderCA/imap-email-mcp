# B80: create a folder

**Size:** S. **Decision:** D45. In 3.1. **Base:** B79.

`create_folder` takes one `path` and the account, and makes that folder. It is in the `organise` group.

## How

- **`src/lib/newFolder.ts`** lists the folders, compares, and sends one CREATE.
- **There already:** the folder's path as listed, with `already_existed: true`, and nothing is sent. Letter case doesn't count: Gmail and Exchange take `projects` for
  `Projects`, and on a server that doesn't, a second one is nearly always a slip. `ALREADYEXISTS` from the server gives the same result.
- **The path** may leave out the server's prefix (`INBOX.`), as with every tool. The result has the whole path, and the separator. The
  folders in it that are there may be in any letter case: they are taken as listed, so no second one is made beside them.
- **Refused, with nothing sent:** `*`, `%` and control characters (before any connection); an empty part, or one with a space at its start or end; `/` on a server that
  separates with another sign, with the path that was probably meant; a path inside Trash, found or set; and one among other users' or shared folders. That last also
  holds where the name only starts so, since it would then become a folder of the account's own with a name that misleads.
- **Not refused:** `.` in a name on a server that separates with `/`. `v1.0` is a good name.

## Other than in the plan

- The plan says "CREATE and nothing else". imapflow also sends SUBSCRIBE for the new folder. That stays: many mail programs show only subscribed folders, so the user
  wouldn't see it otherwise.
- The plan refuses what is under `IMAP_TRASH_FOLDER`. The Trash that is found without that setting counts too, also when the setting names another folder.

## Tried on the owner's mail servers

On Gmail and on a cPanel web host, 2026-12-30, with test emails in test folders. No other email changed.

- A folder is made, a second call says `already_existed`, one inside it is made with the `separator` given, and the server lists all three. A name with `*` is refused.

## Tests

`test/newfolder.test.ts`, and `test/integration/organise.test.ts` on Dovecot.

## Review

**GitHub's test on the real Dovecot** (00600b7) found a defect, fixed: `inbox.projects` made `INBOX.inbox.projects` where the account's folders start with `INBOX.`, and
`projects/x` a second `projects` beside `Projects` on a server that tells the cases apart.

**omp's full review** (00600b7): one defect and seven nits, all fixed.

- A folder that is there, inside Trash or among folders that others share, got `already_existed` instead of the refusal. Any other folder that is there still gets it, also
  with a name that couldn't be made: `a/b` on a server that separates with `.`.
- Nits: places that list the tools or say what the assistant can do; `separator` and `created: false` in the description; a hint with a path that is refused too; one LIST
  too many; and "subscribed", where the server is only asked.

Not changed: the lists of tools to keep the client's question on for. A new folder loses nothing.

**Check 1** (d157754): one defect that the fix brought in, fixed. With an own folder `Shared` and others' folders under `shared/`, `shared/team` was made as one of the
account's own. The path is checked as it was given too.

**Check 2** (a7b258b): approved.
