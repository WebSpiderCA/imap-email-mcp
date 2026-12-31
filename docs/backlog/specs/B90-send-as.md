# B90: sending from another address

**Size:** S. **Decisions:** D91. In 3.1. **Base:** B85.

## What it does

- `SEND_AS`, for each account: at most 20 addresses, each with a name if wanted. `send_email`, `create_draft` and `update_draft` then take `from`, which must be one of them or that of `EMAIL_FROM`. Without the setting the argument isn't listed, and is refused.
- `REPLY_FROM_ALIAS=true`: a reply is from the address of `SEND_AS` in the original's To or Cc, unless the account's own address is there too.
- The result's `from` says which address was used, for an account with `SEND_AS`.
- The addresses count as the account's own (`ownAddresses`): for `unanswered`, for the check of a reply to an older email, and for a reply to all.

## How

- `parseSender` in `recipients.ts` reads one address as strictly as a recipient, for the setting and for the argument. A bad setting is named by its place in the list, never by its text.
- `chooseSender` in `compose.ts` picks the sender, and `findSender` says whether an address is the account's. `update_draft` keeps a draft's address when `findSender` knows it.
- `send_draft` gives the sending server the draft's address, when it is the account's, and else `EMAIL_FROM`'s, as before.
- It is a guard against a wrong sender. The sending server has the last word, and the documents say so.

## Comparing addresses

The account's own addresses are compared in one form, `ownForm` in `recipients.ts`: A to Z in any case, a domain in its letters or as `xn--...`, with or without needless quotes. Other letters must be the same ones, so an address with a look-alike isn't the owner's. SEARCH gets the
addresses as they are set.

## Tried on the owner's mail servers

On Gmail and on a cPanel web host, 2026-12-30, with the built program: all 11 checks passed on both, none failed. Drafts from an address of `SEND_AS` were saved, changed and read back with that address, a reply to a test email was from the address
that it came to, and any other address was refused. Only drafts were made; they and the test email are in Trash. Sending from another address wasn't tried on a real server.

## Tests

`test/sendas.test.ts`.

## Review

**Full review** (8aaa83d): not approved, with two defects and three nits. All are fixed.

- **An address with a domain in other letters** (`xn--...`) was the account's in the setting, and nobody's in a stored draft, which gives the letters. `update_draft` put `EMAIL_FROM` in its place, and `send_draft` gave the server another sender than the header has.
- **A look-alike,** such as one with a Kelvin sign for the K, was taken for the account's own address. The email still went out from the right one, but someone else's address could be left out of a reply as the owner's. Both are settled by `ownForm`.
- The nits: a group with one member was taken for one address; a double entry left the list set beside its problem; and the guide's table didn't have `REPLY_FROM_ALIAS`. A comment after a bare address stays its name, as for a recipient.

**Check 1** (f2f84cc): approved. Its one nit, the wording of the cell in the guide's table, is corrected.
