# B95: a class for one account's attachment folder

**Size:** L (`attachments.ts` has 1,321 lines). **Comes from:** B62d's list (D50 (2), D58). No behaviour change.

## Goal

The real paths of ATTACHMENT_DIR, `outbox/` and `received/` are found once and compared before every use. Today they are a record that
is found through a map by config object (`preparedFolders`) and handed on by both handlers of `tools/attachments` to six functions, which
must see to it that `checkFolder` comes first. A class for one account's folder holds the paths, and no method reaches a file without the
check. `attachments.ts` then has the rules on limits and message parts, and no longer the file system's.

## What moves

To a new `src/lib/attachmentFolder.ts`, a class `AttachmentFolder`:

- the six paths (ATTACHMENT_DIR and the two subfolders, each as configured and as found), private; the check (`checkFolder`) and its
  texts (`folderChanged`);
- what is done in the folder: list a subfolder (`folderNames`, `listFolderFiles`), what `received/` holds (`receivedUsage`), create and
  write a file (`writeReceived`, `removeCreated`), read a file of `outbox/` (`readOutboxFile`, `readHandle`);
- beside it, as functions, since they run before there is a folder to hold: `checkAttachmentDir`, and the preparation that makes the
  subfolders, finds the real paths and gives them to the constructor. A constructor does no I/O and doesn't throw.

`attachmentFolders(config)` stays the way to an account's folder, with its map, and gives the object.

## What stays

As functions: the names (`safeFileName`, `riskyName`, `outboxNameProblem`; see the first trap), and in `attachments.ts` the mark
of the web, fetching a part, `saveAttachment` with its quota, the list a call names, and a draft's kept attachments. The byte count of
one download call (`SaveCall`) stays a parameter: it is the call's, not the folder's.

## Step 0 (2026-12-24)

Checked against `attachments.ts` at 714e38e (B94): the functions, the record they hand on and its callers are as described. A class makes the
code safer to change: the six paths are private to it, no caller can read one or pass one in, and `attachments.ts` no longer imports
`node:fs`. The long functions are no shorter for it, on purpose: their order is the protection. Corrected or decided there:

- **The mark of the web moves too** (`markFromInternet`, `writeAll`), as functions beside the class. "What stays" keeps it in
  `attachments.ts`, but the method that marks a saved file calls it, which would be a cycle, or the path would have to leave the class.
- **`markReceived` is the one method without a check.** Today's code marks without one, right after the write; adding one would be a change.
- **The paths are one private field, the record the preparation makes,** not six: the check looks a subfolder's two paths up by its name.
- **The file for the name rules is `fileNames.ts`.** It has all of them, `safeFileName` and `riskyName` too, so `attachments.ts` has none.
- **`isAccountsFile` moves,** as only `readOutboxFile` uses it, and `ATTACHMENTS_DISABLED`, which `attachmentFolders` throws.
- **`docs.test.ts`:** `attachmentFolder` takes the place of `attachments` in the list, which reports no startup problem any more. It checks 109
  problems before and after; without the new file it would be 102, and pass.
- **"Goal", the first trap and "Touches"** are corrected by the leftover nits in [B62's spec](B62-tests-to-typescript.md). The callers of
  the name rules (`compose.ts`, `tools/common.ts`) and of `ATTACHMENTS_DISABLED` (`server.ts`) change their imports as well.
- **In `docs/architecture.md`** `attachments` goes to "Messages", as it opens no file now, `attachmentFolder` takes its place, and `fileNames` is
  in "Rules and text".
- **No CHANGELOG line:** nothing a reader of the release can see changes.

## Traps

- **No cycle.** What moves uses rules on names that stay: `listFolderFiles` and `readOutboxFile` use `outboxNameProblem` (and `showName`),
  `writeReceived` uses `splitExtension`. `attachmentFolder.ts` can't import them from `attachments.ts`, which imports it: give the name rules
  a file of their own, below both.
- Two uses are outside the folder's own methods: `saveAttachment` marks the saved file by its full path, and `download_attachment` checks
  `received/` before it connects. The class needs a method for each, not a way to read the paths.
- **The order of the checks is the protection.** Check the folder, create or open without following a link, compare the handle, the
  real path and the file at that path, only then write or read. Move the steps, don't rearrange them. The hooks (`start`, `checked`,
  `resolving`, `opened`, `created`) stay between the same steps.
- **The paths are those found first.** The map is keyed by the config object. A folder prepared again for a copied config, or at each
  call, would accept a path that leads somewhere else since startup.
- `validateConfig` creates nothing; only `prepareAttachments` does, after the passwords are read (CO12).
- No error names an absolute path once the server runs (FS6); at startup they do.
- `docs.test.ts` reads the startup problems from a list of source files. Add the new file to it, or the messages that moved are no
  longer checked, and nothing says so.
- `config.ts` imports this at startup: no import back to `config.ts`.

## Tests to add first

- A folder **above** ATTACHMENT_DIR replaced after startup by a link to a copy of it: every tool that saves, lists or attaches refuses,
  saying the real path is not the one found at startup. No test reaches that message today; the swaps tested are of `outbox/` and
  `received/` themselves, and ATTACHMENT_DIR gone.
- Two accounts, each with its own folder, one of them changed: only that one is refused.

Covered already: `attachments.test.ts` (swaps, links, hard links, quotas, names, modes), `accounts.test.ts` (folders of several accounts),
`integration/compose.test.ts`. One test calls `checkFolder` itself, with a record whose getter throws: it becomes a call of the class.

## Touches

`src/lib/attachments.ts`, `src/lib/config.ts`, `src/lib/tools/attachments.ts`, `test/docs.test.ts`; in `docs/architecture.md` the modules (the
diagram and the table) and the links. `tools/send.ts` and
`tools/drafts.ts` call `outboxAttachments`, which keeps its signature.

## Record (2026-12-24)

- **Tests first:** the two above, in `attachments.test.ts` and `accounts.test.ts`. The other new ones came with the class: `attachmentfolder.test.ts`,
  30 tests of the class alone and of `saveAttachment`'s limits, and one in `attachments.test.ts` (a folder that changes part-way stops the call).
  All pass on the old functions too, put behind the same class in a copy. Existing tests changed only where they import what moved, and
  the one that calls `checkFolder`.
- **The order is now tested whole:** every call on a file system for one save, one file attached and one list, with the hooks between them.
- **Old against new:** of the 63 functions and constants of the old file, 59 are the same, statement by statement, once `this.paths` is read as
  `folders`. The others are `prepareAttachmentDir` and `attachmentFolders`, which give the object, and `saveAttachment` and `readAttachments`, which
  call it. New is `markReceived`.
- **125 breaks,** each a check undone in a copy (`attachmentfolder`, `attachments` and `accounts` run, on Windows). On the old code 43 went
  unseen by the tests there were; now 5 do:
  - `safeFileName`'s last check, which nothing can reach;
  - `O_NOFOLLOW` at the create and at the open, `O_NONBLOCK` at the open, and the folders' mode 0700: Windows has none of them. On Linux the
    tests of the order compare the flags, and "saved files are owner-only" the modes, so CI checks them there.
- **Only on Linux** a link to a file is made in "refuses what is not a regular file of its own directly in outbox/" (Windows needs a
  privilege); elsewhere the tests use junctions, or a stand-in for the system call.

## Review

### B95 review (PR #100), step 1

omp on 1fec7a3 (2026-12-24, 05:23:03 to 05:28:45; 109,401 tokens in, 3,857,792 from the cache, 37,562 out; $0.03): three findings, none a defect.
Its probe made a folder in the system's temp folder, which its rules forbid; the owner accepted the run.

| Finding | Outcome |
| ------- | ------- |
| 1 (low): `markReceived` joins the name to the path of `received/` without the guard `writeReceived` and `readOutboxFile` have | Fixed: the same guard, which no caller can reach (the name is the one `writeReceived` returned). "a name that leads out of its folder is refused before anything is opened" fails without it |
| 2 (nit): the class's comment says nothing takes a path, but the constructor does | Fixed: "no method" |
| 3 (nit): `AttachmentSubfolder` is exported and imported nowhere; `tools/attachments.ts` has the same type again | Fixed: imported there, the copy removed |

One test failed in omp's run only ("a save: the folder is checked, then the file created, ..."): omp loads a script of its own into every Node it starts,
and that script's file system calls are in the test's list. It passes outside omp and in CI.

The review stage compared old and new again, with a comparison of its own: of 91 declarations 85 are the same, statement by statement and in the same
order, and 6 differ only by the object. No import in `src/` makes a cycle. A startup message changed in `attachmentFolder.ts` fails
`docs.test.ts`; without the new file in its list it passes. CodeQL's alert 7 (`js/file-system-race`, the open after the `lstat` in
`readOutboxFile`) is a false positive for the race it names, a file changed between the two: the handle's device and file id must be the `lstat`'s.
Dismissed with that reason.

### B95 review (PR #100), step 3: fix check 1

omp on b365620: confirmed, nothing new. 1 minute, 18 K tokens in (0.3 M cached), 5 K out, under $0.01. No nit is left over.
