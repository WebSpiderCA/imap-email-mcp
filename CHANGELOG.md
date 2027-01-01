# Changelog

What changed in each release of this fork, newest first. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Each version is tagged (`v2.1.1`, …) on `main`.

Each release starts with what it means for an existing setup (whether any tool, argument, result, setting or entry
point was renamed, removed or changed meaning), then its changes by kind. In the
releases up to 2.3.1, a link into the README is to the README of that time: open it from the release's tag.
Up to 2.1.1 these notes were the README's "What changed" sections; each tag up to `v2.1.1` still has them there. The
releases before 2.3.0 were rewritten in this layout during 2.3, with every fact kept; each tag keeps the text it was
cut with.

## [3.1.1] - 2027-01-01

PR [#157](https://github.com/WebSpiderCA/imap-email-mcp/pull/157), merging [#151](https://github.com/WebSpiderCA/imap-email-mcp/pull/151) to [#156](https://github.com/WebSpiderCA/imap-email-mcp/pull/156) (B115, B118 to B124, B126, B129, B131, B134 to B136, B138 and B139); tag [`v3.1.1`](https://github.com/WebSpiderCA/imap-email-mcp/tree/v3.1.1).

Fixes only, for faults that a second review of 3.1.0 and new tests of every tool found. Update if other people share folders with you, or if the assistant may move, delete or send email. Smaller faults that are left are planned for 3.1.2.

**To update,** put the new address in your MCP client's configuration in place of the one for 3.1.0, and restart the client. The package, `@webspiderca/imap-email-mcp`,
isn't on npm yet, so the address is that of the GitHub Release:
`https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.1.1/webspiderca-imap-email-mcp-3.1.1.tgz`

**Compatibility:** no tool, argument, setting or result field was renamed or removed. What an existing setup may notice, all of it below:

- A control character or a line break at the edge of an entry of `MOVE_TARGETS` stops the start, and double quotes around an entry are no longer part of the name.
- Some calls that used to say that all went well are errors now, or say what may not have been done: for an email that is gone by then, a connection that is lost, or a folder that was made anew.
- A reply's `answered` can also be `may be set: <why>`.
- `create_folder` refuses a path that could be in two places, and `update_draft` a draft whose Reply-To it would have cut.
- With several accounts, one without a `SEND_LIMIT` counts for another one with the same login.

### Fixed

- **Mail could land in folders that others share,** when the mail server lists them among your own and their common name has an accent (`Équipe/`): drafts, sent copies and deleted emails went into the shared Drafts, Sent and Trash. On a server
  that puts a prefix such as `INBOX.` before your own folders, such shared folders were missing. A prefix with an accent in it works too now. (B115)
- **An email of your own could be deleted for good in place of a shared one:** a shared folder that can't be opened had the short name of one of your own, and that one was used. So it was when the mail server refused to say whether the shared one is there. (B115)
- Where the shared folders' name starts with the separator (`/public/Team`), your own `public/Team` was listed twice, and was opened for both. The name that shared folders are under (`shared` for `shared/`) is no longer listed as a folder of your own. (B115)
- Where the mail server keeps your own folders under more than one prefix, only those under the first were listed, or the others were listed as shared. Where it lists only some of the shared folders with your own, the rest was
  missing. (B115, B139)
- `all_folders` searched a Trash or Spam folder that the server marks as something else too. (B115)
- When a shared folder is gone by the time a reply is sent, the email with that number in your own folder of the same name is no longer marked as answered. (B115)
- `list_folders` with `counts` says when a folder isn't there any more, and never gives one folder the numbers of another, or numbers that came before a refusal. After the mail server asked to wait, no other folder is counted, and
  no folder is opened for its keywords. A connection that the server closes fails the call, instead of giving a list without counts. (B120)
- **An email that is gone just before it is copied, moved or deleted is no longer called copied or moved.** Mail servers answer `OK` for it, and nothing may be in the other folder. The result now says so, and where to look. `mark_email` says it too, and `not_checked` has the emails that it couldn't look up again. Without MOVE and UIDPLUS, nothing is removed when nothing shows that the copy was made. (B124, B139)
- **Deleting for good or moving one email could remove others too,** those that another program had flagged as deleted, when the mail server stopped offering UIDPLUS at that moment. The command for a whole folder is never sent now. (B139)
- An email that is gone just before it is deleted for good is an error, and no longer `deleted: true`: it may be in another folder. (B139)
- **A second Trash or Spam folder is protected like the first:** `create_folder` made folders inside such a Trash, also one that is inside Spam, and `copy_email` copied into such a folder, and on Gmail out of it. (B122, B124)
- **The mail server asks to wait and then closes the connection:** every tool says so now, and no longer only "Connection not available". When only the last part of a change wasn't done for it, the result says that too. (B124, B139)
- When the connection is lost while a folder is made or one email is marked, the error says that it may have been done, and that doing it again is safe. (B139)
- `create_folder` uses the separator of the place where the folder goes, and makes `Archive.Notes` there when `Archive.` is another prefix of your own folders, in any letter case. It refuses a path that could be in two places, and half of a character. A folder whose name
  starts with a backslash can be made and opened. (B122)
- `copy_email` no longer takes a folder for another whose name differs only in capitals, when the mail server lists both. After a broken answer it says that the copy may be there. (B124)
- `MOVE_TARGETS`: a control character or a line break at the edge of an entry stops the start, instead of being cut off. An entry in double quotes is taken as it is, for a name with a comma in it or a space at its end. The description of
  `mark_email` names the labels that can be added on Gmail. (B123)
- The live smoke test (`npm run smoke`, for those who work on this server) no longer takes someone's answer to one of its emails for its own, sends a draft only when it goes to the account alone, prints no words of an error, and finds a move that only
  copied. (B138)
- **A folder that is made anew while a tool reads it** can give its old numbers to other emails. `list_emails`, `search_emails`, `get_thread` and `get_email` with a Message-ID could then show one email for another. They stop now, and say to call again. (B117, B119, B126, B139)
- An email that is gone before it is read is no longer counted in `total_matches` or by `sender_stats`, and isn't listed with an empty preview. (B118, B139)
- `sender_stats`: `newest` is the mail server's date, never the sender's own, and the latest when an email is in several folders. An answer without the search's result is an error, and no empty folder; one that the server cut short sets `scan_limit_reached`. The domain of an address such as `<a@[IPv6:…]>` is read right. (B118)
- `get_email` with a Message-ID finds an email whose ID looks like an encoded word (`=?UTF-8?…`), names a folder that was searched only in part, and says why a folder couldn't be searched. (B119, B139)
- **`check_account`** no longer says that all is well when the connection is lost while it asks for the space, and says when the server refused or asked to wait. It gives a limit of 0, names a folder from a setting as the server has it, and says so when the server for sending has no login. No login is sent after the time limit, and `STARTTLS` has no more time than that either. Every folder is tried, also one that no setting names. (B131, B139)
- **A mail server that searches or gives only a part of a large folder at a time:** the rest is asked for too, and when that can't be done the tool says so. `new_only` with `mark_checked` could mark emails as checked that were never listed. (B118, B139)
- `search_emails` with `all_folders`: when the mail server asks to wait, it isn't asked for the same in another way, and the folder is named as not searched. (B126, B139)
- `update_draft` gives no `new_uid` when Drafts was made anew meanwhile: the number could be the old draft's. (B126)
- `get_email` says when the mail server gave no source for an email, and no longer that there is no such email. (B119)
- **The connection is lost while a draft is saved:** `create_draft` and `update_draft` say that the draft may be there, and to look before saving it again. It was only "Connection not available", and a second try made a second draft. (B139)
- **A reply's `answered`** no longer says `set` for an original that is gone, nor that the server refused when the connection was lost: `may be set: <why>`. It reads the mark back, too. `send_draft` also finds an original whose Message-ID looks like an encoded word (`=?UTF-8?…`), also when `update_draft` has changed the reply. (B139)
- `update_draft` refuses a draft whose Reply-To has a name without an address, or that has two of them, instead of dropping one without a word. (B121)
- A recipient's name in quotes that has an address in it is written as you gave it: `"Copy of SALES@example.com <sales@example.com>"` lost its capitals. (B121)
- `EMAIL_FROM` takes a name with `<` and `>` in quotes, which stopped the start, and keeps a quote mark that belongs to the name. (B121)
- **`SEND_AS`:** `unanswered` leaves out what you sent from an address with an accent in its domain. A stored draft keeps the capitals of its sender. (B134)
- **`SEND_LIMIT`:** the hour runs from when the mail server took the email, so no more than the limit go out in any hour. An account without a limit counts for another one with the same login, and two logins that differ only in capitals are two. (B135)
- **The audit log** names the folder of a sent draft, and a new folder as it was made, with double spaces. An email that was changed only in part, was refused for one recipient, or whose copy for Sent wasn't saved is `partial`, and so is a reply whose original wasn't marked. A group without members is no recipient. (B136)

## [3.1.0] - 2026-12-31

PR [#150](https://github.com/WebSpiderCA/imap-email-mcp/pull/150), merging [#125](https://github.com/WebSpiderCA/imap-email-mcp/pull/125) to [#148](https://github.com/WebSpiderCA/imap-email-mcp/pull/148) (B75 to B90 and B103 to B110) and [#149](https://github.com/WebSpiderCA/imap-email-mcp/pull/149) (smaller fixes); tag [`v3.1.0`](https://github.com/WebSpiderCA/imap-email-mcp/tree/v3.1.0).

New tools, more kinds of email and attachments that the assistant can read, sending from another address of yours, a limit on sending, an audit log, and an installer for Claude Desktop.

**To update,** put the new address in your MCP client's configuration in place of the one for 3.0.2, and restart the client. The package, `@webspiderca/imap-email-mcp`,
isn't on npm yet, so the address is that of the GitHub Release:
`https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.1.0/webspiderca-imap-email-mcp-3.1.0.tgz`

**Compatibility:** no tool, argument, setting or result field was renamed or removed. What an existing setup will notice:

- With `ALLOW_SEND=true`, at most 30 emails in an hour are sent. `SEND_LIMIT` changes that.
- Without `IMAP_TOOLS`, five more tools are listed: `sender_stats`, `check_account`, `create_folder`, `copy_email`, and with `ATTACHMENT_DIR` `save_email`, without it `download_attachment`. The list of tools is about 60% longer, which takes
  [more tokens](docs/guide/saving-tokens.md#the-list-of-tools). With `IMAP_TOOLS=read` or `organise`, the new tools of that group are there too.
- `all_folders` no longer searches folders that others share with you, unless `shared_folders: true` is given.
- Some malformed recipients that used to be repaired are refused, and `EMAIL_FROM` is read as strictly (Changed below).
- Results have more in them, such as `authentication` and `bulk`, and `previews: false` reads a few headers for that. A bounce's report no longer counts as an attachment, and an email that only carries
  another one has that one's text.
- A reply to a subject with `AW:`, `SV:` or `Antw:` gets no `Re:` in front of it, and a forward of one with `WG:` no `Fwd:`.

### Added

- **How many emails are in each folder.** `list_folders` with `counts: true` gives `messages` and `unseen` for each folder that can be opened, without opening it, or says why it couldn't be counted. It works for one account or all. Without it, nothing changes. (B75)
- **Folders that aren't your own:** those that another user shares with you, and shared or public ones. `list_folders` marks them with `owner`. On a mail server that puts a prefix such as `INBOX.` before your own folders they
  weren't listed and couldn't be opened; now every tool takes their path. `search_emails` with `all_folders` and the new `shared_folders: true` searches them too. (B109)
- **Who an email is really from.** `get_email` and `get_thread` give your mail server's SPF, DKIM and DMARC results (`authentication`), its spam score (`spam`), and whether a reply or unsubscribing goes to another domain than
  From's. A sender can write the same headers, so they count only where your mail server must have written them. The new settings `AUTHSERV_ID` and `SPAM_HEADERS` say which are its own when they stand elsewhere. (B76)
- **Read an email by its Message-ID.** `get_email` takes `message_id` in place of `uid` and `folder`, and finds the email also after it was moved. When several have the ID, the one that arrived first is read. (B77)
- **Who sends you the most mail.** The new tool `sender_stats` counts the emails of each address or domain, in a folder or in all, and between two dates. It reads only the headers. It is in the `read` group. (B78)
- **Keywords:** marks of your own, such as `$todo`. `mark_email` adds and removes them, `list_emails` and `search_emails` find email with or without them, and `list_folders` says which there are. On Gmail, which keeps
  none, the same arguments use its labels. (B79)
- **New tool: `create_folder`** makes a folder, or on Gmail a label. It is in the `organise` group, so a setup with `IMAP_TOOLS=organise` has it too. No tool renames or deletes a folder. (B80)
- **`MOVE_TARGETS`** names the only folders that emails may be moved to, for each account. Without it, every folder is allowed, as before. (B105)
- **New tool: `copy_email`** copies one email, or up to 200, to another folder. The original stays as it is. On Gmail it adds a label. `MOVE_TARGETS` counts for it too. (B108)
- **No `Re: AW:` any more:** a reply to a subject with `AW:`, `SV:` or `Antw:` keeps it as it is, as does a forward of one with `WG:`. `get_thread` finds conversations with `WG:` in the subject too, and `trim` cuts nothing from such a forward. (B106)
- **The texts of a whole list in one call:** `list_emails` and `search_emails` take `include_text: true`, as `get_thread` does. The texts are trimmed unless you give `trim: false`, and together have at most `MAX_BODY_CHARS` characters. (B81)
- **Look at an attached image.** `download_attachment` with `index` and `inline: true` gives a PNG, JPEG, GIF or WebP of at most 5 MiB to the assistant, and saves nothing. It needs no `ATTACHMENT_DIR`, so the tool is
  now listed without it too, for what it gives without saving; `IMAP_TOOLS` can leave it out. (B82)
- **Read an attached text.** `download_attachment` with `index` and `as_text: true` gives the text of a plain text, CSV or Markdown file, without saving it. The new setting `PDF_TEXT=true` lets it read PDFs too, their first 200 pages. A
  program of its own reads them, without your passwords and files. This brings one new package, `unpdf`. (B83)
- **New tool: `save_email`** saves a whole email as an `.eml` file in `received/`, as the mail server has it, with its attachments. It needs `ATTACHMENT_DIR`, and has the same rules and limits as `download_attachment`. (B107)
- **New tool: `check_account`** says whether an account works: the login, how long it took and how it is encrypted, the folders used for drafts, sent email and Trash, and how much space is used. Where sending is on, it tries the SMTP login too, without sending anything. It is in the `read` group. (B86)
- **Newsletters and automatic mail are marked** in lists, conversations and `get_email`, with `bulk: "newsletter"` or `"automated"`, by the headers that `hide_automated` goes by (but `Auto-Submitted: no` gives no mark). `get_email` also gives the sender's unsubscribe addresses. The server never uses them. (B84)
- **Bounces, encrypted mail and forwarded emails are read for what they are.** `delivery_status` says which address a bounce is about and why, `encrypted` that an email can't be read here, and an email that only carries another one shows that one's text. A bounce's report no longer counts as an attachment. (B85)
- **Sending from another address of yours.** `SEND_AS` lists them, and `send_email`, `create_draft` and `update_draft` then take `from`, one of these. Any other is refused. With `REPLY_FROM_ALIAS=true` a reply is from the address that the email came to. Without `SEND_AS`, every email is from `EMAIL_FROM`, as before. (B90)
- **At most 30 emails in an hour** are sent for an account that may send, so that an assistant that goes wrong can't send without end. `SEND_LIMIT` sets another number, and `0` takes the limit away. This changes what an existing setup with `ALLOW_SEND=true` can do. (B87)
- **An audit log.** With `AUDIT_LOG_DIR`, every call that changes the mailbox or sends leaves one line of JSON: when, which tool, which folders and email numbers, how many recipients, and how it ended. `move_email`, `mark_email` and `delete_email` then take a `reason` for it. It has no addresses, subjects or texts. (B88)
- **An installer for Claude Desktop.** Each release has a file ending in `.mcpb`. Claude Desktop opens it and asks for the server, the login and the password in a form, so nobody has to install Node.js or edit a settings file. (B110)

### Changed

- **`all_folders` searches only your own folders.** On a mail server that lists shared folders among your own, they used to be searched as well: `shared_folders: true` does that now, and `shared_folders_skipped` says how many
  were left out. Such a folder is also never taken for your Trash, Drafts or Sent, unless a setting names it. (B109)
- **Newer packages:** `nodemailer` 11, `markdown-it` 15.2, and the latest `mailparser`, `imapflow` and `@modelcontextprotocol/sdk`. The server has one copy of `nodemailer` instead of two. (B103)
- **Fewer malformed recipients are guessed at.** `to`, `cc` and `bcc` refuse some entries that they used to repair: a name with an `@` and no quotes (`Ann @ Work <ann@example.com>`), text after
  an address, the same address twice in one entry, a comment that isn't closed, and a single quote before the address (`Ann 'ann@example.com`). The error names the entry, and nothing is saved or sent.
  A name that only repeats the address in other letters (`Ann@Example.com <ann@example.com>`) is still taken. (B103)
- **`EMAIL_FROM` is read as strictly.** With text after the address or a comment that isn't closed, it holds no address: a server with `ALLOW_SEND` then stops at the start and says so. Write it as
  `Your Name <you@example.com>`. A name with an `@` in it still works there. (B103)
- **A reply to an address that no email can go to is refused,** such as `bob@x.com@y.com` in a malformed original: give `to`, `cc` and `bcc` yourself. (B103)
- **An attachment without a name** has an ending in a forward, by its type: `attachment-0.pdf`, or `attachment-0.bin` instead of `attachment-0` for `application/octet-stream`. (B103)
- **Markdown is read closer to its standard** in rare cases, such as a `>` that is indented by four blanks. (B103)

### Fixed

- **`update_draft` lost a Reply-To that it couldn't read,** such as `Desk <desk@example..com>`, without a word. It refuses such a draft now, and leaves it as it is. (B103)
- **A stored draft with a single quote before an address,** such as `Ann 'ann@example.com`, was sent to `'ann@example.com`, another address. `send_draft` and `update_draft` refuse it now, and name it. (B103)

## [3.0.2] - 2026-12-29

PR [#124](https://github.com/WebSpiderCA/imap-email-mcp/pull/124), merging [#122](https://github.com/WebSpiderCA/imap-email-mcp/pull/122) (B111, B112, B113, B114) and [#123](https://github.com/WebSpiderCA/imap-email-mcp/pull/123) (smaller fixes); tag [`v3.0.2`](https://github.com/WebSpiderCA/imap-email-mcp/tree/v3.0.2).

Fixes only, for faults that a review of 3.0.1 found. Most of them are in the older releases too.

**To update,** put the new address in your MCP client's configuration in place of the one for 3.0.1, and restart the client. The package, `@webspiderca/imap-email-mcp`,
isn't on npm yet, so the address is that of the GitHub Release:
`https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.0.2/webspiderca-imap-email-mcp-3.0.2.tgz`

**Compatibility:** nothing else to change in an existing setup. No tool, argument, setting or result field was renamed or removed.
A reply to all is refused for some malformed emails that used to get one (Changed below), and `flags` of `mark_email` can be `null` (Fixed below).

### Changed

- **A reply that would leave someone out is refused.** When the original's recipients are written wrong, as in `To: Ann <ann@example.com> Bob <bob@example.com>`
  without a comma, `reply_all` wrote to Ann only and didn't say so. Now `send_email` and `create_draft` name the address that would be left out, and nothing is sent or
  saved: give `to` or `cc` yourself. The same goes for a Reply-To or From written that way. (B112)

### Fixed

- **An email is no longer copied twice when Microsoft 365 asks to wait.** The server waited as long as it was asked to, up to 2.5 minutes, before it answered. A client that
  gave up before then never read "do not retry", and a second `move_email` made a second copy. The tools that change or send email now wait for no more than 5 seconds on a connection. (B111)
- **A reply no longer goes to a made-up address.** For a name without an address, such as `Bob`, some mail servers give `Bob@missing_domain`, which a reply to all wrote to. (B112)
- **A search of all folders no longer misses an email that has just arrived in a second folder.** Its place in the list was that of the older copy, which could be past `limit`. (B113)
- **`mark_email` no longer fails after the email was marked.** When the mail server marks an email but then doesn't give its flags, `flags` is `null` and the new field `flags_error` says why. (B114)
- **Smaller ones.** A name in double quotes can go over two lines in `to`, `cc` and `bcc`. `get_email` and `get_draft` give the date when an empty `Date` header comes before the real one.
  A picture in very long HTML is marked `[left out]`, as elsewhere. When the mail server asks to wait during a move of many emails, `source_message` says to try the others again in a few
  minutes.

## [3.0.1] - 2026-12-28

PR [#121](https://github.com/WebSpiderCA/imap-email-mcp/pull/121), merging [#111](https://github.com/WebSpiderCA/imap-email-mcp/pull/111) (B96, B97), [#112](https://github.com/WebSpiderCA/imap-email-mcp/pull/112) (B98, B99), [#113](https://github.com/WebSpiderCA/imap-email-mcp/pull/113) (B100), [#114](https://github.com/WebSpiderCA/imap-email-mcp/pull/114) (B101) and [#120](https://github.com/WebSpiderCA/imap-email-mcp/pull/120) (B102); tag [`v3.0.1`](https://github.com/WebSpiderCA/imap-email-mcp/tree/v3.0.1).

Newer dependencies, and fixes from the first tests on a real Gmail mailbox. The fixes that apply to older versions are in
[2.3.2](https://github.com/WebSpiderCA/imap-email-mcp/releases/tag/v2.3.2), [2.2.1](https://github.com/WebSpiderCA/imap-email-mcp/releases/tag/v2.2.1), [2.1.2](https://github.com/WebSpiderCA/imap-email-mcp/releases/tag/v2.1.2) and [2.0.2](https://github.com/WebSpiderCA/imap-email-mcp/releases/tag/v2.0.2) too.
Those four are tagged on branches of their own, and each one's notes are with its release.

**To update,** put the new address in your MCP client's configuration in place of the one for 3.0.0, and restart the client. The package, `@webspiderca/imap-email-mcp`,
isn't on npm yet, so the address is that of the GitHub Release:
`https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.0.1/webspiderca-imap-email-mcp-3.0.1.tgz`

**Compatibility:** nothing else to change in an existing setup. No tool, argument, setting or result field was renamed or removed.
On Gmail, `list_emails` with `hide_automated` can give `scanned` in place of `total_matches` (Fixed below). `send_draft` and `update_draft` refuse some stored drafts that they used to take (Changed below).

### Changed

- **A recipient that can be read in two ways is no longer guessed at in a stored draft or a received email.** Examples are
  `Ann @ Work <ann@example.com>` without quotes around the name, a name that is another email address, also without quotes,
  and two addresses without a comma between them. `send_draft` and `update_draft` then say which recipient can't be read, and
  nothing is sent or changed: give `update_draft` that field again. `get_email` and `get_draft` show such an entry as one text
  in quotes. Drafts that this server wrote aren't affected, since it puts such names in quotes, and neither is whom a reply goes to.
  This comes from `mailparser`, which reads addresses with `nodemailer` 11 now. A new install of 3.0.0 may do the same already,
  because it takes the newest `mailparser` 3.

### Fixed

- **`hide_automated` and `HIDE_AUTOMATED` work on Gmail.** There, every list and search of a folder with them failed with "The server
  refused to search", and a search with `all_folders` found nothing and named them all in `folders_failed`, in all releases since 2.3.0: Gmail can't
  search for the headers that mark automated mail. The server now reads those headers itself on Gmail, and hides the same emails as
  elsewhere. When over 2,000 emails would need checking, it may check only a part of them (at most 4,000). The result then has `scanned` in place of
  `total_matches`, `automated_hidden` counts only the emails checked, and with `new_only` a mark can move to the last email checked. Other mail
  servers are asked as before.
- **On Gmail, `permanent: true` really deletes.** `delete_email` said that the email was deleted for good, but it was still in All Mail: when an
  email is removed from a folder there, Gmail only takes the label off. Now the server moves it to Trash first and removes it there, so it is gone from every
  folder. An email that was already in Trash was, and is, deleted for good. If you deleted emails in this way before, search All Mail for them.
- **When the mail server refuses something, the error says why.** It used to be only `Command failed`, or `Server refused to save the
draft` without a reason. Now the mail server's own words follow, as in `(the server said "Over quota")`, in the errors and in the results that
  report a refusal (`source_message`, `old_draft`, `draft`, `sent_copy`, `answered`); `mark_email` has a new field, `reason`, for the first refusal that came with any. When Gmail refuses
  a read, the error says that reading again works if another program moved or deleted an email at that moment. A password
  in those words is replaced, as in a refused login. See [Troubleshooting](docs/guide/troubleshooting.md#the-mail-server-refused-something).
- **Newsletters have a preview.** An HTML email that starts with more than 4 KB of styles had an empty one. When the first 4 KB of
  HTML hold no text, up to 32 KB are read now, also when the mail server sent less than it was asked for. The invisible characters that pad many newsletters (`&zwnj;`, soft hyphens) are left out
  of every preview, so they no longer take its 160 characters.

- **A connection lost while an email is moved is no longer called a refusal.** When the copy was made already, `move_email`, `delete_email` and
  `send_draft` said that the server refused to flag the original. They say now that it may still be there; don't try again.
- **`send_draft` and `update_draft` know a draft that gets another UID meanwhile.** One could send a draft while the other replaced it.
- **A mail server that asks to wait is no longer said to have refused.** Microsoft 365 does so when commands come too fast. The error, also for
  a login, says to try again in a few minutes. With `uids` the call stops there, and the rest are in `not_attempted`.
- **A login that Gmail's sending server refuses says that an app password is needed,** as a refused login for reading does.
- **More recipients that can't be right are refused, and more that are right are taken.** Refused: an address without a domain (`Bob <bob>`), two
  addresses with blanks at the `@`, and a group without a name. Taken: a name with a quoted address in it (`Ann "ann@x.com" Lee <ann@x.com>`).
  `update_draft` keeps a group that names no one (`undisclosed-recipients:;`), which it dropped next to addresses.
- **The results of a draft and a send have limits too,** as a list has: 100 addresses and 100 files, with the number of the others in fields such as
  `accepted_not_listed` and `kept_attachments_not_listed`. A very long subject, Message-ID or sender is cut in them. `download_attachment` lists at most 200 attachments and counts the rest.
- **`send_draft` answers in time when the mail server is silent after the send.** It could wait 5 minutes; it is `IMAP_CONNECTION_TIMEOUT`
  (15 seconds) now, and longer for a large message.
- **The cells of a table are no longer run together.** In an email with only HTML, the cells 12 and 34 were read as `1234`. Each row is
  a line now, with a space between its cells; in a quote and a forward too.
- **A picture written into the text no longer hides the words after it.** Some emails have a picture as a long `data:` address in
  their text or HTML, which used up what `get_email`, a preview or a quote shows. `[left out]` stands in its place now. An update of a draft keeps it.
- **An invitation keeps what makes it one** when it is forwarded, or in a draft that is updated: its `method`, without which a mail program doesn't offer
  to accept it.
- **`from_changed` is there for a draft without a sender too,** with `from: null`.
- **A header over 1 MiB gives an error that says what to do,** for `send_draft`, `create_draft` and `update_draft` too.
- **`MAX_RECEIVED_BYTES` holds for two servers in one process that have the same `ATTACHMENT_DIR`,** also when they save at the same
  time. (Two accounts can't have the same one.)
- **The state folder is kept clean.** A lock that a process ended in the middle of making is removed by the next mark. A damaged `state.json` over
  16 MiB isn't copied: the mark fails and says so.
- **A forward that Gmail or Thunderbird saved as a draft gets your signature** when `update_draft` gives it a new body that
  keeps the forwarded text. The signature of the forwarded email's sender was taken for yours, so yours was left out. It goes under your own words now,
  above the forwarded text; `create_draft` and `send_email` do the same with a forwarded text in `body`. After a change of `SIGNATURE_FILE`,
  an edit of the forwarded text no longer adds a second one. A signature in the forwarded text is never taken for
  the draft's, also when it is the same as yours.

### Security

- **`npm audit` finds nothing where the server is installed.** 3.0.0 showed 5 high findings there, all from `domutils`
  under `mailparser` and `htmlparser2`. `mailparser` goes to 3.15.15, which has the fixed `domutils` inside it, and
  `htmlparser2` is no longer installed with the server: the check for HTML that is nested too deeply now uses the parser inside
  `mailparser`, the same version as before. `mailparser` is therefore asked for in that exact version, so a fix in it
  reaches you with a release of this server. The `overrides` entry is gone from `package.json`.
- **`nodemailer`, which sends the emails, goes to 10.6.11**, the newest 10.x. A recipient that can't be read is refused as before; for some,
  the error names the whole entry instead of one address in it.
- **The mail server is told only this server's name and version again.** From 2.14 on, `imapflow` adds the operating system and
  its version to the IMAP ID, and an install of an earlier release can have such an `imapflow`. Both are left out now, and `imapflow`
  goes to 2.15.2, so that the tests run with it.

## [3.0.0] - 2026-12-24

PR [#109](https://github.com/WebSpiderCA/imap-email-mcp/pull/109), merging [#39](https://github.com/WebSpiderCA/imap-email-mcp/pull/39) to [#102](https://github.com/WebSpiderCA/imap-email-mcp/pull/102) (B27 to B95, and the fixes for what they found), [#103](https://github.com/WebSpiderCA/imap-email-mcp/pull/103) (leftover nits), [#104](https://github.com/WebSpiderCA/imap-email-mcp/pull/104) (the README and the references), [#105](https://github.com/WebSpiderCA/imap-email-mcp/pull/105) and [#107](https://github.com/WebSpiderCA/imap-email-mcp/pull/107) (fixes from the 3.0 audit), [#108](https://github.com/WebSpiderCA/imap-email-mcp/pull/108) (2.3.1's changelog), and [#110](https://github.com/WebSpiderCA/imap-email-mcp/pull/110) (a release on GitHub, not on npm); tag [`v3.0.0`](https://github.com/WebSpiderCA/imap-email-mcp/tree/v3.0.0).

**Compatibility:** no tool, argument, result field or setting was renamed or removed. Four things can stop an existing
setup from starting (Breaking below): a client config that names `src/index.js`, a Node.js older than 22.18, a
setting or a state folder that the server used to accept and now refuses, saying which, and sending turned on without an address to send from. Some arguments that used to be
guessed at or ignored are now errors, and nothing is changed then: a recipient that can't be read, `include_html`, `seen`, `flagged` and `permanent`
with anything but `true` or `false`, and dates before 1900. Results have more in them: `structuredContent` on four
tools, `not_updated` for one `uid` too, `disconnect` after a send, a draft's `bcc` and what became of its other text part,
`html_skipped` and `has_html` for HTML that isn't in the text, `attachments_not_listed` for a very long list, and, with
several accounts, `scanned` in more cases.
With several accounts, `unanswered` and the check before a reply now count all your accounts' addresses as yours. Code
that embeds the server must import from `dist/lib/` instead of `src/lib/`; type declarations are there too.

### Breaking

- **`package.json`'s name is now `@webspiderca/imap-email-mcp`.** It used to be `imap-email-mcp`, which on npm is the
  original project. This fork isn't on npm yet: that is planned for 3.1, and a package of the new name on npm before then
  isn't from here. MCP clients can start 3.0.0 from its GitHub Release with
  `npx -y --allow-remote=root https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.0.0/webspiderca-imap-email-mcp-3.0.0.tgz`
  (see [Quick start](README.md#quick-start)). The address names one version, so nothing updates itself; [Getting
  started](docs/guide/getting-started.md#what-to-do-next) says how to change to a new one. If you run a clone, the new name
  changes nothing for you. If your client runs `npx -y github:WebSpiderCA/imap-email-mcp`, change it to the line above:
  the `github:` form still works with npm 10 and 11, but it now downloads the development tools and builds the server before
  the first start, which can take longer than a client waits. npm 12 refuses packages from Git (`EALLOWGIT`). The command is still `imap-email-mcp`, and saved passwords, settings and
  state files keep working.
- **The entry point is now `dist/index.js`**, built by `npm install` (or `npm run build`) from `src/`, which is TypeScript
  now; the move itself changed nothing in what the server does. An MCP client config that runs
  `node /path/to/imap-email-mcp/src/index.js` must change to `node /path/to/imap-email-mcp/dist/index.js` (see [Run it
  from a copy of the code](docs/guide/getting-started.md#run-it-from-a-copy-of-the-code)); `package.json`'s `main` and `bin` point there, and the package ships `dist/`, not
  `src/`.
- **Node.js 22.18 or later** (`engines` `>=22.18.0`), the first Node 22 release that runs TypeScript without a flag.
- **A setting whose value isn't one it takes stops the server at startup**, naming the setting and the values it takes,
  where the server used to guess. `IMAP_TLS`, `SMTP_SECURE`, `IMAP_TLS_REJECT_UNAUTHORIZED` and
  `SMTP_TLS_REJECT_UNAUTHORIZED` take `true`, or exactly `false`: `False`, `no` or `0` used to leave them on without a
  word. `ALLOW_SEND` and `ALLOW_PERMANENT_DELETE` take `true`, `yes`, `on` or `1`, or `false`, `no`, `off` or `0`:
  anything else used to count as off. Ports, timeouts and the other numbers are digits only: `0x10` and `1e3` used to be read as 16 and 1000. A port is at most
  65535 and a timeout at most 2147483647: a longer one used to end every connection at once. No value changes its meaning; the server either reads it as before or
  doesn't start. A blank setting counts as not set, now also a user name, a folder,
  `EMAIL_FROM` and `SMTP_SAVE_SENT` of only spaces; a blank `IMAP_CONNECTION_TIMEOUT` now does too, so it no
  longer hides a set `IMAP_AUTH_TIMEOUT`. See [How to give a
  setting](docs/reference/configuration.md#how-to-give-a-setting).
- **`ALLOW_SEND` needs an address to send from.** With a login that isn't an address (`jsmith`), or an `EMAIL_FROM` that is
  only a name, and `ALLOW_SEND=true`, the server doesn't start, and says so: set `EMAIL_FROM` to an address, such as
  `Your Name <you@example.com>`. `send_email` used to send such an email without a sender (see Fixed).
- **On Windows a path needs its drive.** `/mail/signature.txt` used to be taken from the drive of the folder that the client
  started the server in, so it could be another file on another day. Write `C:/mail/signature.txt`. This holds for
  `SIGNATURE_FILE`, `ATTACHMENT_DIR`, `IMAP_STATE_DIR` and `IMAP_ACCOUNTS_FILE`.
- **`IMAP_STATE_DIR` can't be in the `received/` or `outbox/` of an `ATTACHMENT_DIR`,** where a saved attachment could be
  taken for the marks. Choose another folder; the marks start anew there.
- **On Linux and macOS an `IMAP_STATE_DIR` that doesn't exist yet can stop the server at startup.** The nearest folder
  above it that exists, and every folder above that, must be yours (or root's) and writable only by its owner. 2.3.0
  already asks that of an `IMAP_STATE_DIR` that exists, and of the accounts file. Run `chmod go-w` on the folder at
  fault, or choose a place only you can write; for a folder directly in `/tmp`, make it yourself first (`mkdir -m 700`).
  A path through a symlink whose target is missing stops it too. See [New mail since the last
  check](docs/reference/configuration.md#new-mail-since-the-last-check).

### Added

- **A Claude Code plugin**, in [`plugin/`](plugin/README.md), with this repository as its marketplace. It asks for the
  settings in a form (the name of a saved credential, never a password), starts the server from the release of its own version, and
  brings a skill with rules for handling email safely. Sending, permanent delete and attachments stay off until you turn
  them on. See [its README](plugin/README.md).
- **Structured results** for `list_emails`, `search_emails`, `list_drafts` and `get_thread`: each has an `outputSchema` in
  the tool list and returns its result as `structuredContent` too, in every form (one account, several, and
  `format: "compact"`). The text is unchanged, and an error is text only. A client that gives the model both copies spends
  about twice the tokens on such a result. The tool list is larger, mostly for the schemas: about 34,600
  characters with the default settings, where 2.3.0 had 28,500 (see [Saving
  tokens](docs/guide/saving-tokens.md#the-list-of-tools)).
- **A log**, off by default. `IMAP_LOG_FILE` names a file that gets one line per tool call, send, delete, refused login
  and connection error; `IMAP_LOG_LEVEL` (`error`, `warn`, `info`, `debug`) sets how much, and puts the same lines on
  stderr. No password, no argument of a call and no email content is logged; `IMAP_LOG_CONTENT=true` lets the content
  in, and errors' text, which can quote an argument: for debugging, with a warning at startup. On Linux and macOS the
  file is your user's only; on Windows its folder decides. It is renamed to `<name>.1` at 10 MiB. Without these settings
  nothing changes on stderr. See [Logging](docs/reference/configuration.md#logging).
- **Markdown bodies**: `body_format: "markdown"` on `create_draft`, `update_draft` and `send_email` makes a proper HTML
  part from the body and keeps readable plain text beside it, each link as `text (url)`. Raw HTML is shown as text,
  links go only to `http:`, `https:` and `mailto:`, and an image becomes a link. The default, `"text"`, sends what it
  always has. A new dependency, `markdown-it`, does the rendering. See [Markdown](docs/reference/tool-behaviour.md#markdown).
- **A [user guide](docs/guide/index.md)** in `docs/guide/`: [getting started](docs/guide/getting-started.md) with Claude
  Code, Claude Desktop, Cursor or another client, and the settings for each [mail provider](docs/guide/providers.md),
  from the providers' own pages. The table of providers is corrected with it: Outlook.com and Microsoft 365 no
  longer take a password for IMAP, so they don't work with this server, and iCloud sends through port 587. Five more
  pages: [Security](docs/guide/security.md), with what each setting opens, what none prevents, and settings for a job
  that runs without you; [Several accounts](docs/guide/several-accounts.md) from start to finish, with the memory
  measured; [Texts for the AI](docs/guide/for-the-ai.md), rules to paste into `CLAUDE.md` or a system prompt;
  [Recipes](docs/guide/recipes.md), six jobs with their settings and prompts; and [Saving
  tokens](docs/guide/saving-tokens.md), with measured sizes (`npm run docs:sizes` makes them again).
- **A tool reference**, [docs/reference/tools.md](docs/reference/tools.md): every tool with its arguments, their limits
  and defaults, the fields of its results, what it may change, and the setting each part needs. It is written from the
  tool definitions, and CI fails when it is out of date.
- **[Troubleshooting](docs/guide/troubleshooting.md) and an [FAQ](docs/guide/faq.md)** in `docs/guide/`. Troubleshooting
  moved there from the README, and now has every message that stops the server at startup and the common ones after that,
  quoted as they are printed so that a search finds them.
- **Releases that can be checked.** GitHub Actions builds, tests and packs each release from its tag. The GitHub Release
  holds the tarball, which is what the documents' lines start, and an SPDX list of its dependencies. The tarball is attested, and so is the list, as a
  statement about the tarball. See [Checking a release](docs/guide/checking-a-release.md).
- **A security policy, a guide for contributors and an architecture document:** [SECURITY.md](SECURITY.md) (which
  versions are supported, how to report a vulnerability privately), [CONTRIBUTING.md](CONTRIBUTING.md), and
  [docs/architecture.md](docs/architecture.md) with the threat model: each attack, what stops it and the test that shows
  it, then what isn't covered.

### Changed

- **A new `body` for a draft removes its old HTML.** `update_draft` with `body` alone used to change only the plain text.
  The HTML, which most mail programs show, kept the old text, also in a forward whose HTML this server had made. The draft
  is now plain text, without the images that were embedded in the HTML, and the result says so (`html`,
  `removed_images`). To keep a draft formatted, give `body_format: "markdown"` or `html` with the new `body`. In the same
  way, `html` alone now has the plain text made from it. See [Changing a draft's
  text](docs/reference/tool-behaviour.md#changing-a-drafts-text).
- **The README is short, and new.** Every setting is now described in [docs/reference/configuration.md](docs/reference/configuration.md), and the
  rules behind the tools in [docs/reference/tool-behaviour.md](docs/reference/tool-behaviour.md). The lines for `claude mcp add`
  give `ALLOW_SEND=false` and `ALLOW_PERMANENT_DELETE=false`, so that a project folder's settings can't turn them on.
- **The server is called "IMAP Email MCP Server (Enterprise Fork)"**: in the startup message on stderr, and as the
  `title` a client may show. The `name` a client is given is still `imap-email-mcp`.
- **With several accounts, mail from any of your accounts' addresses counts as yours**, in `unanswered: true` and in the
  check that a reply goes to the newest message. A reply you sent from another of your accounts used to be listed as
  unanswered, and used to block a reply to the message before it. The search names only the account's own addresses, so
  by itself the server tells no mail server another account's address: it checks the From of the messages found, up to
  2,000 a call, and past that gives `scanned` instead of `total_matches`, as `has_attachment` does. Who a reply goes to is
  unchanged: `reply_all` still keeps your other address in To or Cc, where the recipients and their mail servers see it.
  With one account nothing changes. See [Unanswered mail and safe replies](docs/reference/configuration.md#unanswered-mail-and-safe-replies).
- **`get_email`'s `include_html` must be `true` or `false`**, as every other flag. The text `"true"` used to work, and so
  did `"false"`, which gave the HTML too; both are now an error.
- **`since_date` and `before_date` take dates from 1900-01-01 on.** An earlier year is an error; `0050-01-01` used to be
  read as 1950.
- **`mark_email` with one `uid` says when the server refused a change**: `not_updated: [uid]`, as with `uids`, next to the
  flags as they are now. The refusal used to show only in the flags.
- **`mark_email`'s `seen` and `flagged` and `delete_email`'s `permanent` must be `true` or `false`**, as every other
  flag. Anything else used to count as not given: `mark_email` with `flagged: true` and `seen: "true"` changed only the
  flag, and `delete_email` with `permanent: "true"` moved the email to Trash. Both are now an error, and nothing is
  changed.
- **The tools' arguments state their largest value** where only the check knew it: 4294967295 for a UID and 1000000000 for
  `offset` and `html_offset`. What is accepted is unchanged.
- **A certificate refused with TLS from the start is explained.** With `IMAP_TLS` or `SMTP_SECURE` on (the default), the
  error was Node's alone, such as `self-signed certificate`. It now says that the server's certificate was refused, why,
  and that the password was not sent, and names `IMAP_TLS_REJECT_UNAUTHORIZED` or `SMTP_TLS_REJECT_UNAUTHORIZED` for a
  certificate you trust, as the error for STARTTLS already did. What is refused has not changed.

### Fixed

- **A certificate refused in a STARTTLS that isn't required** (`IMAP_REQUIRE_TLS=false`, `SMTP_REQUIRE_TLS=false`) **is explained
  too,** with the setting for one that you trust. The error was Node's alone.
- Windows: `save-password.ps1` looks again, and saves again if need be, when Windows doesn't have the password it just saved.
  That can happen while another program deletes one.
- **A comma missing between two recipients no longer loses the second,** also when that one has no domain: of
  `Ann <ann@example.com> Bob <bob>` only Ann was read, with Bob in the name. It is refused now, as in a stored draft.
- **A double quote that is out of place no longer loses a recipient.** Of
  `5" pipes <ann@example.com>, 6" pipes <bob@example.com>` only Bob was read, with Ann in his name. Such a `to`, `cc` or
  `bcc` is refused now, also when only one address is in it, and `update_draft` and `send_draft` refuse a stored draft with
  one until you give that field again. A name with a quote in it is written `"5\" pipes" <bob@example.com>`.
- The descriptions of `move_email`, `delete_email`, `update_draft` and `send_draft` say that the original may still be there: after
  a lost connection that isn't known, as the result says.
- **A recipient that can't be read is refused, not left out.** In `to`, `cc` and `bcc`, two addresses with only a space or a
  line break between them, or a name without an address, were dropped, and the email went to the others with `sent: true`.
  A line break now separates addresses as a comma does. Anything else that can't be read stops the call: nothing is saved or
  sent, and the error names it. `create_draft` and `update_draft` now answer with `to`, `cc` and `bcc` as saved, where
  `create_draft` repeated what was asked for and no result showed Bcc. A draft that a mail program saved with such a
  recipient isn't sent either, and `update_draft` asks for that field again. In 2.3.0 too. See [Moving, deleting and sending
  drafts](docs/reference/tool-behaviour.md#moving-deleting-and-sending-drafts).
- **`send_email` answers in time when the IMAP server is silent after the send.** Saving the copy in Sent waited up to 5
  minutes, but many clients give up after 60 seconds: an email that had gone out looked like a failure, and a second try
  sent it again. A server that stops answering then now has 15 seconds (`IMAP_CONNECTION_TIMEOUT`), and longer for a large
  message; the result has `sent: true`, and `sent_copy` says that the copy may be missing. The tools' descriptions now say that a
  call without an answer may have sent the email. In 2.3.0 too.
- **`send_email` no longer sends an email without a sender.** With a login that isn't an address and no `EMAIL_FROM`, it sent
  the email without a From and said `sent: true`; the reader saw no sender, and no refusal could come back. It is now
  refused, as `send_draft` always did. `create_draft` and `update_draft` say `no_from` when the draft has no sender. In 2.3.0 too.
- **`update_draft` no longer makes a sent draft look unsent.** For a draft that was sent, or may have been, and is still in
  Drafts, a call that changes nothing is refused: it made a new draft that `send_draft` sent again. With a change, the
  result says so (`sent_before`). A draft that is being sent can't be changed meanwhile. In 2.3.0 too.
- **`update_draft` says when it changes the sender.** A draft saved by a mail program from another of your addresses gets
  `EMAIL_FROM`, as before, and the result now has `from_changed`. In 2.3.0 too.
- **`send_draft` leaves out a mail program's own notes in the draft.** Thunderbird and Outlook write headers into a draft for
  themselves, such as `Fcc`, `X-Identity-Key` and `X-Unsent`, and one can name your account at your mail server. They no
  longer go out, nor into the copy in Sent. In 2.3.0 too.
- **`send_email` and `send_draft` say "unknown whether it was sent" when the sending server's answers are out of step.** A
  server that answered one command twice made an email that had arrived look refused. In 2.3.0 too.
- **The line above a quote ("… wrote:") stays one short line,** whatever the sender wrote as a name. In 2.3.0 too.
- **An error that ends the server is printed without passwords, and is in the log** (`fatal_error`). Node printed it by itself,
  with whatever the mail server had answered. No such error with a password in it is known. A client that closes only the
  server's output now ends it quietly, as one that closes its input does. In 2.3.0 too.
- **A folder that doesn't exist, and a mail server that refuses to save an email, are named in the error.** It was only
  `Command failed`. In 2.3.0 too. See [Troubleshooting](docs/guide/troubleshooting.md#a-folder-cant-be-opened).
- **An email with only HTML and an attachment or an embedded image is no longer read as empty.** `get_email`, `get_draft`
  and `get_thread` with `include_text` gave `text: ""` for such an email, as for many invoices and newsletters. They now give
  the HTML's text. `get_thread` says `has_html: true` for an email that has HTML and no text. In 2.3.0 too;
  fixed in 2.3.1.
- **One email can no longer make a list too long to use.** A very long subject or address list was shown whole in every
  list with that email, also with `format: "compact"`. A list now shows at most 500 characters of a subject and 20
  addresses, `get_email` and `get_draft` 2,000 characters, 100 addresses and 100 attachments, and each says how many it
  leaves out. In 2.3.0 too. See [Listing and
  searching](docs/reference/tool-behaviour.md#listing-and-searching).
- **`move_email` and `delete_email` with one `uid` no longer say that nothing changed when the connection was lost**, nor
  does `delete_email` with `permanent: true`. The server may have copied, moved or deleted the email before that, so a retry could make a second copy. The error now says that its
  state is unknown and to check both folders, as with `uids`. In 2.3.0 too.
- **In a read across accounts, a mail server that keeps sending without ever answering no longer holds up the other
  accounts for ever.** Its account fails after 10 minutes, or after `IMAP_SOCKET_TIMEOUT` when that is longer. In 2.3.0
  too. See [Reading several accounts in one
  call](docs/reference/configuration.md#reading-several-accounts-in-one-call).
- **An email that repeats its From or Reply-To header shows all of them** in `get_email` and `get_draft`, as lists and
  replies already used them. Only the first was shown. In 2.3.0 too.
- **`all_folders` leaves out Trash when `IMAP_TRASH_FOLDER` names it without the server's prefix** or in another letter
  case. Deleting took such a name, but searching found the deleted mail. In 2.3.0 too.
- **Downloads made at the same time stay under `MAX_RECEIVED_BYTES` together.** Each used to count only its own files. In
  2.3.0 too.
- **An email with over 1,000 parts, or over 1 MiB of headers, gives an error that says what still works.** It was only
  `Max allowed child nodes exceeded`, or the like.
- **`get_email` and `get_draft` no longer make up a date.** For a Date header that isn't a date they gave the time of the
  call, so an old or forged email looked as if it had just been sent. They now give the header's text, as the listings do.
  In 2.3.0 too.
- **A password an SMTP server echoes when it refuses a message no longer reaches the error.** `send_email` and
  `send_draft` replaced it only in a refused login's error. A server that put it in another refusal (of its greeting, a
  sender, a recipient or the message) had its whole reply shown. The error now has `[password]` in its place.
- **Server processes sharing one `IMAP_STATE_DIR` no longer lose each other's marks.** When two marked mail checked at
  the same moment, the later one could write over the earlier one, and the next check then passed over mail or listed it
  again. A mark now takes a lock in the folder (`state.lock`), waiting for it at most 5 seconds, and fails, saying
  nothing was marked, when it can't have it. On Windows a mark also waits while another program has `state.json` open,
  where it used to fail at once. Two servers that give different mailboxes the same account name, as servers with one
  account each do (`default`), no longer replace each other's marks, which made the next check a first one and passed over
  new mail. An account that you move to another mail server starts anew, as before. The file's format is unchanged. Every process must be this version, and network drives aren't covered. See [New mail
  since the last check](docs/reference/configuration.md#new-mail-since-the-last-check). In 2.3.0 too.
- **`get_email` and `get_draft` show every recipient when a message repeats its To, Cc or Bcc header.** Such a field was
  left out of the result, so a sender could hide recipients from the reader by writing the header twice. The addresses
  of every such header are now shown, in the message's order. In 2.3.0 too.
- **`send_draft` never sends the same draft twice when it couldn't be removed from Drafts.** After a send, the draft stays
  in Drafts when the server refuses to flag it, or Drafts can't be reopened or its UIDVALIDITY changed. A second
  `send_draft` then sent it again: only the first result's "do not retry" stood in the way. The server now remembers such
  a draft by its content and its UID and refuses it, saying when it was sent, until the server restarts; an edited draft
  can be sent. A draft still being sent, or whose send ended "unknown whether it was sent", is now refused by its content
  too, so also when a UIDVALIDITY change gave it another UID. Two accounts whose `IMAP_HOST` or `IMAP_USER` differ only in
  letter case count as one mailbox in all of this. In 2.3.0 too.
- **After the SMTP server has accepted a message, `send_email` and `send_draft` always return `sent: true`.** A few
  failures after the send (an error without any value, an IMAP connection that couldn't be closed) could make the call
  fail although the mail had gone out. They are now in the result; `disconnect: "failed: <why>"` is new, and is there only
  when the connection couldn't be closed. In 2.3.0 too.
- **`SIGNATURE_FILE` can't be a file in an attachment folder by way of a hard link**, or by a path that leads elsewhere by
  the time it is checked: the file compared is the one that was read.
- **Linux: a stored password that isn't UTF-8 is refused at startup**, as on Windows and macOS. It used to be sent with
  its bad characters replaced, so the login failed. A command ended by a signal is no longer reported as having taken
  longer than 30 seconds.
- **`download_attachment` lists the files it saved when a later save fails unexpectedly**, with the error on that
  attachment's own entry. The whole call used to fail.
- **`send_email` and `send_draft` say that neither the password nor the message was sent when the STARTTLS handshake
  fails**, whatever the reason, not only for a refused certificate.
- A folder flagged `\Noselect` in another letter case is no longer listed as selectable, nor taken as Drafts, Sent or
  Trash. A preview leaves `&constructor;` and the like as written. An address group in a listing
  (`undisclosed-recipients`) has no empty `<>` after it, and a name holding an `@` can't be read back as an address.
- A few cases nothing is known to reach now fail safely: a Sent copy the IMAP server never took is reported as failed, one
  account's unreadable error no longer fails a read across accounts, a Windows download mark that can't be written leaves
  no empty one, and the checks of a UID list, a folder and an unfinished JSON text have no gaps.

### Security

- **The documents say that with `npx` the project folder decides too which program is started as the server,** and what to look
  for before you trust a folder. They recommend an installed copy, started by its full path, for jobs that nobody watches.
  The Claude Code plugin makes npm look in the plugin's own folder instead. See [A project folder can replace the
  server](docs/guide/security.md#a-project-folder-can-replace-the-server).
- **An email with HTML built for it could make the server stop answering, or end it,** when the email was read, quoted in a
  reply or forwarded. Fixed in 2.3.1 as well: everyone who uses 2.3.0 or earlier should update, because anyone who can send
  you an email could do this. HTML that is very large or very deeply nested is no longer turned into text: `html_skipped` in `get_email`,
  `get_draft` and `get_thread`, and a line in a quote or a forward, say so, and `include_html: true` still gives the HTML.
  Some plain texts and file names could hold the server up in the same way; that is fixed too. The text of ordinary mail
  is unchanged. A new dependency, `htmlparser2`, checks the HTML: the parser that `mailparser` already used, so nothing
  more is installed. See [The text of an email](docs/reference/tool-behaviour.md#the-text-of-an-email).
- **`risky: true` marks more types of files:** those of the lists that Microsoft and the browsers' makers publish which run
  code, change settings or lead elsewhere, such as `.website`, `.webloc`, `.rdp`, `.one`, `.mobileconfig`, `.diagcab` and
  Access databases. See [Saving attachments](docs/reference/configuration.md#saving-attachments).
- **A preview reads at most 4 KB of an email, also when the mail server sends more than it was asked for.** Such a server
  could make a list with a hostile email in it very slow. In 2.3.0 too; fixed in 2.3.1.
- **macOS: the program that marks a download as come from the internet no longer gets your password.**
  `download_attachment` starts `/usr/bin/xattr`, which was given the server's whole environment, `IMAP_PASSWORD`
  included. It now gets no variable whose name ends in `PASSWORD`, like the program that reads the credential store. In
  2.3.0 too.
- **This repository's `npm audit` findings of 2026-12-22 are cleared.** `hono` (through the MCP SDK) goes to 4.13.28.
  `domutils` (through `mailparser` and `htmlparser2`) goes to 4.1.2 with an `overrides` entry, since `mailparser` pins an
  `htmlparser2` that asks for the old one. The server calls none of the affected functions: `htmlparser2` calls
  `domutils` only in its feed reader, which nothing here uses, and the `hono` flaw is in its AWS Lambda adapters. npm
  ignores a dependency's `overrides`, so this reaches a clone of this repository only (next entry).
- **`npm audit` shows 5 high findings where the release's tarball is installed.** All five are one package, `domutils`,
  and the four that lead to it, this one included. HTML or a feed that is nested extremely deeply can make it very slow,
  run out of memory or fail; none of its advisories is about reading or leaking data. No test email reached that code,
  hostile ones among them; that doesn't prove that none can. The fix is waiting on
  [mailparser](https://github.com/nodemailer/mailparser/issues/490) and
  [html-to-text](https://github.com/html-to-text/node-html-to-text/issues/332). 3.0.1 is planned to settle it, by taking
  their fix or with another parser. [Checking a release](https://github.com/WebSpiderCA/imap-email-mcp/blob/v3.0.0/docs/guide/checking-a-release.md#what-npm-audit-shows)
  says how your own project can take the fixed version now.

## [2.3.1] - 2026-12-24

PR [#106](https://github.com/WebSpiderCA/imap-email-mcp/pull/106); tag [`v2.3.1`](https://github.com/WebSpiderCA/imap-email-mcp/tree/v2.3.1).

**Compatibility:** nothing to change in an existing setup, and Node.js 22 as before; update the clone and run
`npm install`. No tool, argument, setting or entry point was renamed, removed or changed meaning. Results have two new
optional fields: `html_skipped` (`get_email`, `get_draft`, `get_thread`) and `has_html` in `get_thread`, for HTML that
isn't in the text.

### Security

- **An email with HTML built for it could make the server stop answering, or end it,** when the email was read, quoted
  in a reply or forwarded. Everyone who uses 2.3.0 or earlier should update, because anyone who can send you an email
  could do this. HTML that is very large or very deeply nested is no longer turned into text: `html_skipped`, and a line
  in a quote or a forward, say so, and `include_html: true` still gives the HTML. Some plain texts and some attachments
  could hold up a reply, a forward or a download in the same way, and some HTML a listing's previews where the mail
  server sends more than it is asked for; that is fixed too. The text of ordinary mail is unchanged. See
  [The text of an email](README.md#available-tools).
- **`htmlparser2` is now named in `package.json`.** It was installed already, through `mailparser`: the server now uses it
  itself, to measure an email's HTML with the same parser that turns it into text. No package is added.
- **This repository's `npm audit` findings of 2026-12-22 are cleared.** `hono` (through the MCP SDK) goes to 4.13.28, and
  `domutils` (through `mailparser` and `htmlparser2`) to 4.1.2 with an `overrides` entry in `package.json`, since
  `mailparser` pins an `htmlparser2` that asks for the old one. The server calls none of the affected functions. npm
  ignores a dependency's `overrides`, so where this package is installed as one (`npx github:…` too), `npm audit` still
  shows `domutils`.

### Fixed

- **An email with only HTML and an attachment or an embedded image is no longer read as empty.** `get_email`,
  `get_draft` and `get_thread` with `include_text` gave `text: ""` for such an email, as for many invoices and
  newsletters. They now give the HTML's text. `get_thread` says `has_html: true` for an email that has HTML and no text.

## [2.3.0] - 2026-12-14

PR [#38](https://github.com/WebSpiderCA/imap-email-mcp/pull/38), merging [#27](https://github.com/WebSpiderCA/imap-email-mcp/pull/27)–[#35](https://github.com/WebSpiderCA/imap-email-mcp/pull/35) (B18 to B26), [#36](https://github.com/WebSpiderCA/imap-email-mcp/pull/36) (leftover nits) and [#37](https://github.com/WebSpiderCA/imap-email-mcp/pull/37) (the 2.3 security audit's fixes); tag [`v2.3.0`](https://github.com/WebSpiderCA/imap-email-mcp/tree/v2.3.0).

**Compatibility:** one change is breaking: the entry point moved to `src/index.js`, so an MCP client config that runs
`index.js` must change (below). Three behaviours of existing arguments changed: a reply (`reply_to_uid`) to a message
that isn't the latest in its conversation is refused unless `reply_to_latest: false`, and a sent reply flags its
original `\Answered`; with one account, an `account` argument other than `default` (or `"all"` or a list of it, for
the reads that take several) is now an error, where 2.2 ignored it. Results changed only at the edges: a reply's
result gains `reply_to_latest` (`create_draft`, `send_email`) and `answered` (`send_email`, `send_draft`),
`search_emails` with `all_folders` lists the copy of a Message-ID that arrived first, a Message-ID holding a format
character is no longer reported or used in a reply, and a refused IMAP or SMTP login's error names the account and
the server's text (Changed and Fixed below). Code
that embeds the server must change its imports: the root `server.js` and `credentials.js` are gone; `createServer` is
in `src/lib/server.js`, `loadConfig`, `validateConfig` and `prepareAttachments` are in `src/lib/config.js`, and
`resolvePasswords` is in `src/lib/credentials.js` (see [Development](README.md#development)). Every other existing
tool, argument, result and setting is unchanged, and the new ones are optional.

### Breaking

- **The entry point is now `src/index.js`.** An MCP client config that runs `node /path/to/imap-email-mcp/index.js`
  must change to `node /path/to/imap-email-mcp/src/index.js` (see [Quick Start](README.md#quick-start)); `package.json`'s
  `main` and `bin` point there, and the password scripts are in `scripts/`. The code moved into modules under
  `src/lib/` with no change to the tools, their results or errors; see [Development](README.md#development).

### Added

- **Several accounts in one server:** an accounts file (`IMAP_ACCOUNTS_FILE`, no passwords in it) or numbered
  variables (`IMAP_1_NAME`, … for 1 to 20), each account with its own servers, stored password and its own
  `ALLOW_SEND` and `ALLOW_PERMANENT_DELETE` (off unless it sets them), `ATTACHMENT_DIR` and `SIGNATURE_FILE`. Every
  tool then takes `account`; the single-account variables work as before, as account `default`. See
  [Several accounts](README.md#several-accounts).
- **Reading several accounts in one call:** `list_emails`, `search_emails` and `list_folders` take `account: "all"` or
  a list of names, giving `{ accounts: [...] }` with a failed account as `{ account, error }` (never empty) and at most
  100 messages in all. See [Several accounts](README.md#several-accounts).
- **New mail since the last check:** with `IMAP_STATE_DIR` set, `list_emails` takes `new_only: true` (only UIDs above
  the one stored for the account and folder; more than `limit` lists the oldest with `more_new: true`) and
  `mark_checked: true`. The state is a local `state.json` (owner-only on Linux and macOS; Windows ignores the
  modes) with no message content, subjects or addresses; nothing changes on the mail server. See [New mail since the last check](README.md#new-mail-since-the-last-check).
- **Ignoring automated senders:** a per-account `IGNORE_SENDERS` (From substrings such as `noreply@`) and
  `hide_automated: true` (list and bulk headers) leave such mail out of `list_emails` and `search_emails` in the
  server's search, counted in `ignored_hidden` and `automated_hidden`. See
  [Ignoring automated senders](README.md#ignoring-automated-senders).
- **Compact lists:** `format: "compact"` on `list_emails` and `search_emails` gives one tab-separated line per message,
  38% of the JSON's size for 20 messages and 37% for 100 (measured on ordinary mail). See [Compact lists](README.md#compact-lists).
- **Unanswered mail:** `unanswered: true` on `list_emails` and `search_emails` lists only mail without `\Answered`,
  not a draft and not from your own addresses. See
  [Unanswered mail and safe replies](README.md#unanswered-mail-and-safe-replies).
- **Trimmed reading:** `get_email` takes `trim: true`, cutting the trailing quote, Outlook header blocks, a signature
  or short sign-off and mobile footers from the text, counted in `trimmed`; inline quotes and forwards are kept and
  the HTML is never trimmed. See [Reading less](README.md#reading-less).
- **A conversation's text in one call:** `get_thread` takes `include_text: true`, each message's text trimmed unless
  `trim: false`, in one `MAX_BODY_CHARS` budget filled newest first (older ones past it `text_omitted: "result
limit"`, whatever their size). A synthetic 10-message Outlook conversation drops from 21,638 characters to 1,636.
  See [Reading less](README.md#reading-less).

### Changed

- **A reply to a message that isn't the latest in its conversation is refused:** `send_email` and `create_draft`
  with `reply_to_uid` refuse it when someone else wrote since, naming the newer message; `reply_to_latest: false`
  replies anyway. See [Unanswered mail and safe replies](README.md#unanswered-mail-and-safe-replies).
- **A sent reply flags its original `\Answered`** (`send_email` with `reply_to_uid`, and `send_draft`); the result's
  `answered` says `"set"` or why not, never an error after the send.
- **`search_emails` with `all_folders` lists the copy of a Message-ID that arrived first** (among the copies read),
  as `get_thread` does, so a later message reusing your message's ID no longer stands in for it. See
  [Listing and search](README.md#available-tools).
- **A refused login names the account and the server's reason:** `Login failed for account "<name>": <the server's
text>` instead of `Command failed`, adding for Gmail that it needs an app password; a password the server echoes
  (in any letter case) is replaced with `[password]`, in the error and in the connection log. See
  [Troubleshooting](README.md#troubleshooting).
- **A refused SMTP login says so the same way:** `Login failed for account "<name>" (SMTP): <the server's text>`, on
  one line, at most 300 characters, an echoed password replaced, instead of nodemailer's `Invalid login: <the
server's whole reply>` (2.3 audit). See [Troubleshooting](README.md#troubleshooting).
- **The reply-to-latest refusal says where a reply to the newer message would go** (its Reply-To, else its From,
  without your own addresses, and when that Reply-To differs from its From), labels that message's date, From and Subject as its sender's text (cut at 200 characters),
  and asks the client to confirm with the user, preferably with a draft, before replying to it: anyone who knows the
  conversation can send a "newer" message (2.3 audit). See
  [Unanswered mail and safe replies](README.md#unanswered-mail-and-safe-replies).
- **`mark_checked` is refused with `unseen_only`, `since_date`, `before_date` or `unanswered`:** the mark moves to the
  highest UID listed, so new mail the filter left out was passed over for good (2.3 audit). See
  [New mail since the last check](README.md#new-mail-since-the-last-check).

### Fixed

- A reply's In-Reply-To and References, and `get_thread`'s `message_id` and `in_reply_to`, leave out a Message-ID
  holding a format character (a bidi override or a zero-width character), as they leave out control characters.
- From the 2.3 security audit and code review:
  - Every listing keeps only the messages it asked the server for: an unsolicited FETCH during the command (another
    client flagging a newer message) was listed as an extra row and moved `new_only`'s mark past mail never shown,
    and a row without a UID could write a mark the next read called corrupt, emptying every account's marks. A mark
    the server gave no usable UID or UIDVALIDITY for is refused, nothing written.
  - In a read across accounts, an account whose server greets and then stops answering fails after its
    `IMAP_CONNECTION_TIMEOUT`, not after `IMAP_SOCKET_TIMEOUT` (5 minutes), so the accounts after it are still read.
    See [Several accounts](README.md#several-accounts).
  - A forward whose subject has a gateway's or a list's tag first (`[EXTERNAL] FW:`) is no longer trimmed. See
    [Reading less](README.md#reading-less).
  - In the reply check, a message that arrived in the same second as the original counts as newer when its UID in
    the same folder is higher; in another folder the reply goes ahead "not checked", saying why.
  - Compact lines drop format characters (bidi controls, zero-width characters) and make wide spaces one space, and a
    Date header that isn't a date is cut at 40 characters. See [Compact lists](README.md#compact-lists).
  - An `IGNORE_SENDERS` entry starting with a backslash stops the server at startup (the server refused every
    listing of that account).
  - The README no longer says two servers sharing `IMAP_STATE_DIR` can only repeat a message: one state folder is
    for one server process.

### Security

- Dependencies updated within their major versions: imapflow 2.12.4 (three regular expressions with a quadratic
  worst case replaced by linear scans), nodemailer 10.6.7 (an address with a second `@` after the mailbox names no
  recipient), mailparser 3.15.5, and smtp-server 3.21.12 for the tests.
- From the 2.3 security audit:
  - Trimming can no longer be made to hang the server: a sign-off pattern backtracked quadratically on a long run of
    spaces, so one stranger's message blocked every call for minutes; the sign-off and footer patterns run only on
    lines short enough to be one, the whole text is bounded, and no pattern has quantifiers that can match the same
    text.
  - On Linux and macOS the accounts file, and an existing `IMAP_STATE_DIR`, must be writable only by you (or root),
    as must every folder above them (and, when the path goes through a symlink, every folder holding a step of it), or
    the server doesn't start. The accounts file may not be inside any account's
    `ATTACHMENT_DIR`, and it is never attached. See [Several accounts](README.md#several-accounts).
  - The credential reader's child gets no variable whose name ends in `PASSWORD`: the numbered accounts' plain
    passwords reached it. A refused login's error also replaces the password as IMAP's LOGIN quotes it and as
    AUTHENTICATE sends it in base64, and the connection log replaces its one-line spelling too.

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

- From the 2.2 audit: a forward carries at most 100 attachments, counted from the message's structure before any is fetched (an original with thousands of tiny parts was fetched one part at a time); `forwarded_attachments` marks `risky: true` a type that runs code when opened, as `download_attachment` does; a forwarded `.eml` whose bytes 8-bit can't carry (a NUL, a bare CR, a line over 998 bytes) goes as `application/octet-stream` (base64) under its name (a bare LF stays 7bit or 8bit: the saved draft and Sent copy keep it, and sending makes it CRLF); the forwarded block's header lines turn control characters, line and paragraph separators and bidi controls into spaces. See [Available Tools](README.md#available-tools).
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
- Saving and attaching re-check the file at its real path against the open file, so a folder swapped for a junction is noticed and nothing is saved or attached (what this can miss is under [What is not covered](docs/architecture.md#what-is-not-covered)); tool errors no longer show absolute paths; `list_attachments` leaves out outbox files that can never be attached.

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
- `create_draft`, `update_draft` and `send_email` take `attachments`, the bare names of files in `ATTACHMENT_DIR/outbox/` (at most 10, the message at most 25 MiB); nothing outside `outbox/` can be attached, and a link, junction or hard-linked file is refused. `update_draft` now keeps a draft's attachments (2.0 dropped them) unless `attachments` replaces them. `body` and `html` must be text: before, a `body` given as `{ "path": ... }` made nodemailer read that file into the message. See [Attaching files](README.md#attachments).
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

[Unreleased]: https://github.com/WebSpiderCA/imap-email-mcp/compare/v3.1.1...HEAD
[3.1.1]: https://github.com/WebSpiderCA/imap-email-mcp/compare/v3.1.0...v3.1.1
[3.1.0]: https://github.com/WebSpiderCA/imap-email-mcp/compare/v3.0.2...v3.1.0
[3.0.2]: https://github.com/WebSpiderCA/imap-email-mcp/compare/v3.0.1...v3.0.2
[3.0.1]: https://github.com/WebSpiderCA/imap-email-mcp/compare/v3.0.0...v3.0.1
[3.0.0]: https://github.com/WebSpiderCA/imap-email-mcp/compare/v2.3.1...v3.0.0
[2.3.1]: https://github.com/WebSpiderCA/imap-email-mcp/compare/v2.3.0...v2.3.1
[2.3.0]: https://github.com/WebSpiderCA/imap-email-mcp/compare/v2.2.0...v2.3.0
[2.2.0]: https://github.com/WebSpiderCA/imap-email-mcp/compare/v2.1.1...v2.2.0
[2.1.1]: https://github.com/WebSpiderCA/imap-email-mcp/compare/v2.1.0...v2.1.1
[2.1.0]: https://github.com/WebSpiderCA/imap-email-mcp/compare/v2.0.1...v2.1.0
[2.0.1]: https://github.com/WebSpiderCA/imap-email-mcp/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/WebSpiderCA/imap-email-mcp/releases/tag/v2.0.0
