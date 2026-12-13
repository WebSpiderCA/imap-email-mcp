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

## Step 0 (the spec against the code)

To be filled in by the build stage.

## Docs

README tools table (`delete_email`: one or many, to Trash); PLAN's D4 is marked "replaced by D20 for Trash".

## Review
