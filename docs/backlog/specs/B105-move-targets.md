# B105: where mail can be moved

**Size:** S. In 3.1. **Base:** B80.

`MOVE_TARGETS` is an account's comma-separated list of the only folders that `move_email` may move to. Unset, every folder is allowed.

## How

- **`src/lib/moveTargets.ts`** has the check and the sentence for the tool's description. `config.ts` reads the list.
- **The check** comes before any connection. The name in the call must be the one in the setting, letter for letter, and the mail server is then asked for just that
  name, so no other spelling gets past it. `INBOX` counts in any case.
- **Set but empty** is an error at startup, as are an empty entry, a control character, and more than 50 folders.
- **The description** names the folders. With several accounts, it names each account's, or one list when all have the same.

## More than in the plan

On Gmail, adding a label puts the email in that folder as well. So `mark_email`'s `add_keywords` takes only labels from the list there. That is checked once the
connection shows that it is Gmail, before any change. Removing a label isn't limited: the email stays in All Mail and in the folder that it was read from.

## Not covered

`delete_email`, which moves to Trash; drafts and sent email, which have folders of their own; and `create_folder`, which adds nothing to the list. The configuration
reference says so.

## Tests

`test/movetargets.test.ts`.

## Tried on the owner's mail servers

On Gmail and on a cPanel web host, 2026-12-30, with test emails in test folders. No other email changed.

- A move and a copy to a folder that isn't on the list are refused, one to the listed folder works, and a list that names no folder of the account allows nothing.

## Review

**omp's full review** (f37bc0f): one defect in the code, two in the documents and five nits, all fixed.

- An empty `IMAP_1_MOVE_TARGETS` counted as not set, as an empty setting else does, so every folder was allowed. It stops the server now, and so does an empty `MOVE_TARGETS`
  beside several accounts.
- The configuration reference said that every empty setting counts as not set, and didn't say that drafts and sent emails aren't covered.
- Nits: when a Gmail label is refused, the page's list of sections, and places that name the limits.

**Check 1** (d2deaa5): approved.
