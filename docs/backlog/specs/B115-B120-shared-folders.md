# B115 and B120: folders that others share, and the folders' counts

**Size:** M. **Decisions:** D97, D100. In 3.1.1. **Base:** `backlog-v3.1.1` with B129.

The points are in [the plan](../PLAN-3.1.1.md#b115-folders-that-others-share-from-b109). Each was made to happen on 3.1.0 first.

## B115: whose a folder is

All in `src/lib/sharedFolders.ts`, but for the last two.

- **Accents.** `imapflow` decodes the names of folders and leaves the namespaces as the server writes them (`&AMk-quipe/`), so the two never matched. `readPrefix` decodes the prefixes once, after the login. It doesn't
  look at whether UTF-8 names are on: `imapflow` asks for the namespaces before it turns them on. The account's own prefix is decoded too, also on a server without others' folders, where `imapflow` encoded it twice. So is one that starts with the separator: what `imapflow` lists there can't be opened.
- **A shared folder that can't be opened** is now meant by its path all the same. When the account has one that the short name fits, the name is refused as it is for two that can be opened, and never leads to the own one.
  An own one that can't be opened doesn't stand in the way of a shared one that can, and the list says the same.
- **A namespace that starts with the separator.** `imapflow` cuts the first separator off every name, so `/public/Team` and `public/Team` were one. `keepWholeNames` puts it back for names under such a namespace, and only there:
  some servers put one before every name, which `imapflow` does well to cut off.
- **What others' folders are under** (`Équipe` for `Équipe/`) isn't listed any more as a folder of the account's own that can't be opened. The real Dovecot showed it.
- **Trash and Junk in `all_folders`:** any of a folder's flags counts, and not only the one that `imapflow` picks. That holds for the account's own folders too.
- **The reply's original:** the folder's path on the server is kept from the reading. When the same name opens another folder after the sending, nothing is flagged, and `answered` says that the folder isn't there any more.

## B120: the counts

All in `src/lib/folderList.ts`. `imapflow`'s own `status` isn't used there any more, since it takes the numbers of whatever folder the server names, lists the folder after any `NO`, also a request to wait, doesn't tell what
came of that, and gives a lost connection as it gives a refusal. `readStatus` sends the command itself, as was done for `LIST-STATUS` already, and both now:

- take only the numbers of a folder that was asked for, and only when the command ended with `OK`;
- send nothing after a request to wait, also when it comes in answer to the `LIST` that asks whether the folder is still there, and open no folder for its keywords then;
- fail when the connection is lost, also by a `BYE` in answer to the command. After a request to wait, the list is still given: it is complete, and the folders without counts say why.

A folder that is gone says so: by the server's `NONEXISTENT`, or because it isn't listed any more.

## Tests

- `test/sharedfolders.test.ts` and `test/foldercounts.test.ts`: a test for each point, each of which fails on 3.1.0.
- The lines of B115 are out of `KNOWN` in `test/oddfolders.test.ts`, and two of B116's out of `test/thingsgowrong.test.ts`.
- `test/integration`: the first Dovecot has public folders under `Équipe/` with the same names and special uses as the account's own.

## Review

**Full review** (013b662): not approved, with four defects and two nits, all fixed: a folder's counts were asked for by its name as listed, which some servers write with a separator before it; the account's own prefix
with a separator at its start worked only beside others' folders; a folder that is gone wasn't said to be when the refusal was a `BAD`, or when its name has a `*` or `%`; and two sentences that weren't right.

**First check of the fixes** (8d3c668): not approved, with one defect, fixed: `public` was still listed where the shared folders are under `/public/`.

## Not done

Two folders whose names differ only in capitals: [left out](../PLAN-3.1.1.md#left-out), since each name opens the folder that is listed under it.
