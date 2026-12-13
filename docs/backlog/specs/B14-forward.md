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

- Subject: `Fwd: <original subject>`, unless the user gives `subject`; no second prefix when the original already
  starts with `Fwd:`/`Fw:` (case-insensitive).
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

To be filled in by the build stage.

## Docs

README tools table (`create_draft`, `send_email`), Usage Examples (one forward).

## Review
