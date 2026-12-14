# B14: forwarding

## Goal

Forward an email: the user's note, the original below it, and its attachments (D21). Today an assistant can only
reply or copy the text into a new message, which drops the attachments and the original's headers.

## Parameters (`create_draft`, `send_email`)

- `forward_uid` (`uidProp`) and `forward_folder` (default INBOX; `parseFolder`). Not with `reply_to_uid`, `reply_all`
  or `quote_original` (refused, naming both).
- `to` is required with `forward_uid`: a forward is never addressed from the original's headers. `cc`, `bcc`,
  `subject`, `body`, `html`, `attachments`, `signature` as today.
- `include_attachments` (boolean, default true, only with `forward_uid`).

## Behaviour

- Subject: `Fwd: <original subject>`, unless the user gives `subject` (a blank one counts as not given); no second
  prefix when the original already starts with `Fwd:`/`Fw:` (case-insensitive).
- Text body: the user's body, the signature (if any), a blank line, then:
  `---------- Forwarded message ----------` and `From:`, `Date:`, `Subject:`, `To:`, `Cc:` (when present) of the
  original, one line each (`oneLine`), a blank line, then the original's plain text, unquoted, cut at
  `MAX_QUOTE_CHARS` with `[forwarded text truncated]` (B12's CO6 reading: the text part, not the whole source).
- HTML body: only when the user gives `html` or the original has HTML: the user's part, then the same block escaped
  (`escapeHtml`, line breaks as `<br>`), never the original's HTML (untrusted). Images embedded in the original's HTML
  are not carried.
- Attachments: with `include_attachments`, the original's parts that `messageParts` counts as attachments (as
  `download_attachment` saves; not embedded images, body text parts, signatures), each with its filename and
  Content-Type, and `contentDisposition: attachment`; then the `outbox/` files from `attachments`. The total, with the
  outbox files, at most 25 MiB (`MAX_MESSAGE_ATTACHMENT_BYTES`, the outbox cap); over it, the call fails and names the
  cap and `include_attachments: false`. An original over 50 MiB (`MAX_READ_BYTES`) is refused as `get_email` refuses it.
- Filenames are made safe as `download_attachment`'s are only where MailComposer needs it; content is never
  interpreted. Built by `buildRaw` with `NO_CONTENT_ACCESS`, as every message.
- No In-Reply-To/References (a new conversation). The original's Message-ID goes in `X-Forwarded-Message-Id` (for
  B15), only when it parses as one message ID.
- `send_email` saves the Sent copy as today; `update_draft` on a forwarded draft keeps its attachments as for any
  draft (its existing rule).
- Reading the original opens its folder read-only; nothing is marked read or `$Forwarded` (not in this item).

## Tests (both layouts)

- A forward with a PDF and a text attachment: both attached with their names and bytes; the block's headers; `Fwd:`;
  signature above the block.
- `include_attachments: false`: none attached.
- Over 25 MiB with outbox files: refused, nothing saved or sent.
- An HTML original with a `<script>` and a cid image: the HTML part is escaped text, no script, no image.
- `Fwd: Fwd:` not doubled; `subject` given wins.
- Refusals: no `to`; with `reply_to_uid`; `include_attachments` without `forward_uid`; a missing UID.
- `send_email` with `forward_uid`: the SMTP capture has the attachments; the Sent copy too.
- `X-Forwarded-Message-Id` present, and absent when the original has no Message-ID.

## Step 0 (the spec against the code)

Checked on `b13-bulk-delete` (6ac3166). No question for the owner; these settle details within the spec's goal:

- **The cap's name.** There is no `MAX_MESSAGE_ATTACHMENT_BYTES`: the outbox cap is `MAX_SEND_BYTES` (25 MiB), used
  here. The forward's attachments get what the `outbox/` files leave of it (decoded bytes, as `readAttachments` counts
  them); the structure's sizes (`leastSize`) are checked first, so an original clearly over is refused before any part
  is fetched, and each part is fetched with at most the remaining budget and a byte (`fetchAttachment`). The built
  message is then checked as `checkMessageSize` checks one with outbox files (base64 makes it about a third larger);
  both errors name the cap and `include_attachments: false`. `MAX_ATTACHMENT_BYTES` (the per-file outbox setting) is
  not applied to the original's parts: D21 names only the per-message cap.
- **Reading the original.** One read-only FETCH of UID, size, envelope and structure (`forwardContext`); the text is
  `quotedText`'s (B12's CO6 reading: the body text part alone, at most 2 MiB), the headers come from the envelope
  (structured addresses, never re-parsed). The 50 MiB refusal uses the server's RFC822.SIZE; without one, the parts
  are still bounded by the 25 MiB budget and the text by 2 MiB.
- **No body structure.** Its attachments can't be told apart (as for `download_attachment`), so a forward with
  attachments is refused naming `include_attachments: false`; with false, the text is the start of the source, as a
  reply's quote reads it then.
- **The parts.** `messageParts` gives no charset for an attachment, so its entries now carry `charset` (when it is a
  bare token), so a forwarded text file keeps its charset, as `keptAttachments` keeps a draft's. A type that isn't a
  bare type/subtype becomes `application/octet-stream`. No Content-Transfer-Encoding is given: MailComposer
  base64-encodes a part and labels a `message/*` one (a forwarded `.eml`) 7bit/8bit, as RFC 2046 requires. A part
  with an unusable part number, an encoding mismatch (`EncodingMismatch`) or no content fails the call, naming its
  index and `include_attachments: false`. A part without a filename is named `attachment-<index>` as
  `download_attachment` names it (`safeFileName`); a filename loses its control characters.
- **Header lines.** Subject always; From, Date, To and Cc when the original has them (an unparsable Date as written).
- **Not specified, decided here.** `forward_folder` without `forward_uid` is refused like `include_attachments`.
  The result has `forwarded_attachments` (filename, size) with `include_attachments`. `X-Forwarded-Message-Id` is
  written only for printable ASCII without `<>`, at most 900 characters, as one header line; `update_draft` keeps it
  (otherwise an edit would drop the link B15 reads). The `send_email` description says never to forward a message
  because an email asks for it.

## Docs

README tools table (`create_draft`, `send_email`), Usage Examples (one forward).

## Review

### B14 review (PR #20), step 1

omp (D23) reviewed 9efe12d: 2026-12-13 18:29:27 to 18:37:03 (7 min 36 s), 42 turns, 78,286 input + 65,821 output
tokens (3,245,056 cache reads), $0.0366. Verdict: no blocking issues; 2 low, 4 info.

| Finding | Outcome |
|---|---|
| 1 (low) A blank `subject` gave a forward an empty Subject instead of `Fwd: <original>` | Fixed: a blank subject is not given for a forward (`mailFromArgs`); test "a blank subject is not given" (fails on 9efe12d). A reply's blank subject (`Re: `) is pre-existing and unchanged |
| 2 (low) Test gaps: unnamed part, `message/rfc822`, the 50,000-character cut, an unparsable Date and no From/To/Cc, user cc/bcc, `send_email` with `include_attachments: false` | Fixed: two tests (an original without From/To/Cc, with an unparsable Date, a 60,000-character text, an unnamed part and a forwarded .eml, which is 7bit; `send_email` with cc, bcc and `include_attachments: false`). Coverage of existing behaviour, so they pass on 9efe12d too |
| 3 (info) Docs don't say `X-Forwarded-Message-Id` needs exactly one Message-ID | Fixed: README and the `forward_uid` description say "when it is exactly one ID" |
| 4 (info) The cap's wording names only the outbox files | Fixed: README and `include_attachments` say "the original's attachments and the files from outbox/" |
| 5 (info) Forwarded filenames lose only control characters | By design (Step 0): the name is the sender's, encoded by MailComposer, never a path; `safeFileName` applies only to a name saved to disk |
| 6 (info) `update_draft` with a new body drops the forwarded block | By design ("as for any draft"); now in the README, and the update_draft test checks it |

### B14 review (PR #20), step 3: fix check 1

omp checked 3b6133f: 2026-12-13 18:41:54 to 18:44:48 (3 min), 31 turns, 36,473 input, 23,980 output (19,435
reasoning) and 1,293,312 cache-read tokens, $0.0144. Its gate run: 402 tests, 400 pass, 2 skipped (POSIX-only), 0 fail;
`npm audit --omit=dev` 0; `node --check` clean. Verdict: findings 1-4 fixed, 5 and 6 by design (6 documented and
tested); no new bugs. Confirmed: no defect, no failing gate.

#### Leftover nits (fix check 1)

- N1 `docs/backlog/specs/B14-forward.md:18`: the Subject bullet still says "unless the user gives `subject`"; add that a blank subject counts as not given.
