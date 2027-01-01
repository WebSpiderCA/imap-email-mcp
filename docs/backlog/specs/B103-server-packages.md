# B103: the server's packages

**Size:** M. **Decision:** D71. In 3.1. **Base:** `backlog-v3.1`, cut from `main` at 3.0.2 (D79).

## The versions

| Package | From | To |
|---|---|---|
| `nodemailer` | 10.6.11 | 11.4.1 |
| `mailparser` (exact) | 3.15.15 | 3.15.17 |
| `markdown-it` (exact) | 15.0.3 | 15.2.2 |
| `imapflow` | 2.15.2 | 2.15.3 |
| `@modelcontextprotocol/sdk` | 1.32.2 | 1.32.3 |
| `smtp-server` (tests only) | 3.21.12 | 3.23.5 |

`zod` was the latest already. The server has one copy of `nodemailer` now instead of two; a development install has 10.0.14 too, for the mock IMAP server. `npm audit --omit=dev` finds nothing, and `npm audit signatures`
finds each package signed by the registry.

## What the new versions change for us

- **`nodemailer` 11 refuses malformed addresses** that 10 repaired. What it can't read in `to`, `cc` or `bcc` was refused by this server already, so more
  calls are refused. In 1,985,129 made recipient texts, the two versions gave another recipient in one kind of text only: `Ann 'ann@x.com`, with half a
  pair of quotes, went to `ann@x.com` and would go to `'ann@x.com`. It is refused now.
- **It leaves out a recipient that it can't write, and sends the email to the others.** Such an address can come from a mail server's reading of a
  malformed header, and so into a reply. `refuseUnwritable` refuses the whole message, in `buildRaw` (drafts, the Sent copy) and in `sendMessage`.
- **`Ann@X.com <ann@x.com>`**, a name that repeats the address in other letters, is refused by it. Address books have such names, so the
  name is written as the address before the parser sees it (`withSameLetters`).
- **EMAIL_FROM with an `@` in its name,** such as `Me @ Work <me@example.com>`, would have no address any more: a server with `ALLOW_SEND` wouldn't start
  after the update. Such a name is put in quotes (`quotedSender`). It is the owner's own setting with one sender, so nothing is guessed.
- **An attachment without a name** is called by its number and its type: `attachment-0.pdf`, `attachment-1.ics`. `.bin` is for `application/octet-stream`.
- **`markdown-it` 15.2 stops making links of references** once their addresses and titles come to 100,000 characters, or to the body's length when that is more, and
  leaves those that don't fit any more as typed, without a word (a shorter one after them still becomes a link). Our own limit (`MAX_LINK_CHARS`) refuses such a body and says so, so theirs is switched off.
- **`mailparser`:** the HTML parser inside it is the same file, byte for byte, so the limits of the nesting check don't have to be measured again.
- **`imapflow`** changes nothing but its own dependencies, so B111's `limitWaits` still fits.

## The comparison of 3.0.2 with this

- **51,434 made messages** (names, addresses, subjects, texts, HTML, attachments), built and read again: the same, but for the names above, or refused.
- **1,114,136 made Markdown bodies:** 6,229 differ in their HTML, all looked at are cases where 15.2 follows CommonMark and 15.0 didn't, such as a
  `>` that is indented by four blanks.
