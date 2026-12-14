# Changelog

What changed in each release of this fork, newest first. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Each version is tagged (`v2.1.1`, …) on `main`.

Each release starts with what it means for an existing setup (whether any tool, argument, result, setting or entry
point was renamed, removed or changed meaning), then its changes by kind. Links point into the [README](README.md).
Up to 2.1.1 these notes were the README's "What changed" sections; each tag up to `v2.1.1` still has them there. The
releases before 2.3.0 were rewritten in this layout during 2.3, with every fact kept; each tag keeps the text it was
cut with.

## Unreleased

**Breaking:**

- **The entry point is now `src/index.js`.** An MCP client config that runs `node /path/to/imap-email-mcp/index.js`
  must change to `node /path/to/imap-email-mcp/src/index.js` (see [Quick Start](README.md#quick-start)); `package.json`'s
  `main` and `bin` point there. The password scripts are in `scripts/` (`scripts/save-password.ps1`,
  `scripts/save-password.sh`). The code moved into modules under `src/lib/` with no change to the tools, their
  descriptions, results or errors, or the startup messages; see [Development](README.md#development).

Also:

- **Several accounts in one server** (see [Several accounts](README.md#several-accounts)): an accounts file
  (`IMAP_ACCOUNTS_FILE`, JSON, no passwords in it) or numbered variables (`IMAP_1_NAME`, `IMAP_1_HOST`, …, for 1 to 20),
  each account with its own host, user, stored password, SMTP server and its own `ALLOW_SEND`,
  `ALLOW_PERMANENT_DELETE`, `ATTACHMENT_DIR` and `SIGNATURE_FILE`, off unless it sets them. More than one way set
  stops the server. With several accounts every tool takes `account` (required) and every successful result carries it; a tool
  is listed when any account allows it and refused for an account that doesn't. The single-account variables work
  as before, as one account named `default`, with no `account` argument needed and the same results and startup
  message.
- **Reading several accounts in one call** (see [Several accounts](README.md#several-accounts)): `list_emails`,
  `search_emails` (with or without `all_folders`) and `list_folders` take `account: "all"` or a list of names. The
  accounts are read one after another, each with the call's arguments as it would be alone, and the result is
  `{ accounts: [...] }` in that order, each entry the account's own result with `account`; an account whose
  connection, login or folder fails is `{ account, error }` and named in `accounts_failed`, never shown as empty. At
  most 100 messages are listed in all: the accounts past that are `{ account, not_read: "result limit" }` with
  `result_limit_reached: true`. Every other tool takes one account. With one account, `"all"` gives the same grouped
  shape, so a scheduled check works however many accounts are configured.
- **New mail since the last check** (see [New mail since the last check](README.md#new-mail-since-the-last-check)):
  with `IMAP_STATE_DIR` set (an absolute path; off when unset), `list_emails` takes `new_only: true`, listing only the
  messages whose UID is above the one stored for the account and folder, and `mark_checked: true`, moving the stored
  UID to the highest listed. More new messages than `limit` lists the oldest `limit` with `more_new: true`, so paging
  with marks never passes one over; a first check or a changed UIDVALIDITY lists the newest and says so. The state is
  a local `state.json` (owner-only, written atomically; no message content, subjects or addresses); a corrupt one is
  reported as `state_warning`, treated as empty and kept aside on the next mark. Nothing is stored or changed on the
  mail server. With several accounts each account keeps its own entry.
- **Ignoring automated senders** (see [Ignoring automated senders](README.md#ignoring-automated-senders)): a
  per-account `IGNORE_SENDERS` (at most 50 From substrings, such as `noreply@` or `@news.example.com`) leaves those
  senders' mail out of `list_emails` and `search_emails`, in the server's search, so `limit` and `total_matches`
  count only what is shown; the result says how many were hidden (`ignored_hidden`) and `include_ignored: true` shows
  them. `hide_automated: true` (or the account's `HIDE_AUTOMATED=true`) also leaves out mail with an
  `Auto-Submitted`, `List-Unsubscribe` or `List-Id` header or `Precedence: bulk`, `list` or `junk`, counted in
  `automated_hidden`. A bad entry stops the server at startup, naming its position.
- **Compact lists** (see [Compact lists](README.md#compact-lists)): `format: "compact"` on `list_emails` and
  `search_emails` gives `columns` and one tab-separated line per message (UID, UTC date, first sender, subject, flag
  letters, an 80-character preview) instead of `messages`, about 37% of the JSON's size for 20 or 100 messages.
  Control characters and line separators in a field become spaces, so no field can fake another line or column.
- **Unanswered mail** (see [Unanswered mail and safe replies](README.md#unanswered-mail-and-safe-replies)):
  `unanswered: true` on `list_emails` and `search_emails` (with `all_folders`, `new_only` and across accounts) lists
  only mail without `\Answered`, not a draft and not from your own addresses, in the server's search, so `limit` and
  the counts see only that mail.
- **A sent reply flags its original `\Answered`**: `send_email` with `reply_to_uid` sets it on that UID once the reply
  is sent, and `send_draft` on the one INBOX message with the draft's `In-Reply-To` Message-ID. The result's
  `answered` says `"set"` or why not; a failure is never an error after the send.
- **A reply to a message that isn't the latest in its conversation is refused**: `send_email` and `create_draft` with
  `reply_to_uid` find the conversation as `get_thread` does and refuse a reply when a newer message from someone
  else is there, naming it; your own later messages don't count, `reply_to_latest: false` replies anyway, and a
  conversation that can't be read whole goes ahead with `reply_to_latest: "not checked: <why>"`.
- **Trimmed reading** (see [Reading less](README.md#reading-less)): `get_email` takes `trim: true` (default false, so
  the result is unchanged without it), which cuts what replies repeat from the plain text: the trailing quote and its
  "On … wrote:", Outlook's `From:`/`Sent:`/`Subject:` blocks and `-----Original Message-----`, a `-- ` signature or a
  short sign-off block, and mobile footers ("Sent from my iPhone"). `trimmed` counts what was cut and
  `text_untrimmed_chars` gives the whole length; `offset` then counts in the trimmed text. Inline replies keep their
  quotes (`kept_inline_quotes: true`), forwards are never cut, and a text that would be left empty, or one over
  1,048,576 characters, comes back whole (`trim_skipped`). The HTML is never trimmed, and `get_draft` and `update_draft` never trim.
- **A conversation's text in one call**: `get_thread` takes `include_text: true`, adding each listed message's text,
  trimmed unless `trim: false`, within one `MAX_BODY_CHARS` budget filled newest first (`text_omitted: "result
  limit"` for older messages past it, `text_truncated` for the one cut to fit, `text_budget_reached` on the result); a
  message over 1 MiB gets `text_omitted: "too large"` and one that can't be read `"failed: <why>"`, and no source is
  fetched once the budget is spent. On a synthetic
  10-message Outlook conversation the texts drop from 21,638 characters to 1,636, and one call replaces eleven.
- **`search_emails` with `all_folders` lists the copy of a Message-ID that arrived first** (among the copies read), as
  `get_thread` does since 2.2.0, so a later message reusing the ID of one you sent no longer stands in for yours; a
  copy that differs in From, Subject or Date is listed as well, each listed copy carrying `duplicate_message_id: true`
  (see [Listing and search](README.md#available-tools)).
- Dependencies updated within their major versions: imapflow 2.12.4 (three regular expressions with a
  quadratic worst case replaced by linear scans: a part's Content-Transfer-Encoding, the AUTH=LOGIN prompt and a
  FETCH response's header-field names), nodemailer 10.6.7 (an address with a second `@` after the mailbox names
  no recipient), mailparser 3.15.5, and smtp-server 3.21.12 for the tests.

## [2.2.0] - 2026-12-14

PR [#26](https://github.com/WebSpiderCA/imap-email-mcp/pull/26), merging [#18](https://github.com/WebSpiderCA/imap-email-mcp/pull/18)–[#25](https://github.com/WebSpiderCA/imap-email-mcp/pull/25); tag [`v2.2.0`](https://github.com/WebSpiderCA/imap-email-mcp/tree/v2.2.0).

**Compatibility:** one change is breaking (Node.js 22 or later is required); no tool or setting was renamed or
removed, and every new argument and setting is optional. The release brings forwarding, whole conversations, bulk
delete and a shorter tool list, plus the items 2.1.1 left open and the fixes from a security audit and code review
of 2.2.

### Breaking

- **Node.js 22 or later is required.** Node 20 is no longer supported (its end of life was 2026-04-30); `engines` is
  `>=22.0.0`, and CI tests Node 22, 24 and 26 on Linux and Windows.

### Added

- `get_thread` returns the conversation a message is in, oldest first (at most 50, the newest with `truncated: true` and `total`), each message as `list_emails` shows it with its `folder`, `message_id` and `in_reply_to`. On Gmail it is one search by the thread ID in All Mail; elsewhere the message's folder, Sent and INBOX are searched by subject and by Message-ID, In-Reply-To, References and `X-Forwarded-Message-Id`, following every link, so a long Outlook conversation (each reply citing only its parent) is found whole, and only messages linked by message IDs are listed, never another conversation with the same subject. `links_not_followed: true` says a bound left some out. Nothing is marked read. See [Available Tools](README.md#available-tools).
- Forwarding: `create_draft` and `send_email` take `forward_uid` (and `forward_folder`): your body and signature, then a "Forwarded message" block with the original's From, Date, Subject, To and Cc and its plain text (never its HTML), subject `Fwd: ...`, `to` required. The original's attachments come along (`include_attachments: false` leaves them out; at most 25 MiB with any `outbox/` files); the forward starts a new conversation and keeps the original's Message-ID in `X-Forwarded-Message-Id`. See [Available Tools](README.md#available-tools).
- `delete_email` takes `uids` (up to 200) and moves each to Trash, with each UID's outcome in the result, as `move_email` does. `permanent: true` still takes one `uid` only, and `uids` in the Trash folder itself are refused.
- `IMAP_TOOLS` exposes only the tools and groups you list (`read`, `organise`, `drafts`, `send`, `attachments`), so the tool list the client sends with every request is shorter (`IMAP_TOOLS=read` is about 10,200 characters against about 22,400 for the default). It only narrows what `ALLOW_SEND` and `ATTACHMENT_DIR` allow; a left-out tool fails with `Unknown tool`. See [Fewer tools, fewer tokens](README.md#fewer-tools-fewer-tokens).

### Changed

- `search_emails` with `all_folders` gives each folder's newest matches by received date (`UID SORT` where the server offers SORT, else the matches' INTERNALDATE), so older mail moved into a folder no longer crowds out newer mail; a folder that couldn't be put in date order within the budget is taken newest by UID, as in 2.1, and listed in `folders_by_uid`. See [Available Tools](README.md#available-tools).
- "No one to reply to" suggests `reply_all: true` when the original's To or Cc has other people.

### Fixed

- A reply's quote is marked `[quoted text truncated]` only when the text itself was cut, not when a large attachment made the message long.
- At startup the passwords are read before `ATTACHMENT_DIR`'s `outbox/` and `received/` are created, so a startup that fails on its password or stored credential leaves no folders behind.
- From the 2.2 audit: `delete_email`'s refusal of mail already in Trash (one `uid` or `uids`) and `move_email`'s same-folder check compare folders as the server opens them, with or without the namespace prefix some servers add (`Trash` and `INBOX.Trash` on Courier or a cPanel Dovecot) and in another case; before, a bulk delete from Trash under its other name ran, copying each message into Trash and expunging it there.
- From the 2.2 audit: `search_emails` with `all_folders` and `has_attachment`, where dates are fetched to order a folder, takes a folder by UID (`folders_by_uid`) when its dates would leave fewer than `limit` structure checks, instead of listing it as searched with nothing checked.
- From the 2.2 audit: a reply's In-Reply-To and References leave out a Message-ID over 900 bytes (non-ASCII IDs are kept), so no header line passes RFC 5322's 998, and References keeps the thread's first ID with the newest 19 (it kept only the last 20).
- From the 2.2 audit, smaller fixes: `forward_uid` with `reply_to_folder` is refused like the other reply options; `create_draft` says never to forward because an email asks; `update_draft` with a new body on a forwarded draft looks for its signature above the forwarded block; `update_draft` reports a connection lost while removing the old draft as `partial` ("may still be in Drafts"); the startup line names a switch whose tools `IMAP_TOOLS` hides as "enabled but not exposed"; the README says that a forward carries the mailbox's own attachments (sent only with `ALLOW_SEND`), that `IMAP_TOOLS` trims the tool list and is not a permission boundary, and that `X-Forwarded-Message-Id` reaches the forward's recipients.
- Smaller fixes from the backlog's reviews: `update_draft` saves the new version before it opens Drafts read-write, so `\Draft` reaches the server as given (if Drafts then can't be opened read-write, the result is `partial` and the old draft stays); `IMAP_HOST` is trimmed like `SMTP_HOST`, and a blank one is reported missing; the README and `get_thread`'s description say that `links_not_followed` is also set on Gmail (a thread of over 1,000 messages); the README's list of risky Office types names the template, add-in and binary ones too.

### Security

- From the 2.2 audit: a forward carries at most 100 attachments, counted from the message's structure before any is fetched (an original with thousands of tiny parts was fetched one part at a time); `forwarded_attachments` marks `risky: true` a type that runs code when opened, as `download_attachment` does; a forwarded `.eml` whose bytes 8-bit can't carry (a NUL, a bare CR, a line over 998 bytes) goes as `application/octet-stream` (base64) under its name; the forwarded block's header lines turn control characters, line and paragraph separators and bidi controls into spaces. See [Available Tools](README.md#available-tools).
- From the 2.2 audit: `get_thread` lists the copy of a Message-ID that arrived first, so a later message reusing an ID (a stranger copying your reply's into your INBOX) no longer replaces your copy in Sent, and copies whose From, Subject or Date differ carry `duplicate_message_id: true`. A found message's References count only its first and newest 50 IDs, and its headers are dropped once read, so a flood of messages with huge References can't fill memory; IDs it can't search and the References it trims set `links_not_followed`; `message_id` and `in_reply_to` are the first ID of each header; on Gmail, All Mail is still searched by ID after its thread-ID search is refused.

## [2.1.1] - 2026-12-12

PR [#16](https://github.com/WebSpiderCA/imap-email-mcp/pull/16); tag [`v2.1.1`](https://github.com/WebSpiderCA/imap-email-mcp/tree/v2.1.1).

**Compatibility:** four changes are breaking (below: marked credentials, `\Draft` for `update_draft` and
`send_draft`, an absolute `SIGNATURE_FILE`, and the IMAP password only for the IMAP host); no tool or setting was
renamed or removed. Fixes from a security audit and code review of 2.1.0.

### Breaking

- **Only marked credentials are read.** `IMAP_PASSWORD_CREDENTIAL` / `SMTP_PASSWORD_CREDENTIAL` read only a credential made for this server: Windows user name, macOS account or Linux `application` attribute `imap-email-mcp`. Credentials made with `save-password.ps1` or `save-password.sh` already have it; one you made by hand needs it (see [Keeping your password out of the config](README.md#keeping-your-password-out-of-the-config)), and the startup error says why an unmarked one was refused. Before, any credential with the name was read, so a config naming another program's credential (a Git Credential Manager token) would send it to the configured mail server.
- **`update_draft` and `send_draft` take only a message flagged `\Draft`** (in any case). Before, a received message moved into Drafts could be re-addressed with its attachments and sent, or an attacker's message relayed through your SMTP account.
- **`SIGNATURE_FILE` must be an absolute path**, outside `ATTACHMENT_DIR`. A relative path was read from the client's working directory.
- **The IMAP password goes only to the IMAP host.** With `SMTP_HOST` set to another host and no `SMTP_PASSWORD` or `SMTP_PASSWORD_CREDENTIAL`, SMTP no longer gets the IMAP password, and with `ALLOW_SEND=true` the server doesn't start until you set one (the same credential name is fine). This affects the usual Gmail, Outlook, Yahoo, Fastmail and iCloud settings.

### Changed

- `save-password.ps1` warns when a piped password holds a `?` (PowerShell 5.1 pipes non-ASCII as `?`). The README leads with the credential store instead of a password on the command line.

### Fixed

- A blank (empty or only white space) `SMTP_HOST`, `IMAP_PASSWORD` or `SMTP_PASSWORD` counts as unset, as blank settings already did; a password is otherwise used exactly as written.
- A footer text part, Apple Mail's split HTML and a signed message's signature are no longer counted as attachments (`body_part: true`, `signature: true`); real attachments keep their `index`.
- `send_draft` refuses to send again a draft whose send ended "unknown whether it was sent"; it reads at most 25 MiB of the draft; `\Deleted` is checked in any case.
- `update_draft` keeps every recipient of a repeated or group header and the Reply-To, and doesn't remove the old draft when the folder's UIDVALIDITY changed.

### Security

- Saved attachments are marked as downloaded from the internet (Windows Mark-of-the-Web, macOS quarantine); a name ending in a type that runs code gets `risky: true`; an extension is never made up from the sender's Content-Type for an executable type; saved files are owner-only.
- `received/` is capped (`MAX_RECEIVED_BYTES`, 1 GiB by default, and 10,000 files), and one `download_attachment` call saves at most 256 MiB.
- macOS: the Keychain is read with `security -g`, so a password with non-ASCII characters is no longer returned as hex. Windows: a stored value that isn't UTF-16 is refused instead of decoded into garbage, and `%SystemRoot%` must be a drive path. Linux: `secret-tool` is run from a fixed folder, never through `PATH`; no reader gets the password variables.
- Results quote a display name with a comma or `<>`, so it can't read as another recipient; a reply to a Reply-To other than the From says so (`reply_to_differs`); a blank `to` or `cc` counts as not given, and `reply_to_uid: null` as not given.
- Saving and attaching re-check the file at its real path against the open file, so a folder swapped for a junction and back can't redirect a write or an attachment; tool errors no longer show absolute paths; `list_attachments` leaves out outbox files that can never be attached.

## [2.1.0] - 2026-12-12

PR [#15](https://github.com/WebSpiderCA/imap-email-mcp/pull/15), merging [#2](https://github.com/WebSpiderCA/imap-email-mcp/pull/2)–[#11](https://github.com/WebSpiderCA/imap-email-mcp/pull/11), [#13](https://github.com/WebSpiderCA/imap-email-mcp/pull/13) and [#14](https://github.com/WebSpiderCA/imap-email-mcp/pull/14); tag [`v2.1.0`](https://github.com/WebSpiderCA/imap-email-mcp/tree/v2.1.0).

**Compatibility:** breaking only for servers without STARTTLS (below); no tool or setting was renamed or removed,
and the new tools, arguments and settings are optional. Some arguments are checked more strictly (`unseen_only`,
`search_emails`' text criteria, `body` and `html`), as their bullets say.

### Breaking

- **For servers without STARTTLS:** a plain-text start (`IMAP_TLS=false`, `SMTP_SECURE=false`, e.g. ports 143 and 587) now requires STARTTLS before the password is sent (`IMAP_REQUIRE_TLS` and `SMTP_REQUIRE_TLS`, both `true` by default). Before, a server or attacker that didn't offer STARTTLS got the password in clear. To connect to a trusted local server without TLS as before, set `IMAP_REQUIRE_TLS=false` or `SMTP_REQUIRE_TLS=false`.

### Added

- CI on GitHub Actions runs the tests and `npm audit --omit=dev` on every push and pull request; Dependabot proposes dependency and action updates monthly.
- `send_draft` (with `ALLOW_SEND`) sends a saved draft exactly as written, then removes it from Drafts: draft, review, then send. Only `Date` changes; `Bcc` goes in the envelope, not the headers; drafts over 25 MiB (26,214,400 bytes) are refused.
- Replies (`create_draft`/`send_email` with `reply_to_uid`) quote the original's text by default (`quote_original: false` to leave it out), and `reply_all: true` also addresses the original's To and Cc. Your own addresses are never a computed recipient, so a reply to a message only you are on is now an error asking for `to`.
- `SIGNATURE_FILE` appends your signature to new mail and replies (`create_draft`, `send_email`, and `update_draft` with a new body), below the body and above the quote; `signature: false` leaves it out. See [Signature](README.md#signature).
- `list_emails`, `search_emails` and `list_drafts` say whether each message is read (`seen`), starred (`flagged`) and has attachments, with a short `preview`; `search_emails` adds `text`, `flagged`, `has_attachment` and `all_folders`, and its text criteria must be one line of at most 1,000 characters. `get_email`'s and `get_draft`'s attachments gain `index` and `embedded`; their `content_type` is the one the message declares. See [Listing and search](README.md#available-tools).
- `mark_email` and `move_email` take `uids` (up to 200) to mark or move many emails in one call, with each UID's outcome in the result. See [Many at once](README.md#available-tools).
- `IMAP_PASSWORD_CREDENTIAL` and `SMTP_PASSWORD_CREDENTIAL` read the password from Windows Credential Manager, the macOS Keychain or the Linux Secret Service keyring at startup, so it needn't sit in the MCP client's config; `save-password.ps1` and `save-password.sh` store it. See [Keeping your password out of the config](README.md#keeping-your-password-out-of-the-config).
- `ATTACHMENT_DIR` adds `list_attachments` and `download_attachment`, which saves an email's attachments into `ATTACHMENT_DIR/received/` under a safe name made from the attachment's filename, never overwriting a file (`MAX_ATTACHMENT_BYTES`, 25 MiB by default, caps each). No tool takes a path. See [Attachments](README.md#attachments).
- New: `create_draft`, `update_draft` and `send_email` take `attachments`, the bare names of files in `ATTACHMENT_DIR/outbox/` (at most 10, the message at most 25 MiB); nothing outside `outbox/` can be attached, and a link, junction or hard-linked file is refused. `update_draft` now keeps a draft's attachments (2.0 dropped them) unless `attachments` replaces them. `body` and `html` must be text: before, a `body` given as `{ "path": ... }` made nodemailer read that file into the message. See [Attaching files](README.md#attachments).
- The client identifies itself with IMAP ID (name and version only) when the server supports it, as 163.com and other NetEase servers require; `SMTP_SAVE_SENT=auto` also skips the Sent copy for Proton Mail Bridge, which files sent mail itself. See [Provider Settings](README.md#provider-settings) and [Proton Mail Bridge](README.md#proton-mail-bridge).

### Changed

- `update_draft` counts a new body as already signed only when it holds the signature block this server writes (with the current signature or the draft's own saved block), not any `-- ` line. See [Signature](README.md#signature).

### Fixed

- A download whose write fails on a file system without file ids (FAT/exFAT, some network shares) leaves the file and names it in `failed`, instead of saying nothing; the server never deletes a file it can't prove it created.
- `SMTP_SAVE_SENT=auto` recognises Proton Mail Bridge only by an IMAP ID name that starts with "proton" (any case, after leading spaces), not one that merely contains it.
- `send_email` and `send_draft` report an SMTP failure after the message data was handed over (a timeout or a dropped connection before the server's reply) as "unknown whether it was sent", with advice to check Sent before retrying, instead of a plain error that invites a second send.
- `get_email`, `get_draft` and `update_draft` refuse a message over 50 MiB, fetching at most that much of it; a reply's quote reads at most the first 2 MiB of the original (marked `[quoted text truncated]` when there is more). `unseen_only` must be `true` or `false`.
- Smaller fixes from the backlog's reviews: a failed STARTTLS certificate check names `IMAP_TLS_REJECT_UNAUTHORIZED` / `SMTP_TLS_REJECT_UNAUTHORIZED`; an attachment's result gives `attached_as` (its real name) when it was named by a case variant or a short name; `update_draft` keeps an image only for a `cid:` link in `src=`, `href=` or CSS `url()` (inside comments too, since Outlook shows what its conditional comments hold); `save-password.ps1` prints UTF-8; a moved `ATTACHMENT_DIR` gets advice naming it; `send_email` and `send_draft` results' `accepted` and `rejected` are documented.

## [2.0.1] - 2026-12-12

PR [#12](https://github.com/WebSpiderCA/imap-email-mcp/pull/12); tag [`v2.0.1`](https://github.com/WebSpiderCA/imap-email-mcp/tree/v2.0.1).

**Compatibility:** no tool, argument or setting was renamed or removed; arguments that must be text and were given
as something else are now refused (below).

### Fixed

- `search_emails` refuses a `subject`, `from`, `to` or `body` given as anything but text (an object, array, number or boolean), instead of ignoring it and listing every message; a null or blank one is still ignored. (In 2.0.1 `unseen_only` and `limit` were still read loosely; since 2.1.0 `unseen_only` must be `true` or `false`.)

### Security

- `body`, `html`, `subject`, `to`, `cc` and `bcc` must be text. Before, an object such as `{ "path": "..." }` passed as `body` made nodemailer read that local file into the draft or the sent email, so a prompt injection could leak any file the server can read. nodemailer's file and URL access is now also turned off for every message the server builds or sends.

## [2.0.0] - 2026-12-11

PR [#1](https://github.com/WebSpiderCA/imap-email-mcp/pull/1); tag [`v2.0.0`](https://github.com/WebSpiderCA/imap-email-mcp/tree/v2.0.0).

**Compatibility:** the first release of this fork, a rewrite of
[jdickey1/imap-email-mcp](https://github.com/jdickey1/imap-email-mcp) 1.0. Against 1.0, `send_email` and
`delete_email` changed (below) and Node.js 20+ is required; every 1.0 tool is still there.

### Breaking

- `send_email` is hidden unless `ALLOW_SEND=true`.
- `delete_email` moves to Trash instead of purging.
- Node.js 20+ is required.

### Added

- Threaded replies (`reply_to_uid`), `move_email`, `mark_email`, Sent-folder copies.
- `get_email` returns long bodies in windows (`max_chars`, 100 to 100,000; `offset` for the text and `html_offset` for the HTML, each with its `*_next_offset`, and `*_past_end` when an offset is at or past the end) and HTML only on request.

### Changed

- Dependencies: `imap-simple`/`imap` (unmaintained) replaced by `imapflow`; nodemailer 6 → 10 (clears 20+ advisories). `npm audit` is clean.

### Fixed

- `update_draft` saves the new draft before removing the old one, and keeps fields you leave out.
- Gmail and `.`-separated servers work: folder paths and Drafts/Sent/Trash come from the server, not hard-coded names.
- `list_emails` fetches only the messages it returns; filters combine.
- A server refusal of SEARCH is reported as an error, not as "no messages"; a malformed `Date:` header no longer breaks listings; numeric settings are validated at startup.

### Security

- UIDs are validated, so `1:*` can no longer flag or delete a whole folder.
- Deleting, moving or replacing one message never purges other messages marked deleted (UID EXPUNGE where the server supports it; otherwise the original is only flagged).
- Headers are encoded by nodemailer: no header injection, non-ASCII subjects display correctly.

[2.2.0]: https://github.com/WebSpiderCA/imap-email-mcp/compare/v2.1.1...v2.2.0
[2.1.1]: https://github.com/WebSpiderCA/imap-email-mcp/compare/v2.1.0...v2.1.1
[2.1.0]: https://github.com/WebSpiderCA/imap-email-mcp/compare/v2.0.1...v2.1.0
[2.0.1]: https://github.com/WebSpiderCA/imap-email-mcp/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/WebSpiderCA/imap-email-mcp/releases/tag/v2.0.0
