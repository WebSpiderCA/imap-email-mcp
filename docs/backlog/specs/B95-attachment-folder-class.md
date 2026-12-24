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
