# B12: the open 2.1 items (CO6, CO5, CO12, B3 N4)

## Goal

Close the four items 2.1.1 left: two it left as they were (CO6, CO12), one it only documented (CO5), and B3's leftover
nit N4, which was the owner's call (D19: suggest `reply_all`). Source: the 2.1.0 audit (`R2.1.1-audit-fixes.md`'s
table, rows CO5, CO6, CO12; its reasons for leaving them) and `B3-reply-all-quote.md`'s N4.

## CO6: the quote marked cut off when it wasn't

Today `replyContext` fetches at most `MAX_QUOTE_SOURCE_BYTES` (2 MiB) + 1 of the whole source and sets `textCut` when
the source is longer, so a short email with a 3 MiB attachment is quoted whole with "[quoted text truncated]".

- Read the text from the message's body structure: fetch the plain-text body part (the one `get_email`'s `text` comes
  from: the first `text/plain` leaf that `messageParts` doesn't count as an attachment; else the HTML part, turned to
  text as mailparser does) by its part number, decoded, at most `MAX_QUOTE_SOURCE_BYTES` + 1 bytes of it.
- `textCut` is true only when that part itself is longer than what was read. A message with no structure (the server
  gives none) keeps today's behaviour.
- The 2 MiB limit and `MAX_QUOTE_CHARS` are unchanged.

## CO5: `all_folders` picks each folder's newest by UID

Today `folderMatches` takes each folder's newest `limit` matches by UID, and the merge sorts those by INTERNALDATE, so
older mail moved into a folder (new UIDs, old dates) crowds out newer mail.

- With SORT (RFC 5256) on the server: `UID SORT (REVERSE ARRIVAL)` with the same criteria, the first `limit`.
- Without SORT: fetch INTERNALDATE for the folder's matches and take the newest `limit`; the matches fetched count
  against the existing scan budget. A folder with more matches than the budget has left gives its newest by UID
  instead, scanned as far as the budget goes, as 2.1 did, and is listed in `folders_by_uid` (it may be missing older
  mail); a folder goes to `folders_not_scanned` only when no budget is left at all (D25, the owner, 2026-12-13; this
  replaces "a folder over it is listed in `folders_not_scanned`").
- Review additions (B12 review, step 2): without `has_attachment`, a folder whose candidates would need more than
  10,000 dates (`DATE_FETCH_LIMIT`) is taken by UID the same way and listed in `folders_by_uid`; a folder of more than
  500,000 messages (`SORT_MESSAGE_LIMIT`) is not asked for `UID SORT` (imapflow reads a SORT answer token by token, at
  most 1,000,000 a response, and a longer one fails the connection) but put in order from its dates; a SORT answer
  keeps only valid UIDs (1 to 2^32 - 1), each once, at most 2^24, as imapflow does for SEARCH, and no untagged SORT
  falls back to the dates.
- `search_emails`' description and README lose the "newest by UID" note added in 2.1.1.

## CO12: folders created before the password check

Today `validateConfig` runs `prepareAttachmentDir` (creates `outbox/` and `received/`) before `resolvePasswords`, so a
startup that then fails on its credential leaves two new folders.

- Startup order: validate everything (ATTACHMENT_DIR checked as today, nothing created), resolve the passwords, then
  create the subfolders. A failure before the last step creates nothing. Keep `validateConfig` and `createServer`'s
  contracts for the tests: step 0 says how (for example `prepareAttachmentDir` called from the point after the passwords).
- The audit's "startup banner nit": step 0 checks `index.js`'s startup message against the configuration it reports;
  if nothing is wrong there, record "none found".

## B3 N4: the "no one to reply to" error

When a reply's computed recipients are empty but the original's To or Cc has other addresses than the user's own, the
error adds: "or give reply_all: true to reply to the original's other recipients". When reply_all is already true, or
To/Cc hold only the user's addresses, the error is unchanged. Pin both wordings with tests (N4: the reply_all wording
was unpinned).

## Tests (both layouts unless noted)

- CO6: a 3 MiB message (short text, a large attachment) quoted whole with no marker; a message whose text part is over
  2 MiB is cut with the marker; a message with no body structure: today's behaviour.
- CO5: a folder where an old message was appended after newer ones (higher UID, older INTERNALDATE): `all_folders`
  with `limit: 1` returns the newer message. With SORT and without (hoodiecrow's `SORT` plugin on one run).
- CO12: a startup with ATTACHMENT_DIR set and a credential that can't be read creates neither subfolder; a good
  startup creates both.
- N4: both wordings, and reply_all: true unchanged.

## Step 0 (the spec against the code)

Checked against `backlog-v2.2` at d66d5b2 (2026-12-13).

- **CO6.** As described: `replyContext` fetched `BODY.PEEK[]<0.2097153>` and `RFC822.SIZE` and set `textCut` from either.
  Built as specified: one fetch of the envelope, References and `BODYSTRUCTURE`, then `BODY.PEEK[<part>]<0.2097153>` of
  `messageParts`' body text part (text/plain, else text/html). The part's bytes are decoded by mailparser: they are parsed
  as a one-part message whose headers are made only of checked values (text/plain or text/html, a charset matching the
  existing `CHARSET` token rule, a known transfer encoding, `format=flowed`/`delsp=yes`, which `messageParts` now records
  on the text slot as `flowed`). Two consequences, both within the goal: an HTML-only multipart message now quotes the
  HTML's text (mailparser gives a multipart message without text/plain no `text`, so the quote was empty); and only the
  first text part is quoted, where mailparser joined further body parts (a list footer, CO1) into the text. A message
  with a structure but no body text part quotes nothing (as mailparser's empty text did). No structure: today's read of
  the source, unchanged.
- **CO5.** imapflow 2.12.2 has no SORT command. `UID SORT` is sent with `client.exec` and the criteria from imapflow's own
  `searchCompiler` (package export `imapflow/lib/search-compiler.js`), `CHARSET UTF-8` dropped and `UTF-8` given as
  SORT's charset; a refused SORT (NO/BAD with the connection still usable) falls back to the dates. One-folder listings
  keep UID order (the spec names only `all_folders`). "The existing scan budget" exists only with `has_attachment`, and
  `folders_not_scanned` only there today, so the budget applies only then: every match's INTERNALDATE is fetched and
  counted (the scan may go past `limit`), and a folder with more matches than the budget has left is listed in
  `folders_not_scanned` (`scan_limit_reached: true`). Without `has_attachment` there is no budget, so fetching every
  match's date in a large folder (Gmail has no SORT) would be unbounded; instead only the dates that can matter are
  fetched: the `limit` highest UIDs' dates give the oldest of them, D, and a second SEARCH with the same criteria and
  `SINCE` two days before D finds every message that can be among the `limit` newest (exact: those `limit` messages all
  arrived on or after D). A folder with `limit` matches or fewer needs no date fetch at all. Dates are fetched 1,000
  UIDs at a time as packed UID sets.
- **CO12.** `validateConfig` now only checks: ATTACHMENT_DIR as before, and `outbox/` or `received/` where they already
  exist (link, file, outside ATTACHMENT_DIR), so those errors still come before the credential read. A new export,
  `prepareAttachments(config)` (problems as a list, like `validateConfig`), creates them; `index.js` calls it after
  `resolvePasswords`. `createServer` is unchanged: a server built without `prepareAttachments` (the tests) still creates
  the folders on the first tool call that needs them. README's embedding note names the new step.
- **Startup banner nit:** `index.js`'s message lists `send`, `permanent delete` and `attachments` exactly when
  `ALLOW_SEND`, `ALLOW_PERMANENT_DELETE` and `ATTACHMENT_DIR` are in effect, and otherwise says send and permanent delete
  are disabled. None found.
- **B3 N4.** As described. "Other addresses" means any address in the original's To or Cc that isn't one of
  `ownAddresses`; the advice is added to both wordings (every Reply-To/From address is yours, or there is none).

## Docs

README: the `search_emails` row (CO5 note removed); CHANGELOG is the sweep's.

## Review

### B12 review (PR #18), step 1

omp (D23) reviewed 7d62067: 2026-12-13 16:40:41 to 16:55:51 (15 min), 69 turns, 105,172 input, 139,869 output
(127,771 reasoning) and 7,801,344 cache-read tokens, $0.0744. Its gate run: 339 tests, 337 pass, 2 skipped (POSIX-only),
0 fail; `npm audit --omit=dev` 0; `node --check` clean. 11 findings (posted on the PR).

### B12 review (PR #18), step 2

| Finding | Outcome |
|---|---|
| D25 (owner) | Fixed: with `has_attachment` and no SORT, a folder with more matches than the budget has left is taken newest by UID, scanned as far as the budget goes, and listed in `folders_by_uid`; `folders_not_scanned` only when no budget is left. Test: the CO5 "has_attachment: a folder with more matches than the scan budget has left ..." (fails on 7d62067). Tool description, README row and paragraph, CO5 above. |
| 1. The early return skips the budget rules (`newestByArrival`) | Covered by D25: a folder with no more matches than `limit` but more than the budget has left is now taken by UID and flagged (it was scanned by UID unflagged). The "dates not charged" half is wrong: that path fetches no dates, so there is nothing to charge; with the budget covering the folder every match is scanned, so the order doesn't change the result. |
| 2. The SORT handler lacks SEARCH's limits | Fixed: only `isValidSequenceValue` UIDs, each once (a Set), at most `EXPANDED_RANGE_LIMIT`. Test: "a SORT answer is checked as a SEARCH answer is ..." (a UID over 2^32 - 1, a repeat and a 0 added; fails on 7d62067). |
| 3. No untagged SORT is read as no matches | Fixed: no SORT answer returns false, so the folder is put in order from its dates. Same test (the silent answer). |
| 4. SORT answers bypass the SEARCH fast path | Fixed: a folder over 500,000 messages (EXISTS; `config.sortMessageLimit` in tests) isn't asked for SORT. Test: "a folder over the SORT size bound ..." (fails on 7d62067). |
| 5. Unbounded date fetches without SORT | Fixed: more than 10,000 dates for one folder (`config.dateFetchLimit` in tests) takes it by UID, listed in `folders_by_uid`. Test: "more dates than the per-folder bound ..." (fails on 7d62067). |
| 6. CO6 cut ignores the part's size | Fixed: `messageParts` records the body leaf's `size`; the quote is marked cut when that size is over 2 MiB, as the source path uses RFC822.SIZE (a size merely larger than the bytes given isn't used, so a server's slightly-off size can't bring back CO6's false marker). Test: "a server that gives less of a long text part than asked for ..." (fails on 7d62067). |
| 7. N4's no-address wording with others isn't pinned | Fixed: Odd folder UID 11 (no From/Reply-To, To Dave) and an assertion of the no-address wording with the advice (pins existing code). |
| 8. A fractional `attachmentScanLimit` loops | Fixed: the budget is `Math.floor`ed when the scan starts. |
| 9. README's `has_attachment` sentence | Fixed: "within a budget of 2,000 messages per call", with the date cost named. |
| 10. `messageParts` JSDoc lacks `flowed` | Fixed: `flowed` and `size` documented. |
| 11. `index.js`'s `prepareAttachments` output | By design: its lines name the folder and what failed; "Please set these variables" would be wrong for a filesystem failure, and the credential failure path prints its message alone the same way. |

### B12 review (PR #18), step 3: fix check 1

omp checked 99ea9f1: 2026-12-13 17:04:57 to 17:17:39 (13 min), 71 turns, 76,845 input, 100,739 output (90,539
reasoning) and 7,366,528 cache-read tokens, $0.0588. Its gate run: 353 tests, 351 pass, 2 skipped (POSIX-only), 0 fail;
`npm audit --omit=dev` 0; `node --check` clean. Verdict: all 11 findings addressed; no defect and no failing gate, so
**CONFIRMED** (omp's two runs: 28 min, $0.1332).

#### Leftover nits (fix check 1)

- N1 `server.js:1971`: `newestByArrival` builds the by-UID fallback (`[...uids].reverse()`) on every call; build it only on the fallback paths.
- Finding 8's rest `server.js:3547`: a non-numeric `config.attachmentScanLimit` (test-only) leaves the budget NaN and can spin `scanAttachments`; validate it as a non-negative integer.
