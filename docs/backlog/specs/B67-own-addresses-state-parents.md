# B67: every configured account's addresses are the owner's; a missing state folder's parents are checked

**Size:** S. **Comes from:** the 2.3 audit, RS6, and R2.3's review note 3. Two commits, one per part.

## Part 1: own addresses

With several accounts, mail from the owner's other configured account counts as a stranger's. So `unanswered` lists it, and
the check that a reply goes to the newest message refuses a reply because the owner wrote last from the other address.

- At startup, collect `ownAddresses` of every configured account once, and give each account's config that list.
- `unansweredQuery` (search) and the reply-to-latest check (thread, `fromOwner`) use the whole list.
- **`replyRecipients` and `draftFromArgs`' reply rules keep using the one account's own addresses.** With `reply_all`, the
  owner's other address in To or Cc may be there on purpose; dropping it would silently remove a recipient.

## Part 2: IMAP_STATE_DIR

`stateDirProblem` returns "fine" when the folder doesn't exist yet, without looking at the folders above it, which an
existing one is checked for (ST8). Check the nearest folder above it that exists, and those above that, with the same
function and message. On Windows nothing changes.

## Traps

- A handler is given only its own account's config on purpose. Add the addresses, not the other accounts' configs: no
  password or host of another account may come into reach.
- The SEARCH gets one `FROM` per address: up to 20 accounts with three each. Remove duplicates and check the command's length
  against what the mock and Dovecot (B63) take. SEARCH FROM matches a substring, so only entries with an `@`, as now.
- With one account every query and result stays byte-identical.
- Between the check at startup and the first mark the parent folder could change: `markChecked` creates it owner-only, as now.

## Tests

- Two accounts: a message in A from B's address is not listed by `unanswered`, and doesn't block a reply; a `reply_all`
  in A still keeps B's address in Cc.
- One account: the commands sent equal the base's.
- POSIX: a missing state folder under one writable by others stops the server at startup, naming the setting, not the path.

## Docs

README ("Unanswered mail and safe replies", "New mail since the last check"). CHANGELOG `### Changed` for both; the second can
stop a server that starts today, so also under `### Breaking`.

## Open questions

None.

## Step 0

Checked against 0a654d8 (B60 with B59b). The spec holds; no open question. What was decided while building:

**Part 1**

- An account's config gets `otherOwnAddresses`, a list of the _other_ accounts' addresses, beside `otherAttachmentDirs`.
  `ownAddresses` still gives the one account's, so everything about recipients is untouched. `ownerAddresses` gives both.
  With one account the field isn't there.
- **A login that isn't an address (`jsmith`) isn't passed to the other accounts.** It could match no sender's address there.
- **In the reply-to-latest check only "is it from the owner" uses the whole list.** The refusal also says where a reply to the
  newer message would go. That keeps using the one account's addresses, since the reply itself does.
- A reply is refused less often, so it can now go out where it was refused. It goes to the same people as before with
  `reply_to_latest: false`.
- One old test pinned the behaviour this changes ("\"all\" leaves out each account's own addresses") and was rewritten.

**Part 2**

- **A sticky folder such as `/tmp` is refused as the nearest one**, though it is fine further up. The bit stops others from
  replacing a folder, not from making a missing one first. The spec's "the same function" gives this without a special case.
- **A symlink whose target is missing is refused** ("can't be checked (ENOENT)"), as the folder itself or above it: whoever can
  make the target would choose the state. The spec didn't name this case. A mark through such a link failed before too.
- The path is resolved first, as the state file's path is.

**What another account's server can now see:** the other accounts' addresses, in the `unanswered` search. Nothing else of an
account reaches another's config (a test looks for its host, login name and password). A refused search's error doesn't repeat
the server's text, so it names no address.

**Known limit:** an address outside ASCII makes the search `CHARSET UTF-8`, now in every account. A server that refuses that
fails `unanswered`, as it already did for an account's own address.

**Proof**

| Check | Result |
|---|---|
| Recipients, the base's code against the new: 600 originals (the accounts' and strangers' addresses as From, Reply-To, To and Cc, in four letter cases, four in five with a later message), one, two and three accounts, reply and `reply_all`, with and without `reply_to_latest: false`, explicit `to` and `cc` | `create_draft` 7,734 calls and `send_email` 7,734 calls: every message that both codes make has the same From, To, Cc and thread headers, and the same envelope |
| Calls that differ | 1,440, the same 720 for each tool: none with one account, 240 with two (the later message is from the second account), 480 with three (240 from the second, 240 from the third). All refused before for that one reason, and now made. Each equals the base's message with `reply_to_latest: false` |
| `unanswered` over the same 1,080 messages | One account: the same 840. Two: 360 fewer, three: 600 fewer; exactly the messages from the other accounts' addresses |
| 60 addresses in one search | hoodiecrow, and Dovecot with a command of about 15 KB (CI) |
| Mutants | 19, all caught (one only on Linux) |

## Review

(Filled in by the review stage.)
