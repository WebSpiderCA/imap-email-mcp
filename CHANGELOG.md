# Changelog

What changed in each release of this fork, newest first. Each version is tagged (`v2.1.1`, …) on `main`.
Links point into the [README](README.md). Up to 2.1.1 these notes were the README's "What changed" sections; each
tag up to `v2.1.1` still has them there.

## [2.2.1] - 2026-12-28

Fixes only: those of 2.3.0 to 3.0.1 that 2.2 needs too. It is a **security release**; update from 2.2.0 or earlier.

**Compatibility:** nothing to change in an existing setup, and Node.js 22 as before; update the clone and run
`npm install`. No tool, argument, setting, result field or entry point was renamed or removed. A few arguments that were
guessed at or ignored are errors now, and nothing is changed then: a recipient that can't be read, `seen`, `flagged` and
`permanent` with anything but `true` or `false`, and dates before 1900. `send_draft` and `update_draft` refuse some stored
drafts that they used to take (all under Changed below). Results have more in them: `html_skipped`, a draft's `bcc`,
`not_updated` for one `uid` too, `reason` with it, `disconnect` after a send, and `attachments_not_listed` for a very long list.

### Security

- **An email with HTML built for it could make the server stop answering, or end it,** when the email was read, quoted in a
  reply or forwarded. Anyone who can send you an email could do this. HTML that is very large or very deeply nested is no
  longer turned into text: `html_skipped`, and a line in a quote or a forward, say so, and `include_html: true` still gives
  the HTML. Some plain texts and some attachments could hold up a reply, a forward or a download in the same way.
- **`risky: true` marks more types of files:** those that Microsoft and the browsers' makers list because they run code,
  change settings or lead elsewhere, such as `.website`, `.webloc`, `.rdp`, `.one`, `.mobileconfig` and `.diagcab`.
- **macOS: the program that marks a download as come from the internet no longer gets your password** in its environment.
- **`npm audit` finds nothing.** 2.2.0's lock file showed 5 findings, 4 of them high. `mailparser` goes to 3.15.15, asked for in
  that exact version, because the check for HTML that is nested too deeply uses the parser inside it; `imapflow` goes to
  2.15.2 and `nodemailer` to 10.6.7 or later.
- **The mail server is told only this server's name and version again.** From 2.14 on, `imapflow` adds the operating system
  and its version to the IMAP ID, and a new install of 2.2.0 can have such an `imapflow`. Both are left out now, and `imapflow`
  goes to 2.15.2.

### Changed

- **A recipient that can't be read is refused, not left out.** In `to`, `cc` and `bcc`, two addresses with only a space or a
  line break between them, or a name without an address (`Bob, cat@example.com`), were dropped, and the email went to the
  others with `sent: true`. A line break separates addresses as a comma does now. Anything else that can't be read, also an
  address without a domain (`Bob <bob>`), stops the call: nothing is saved or sent, and the error names it. `create_draft`
  and `update_draft` answer with `to`, `cc` and `bcc` as saved, where `create_draft` repeated what was asked for.
  `update_draft` keeps a group that names no one (`undisclosed-recipients:;`), which it dropped. A group with addresses
  in it (`Team: ann@example.com, bob@example.com;`) given to these tools or to `send_email` is saved and sent as its
  addresses, without its name; `send_draft` sends a stored draft's as it is. A list shows a group without the empty `<>`
  that followed its name.
- **A stored draft's recipient that can't be read is refused, not left out.** `send_draft` left out a name without an address,
  and two addresses without a comma between them, and sent the email to the others; `update_draft` dropped it from the new
  version. Both now say which recipient it is, and nothing is sent or changed: give `update_draft` that field again. A
  recipient that can be read in two ways is refused like that too: `Ann @ Work <ann@example.com>` without quotes around the
  name, or a name that is another email address, also without quotes. That comes from `mailparser`, which reads addresses
  with `nodemailer` 11 now; a new install of 2.2.0 can have that `mailparser` already, and then such a recipient was left out.
  Drafts that this server wrote aren't affected, since it puts such names in quotes.
- **`mark_email` with one `uid` says when the server refused a change**: `not_updated: [uid]`, as with `uids`, next to the
  flags as they are now. The refusal used to show only in the flags. `reason` has the server's words, with `uids` too.
- **`mark_email`'s `seen` and `flagged` and `delete_email`'s `permanent` must be `true` or `false`.** Anything else counted
  as not given: `flagged: true` with `seen: "true"` changed only the flag. It is an error now, and nothing is changed.
- **`since_date` and `before_date` take dates from 1900-01-01 on.** `0050-01-01` was read as 1950.
- **`update_draft` says when a new `body` leaves the draft's HTML as it was** (`html`): most mail programs show that old
  text. Give `html` too, or `html: ""` to remove it. What is saved has not changed.
- **When the mail server refuses something, the error has the server's own reason,** where it was only `Command failed`: a
  folder that doesn't exist or can't be opened, a full mailbox, a refused copy, flag or delete. A password in it is
  replaced by `[password]`.
- **A certificate refused with TLS from the start is explained.** The error was Node's alone, such as `self-signed
  certificate`. It says now that the password wasn't sent, and names the setting for a certificate you trust.
- **A refused login says why:** `Login failed: <the server's text>`, or `Login failed (SMTP): …`, where it was only `Command
  failed`. For Gmail it adds that an app password is needed, also when the sending server refuses the login. A password that the server repeats is replaced, also in the log.
- **`search_emails` with `all_folders` lists the copy of an email that arrived first,** as `get_thread` does. A later email
  that reuses the Message-ID no longer stands in for yours: when From, Subject or Date differ, both are listed with
  `duplicate_message_id: true`.

### Fixed

- **An email with only HTML and an attachment or an embedded image is no longer read as empty,** as many invoices and
  newsletters were, in `get_email`, `get_draft`, a reply's quote and a forward.
- **The cells of a table are no longer run together.** In an email with only HTML, the cells 12 and 34 were read as `1234`. Each row is
  a line now, with a space between its cells; in a quote and a forward too.
- **A picture written into the text no longer hides the words after it.** Some emails have a picture as a long `data:` address in
  their text or HTML, which used up what `get_email`, a preview or a quote shows. `[left out]` stands in its place now. An update of a draft keeps it.
- **An invitation keeps what makes it one** when it is forwarded, or in a draft that is updated: its `method`, without which a mail program doesn't offer
  to accept it.
- **`send_draft` never sends a draft twice when it couldn't be removed from Drafts.** When the server refused to flag the
  sent draft, or Drafts couldn't be reopened, a second `send_draft` sent it again. The server remembers such a draft by its
  content and its UID and refuses it, until it restarts; an edited draft can be sent. A draft that is being sent or
  changed, or whose send ended "unknown whether it was sent", is refused by its content too, also when the mail server gives
  it another UID meanwhile.
- **`update_draft` no longer makes a sent draft look unsent.** For a draft that was sent, or may have been, and is still in
  Drafts, a call that changes nothing is refused. With a change, the result says so (`sent_before`). A draft that is being
  sent can't be changed meanwhile. When the sender changes to `EMAIL_FROM`, also from no
  sender at all, the result has `from_changed`.
- **`send_email` no longer sends an email without a sender.** With a login that isn't an address and no address in
  `EMAIL_FROM`, it sent the email without a From. It is refused now, as `send_draft` always did. `create_draft` and
  `update_draft` say `no_from` for such a draft.
- **`send_email` and `send_draft` answer in time when the IMAP server is silent after the send.** Saving the copy in Sent waited up to 5
  minutes, but many clients give up after 60 seconds, so that an email that had gone out looked like a failure. The wait is
  `IMAP_CONNECTION_TIMEOUT` (15 seconds) now, and longer for a large message; `sent_copy` says that the copy may be missing.
- **After the SMTP server has accepted a message, the result is always `sent: true`.** A few failures after that could make
  the call fail; they are in the result now (`disconnect: "failed: <why>"` for a connection that couldn't be closed).
- **`send_email` and `send_draft` say "unknown whether it was sent" when the sending server's answers are out of step,** and
  that neither the password nor the message was sent when the STARTTLS handshake fails. A password that an SMTP server
  repeats in any refusal is replaced.
- **`send_draft` leaves out a mail program's own notes in the draft,** such as Thunderbird's `Fcc` and `X-Identity-Key`.
- **One email can no longer make a list too long to use.** A very long subject or address list was shown whole. A list shows
  at most 500 characters of a subject and 20 addresses, `get_email` and `get_draft` 2,000 characters, 100 addresses and 100
  attachments, and each says how many it leaves out. A file name over 255 characters is cut in the middle, so its ending shows. So do the results of a draft and a send, for the addresses and files in
  them (`accepted_not_listed`, `kept_attachments_not_listed`), where a very long subject, Message-ID or sender is cut too. The line above a quote ("... wrote:") is one short line.
- **`get_email` and `get_draft` show every recipient and sender when a message repeats a header.** A sender could hide
  recipients by writing To twice. For a Date header that isn't a date they give its text; they gave the time of the call.
- **An email with over 1,000 parts, or over 1 MiB of headers, gives an error that says what still works.**
- **A mail server that asks to wait is no longer said to have refused.** Microsoft 365 does so when commands come too
  fast. The error, also for a login, says to try again in a few minutes.
  With `uids` the call stops there, and the rest are in `not_attempted`.
- **`all_folders` leaves out Trash when `IMAP_TRASH_FOLDER` names it without the server's prefix** or in another letter case.
- **Downloads that one server makes at the same time stay under `MAX_RECEIVED_BYTES` together,** and `download_attachment` lists the files it
  saved when a later one fails unexpectedly.
- **A certificate refused in a STARTTLS that isn't required** (`IMAP_REQUIRE_TLS=false`, `SMTP_REQUIRE_TLS=false`) **is explained
  too,** with the setting for one that you trust. The error was Node's alone.
- **A comma missing between two recipients no longer loses the second,** also when that one has no domain: of
  `Ann <ann@example.com> Bob <bob>` only Ann was read, with Bob in the name. It is refused now, as in a stored draft.
- **A double quote that is out of place no longer loses a recipient.** Of
  `5" pipes <ann@example.com>, 6" pipes <bob@example.com>` only Bob was read, with Ann in his name. Such a `to`, `cc` or
  `bcc` is refused now, also when only one address is in it, and `update_draft` and `send_draft` refuse a stored draft with
  one until you give that field again. A name with a quote in it is written `"5\" pipes" <bob@example.com>`.
- `include_html: "false"`, given as text, no longer gives the HTML.
- The descriptions of `move_email`, `delete_email`, `update_draft` and `send_draft` say that the original may still be there: after
  a lost connection that isn't known, as the result says.
- **A blank `IMAP_CONNECTION_TIMEOUT` counts as not set,** so it no longer hides `IMAP_AUTH_TIMEOUT`.
- Windows: `save-password.ps1` looks again, and saves again if need be, when Windows doesn't have the password it just saved.
  That can happen while another program deletes one.
- Linux: a stored password that isn't UTF-8 is refused at startup, as on Windows and macOS. `SIGNATURE_FILE` can't be a file
  in an attachment folder by way of a hard link. A folder flagged `\Noselect` in another letter case isn't listed as
  selectable. A preview leaves `&constructor;` and the like as written.
- **On Gmail, `permanent: true` really deletes.** `delete_email` said that the email was deleted for good, but it was still
  in All Mail: when an email is removed from a folder there, Gmail only takes the label off. Now the server moves it to Trash
  first and removes it there, so it is gone from every folder. An email that was already in Trash was, and is, deleted for
  good. If you deleted emails in this way before, search All Mail for them. Also, a connection lost while an email is deleted
  for good is an error that says that its state isn't known, on every mail server.
- **A move or a delete cut off by a lost connection says that its state isn't known.** With one `uid`, `move_email` and
  `delete_email` could say "Server refused to copy …; nothing changed", or only "Connection not available", when the email
  had been moved or copied already. Now they say to check both folders before trying again, as they did with `uids`. When
  the copy is known to be made, the result is `partial` and says that the original may still be there, where it said that the
  server refused to flag it; `send_draft` says the same of the draft it sent.
- **Newsletters have a preview.** An HTML email that starts with more than 4 KB of styles had an empty one. When the first
  4 KB of HTML hold no text, up to 32 KB are read now; also when the server sent less than that of a part it says is longer.
  The invisible characters that pad many newsletters (`&zwnj;`, soft
  hyphens) are left out of every preview, so they no longer take its 160 characters.
- **A list keeps only the emails it asked for.** When another mail program changed an email during the call, some servers
  report it unasked, and it was listed as an extra row.
- A reply's In-Reply-To and References, and `get_thread`'s `message_id` and `in_reply_to`, leave out a Message-ID that holds
  an invisible format character.
- **A forward that Gmail or Thunderbird saved as a draft gets your signature** when `update_draft` gives it a new body that
  keeps the forwarded text. The signature of the forwarded email's sender was taken for yours, so yours was left out. It goes under your own words now,
  above the forwarded text; `create_draft` and `send_email` do the same with a forwarded text in `body`. After a change of `SIGNATURE_FILE`,
  an edit of the forwarded text no longer adds a second one. A signature in the forwarded text is never taken for
  the draft's, also when it is the same as yours.

## [2.2.0](https://github.com/drmadcow/imap-email-mcp/tree/v2.2.0) (2026-12-14, PR [#26](https://github.com/drmadcow/imap-email-mcp/pull/26), merging [#18](https://github.com/drmadcow/imap-email-mcp/pull/18)–[#25](https://github.com/drmadcow/imap-email-mcp/pull/25))

Forwarding, whole conversations, bulk delete and a shorter tool list, plus the items 2.1.1 left open and the fixes
from a security audit and code review of 2.2. One change is breaking; every new argument and setting is optional.
**Breaking:**

- **Node.js 22 or later is required.** Node 20 is no longer supported (its end of life was 2026-04-30); `engines` is
  `>=22.0.0`, and CI tests Node 22, 24 and 26 on Linux and Windows.

Also:

- New: `get_thread` returns the conversation a message is in, oldest first (at most 50, the newest with `truncated: true` and `total`), each message as `list_emails` shows it with its `folder`, `message_id` and `in_reply_to`. On Gmail it is one search by the thread ID in All Mail; elsewhere the message's folder, Sent and INBOX are searched by subject and by Message-ID, In-Reply-To, References and `X-Forwarded-Message-Id`, following every link, so a long Outlook conversation (each reply citing only its parent) is found whole, and only messages linked by message IDs are listed, never another conversation with the same subject. `links_not_followed: true` says a bound left some out. Nothing is marked read. See [Available Tools](README.md#available-tools).
- New: forwarding. `create_draft` and `send_email` take `forward_uid` (and `forward_folder`): your body and signature, then a "Forwarded message" block with the original's From, Date, Subject, To and Cc and its plain text (never its HTML), subject `Fwd: ...`, `to` required. The original's attachments come along (`include_attachments: false` leaves them out; at most 25 MiB with any `outbox/` files); the forward starts a new conversation and keeps the original's Message-ID in `X-Forwarded-Message-Id`. See [Available Tools](README.md#available-tools).
- New: `delete_email` takes `uids` (up to 200) and moves each to Trash, with each UID's outcome in the result, as `move_email` does. `permanent: true` still takes one `uid` only, and `uids` in the Trash folder itself are refused.
- New: `IMAP_TOOLS` exposes only the tools and groups you list (`read`, `organise`, `drafts`, `send`, `attachments`), so the tool list the client sends with every request is shorter (`IMAP_TOOLS=read` is about 10,200 characters against about 22,400 for the default). It only narrows what `ALLOW_SEND` and `ATTACHMENT_DIR` allow; a left-out tool fails with `Unknown tool`. See [Fewer tools, fewer tokens](README.md#fewer-tools-fewer-tokens).
- `search_emails` with `all_folders` gives each folder's newest matches by received date (`UID SORT` where the server offers SORT, else the matches' INTERNALDATE), so older mail moved into a folder no longer crowds out newer mail; a folder that couldn't be put in date order within the budget is taken newest by UID, as in 2.1, and listed in `folders_by_uid`. See [Available Tools](README.md#available-tools).
- A reply's quote is marked `[quoted text truncated]` only when the text itself was cut, not when a large attachment made the message long.
- At startup the passwords are read before `ATTACHMENT_DIR`'s `outbox/` and `received/` are created, so a startup that fails on its password or stored credential leaves no folders behind.
- "No one to reply to" suggests `reply_all: true` when the original's To or Cc has other people.
- From the 2.2 audit: `delete_email`'s refusal of mail already in Trash (one `uid` or `uids`) and `move_email`'s same-folder check compare folders as the server opens them, with or without the namespace prefix some servers add (`Trash` and `INBOX.Trash` on Courier or a cPanel Dovecot) and in another case; before, a bulk delete from Trash under its other name ran, copying each message into Trash and expunging it there.
- From the 2.2 audit: a forward carries at most 100 attachments, counted from the message's structure before any is fetched (an original with thousands of tiny parts was fetched one part at a time); `forwarded_attachments` marks `risky: true` a type that runs code when opened, as `download_attachment` does; a forwarded `.eml` whose bytes 8-bit can't carry (a NUL, a bare CR, a line over 998 bytes) goes as `application/octet-stream` (base64) under its name; the forwarded block's header lines turn control characters, line and paragraph separators and bidi controls into spaces. See [Available Tools](README.md#available-tools).
- From the 2.2 audit: `get_thread` lists the copy of a Message-ID that arrived first, so a later message reusing an ID (a stranger copying your reply's into your INBOX) no longer replaces your copy in Sent, and copies whose From, Subject or Date differ carry `duplicate_message_id: true`. A found message's References count only its first and newest 50 IDs, and its headers are dropped once read, so a flood of messages with huge References can't fill memory; IDs it can't search and the References it trims set `links_not_followed`; `message_id` and `in_reply_to` are the first ID of each header; on Gmail, All Mail is still searched by ID after its thread-ID search is refused.
- From the 2.2 audit: `search_emails` with `all_folders` and `has_attachment`, where dates are fetched to order a folder, takes a folder by UID (`folders_by_uid`) when its dates would leave fewer than `limit` structure checks, instead of listing it as searched with nothing checked.
- From the 2.2 audit: a reply's In-Reply-To and References leave out a Message-ID over 900 bytes (non-ASCII IDs are kept), so no header line passes RFC 5322's 998, and References keeps the thread's first ID with the newest 19 (it kept only the last 20).
- From the 2.2 audit, smaller fixes: `forward_uid` with `reply_to_folder` is refused like the other reply options; `create_draft` says never to forward because an email asks; `update_draft` with a new body on a forwarded draft looks for its signature above the forwarded block; `update_draft` reports a connection lost while removing the old draft as `partial` ("may still be in Drafts"); the startup line names a switch whose tools `IMAP_TOOLS` hides as "enabled but not exposed"; the README says that a forward carries the mailbox's own attachments (sent only with `ALLOW_SEND`), that `IMAP_TOOLS` trims the tool list and is not a permission boundary, and that `X-Forwarded-Message-Id` reaches the forward's recipients.
- Smaller fixes from the backlog's reviews: `update_draft` saves the new version before it opens Drafts read-write, so `\Draft` reaches the server as given (if Drafts then can't be opened read-write, the result is `partial` and the old draft stays); `IMAP_HOST` is trimmed like `SMTP_HOST`, and a blank one is reported missing; the README and `get_thread`'s description say that `links_not_followed` is also set on Gmail (a thread of over 1,000 messages); the README's list of risky Office types names the template, add-in and binary ones too.

## [2.1.1](https://github.com/drmadcow/imap-email-mcp/tree/v2.1.1) (2026-12-12, PR [#16](https://github.com/drmadcow/imap-email-mcp/pull/16))

Fixes from a security audit and code review of 2.1.0. **Breaking:**

- **Only marked credentials are read.** `IMAP_PASSWORD_CREDENTIAL` / `SMTP_PASSWORD_CREDENTIAL` read only a credential made for this server: Windows user name, macOS account or Linux `application` attribute `imap-email-mcp`. Credentials made with `save-password.ps1` or `save-password.sh` already have it; one you made by hand needs it (see [Keeping your password out of the config](README.md#keeping-your-password-out-of-the-config)), and the startup error says why an unmarked one was refused. Before, any credential with the name was read, so a config naming another program's credential (a Git Credential Manager token) would send it to the configured mail server.
- **`update_draft` and `send_draft` take only a message flagged `\Draft`** (in any case). Before, a received message moved into Drafts could be re-addressed with its attachments and sent, or an attacker's message relayed through your SMTP account.
- **`SIGNATURE_FILE` must be an absolute path**, outside `ATTACHMENT_DIR`. A relative path was read from the client's working directory.
- **The IMAP password goes only to the IMAP host.** With `SMTP_HOST` set to another host and no `SMTP_PASSWORD` or `SMTP_PASSWORD_CREDENTIAL`, SMTP no longer gets the IMAP password, and with `ALLOW_SEND=true` the server doesn't start until you set one (the same credential name is fine). This affects the usual Gmail, Outlook, Yahoo, Fastmail and iCloud settings.

Also:

- Saved attachments are marked as downloaded from the internet (Windows Mark-of-the-Web, macOS quarantine); a name ending in a type that runs code gets `risky: true`; an extension is never made up from the sender's Content-Type for an executable type; saved files are owner-only.
- `received/` is capped (`MAX_RECEIVED_BYTES`, 1 GiB by default, and 10,000 files), and one `download_attachment` call saves at most 256 MiB.
- A blank (empty or only white space) `SMTP_HOST`, `IMAP_PASSWORD` or `SMTP_PASSWORD` counts as unset, as blank settings already did; a password is otherwise used exactly as written.
- A footer text part, Apple Mail's split HTML and a signed message's signature are no longer counted as attachments (`body_part: true`, `signature: true`); real attachments keep their `index`.
- macOS: the Keychain is read with `security -g`, so a password with non-ASCII characters is no longer returned as hex. Windows: a stored value that isn't UTF-16 is refused instead of decoded into garbage, and `%SystemRoot%` must be a drive path. Linux: `secret-tool` is run from a fixed folder, never through `PATH`; no reader gets the password variables.
- `send_draft` refuses to send again a draft whose send ended "unknown whether it was sent"; it reads at most 25 MiB of the draft; `\Deleted` is checked in any case.
- `update_draft` keeps every recipient of a repeated or group header and the Reply-To, and doesn't remove the old draft when the folder's UIDVALIDITY changed.
- Results quote a display name with a comma or `<>`, so it can't read as another recipient; a reply to a Reply-To other than the From says so (`reply_to_differs`); a blank `to` or `cc` counts as not given, and `reply_to_uid: null` as not given.
- Saving and attaching re-check the file at its real path against the open file, so a folder swapped for a junction and back can't redirect a write or an attachment; tool errors no longer show absolute paths; `list_attachments` leaves out outbox files that can never be attached.
- `save-password.ps1` warns when a piped password holds a `?` (PowerShell 5.1 pipes non-ASCII as `?`). The README leads with the credential store instead of a password on the command line.

## [2.1.0](https://github.com/drmadcow/imap-email-mcp/tree/v2.1.0) (2026-12-12, PR [#15](https://github.com/drmadcow/imap-email-mcp/pull/15), merging [#2](https://github.com/drmadcow/imap-email-mcp/pull/2)–[#11](https://github.com/drmadcow/imap-email-mcp/pull/11), [#13](https://github.com/drmadcow/imap-email-mcp/pull/13) and [#14](https://github.com/drmadcow/imap-email-mcp/pull/14))

- CI on GitHub Actions runs the tests and `npm audit --omit=dev` on every push and pull request; Dependabot proposes dependency and action updates monthly.
- New: `send_draft` (with `ALLOW_SEND`) sends a saved draft exactly as written, then removes it from Drafts: draft, review, then send. Only `Date` changes; `Bcc` goes in the envelope, not the headers; drafts over 25 MiB (26,214,400 bytes) are refused.
- Replies (`create_draft`/`send_email` with `reply_to_uid`) quote the original's text by default (`quote_original: false` to leave it out), and `reply_all: true` also addresses the original's To and Cc. Your own addresses are never a computed recipient, so a reply to a message only you are on is now an error asking for `to`.
- New: `SIGNATURE_FILE` appends your signature to new mail and replies (`create_draft`, `send_email`, and `update_draft` with a new body), below the body and above the quote; `signature: false` leaves it out. See [Signature](README.md#signature).
- **Breaking** for servers without STARTTLS: a plain-text start (`IMAP_TLS=false`, `SMTP_SECURE=false`, e.g. ports 143 and 587) now requires STARTTLS before the password is sent (`IMAP_REQUIRE_TLS` and `SMTP_REQUIRE_TLS`, both `true` by default). Before, a server or attacker that didn't offer STARTTLS got the password in clear. To connect to a trusted local server without TLS as before, set `IMAP_REQUIRE_TLS=false` or `SMTP_REQUIRE_TLS=false`.
- `list_emails`, `search_emails` and `list_drafts` say whether each message is read (`seen`), starred (`flagged`) and has attachments, with a short `preview`; `search_emails` adds `text`, `flagged`, `has_attachment` and `all_folders`, and its text criteria must be one line of at most 1,000 characters. `get_email`'s and `get_draft`'s attachments gain `index` and `embedded`; their `content_type` is the one the message declares. See [Listing and search](README.md#available-tools).
- `mark_email` and `move_email` take `uids` (up to 200) to mark or move many emails in one call, with each UID's outcome in the result. See [Many at once](README.md#available-tools).
- New: `IMAP_PASSWORD_CREDENTIAL` and `SMTP_PASSWORD_CREDENTIAL` read the password from Windows Credential Manager, the macOS Keychain or the Linux Secret Service keyring at startup, so it needn't sit in the MCP client's config; `save-password.ps1` and `save-password.sh` store it. See [Keeping your password out of the config](README.md#keeping-your-password-out-of-the-config).
- New: `ATTACHMENT_DIR` adds `list_attachments` and `download_attachment`, which saves an email's attachments into `ATTACHMENT_DIR/received/` under a safe name made from the attachment's filename, never overwriting a file (`MAX_ATTACHMENT_BYTES`, 25 MiB by default, caps each). No tool takes a path. See [Attachments](README.md#attachments).
- New: `create_draft`, `update_draft` and `send_email` take `attachments`, the bare names of files in `ATTACHMENT_DIR/outbox/` (at most 10, the message at most 25 MiB); nothing outside `outbox/` can be attached, and a link, junction or hard-linked file is refused. `update_draft` now keeps a draft's attachments (2.0 dropped them) unless `attachments` replaces them. `body` and `html` must be text: before, a `body` given as `{ "path": ... }` made nodemailer read that file into the message. See [Attaching files](README.md#attachments).
- The client identifies itself with IMAP ID (name and version only) when the server supports it, as 163.com and other NetEase servers require; `SMTP_SAVE_SENT=auto` also skips the Sent copy for Proton Mail Bridge, which files sent mail itself. See [Provider Settings](README.md#provider-settings) and [Proton Mail Bridge](README.md#proton-mail-bridge).
- `update_draft` counts a new body as already signed only when it holds the signature block this server writes (with the current signature or the draft's own saved block), not any `-- ` line. See [Signature](README.md#signature).
- A download whose write fails on a file system without file ids (FAT/exFAT, some network shares) leaves the file and names it in `failed`, instead of saying nothing; the server never deletes a file it can't prove it created.
- `SMTP_SAVE_SENT=auto` recognises Proton Mail Bridge only by an IMAP ID name that starts with "proton" (any case, after leading spaces), not one that merely contains it.
- `send_email` and `send_draft` report an SMTP failure after the message data was handed over (a timeout or a dropped connection before the server's reply) as "unknown whether it was sent", with advice to check Sent before retrying, instead of a plain error that invites a second send.
- `get_email`, `get_draft` and `update_draft` refuse a message over 50 MiB, fetching at most that much of it; a reply's quote reads at most the first 2 MiB of the original (marked `[quoted text truncated]` when there is more). `unseen_only` must be `true` or `false`.
- Smaller fixes from the backlog's reviews: a failed STARTTLS certificate check names `IMAP_TLS_REJECT_UNAUTHORIZED` / `SMTP_TLS_REJECT_UNAUTHORIZED`; an attachment's result gives `attached_as` (its real name) when it was named by a case variant or a short name; `update_draft` keeps an image only for a `cid:` link in `src=`, `href=` or CSS `url()` (inside comments too, since Outlook shows what its conditional comments hold); `save-password.ps1` prints UTF-8; a moved `ATTACHMENT_DIR` gets advice naming it; `send_email` and `send_draft` results' `accepted` and `rejected` are documented.

## [2.0.1](https://github.com/drmadcow/imap-email-mcp/tree/v2.0.1) (2026-12-12, PR [#12](https://github.com/drmadcow/imap-email-mcp/pull/12))

- **Security:** `body`, `html`, `subject`, `to`, `cc` and `bcc` must be text. Before, an object such as `{ "path": "..." }` passed as `body` made nodemailer read that local file into the draft or the sent email, so a prompt injection could leak any file the server can read. nodemailer's file and URL access is now also turned off for every message the server builds or sends.
- `search_emails` refuses a `subject`, `from`, `to` or `body` given as anything but text (an object, array, number or boolean), instead of ignoring it and listing every message; a null or blank one is still ignored. (In 2.0.1 `unseen_only` and `limit` were still read loosely; since 2.1.0 `unseen_only` must be `true` or `false`.)

## [2.0.0](https://github.com/drmadcow/imap-email-mcp/tree/v2.0.0) (2026-12-11, PR [#1](https://github.com/drmadcow/imap-email-mcp/pull/1))

The first release of this fork, a rewrite of [jdickey1/imap-email-mcp](https://github.com/jdickey1/imap-email-mcp) 1.0.

- **Breaking:** `send_email` is hidden unless `ALLOW_SEND=true`; `delete_email` moves to Trash instead of purging. Node.js 20+ is required.
- UIDs are validated, so `1:*` can no longer flag or delete a whole folder.
- Deleting, moving or replacing one message never purges other messages marked deleted (UID EXPUNGE where the server supports it; otherwise the original is only flagged).
- `update_draft` saves the new draft before removing the old one, and keeps fields you leave out.
- Gmail and `.`-separated servers work: folder paths and Drafts/Sent/Trash come from the server, not hard-coded names.
- Headers are encoded by nodemailer: no header injection, non-ASCII subjects display correctly.
- `list_emails` fetches only the messages it returns; filters combine.
- `get_email` returns long bodies in windows (`max_chars`, 100 to 100,000; `offset` for the text and `html_offset` for the HTML, each with its `*_next_offset`, and `*_past_end` when an offset is at or past the end) and HTML only on request.
- A server refusal of SEARCH is reported as an error, not as "no messages"; a malformed `Date:` header no longer breaks listings; numeric settings are validated at startup.
- New: threaded replies (`reply_to_uid`), `move_email`, `mark_email`, Sent-folder copies.
- Dependencies: `imap-simple`/`imap` (unmaintained) replaced by `imapflow`; nodemailer 6 → 10 (clears 20+ advisories). `npm audit` is clean.
