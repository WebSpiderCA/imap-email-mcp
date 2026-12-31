# B81: message text in lists

**Size:** M. **Decisions:** D45, D83, D84. In 3.1. **Base:** B106.

`list_emails` and `search_emails` take `include_text` and `trim`, as `get_thread` does (B26).

## How

- **`src/lib/messageTexts.ts`** has what `thread.ts` had: the reading in batches of ten, the 1 MiB limit for each email and the shared budget. `get_thread` uses it unchanged.
- **The budget** is `MAX_BODY_CHARS`, filled newest first. With `all_folders`, only the emails returned are read.
- **Several accounts:** one budget for the call, in the order they are read. An account whose read fails gives back what it took, since its texts aren't in the result.
- **The cap of 100 emails** stays a cap on emails. The plan said that it counts the text too. The shared budget already bounds the text of the whole call, and an account that is listed without its texts says more than one that
  isn't read.
- **Compact:** `texts` stands beside `lines`, in the same order. Each entry has `uid`, `folder` with `all_folders`, and the fields that a message would have. A line is as it is without `include_text`.
- **Previews** stay on by default, as in `get_thread`: an email past the budget still has one. The descriptions say that `previews: false` saves them.

## Measured

On the mock server, 20 emails with a quote below their text, in characters of the result's JSON:

| Calls | Characters |
|---|---|
| 20 of `get_email` with `trim: true` | 10,291 |
| One `list_emails` with `include_text` and `previews: false` | 9,011 |
| The same, `format: "compact"` | 6,698 |

The larger gain is in time and turns: one call instead of 20. On Gmail the listing of 20 took 2.1 s, and four `get_email` calls 5.4 s.

## Tried on the owner's mail servers

Read-only, on Gmail and on a cPanel host, 2026-12-30: 6 checks passed on each, none failed.

- Each whole text is the one that `get_email` with `trim: true` gives (4 of 4, and 6 of 6), and the compact form has the same.
- The limit holds, `all_folders` works, and nothing was marked as read.
- One long newsletter can take most of the budget: with 60,000 characters, 4 of Gmail's 20 newest emails were whole, one was cut and 15 had none. With `hide_automated: true`, or a higher `MAX_BODY_CHARS`, more fit.

## Tests

`test/listtexts.test.ts`, the lists of arguments and results in `test/schemas.test.ts`, and B26's own in `test/trim.test.ts`.

## Review

**omp's full review** (444b919): approved. It had four nits, in descriptions, documents and a comment, and all are fixed.
