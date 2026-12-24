# B67: every configured account's addresses are the owner's; a missing state folder's parents are checked

**Size:** S. **Comes from:** the 2.3 audit, RS6, and R2.3's review note 3. Two commits, one per part.

## Part 1: own addresses

With several accounts, mail from the owner's other configured account counts as a stranger's. So `unanswered` lists it, and
the check that a reply goes to the newest message refuses a reply because the owner wrote last from the other address.

**Changed on 2026-12-23 (D55): no mail server may be told another account's address.** The search names the one account's
addresses, as before B67, and this server leaves out the other accounts' mail. What follows about `unansweredQuery` and the
length of the SEARCH is the design as first built (c5c066e); "The other accounts' mail in `unanswered`" below is what is there now.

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
  The single account's config doesn't have the field; one account in a file or numbered variables has an empty list.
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

- **The path is resolved before everything else** (review): with `..` after a symlink, the folder checked and made was not the
  one `state.json` was read from.
- **The refusal of a missing folder also says what to do in `/tmp`** (review): make the folder first. `chmod go-w` is wrong there.

**The other accounts' mail in `unanswered` (D55, built in the review)**

- `matchScan` (search.ts) gives the call's scan: has_attachment's, or with `unanswered` the other accounts' addresses that aren't
  this account's own too, or both. None of these: no scan, and nothing sent or returned differs.
- `scanMatches` is has_attachment's scan, which now also reads the envelope and leaves out a message `fromOwner` says is from
  one of those addresses: the rule of the reply-to-latest check. A message without a From is listed.
- **`total_matches` stays exact while at most 2,000 matches a call need checking** (`checkEveryMatch`): then all are checked, and
  `limit`, `more_new`, the total and `all_folders`' order follow from what is left. With more, the scan stops once `limit` are
  found, and the result has `scanned`, `scan_limit_reached`, `folders_not_scanned` and `folders_by_uid` as has_attachment's has. The
  two have a budget of 2,000 each, so an exact total never costs a folder its turn.
- The hidden counts (`ignored_hidden`, `automated_hidden`) are the server's: they may count the other accounts' mail that a rule
  also hides. Checking them too would fetch every hidden newsletter's envelope. README says so.
- `mark_checked` is refused with `unanswered`, as before, so no mark depends on the scan. The listings have no `offset`.
- With several accounts the two tools' descriptions say this, and `list_emails`' `outputSchema` has `scanned` and
  `scan_limit_reached`. With one account the tool list differs only in `reply_all`'s wording ("This account's own addresses").
- This ends the first design's known limit: another account's address outside ASCII no longer makes the search `CHARSET UTF-8`.

Nothing else of an account reaches another's config (a test looks for its host, login name and password). A refused search's
error doesn't repeat the server's text.

Cost, on the mock, two accounts with one message in ten from the other account, `limit` 20, both accounts together:

| Unanswered in each INBOX | Tool | Before B67 | Now |
|---|---|---|---|
| 300 | `list_emails` | 20 commands, 18 KB received, 16 ms | 22 commands, 162 KB, 27 ms |
| 300 | `search_emails`, `all_folders` | 38 commands, 61 KB, 32 ms | 40 commands, 201 KB, 42 ms |
| 2,000 (the most checked for a total) | `list_emails` | 20 commands, 34 KB, 25 ms | 24 commands, 1.0 MB, 321 ms |
| 3,000 (`scanned: 100`) | `list_emails` | 20 commands, 44 KB, 41 ms | 22 commands, 94 KB, 46 ms |

**Proof** (the first two and the last two rows are of c5c066e; the review's are under Review)

| Check | Result |
|---|---|
| Recipients, the base's code against the new: 600 originals (the accounts' and strangers' addresses as From, Reply-To, To and Cc, in four letter cases, four in five with a later message), one, two and three accounts, reply and `reply_all`, with and without `reply_to_latest: false`, explicit `to` and `cc` | `create_draft` 7,734 calls and `send_email` 7,734 calls: every message that both codes make has the same From, To, Cc and thread headers, and the same envelope |
| Calls that differ | 1,440, the same 720 for each tool: none with one account, 240 with two (the later message is from the second account), 480 with three (240 from the second, 240 from the third). All refused before for that one reason, and now made. Each equals the base's message with `reply_to_latest: false` |
| `unanswered` over the same 1,080 messages | One account: the same 840. Two: 360 fewer, three: 600 fewer; exactly the messages from the other accounts' addresses |
| 60 addresses in one search | hoodiecrow, and Dovecot with a command of about 15 KB (CI) |
| Mutants | 19, all caught (one only on Linux) |

## Review

### B67 review (PR #82), step 1

omp (DeepSeek V4.1 Flash) on c5c066e, 2026-12-23, 6 min, 65,832 tokens in (2,511,872 cached), 39,650 out, $0.03. No defect. Its
findings, the owner's decision D55, and what the reviewing agent found:

| Finding | Outcome |
|---|---|
| The owner (D55): no server may be told another account's address | Built, see Step 0. A test reads every byte two accounts' IMAP and SMTP servers get, over every tool |
| omp 1 (low): "your own addresses" means every account's for `unanswered` and only the replying account's for replies, in README, `reply_all`'s description and two comments | Fixed: "the account's own addresses" where recipients are meant |
| omp 2 (nit): a test's title says 60 addresses, the search has 59 | Gone with D55: the search has the account's own two |
| omp 3 (observation): one account in a file has `otherOwnAddresses: []`, Step 0 says the field isn't there | Step 0 corrected |
| Reviewer: `IMAP_STATE_DIR` with `..` after a symlink on Linux and macOS: the folder checked and made was another than the one `state.json` is read from, so the check could pass on the wrong one | Fixed: the path is resolved first. Test (it fails without the fix on Linux) |
| Reviewer: a missing folder directly in `/tmp` was refused with only `chmod go-w` as advice, which is wrong for `/tmp` | Fixed: the message also says to make the folder first |
| Reviewer: comment lines over 120 characters | Wrapped |

Checked and left as it is: **a forged From.** A stranger who writes one of the owner's other addresses as From now has that
message counted as the owner's, as one who writes the account's own address always had. It hides only the forged message:
each message is judged alone, so anyone else's newer one still refuses the reply. The forger gains nothing over not writing,
and the message still shows in every listing without `unanswered` and in `get_thread`. README says From isn't verified.

Proof for this step: 26 mutants of the changed code, all caught (one only on Linux). With one account, and with two without
`unanswered`, 1,440 listing calls (both layouts, with and without SORT, lowered bounds, `new_only`, `all_folders`,
`has_attachment`) send the same bytes and return the same results as the base's code.

### B67 review (PR #82), step 3: fix check 1, confirmed

omp on d63e8b6, 2026-12-23, 13 min, 97,338 tokens in (6,512,640 cached), 76,529 out, $0.05. All three findings fixed; no defect, no
failing gate.

#### Leftover nits (fix check 1)

- README.md:465, CHANGELOG.md:47 and the title at test/answered.test.js:1195 say no mail server is ever told another account's
  address. That holds for what the server sends by itself. A recipient is sent, as before: `reply_all` keeps the other account's
  address in To or Cc, a reply to its mail goes to it, and so does mail the user addresses to it. Say so.
- src/lib/tools/read.ts:249 and README.md:468: past 2,000 matches "only the newest are" checked. With `new_only` and a stored UID
  it is the oldest of the new ones, the order they are listed in.
- test/answered.test.js:890: the title says 20 accounts with three addresses each; the first has two.
- README.md:468: the 2,000 is twice a budget (for an exact total, and for a scan that stops at `limit`), so one `all_folders` call
  can check up to 4,000.
- `more_new` is absent when the scan stops at its bound first, though more may be new; `scan_limit_reached` says so. README could too.
