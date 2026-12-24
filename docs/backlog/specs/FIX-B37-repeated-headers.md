# FIX-B37: show every To, Cc and Bcc recipient when a header is repeated

**Size:** S. **Order:** first after B58 (the conversion's one MEDIUM bug). **Kind:** bug fix, its own PR.

## Goal

A message with two To (or Cc, or Bcc) headers shows no such field at all in `get_email` and `get_draft`: mailparser gives
an array, one object per header, and an array has no `text`. A sender can use this to hide recipients from the reader.
Show them all. In 2.3.0 too, so it goes in the CHANGELOG.

## What to build

1. `addressText` in `src/lib/message.ts`: for an array, the `text` of each entry that has some, joined with `", "`;
   `undefined` when none has. One object and none: exactly as today.
2. Correct its TSDoc, which now says the field is dropped.
3. Look for the same mistake elsewhere: `git grep` every read of `.to`, `.cc`, `.bcc`, `.from`, `.replyTo` on a mailparser
   result. mailparser gives one object for From and Reply-To; confirm it in its types and with a two-header message.
   `keptAddresses` (drafts) and `envelopeRecipients` (send) already walk arrays: confirm, don't change.

## Not in scope

The listings' addresses (they come from imapflow's envelope). Any other bug in `FOUND-DURING-CONVERSION.md`.

## Traps

- Display text only: nothing may re-parse the joined text as addresses.
- Order: the headers' order in the message. Don't remove duplicates: the reader should see what was sent.

## Tests (each fails without the fix)

- A raw message with two To headers, two Cc and (in a draft) two Bcc: `get_email` and `get_draft` show every address.
- One of the two headers an empty group (`undisclosed-recipients:;`): the other's addresses still show.
- One header each: the result is byte-identical to before.

## Docs

`CHANGELOG.md` under Unreleased, `### Fixed` and, since recipients could be hidden, say so plainly in that line.

## Open questions

None.

## Step 0

Checked against `b57-convert-server` at a9234d8 on 2026-12-23 (Windows, Node 22.22.3, mailparser 3.15.5), before B58,
which changes `src/index.js` only. The spec matches the code: `addressText` in `src/lib/message.ts` gave undefined for an
array.

**The fix.** `addressText` gives one header's text as before, `""` for an empty one included; for an array, the texts that
aren't empty, joined with `", "`; undefined when none has any. It is a `function` now, since it has more than one
statement. Its TSDoc and `MessageHead`'s are corrected.

**The same mistake elsewhere: none.** Every read of a mailparser address field in `src/`:
- `message.ts`: `to`, `cc` and `bcc` go through `addressText`. `from` and `replyTo` are one object in mailparser's types,
  and a message with two From and two Reply-To headers gave one object each, the first header's.
- `tools/drafts.ts` `keptAddresses` (update_draft) and `send.ts` `envelopeRecipients` (send_draft) walk arrays, unchanged.
  An existing test covers a repeated To for the first (CO11); the second gave every address of a message with three To,
  two Cc and two Bcc headers.
- The other `.to`, `.cc`, `.from` and `.replyTo` reads are of imapflow's envelope or of our own message objects.

**Seen, not changed:** of a repeated From or Reply-To, `get_email` shows the first only, mailparser's choice.

**What it looks like.** mailparser writes an empty group as `"undisclosed-recipients": ;`, so that text stands before the
other header's addresses. An empty header (`To:`) adds nothing, not even a separator.

**Tests** (`test/read.test.js`, three, each through `get_email` and `get_draft`). With the base's `message.ts` in a copy of
the tree, the two for repeated headers fail and the third passes, as it must: it pins the whole result for one header
each, and no `to` for two empty ones. Ten wrong versions of the fix (no filter, the first or last header only, reversed,
no separator, duplicates removed, `""` for no text, `""` dropped for one header, Cc or Bcc left as it was) each fail at
least one.

**Unchanged for other messages:** all 6,179 different messages the mock servers held during the test suite, read by the
base's `readMessage` and the new one with four sets of options (24,716 results): the 4 messages with a repeated header
aside, no result differs by a byte.

**Open questions:** none.

## Review

### FIX-B37 review (PR #72), step 1

omp (DeepSeek V4.1 Flash) on f7ac36b, 2026-12-23, 09:12 to 09:16: **approved**, no findings: no defect and no nit. 45,382
tokens in, 19,515 out, 1,773,568 from the cache, $0.0154. It also read whitespace-only, comment-only, comma-only,
group-only, invalid and folded repeated headers: an empty one always has the text `""`, so the filter is enough.

The review stage's own read of the diff found nothing to fix either. What it checked:
- 20,000 random messages, each with none to three To, Cc and Bcc headers (groups, nested groups, empty headers, encoded,
  escaped, unclosed and address-like names): in the 29,851 repeated fields each of the 92,127 addresses `send_draft` would
  send to is in the text shown; every other field, and the rest of every message, is the base's to the byte.
- The base's file and the ten wrong versions fail the tests again.
- Every read of recipients in `src/`: the listings, threads, replies and forwards use imapflow's envelope; `update_draft`
  and `send_draft` use the address objects of every header. The joined text is parsed nowhere.

No code changed, so there is no step 2 or 3. B58's review fixes (two test comments and its spec) were merged in after it.
