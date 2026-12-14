# B26: Trimmed reading (D33)

## Goal

Reading a conversation costs a fraction of today's tokens:

- `get_email` can cut what every reply repeats: the quoted history, signatures, mobile footers and Outlook's header
  blocks. It counts what it cut.
- `get_thread` can return each message's trimmed text in one call, instead of one `get_email` per message.

The full text stays one argument away. One PR, branch `b26-trimmed-reading` off `b25-unanswered-reply-safety`,
against it.

## Step 0

Done on `b25-unanswered-reply-safety` at 819146c (2026-12-14).

- Check this spec against `readMessage` and its text windows in `src/lib/message.js`, `get_email` in
  `src/lib/tools/read.js`, and `get_thread`'s fetch and caps in `src/lib/thread.js` (B25 split `readThread` into `findThread`, the lookup, plus the listing).
- Write the corpus (below), and measure the 10-message Outlook thread: whole, trimmed, and through
  `get_thread`'s `include_text`, in characters and estimated tokens. Put the numbers here and in the PR body.
- Record any rule the corpus forced, and any design change.

**The code.** `readMessage` windows `parsed.text || ''` (mailparser's text: CRLF already LF, trailing line breaks
kept). It gains `trim` and reads the text through `messageText(parsed, { trim })`, which `get_thread` shares, so
"read as `get_email` reads it" is one function; `get_draft` and `update_draft` never pass `trim`. The window and its
`text_*` fields then count in the trimmed text; `trimmed`, `text_untrimmed_chars`, `kept_inline_quotes` and
`trim_skipped` follow the window fields. `readThread` lists `chosen` (at most `MAX_THREAD`, oldest first); the texts
are read after the previews, over the same connection, per folder opened read-only. `findThread` and B25's
`newerInThread` are unchanged. The listing fetch (`LIST_FETCH`) has no size, so include_text fetches the sizes first
(one `UID FETCH … RFC822.SIZE` per folder) and a message over 1 MiB gets `"too large"` without its source fetched; the
rest are fetched 10 at a time (`BODY.PEEK[]<0.1048577>`, at most 10 MiB held) and each text kept to the budget's
length once trimmed.

**Rules the corpus forced:**
- **The list footer and the signature.** Mailman appends its footer after the post, so the `-- ` signature above it
  would cut it "to the end", against "the footer is kept". The signature cut stops at a line of underscores below the
  delimiter (Mailman's footer starts with one); the footer and what follows are kept.
- **Forwards.** Gmail's and Apple Mail's forwarded blocks start with their own `From:`/`Date:`/`Subject:` lines, which
  rule 1 would read as a header block. From the first forward marker on, nothing is cut: rule 1 looks only above it
  (a reply quoting a forward under an Outlook header block is still cut, marker and all), and rules 2 to 4, which cut
  at the end, don't apply while a marker is left. Outlook's forwards have no marker, only the header block, so a
  message whose **subject** starts `Fw:`/`Fwd:` is not trimmed (`trim_skipped: "a forwarded message"`): otherwise an
  "FYI" above a forwarded message would be all that's left. `trimText(text, { subject })` takes it; `RE: FW:` is a reply.
- **Which `-- `.** The **last** delimiter line (with no quoted line below it) starts the cut, so a `--` the sender typed
  as a divider above a real signature keeps the text between them.
- **Rule 2 and what follows the quote.** Only the attribution and the quote are cut (`quoted`); a signature or footer
  below them is then cut by rules 3 and 4 with their own counts. Rule 3 comes before rule 4, so a footer below a
  signature is counted in `signature`.
- **A 2-line attribution** counts only when its two lines hold a digit or an `@` (the date or the address a client
  wraps), so two lines of the sender's own ("On the plans:" / "Here is what Alice wrote:") above a quote stay.
- **The sign-off's 4 lines** are lines that aren't blank; each is at most 40 characters once trimmed, and a quoted line
  ends the block. A sign-off alone on the last line is cut too (no lines below it).
- **Bounds against hostile text:** an attribution line counts only up to 400 characters and a footer up to 80 (a
  longer line is the sender's text); rule 2 looks past at most 4 signatures below the quote; footers are found in one
  pass; every rule reads lines, with no regular expression that can backtrack across them. A test runs five
  100,000-line (or 500,000-character) hostile texts under a 5-second bound.
- `kept_inline_quotes` is true whenever a quoted line is left in the trimmed text, which includes a `>` line in code.
- Trailing blank lines are removed only when something was cut, so an untouched text comes back exactly as it was.
- The corpus is `test/fixtures/trim/*.txt` (LF, kept so by `.gitattributes`) and `outlook-thread.js`, which builds
  the 10-message thread. The list post's delimiter is saved as `--` (editors strip the trailing space); its test runs
  it as `-- ` too.
- `get_thread` refuses `trim` without `include_text: true` (it would say nothing), as B23 refuses `mark_checked`
  without `new_only`.
- `text_omitted: "result limit"` leaves out the trim counts; the message's `get_email` gives them.

**Measured** (`.run/tmp/b26-measure.mjs`, not committed: the corpus's 10-message Outlook thread in the gmail layout's
mock, `previews: false` on `get_thread`; tokens estimated as characters / 4; "result" is the JSON the server prints):

| Read | Text | Result |
|---|---|---|
| 10 × `get_email` (whole) | 21,638 chars (~5,410 tokens) | 25,809 chars (~6,452 tokens) |
| 10 × `get_email` `trim: true` | 1,636 (~409) | 6,032 (~1,508) |
| `get_email` of the newest only (whole; it quotes all the rest) | 4,004 (~1,001) | 4,494 (~1,124) |
| `get_thread` `include_text` (trimmed), one call | 1,636 (~409) | 7,381 (~1,845) |
| `get_thread` `include_text` `trim: false` | 20,000 (budget reached) | 25,373 (~6,343) |
| `get_thread` without `include_text` | — | 4,389 (~1,097) |

Trimming leaves 7.6% of the thread's text. One `get_thread` with `include_text` replaces 11 calls (the thread plus ten
`get_email`) and costs about 1,850 tokens against about 7,550 for the listing plus ten whole reads.

## The trimming (plain text only)

A pure function, `trimText(text) → { text, cut: { quoted, header_block, signature, footer }, kept_inline_quotes }`,
in a new `src/lib/trim.js`. Counts are in characters. The HTML part is never trimmed: `include_html` returns it
whole.

The rules, applied in this order to the text with line endings kept:

1. **Outlook and forwarded header blocks.**
   - A line `-----Original Message-----` cuts from that line to the end.
   - So does a `From: …` line that has, within its next 5 lines, a `Sent: …` or `Date: …` line and a `Subject: …`
     line. The block may be preceded by a line of underscores, and that is cut too.
   - Counted in `header_block`.
   - A **forwarded message** (`---------- Forwarded message ---------`, `Begin forwarded message:`) is **never cut**:
     the forwarded text is the content.
2. **Trailing quoted history.**
   - Cut the last run of lines starting with `>`, after optional spaces, that reaches the end of the text. Blank
     lines, and a signature or footer after the run, may sit between it and the end.
   - Also cut the attribution line or lines just above the run. These are `On <…> wrote:` (it may wrap over 2
     lines) and `<name> <<address>> wrote:`.
   - Counted in `quoted`.
   - **Inline replies:** quoted lines *between* the sender's own lines are kept, so the reply still makes sense.
     The result says `kept_inline_quotes: true`.
3. **Signature.** A line that is exactly `-- ` or `--` cuts from that line to the end (RFC 3676's delimiter).
   - A sign-off line can also start the cut. The sign-offs are a fixed, case-insensitive list:
     - Thanks
     - Thank you
     - Regards
     - Best regards
     - Kind regards
     - Best
     - Cheers
     - Sincerely
     - Sent with thanks

     Each may end in `,` or `!`.
   - The sign-off cut applies only when every line after it, up to the end, is short (40 characters or fewer) and
     there are at most 4 of them. A sign-off followed by more text is left alone.
   - Counted in `signature`. The README says the sign-off rule is conservative and why.
4. **Mobile and client footers.** A line near the end (only blank lines after it) is cut when it matches one of:
   - `Sent from my <…>`;
   - `Get Outlook for <iOS|Android>`;
   - `Sent from Mail for Windows`;
   - `Sent from Yahoo Mail <…>`;
   - `Sent from Proton Mail <…>`.

   Counted in `footer`.
5. **Never cut to nothing.** If what is left has no non-space character, the text is returned whole with
   `trim_skipped: "nothing would be left"`. That happens, for example, with a reply that is only a quote, or a
   top-quoted forward.

Trailing blank lines are removed after the cuts.

The rules read the text as untrusted data. A message can make itself look trimmed, for example with a fake
`-----Original Message-----`, but it can only hide its own text, never anything else. `trim: false` shows all of it,
and the README says so.

## `get_email`

- `trim: true` (default **false**, so today's result is unchanged) returns the trimmed `text`.
- It adds `trimmed: { quoted, header_block, signature, footer }`, with only the non-zero counts, and
  `text_untrimmed_chars`.
- `offset` and the `text_*` window fields then count in the **trimmed** text. The README and the description say so.
- `get_draft` and `update_draft` never trim.

## `get_thread`'s `include_text`

- `include_text: true` (default false) adds each message's text to `get_thread`'s list, read as `get_email` reads
  it.
- `trim` defaults to **true** here. `trim: false` gives the full texts.
- **Bounds:**
  - Each message's source is read up to 1 MiB. A larger one gets `text_omitted: "too large"`, and `get_email`
    reads it.
  - The texts share one budget: `MAX_BODY_CHARS`, the per-message limit `get_email` already uses, for the whole
    thread.
  - It is filled **newest first**. An older message that doesn't fit gets `text_omitted: "result limit"`, and a
    message cut to fit gets `text_truncated: true`.
  - The result says `text_budget_reached: true`.
- The sources are fetched over the connection `get_thread` already holds, one folder at a time, only for the
  messages listed (at most `MAX_THREAD`).
- A message whose source can't be read gets `text_omitted: "failed: <message>"`, and the others still come back.
- Each message's text is marked untrusted, as `get_email`'s is.

## The corpus (`test/fixtures/trim/`)

Synthetic messages written for the tests. No real mail; names and addresses are `example.com`.

- Gmail: a reply with `On … wrote:` over 2 lines, and an inline reply.
- Outlook: the `From:/Sent:/To:/Subject:` block after an underscores line, and `-----Original Message-----`.
- Apple Mail: `Begin forwarded message:` (kept), and `Sent from my iPhone`.
- A mailing-list post with a `-- ` signature and a list footer. The footer is not on the list above and is kept.
- Messages that must not be cut:
  - a sign-off followed by a long paragraph;
  - a reply that is only a quote (`trim_skipped`);
  - a `>` line in the middle of code.
- A 10-message Outlook-style thread, each reply quoting the whole history. This is Step 0's measurement.

## Tests (each fails on B25's head)

- `trimText` on every corpus message: the exact text left and the counts, one assertion per rule.
- `get_email`:
  - `trim: true` against the mock, for a Gmail-style and an Outlook-style message;
  - `trim: false` and the default are unchanged;
  - `offset` windows over the trimmed text.
- `get_thread`:
  - `include_text` on the 10-message thread: every text trimmed, and the total under the budget;
  - a small `MAX_BODY_CHARS` gives `text_omitted: "result limit"` to the oldest messages first;
  - a message over 1 MiB gets `"too large"`;
  - `trim: false`.
- An inline reply keeps its quotes and says `kept_inline_quotes`.
- A fake header block hides only its own message's text.

## Docs

- README: a "Reading less" section with the rules, what they never cut, the counts, the measured saving, and
  `include_text`.
- Tool descriptions.
- `CHANGELOG.md` under `## Unreleased`.
- `docs/backlog/PLAN-2.3.md`: B26's Status cell `PR #<n>`, Spec cell linked.

## Review

### B26 review (PR #35), step 1

omp (v19.6.0, DeepSeek V4.1 Flash) reviewed e67e629: 2026-12-14 09:48:48 to 10:04:11 (15 min), 73,279 input,
129,688 output (119,050 reasoning), 6,879,616 cache-read tokens, $0.0655. No defect that changes a documented result;
4 minor findings and 4 nits.

### B26 review (PR #35), step 2

| Finding | Outcome |
|---|---|
| 1. README's sign-off example ("Thanks!" then a paragraph is never cut) overstates it: a short line below is cut | Fixed (docs): the README says a paragraph with a line over 40 characters is kept and a short line goes with the block; the tool description says so too. The rule is the spec's (rule 3); a test pins the short-question case |
| 2. include_text never tested across two folders; the folder-level failure path untested | Fixed (tests): a 22-message conversation, even messages in Archive, odd in Sent, read whole and with a 300-character budget across both; a refused sizes fetch gives every message `"failed: …"` with the connection still usable |
| 3. "too large" without the source fetched not proven | Fixed (test): uid 17's thread with source fetches refused still gives the 1 MiB message `"too large"` |
| 4. `trimText` holds a row object per line: ~47× the text on short lines, so a 50 MiB text could take gigabytes | Fixed: `MAX_TRIM_CHARS` (1,048,576 characters, as long as include_text's largest source); a longer text comes back whole with `trim_skipped: "too long to trim"` (README, description, CHANGELOG). Test fails without it |
| 5. Nit: `trimmed` leaves out the trailing blank lines dropped after a cut | Fixed (docs): README "What the result says" and the description say they go uncounted (by design: the spec removes them after the cuts) |
| 6. Nit: unreachable `failed: not read` fallback | Fixed: kept as a commented defensive default ("batchTexts sets every entry of its batch, or throws") |
| 7. Nit: include_text fetches and parses every message even after the budget is spent | Fixed: `threadTexts` reads newest first, 10 at a time (`batchTexts`, per folder), and fetches nothing once the budget is spent; every older message gets `"result limit"` (a "too large" or unreadable one past the budget too, as the description says). Test: the 22-message thread at a 300 budget makes 2 source fetches (4 before) |
| 8a. Nit: include_text's "(default false)" reads as trim's default | Fixed: "Also return each message's text (default false); the texts are trimmed unless trim: false" |
| 8b. Nit: "A forward's text is never cut" vs rule 1 above the marker | Fixed: "(only a header block above it, in a reply quoting the forward)" |
| 8c. Nit: README omits that a lost connection fails the call | Fixed: README and get_thread's description |
| 8d. Nit: `"nothing would be left"` on an empty text reads as if something was cut | By design: the spec's rule 5 wording, pinned by a test; an empty text does leave nothing |
| 8e. Nit: `trim: false` without include_text is refused | By design: the spec refuses `trim` without `include_text` (as B23 does `mark_checked` without `new_only`) |

Tests: 9 new (713: 710 pass, 3 skipped POSIX-only). Against e67e629's code the "too long to trim" test and the "no
source once the budget is spent" test (both layouts) fail; the other new ones pin behaviour that was already right.

### B26 review (PR #35), step 3: fix check 1

omp checked cd0e06b: 2026-12-14 10:11:30 to 10:20:16 (9 min), 56,525 input, 71,434 output (64,234 reasoning),
2,672,000 cache-read tokens, $0.0344. Findings 1 to 8 fixed (8d, 8e by design). No defect, no failing gate:
**confirmed**. Three new nits, recorded for the 2.3 sweep.

#### Leftover nits (fix check 1)

- N1: `src/lib/thread.js:501`: past the spent budget a message over 1 MiB or an unreadable one gets `"result limit"`, not `"too large"`/`"failed: …"`; README.md:511, the bullet below it and CHANGELOG.md state those reasons without saying so, and no test pins the precedence.
- N2: `src/lib/tools/read.js:119` (and README.md's "none once the budget below is spent", CHANGELOG.md): sources stop per batch of 10, not per message (the batch that spends the budget is fetched whole); `test/trim.test.js:515`'s comment says "the newest 10 fill" the budget, when the newest 6 do.
- N3: `test/trim.test.js:394`: the cross-folder test reads Sent, but only Archive is checked for `\Seen`.
