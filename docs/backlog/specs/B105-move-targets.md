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
