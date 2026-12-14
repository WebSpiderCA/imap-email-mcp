# B13: bulk delete, to Trash only

## Goal

Delete many emails in one call, as `move_email` and `mark_email` already can (B7). D20: bulk is to Trash only;
permanent deletion stays one message at a time. This replaces D4 for moves to Trash.

## Parameters (`delete_email`)

- `uids`: 1 to 200 entries (`MAX_BULK`), as B7's `parseUids`: each `parseUid`, counted as given, duplicates collapse.
  Exactly one of `uid` and `uids`.
- `permanent: true` with `uids` is refused, whatever `ALLOW_PERMANENT_DELETE` says: "permanent deletion takes one
  uid at a time". Nothing is touched.

## Behaviour

- One existence check for the set, as B7; missing UIDs go to `not_found`; none found is an error.
- Each UID found is moved to Trash on its own through `moveMany` (B7's loop, its refusal and lost-connection
  handling). No set or range ever reaches STORE/MOVE/COPY/EXPUNGE.
- A folder that is the Trash folder itself: refused for the whole call ("these are already in Trash; permanent
  deletion takes one uid at a time"), so a bulk call never expunges.
- No Trash folder found: the same error as the single form.
- Result: B7's `move_email` fields (`moved`, `not_found`, `failed`, `partial`/`partial_uids`, `not_attempted`,
  `new_uids`, `source_message`), plus `deleted_to: <trash>`. The single-`uid` form returns exactly what it returns
  today.

## Tests (both layouts)

- 5 UIDs, 2 missing: 3 in Trash, `not_found` the 2; the neighbours keep their folder.
- `permanent: true` with `uids`, with and without `ALLOW_PERMANENT_DELETE`: refused, nothing changed.
- From Trash with `uids`: refused, nothing expunged.
- Validation: `uid` and `uids`; neither; 201 entries; `"1:*"` inside; duplicates.
- A dropped connection mid-run: B7's `failed`/`not_attempted` shape.
- The single form unchanged (an existing test, run as is).

## Step 0 (the spec against the code, 2026-12-13)

The spec holds against the code: `parseUidTarget` (B7's `parseUids`), `moveMany` and `requireSpecialFolder` are
reused as they are, and no open question needs the owner. Findings that settle details within the goal (the build
follows them):

1. **Result field names.** `moveMany` returns `from` and `to` beside the fields the spec lists. The bulk result keeps
   `from` and gives the Trash folder as `deleted_to` *in place of* `to`, so the folder isn't named twice under two
   keys. Order: `moved`, `partial`/`partial_uids`, `not_found`, `failed`, `not_attempted`, `from`, `deleted_to`,
   `new_uids`, `source_message` (each optional field only when non-empty, as in B7). No `permanent` key: a bulk call
   is never permanent.
2. **`uid` and `uids` together** get `parseUidTarget`'s "Give uid or uids, not both", as `mark_email`/`move_email`,
   instead of B7's "delete_email deletes one message at a time: give uid, not uids". Nothing is deleted either way.
   B7's test of that refusal (part of "…; delete_email stays single (D4)") is replaced by this item's validation test.
3. **Order of the refusals.** Validation (`uid`/`uids`, each entry, `folder`) comes first; then `permanent: true` with
   `uids`, before the `ALLOW_PERMANENT_DELETE` check, so the message is the same with the setting on or off:
   "uids are never deleted for good: permanent deletion takes one uid at a time (without permanent, uids are moved to
   Trash)". `permanent: false` with `uids` is an ordinary bulk delete.
4. **The Trash folder itself.** PLAN-2.2's B13 section says a message already in Trash is "refused for that UID"; the
   spec says the whole call. They agree: one call names one `folder`, so every listed UID is in Trash or none is. The
   check runs after Trash is found and before the existence check (both reads), so it sends no STORE/MOVE/COPY/EXPUNGE.
   The message adds how to delete for good where that's enabled ("(uid with permanent=true).") or that it is disabled.
   The comparison is the single form's (`trash === folder`, exact path).
5. **No Trash folder:** `requireSpecialFolder`'s error, as the single form; with `uids` it comes before the existence
   check (the single form checks the UID first). Both are refusals before any change.
6. **Schema.** `delete_email` gains `uids` (`uidsProp`, `minItems` 1, `maxItems` 200) and `uid` is no longer
   `required`; `permanent`'s description says "one uid only, not with uids". The description's bulk sentence points to
   `move_email`'s fields rather than repeating them, to keep the tool list short (B16 measures it).
7. **Tests.** The recorder of mutating commands and the one-UID-per-command check move from B7's `describe` to module
   level (`recordCommands`, `MUTATING_COMMANDS`, `assertOneUidPerCommand`) so B13's tests use the same ones; B7's
   tests are otherwise unchanged. The lost-connection test runs on both layouts: a drop on gmail's `UID MOVE` and on
   plain's `UID COPY` of UID 15.

## Docs

README tools table (`delete_email`: one or many, to Trash); PLAN's D4 is marked "replaced by D20 for Trash".

## Review
