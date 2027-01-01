# B122, B123 and B124: making folders, moving and copying

**Size:** M. **Decisions:** D97, D100, D102, D103. In 3.1.1. **Base:** `backlog-v3.1.1` with B115 and B120.

The points are in [the plan](../PLAN-3.1.1.md#b122-create_folder-from-b80), with those of [B139](../PLAN-3.1.1.md#b139-what-the-shared-tests-found-b129) that are about moving, copying, marking and making folders. Each was made to
happen on 3.1.0 first.

## An email that is gone (B124, B139)

A mail server answers `OK` to a `COPY`, `MOVE` or `STORE` of a UID that isn't there any more, and does nothing. What shows that it was done:

- **Copy:** the copy's new UID (`COPYUID`). Without one, the email is looked for afterwards: when it is still in its folder, it was there for the copy too. When it is gone, the result says that the copy may be there, and the other emails go on.
- **Move:** the new UID, where the server has UIDPLUS (D103). Else an `OK` is believed, since nothing tells the two apart. After a refused `MOVE`, an email that is gone isn't called moved any more either.
- **Flag as deleted,** without UIDPLUS: the email is looked for after the `STORE`.
- **Mark:** one search after the changes. For one `uid` a gone email is an error, and with `uids` it is in `not_updated`.

`imapflow` takes a `NO` with "Some of the requested messages no longer exist" for an `OK`. `refusals.ts` turns it back into a refusal for every command but `FETCH`.

## An answer that can't be read

An answer to a command that changes something (`COPY`, `MOVE`, `STORE`, `EXPUNGE`, `CREATE`, `APPEND`) that is neither `OK`, `NO` nor `BAD` leaves open whether it was carried out. `imapflow` gives it as a refusal. `nameRefusals` now closes the connection
then, so that each tool says what it says for a connection that is lost at that moment. The shared tests have it as the fault "broken answer". For drafts and `answered` it says too little, as for a lost connection: that comes with the pull request for drafts.

## The server asks to wait, and closes the connection (B124, B139)

`noteWaits` in `refusals.ts` keeps that the connection was lost while `imapflow` waited. `withImap` then words every later "Connection not available" as the request to wait that it was. A request to wait is an answer: what was asked for wasn't done, also when the
connection is lost after it.

## Trash and Spam (B122, B124)

`specialFolders.ts` is new, and both tools use it. Trash is every folder that is flagged so, one of a known name at the top of the tree, the one that `delete_email` moves to, and the one in `IMAP_TRASH_FOLDER`. Spam is the same, without a setting. The exact name counts first, and another letter
case only when the server lists no folder of just that name.

## `create_folder` (B122)

- Each of the account's own namespaces has its own separator, and a path under the second one is a whole path. When the first namespace has a folder of that name too, the path is refused, with both names to choose from.
- A name that starts with a backslash is sent in quotes, for every command (`quoteFolderNames`): `imapflow` takes it for a flag.
- Half of a surrogate pair is refused.
- A connection lost during `CREATE`: the folder may have been made, and making it again is safe.

## `MOVE_TARGETS` (B123)

- Each entry is checked before it is trimmed, so a line break or control character at its edge is reported.
- An entry in double quotes is taken as it is between them: a name with a space at its end, or with a comma.
- `mark_email`'s description names the labels that can be added on Gmail.

## Tests

A test for each point in `test/copy.test.ts`, `test/newfolder.test.ts`, `test/movetargets.test.ts` and `test/organise.test.ts`, each of which fails on the code before. 46 lines are out of `KNOWN` in `test/thingsgowrong.test.ts`, with all of `KNOWN_EVERYWHERE`, and the last ones out of
`test/oddfolders.test.ts`.

## Review

**Full review** (3eff6e5): not approved, with three defects and four nits, all fixed. Two defects were an answer that can't be read, to the flag of a move and to `mark_email`: it was called a refusal. The third was the first of the two names that `create_folder` gives for a path that could be in
two places: it had the wrong separator. The nits: the same answer to `CREATE`, `flags_error` after a request to wait, what the descriptions and documents left out, and that the shared tests didn't have such an answer.
