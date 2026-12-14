# Changelog

What changed in each release of this fork, newest first. Each version is tagged (`v2.1.1`, …) on `main`.
Links point into the [README](README.md). Up to 2.1.1 these notes were the README's "What changed" sections; each
tag up to `v2.1.1` still has them there.

## [2.2.0](https://github.com/drmadcow/imap-email-mcp/tree/v2.2.0) (2026-12-13, PRs [#18](https://github.com/drmadcow/imap-email-mcp/pull/18)–[#23](https://github.com/drmadcow/imap-email-mcp/pull/23) and [#24](https://github.com/drmadcow/imap-email-mcp/pull/24))

Forwarding, whole conversations, bulk delete and a shorter tool list, plus the items 2.1.1 left open. Nothing is
breaking: every new argument and setting is optional.

- New: `get_thread` returns the conversation a message is in, oldest first (at most 50, the newest with `truncated: true` and `total`), each message as `list_emails` shows it with its `folder`, `message_id` and `in_reply_to`. On Gmail it is one search by the thread ID in All Mail; elsewhere the message's folder, Sent and INBOX are searched by subject and by Message-ID, In-Reply-To, References and `X-Forwarded-Message-Id`, following every link, so a long Outlook conversation (each reply citing only its parent) is found whole, and only messages linked by message IDs are listed, never another conversation with the same subject. `links_not_followed: true` says a bound left some out. Nothing is marked read. See [Available Tools](README.md#available-tools).
- New: forwarding. `create_draft` and `send_email` take `forward_uid` (and `forward_folder`): your body and signature, then a "Forwarded message" block with the original's From, Date, Subject, To and Cc and its plain text (never its HTML), subject `Fwd: ...`, `to` required. The original's attachments come along (`include_attachments: false` leaves them out; at most 25 MiB with any `outbox/` files); the forward starts a new conversation and keeps the original's Message-ID in `X-Forwarded-Message-Id`. See [Available Tools](README.md#available-tools).
- New: `delete_email` takes `uids` (up to 200) and moves each to Trash, with each UID's outcome in the result, as `move_email` does. `permanent: true` still takes one `uid` only, and `uids` in the Trash folder itself are refused.
- New: `IMAP_TOOLS` exposes only the tools and groups you list (`read`, `organise`, `drafts`, `send`, `attachments`), so the tool list the client sends with every request is shorter (`IMAP_TOOLS=read` is about 9,400 characters against about 21,300 for the default). It only narrows what `ALLOW_SEND` and `ATTACHMENT_DIR` allow; a left-out tool fails with `Unknown tool`. See [Fewer tools, fewer tokens](README.md#fewer-tools-fewer-tokens).
- `search_emails` with `all_folders` gives each folder's newest matches by received date (`UID SORT` where the server offers SORT, else the matches' INTERNALDATE), so older mail moved into a folder no longer crowds out newer mail; a folder that couldn't be put in date order within the budget is taken newest by UID, as in 2.1, and listed in `folders_by_uid`. See [Available Tools](README.md#available-tools).
- A reply's quote is marked `[quoted text truncated]` only when the text itself was cut, not when a large attachment made the message long.
- At startup the passwords are read before `ATTACHMENT_DIR`'s `outbox/` and `received/` are created, so a startup that fails on its password or stored credential leaves no folders behind.
- "No one to reply to" suggests `reply_all: true` when the original's To or Cc has other people.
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
