# How the tools work

The rules behind the tools, for when a result isn't what you expected. The [tool reference](tools.md) lists every argument, its limits and the fields of the results. What a setting changes is in [Configuration](configuration.md).

- [Listing and searching](#listing-and-searching)
- [Conversations](#conversations)
- [Replies](#replies)
- [Forwards](#forwards)
- [Markdown](#markdown)
- [Many emails at once](#many-emails-at-once)
- [Moving, deleting and sending drafts](#moving-deleting-and-sending-drafts)

Three things hold for all of them:

- **An email is named by its UID,** one whole number. A range such as `1:*` is refused.
- **Reading marks nothing as read.** The folder is opened read-only.
- **With [several accounts](configuration.md#several-accounts),** every tool also needs `account`.

`list_emails`, `search_emails`, `list_drafts` and `get_thread` give their result twice: as JSON text, and as structured content (`structuredContent`, described by the tool's `outputSchema`) for clients that use it. [Saving tokens](../guide/saving-tokens.md#the-second-copy) says what that costs.

## Listing and searching

**One folder.** `list_emails` and `search_emails` look in `INBOX` unless another folder is named, and give the emails that arrived last, by UID. `total_matches` counts all that matched.

**Very long headers.** So that one email can't make a list too long to use, a list shows at most 500 characters of a subject, and at most 20 addresses of a From or a To. ` +7` after them says that there are 7 more. `get_email` and `get_draft` show up to 2,000 characters and 100 addresses, and up to 100 attachments: `attachments_not_listed` counts the others. The results of a draft and a send have the same limits: `kept_attachments_not_listed` and `removed_images_not_listed` count the files they leave out. `…` marks a cut in a text or a file name.

**Previews.** A preview has up to 160 characters. For it, at most 4 KB of the first text part of the email are read (plain text if there is one, else the HTML's text). When the first 4 KB of HTML hold no text, as in newsletters that start with their styles, up to 32 KB are read. It is the sender's text, like the rest of an email.

### Newsletters and automatic mail

An email that its own headers call bulk mail has `bulk` in the lists, in `get_email` and in `get_thread`. Ordinary mail doesn't have it.

- **`"newsletter"`** is mail to a list of people: the email has a `List-Unsubscribe` or `List-Id` header, or `Precedence: list`.
- **`"automated"`** is other mail that a machine sent: with an `Auto-Submitted` header other than `no`, or `Precedence: bulk` or `junk`.
- **In a compact list** it is a letter after the flags, `N` or `M`.

It is a signal, not a verdict. The sender writes these headers. Many receipts and parcel notices count as newsletters, and some bulk mail has none of the headers.
[`hide_automated`](configuration.md#ignoring-automated-senders) goes by the same headers, and hides both kinds. It also hides the rare email with `Auto-Submitted: no`, which has no mark.

**Unsubscribing.** `get_email` gives the addresses that the sender names for it, in `unsubscribe`: `https`, `mailto`, or both, the first of each. `one_click: true` means that a POST of `List-Unsubscribe=One-Click` to the `https` one is enough (RFC 8058). This server never opens or writes to them. For mail that you never asked for, don't use them either: it tells the sender that someone reads your address. Other kinds of address, and one of over 2,000 characters, are left out.

### Emails with attachments

An attachment is every part of an email that isn't its text. These parts aren't counted in `has_attachments`. `get_email` and `get_draft` list them with a mark, and they can still be saved by their `index`:

| Mark                    | What it is                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `embedded: true`        | An image that the HTML shows                                                                                      |
| `body_part: true`       | A further text or HTML part without a file name, such as a mailing list's footer. Its text is in the email's text |
| `signature: true`       | The signature of a signed email (S/MIME or PGP)                                                                   |
| `delivery_status: true` | The report in a bounce that a program can read. A forward carries it all the same                                 |

When the mail server doesn't give an email's structure, `has_attachments` is missing. `get_email` then lists what it finds in the email itself, without `index` and without these marks.

**Searching with `has_attachment`.** A mail server can't search for attachments. So the server checks the newest matches itself, at most 2,000 in a call. The result then has:

- `scanned`, how many were checked, in place of `total_matches`;
- `scan_limit_reached: true`, when it stopped at 2,000 before it had enough;
- `structure_unavailable`, how many emails came without a structure. They aren't listed, but may have an attachment.

### All folders

`all_folders: true` in `search_emails` searches up to 100 folders, `INBOX` first, without Trash and Junk (`folder_limit_reached: true` when there are more). Each folder gives its newest matches, up to `limit`. They are put together by the date they were received, and each has its `folder`. `total_matches` adds up all the folders. A folder that can't be searched is in `folders_failed`.

**Order.** The newest are found by the date received, not by UID, so old mail that was moved into a folder doesn't push out newer mail. The mail server sorts them when it offers that (`UID SORT`). If not, or for a folder of over 500,000 emails, this server asks for the dates of the matches. When those are too many, it takes the folder's newest by UID and names the folder in `folders_by_uid`: older mail can then be missing, or stand in for newer. "Too many" is:

- over 10,000 dates to fetch in a folder;
- with `has_attachment`, or [`hide_automated` on Gmail](configuration.md#ignoring-automated-senders), where the dates count against the 2,000 too: more matches than are left of them, or, in a folder with more than `limit` matches, no room left to check `limit` emails after the dates. What is left is then used to check that folder.

With either of them, the 2,000 are used up folder by folder. `folders_not_scanned` names the folders that weren't reached.

**Folders that aren't your own** are left out: those that another user shares with you, and shared or public ones. `shared_folders: true` searches them too, after your own, but not a Trash or Junk among them. When your mail server lists them among your own folders, `shared_folders_skipped` says how many of them it would have searched.

### Folders that aren't your own

`list_folders` ends with the folders outside your account that you may see. `owner` is `other_user` for one that another user shares with you, and `shared` for a shared or public one. Your own folders have no `owner`.

- Every tool that takes a folder takes theirs: give the `path` as it is listed. What you may do there is up to the mail server. When it refuses, the error has its words.
- An email that you delete there goes to your own Trash. Drafts and sent emails are saved in your own folders too, never in one of these, unless a setting such as `IMAP_SENT_FOLDER` names it.
- On a mail server that puts a prefix such as `INBOX.` before your own folders, one path can mean two: `shared.team`, and your own `INBOX.shared.team`, which may also be named without the prefix. Then that path is refused, and the shared folder has `selectable: false`. Give your own folder's whole path, or rename it. It is refused too when the shared folder can't be opened at all, but not when your own can't be. When the mail server refuses to say whether there is such a shared folder, nothing is done either.
- Some mail servers keep your own folders under more than one prefix. They are all listed as your own.

### How many emails are in each folder

`list_folders` with `counts: true` gives each folder that can be opened `messages`, all that are in it, and `unseen`, the unread ones. No folder is opened for it, and nothing changes. It works for all accounts in one call too.

- A folder that can't be counted has `counts_error` with the reason, and no numbers. That doesn't mean that it is empty. When the mail server asks to wait, the folders not counted yet all say so, and it isn't asked about them any more.
- Emails that another mail program has marked as deleted, but not removed yet, count too, as they do in `total_matches`.
- Many mail servers, such as Gmail and Dovecot, count all folders in one answer (`LIST-STATUS`). Others, and any folder left out of that answer, are asked for each folder, one after another, which takes longer in a mailbox with many folders.

### Copies of one email

An email can be in several folders, as with Gmail's labels. Copies with the same Message-ID, From, Subject and Date are listed once. `duplicates_skipped` counts the copies left out, while `total_matches` counts the email in each folder.

A sender can also reuse the Message-ID of another email, such as one that you sent. So **the copy that arrived first is the one listed,** and a later one never takes its place. A copy that differs in From, Subject or Date is listed as well, and all listed copies then have `duplicate_message_id: true`. "First" is among the emails read, which are each folder's newest up to `limit`. The email's place in the list is that of its newest copy, so one that has just arrived in a second folder stands near the top.

## One email by its Message-ID

Nearly every email has a Message-ID, such as `<abc@example.com>`, that stays the same when it is moved. `get_email` and `get_thread` give it as `message_id` (`get_thread` only when it is in angle brackets, as it should be), and `get_email` also takes it, in place of `uid` and `folder`. It finds the email in any folder that `all_folders` searches, at most 100: not in Trash, Junk or shared folders.

It always searches all of them. Anyone can send an email with an ID that another one has, so **the one that arrived first is read.** `also_in` lists up to 20 others, and `also_in_not_listed` counts more. `duplicate_message_id: true` says that one of them has another sender, subject or date.

**An earlier one may be missing** when the result has one of these. The error for an ID that isn't found says it too.

- `folders_failed`: these folders couldn't be searched, or the mail server searched only their newest emails (`MESSAGELIMIT`). Each has the reason.
- `folder_limit_reached: true`: there are more than 100 folders.
- `matches_not_checked`: a folder has over 1,000 emails with this ID or one that contains it. The first 1,000 that were put there are checked.

An ID with quotes, backslashes or letters outside ASCII, or with over 900 characters, can't be looked for. Use `uid` and `folder` for such an email.

## Who sends the most mail

`sender_stats` counts the emails of each sender in a folder, `INBOX` unless another is named, or in all that `all_folders` searches. `since_date` and `before_date` limit the days. `senders` lists the 50 with the most emails, each with `messages` and `newest`, when the newest arrived by the mail server's clock. Without that date `newest` is missing. `senders_not_listed` counts the other senders.

- **`group_by: "domain"`** counts by the part after the `@`, so `news@shop.example` and `info@shop.example` are one sender.
- **It reads at most 10,000 emails of each account, in each folder those that were added last first,** and with `all_folders` folder by folder. When there are more, the result has `scan_limit_reached: true`, and `scanned` in place of `total_matches`. `folders_not_scanned` names the folders that it didn't reach. Fewer days give the rest.
- **With `all_folders`,** copies of an email count once (`duplicates_skipped`), and a folder that couldn't be read is in `folders_failed`.
- **Hidden mail counts too:** `IGNORE_SENDERS` and `HIDE_AUTOMATED` hide nothing here.
- `no_sender` counts emails without an address in From. Anyone can write any address there, so a count is no proof of who sent the emails.

Only the headers are read. Nothing is marked as read, and nothing changes. On Gmail, 10,000 emails take about 17 seconds.

## Does the account work

`check_account` logs in and says what it found. With `account: "all"` it does so for each account. `ok: false` comes with `problems`, a list in words. A login that fails is in there too, and is no error of the call.

- **`imap`** has `login` (`accepted` or `failed`), `ms`, how long it took, and `encryption`: `tls_from_start`, `starttls` or `none`. `capabilities` lists what the mail server can do of the things that matter here, such as `MOVE` and `UIDPLUS`.
- **`folders`** names the folders used as `drafts`, `sent` and `trash`, or `null` when there is none. One that a setting names is looked for, too, and named as the mail server has it (`INBOX.Sent` for `Sent`).
- **`quota`** has `used_bytes`, `limit_bytes` and `used_percent`, when the mail server tells them. When it has them and doesn't tell them, `quota_unavailable` says why.
- **With `ALLOW_SEND`** it logs in to the SMTP server as well, and sends nothing. `smtp` has `login`, `ms` and `encryption` too. Its `login` can also be `not offered`: such a server takes email without one. `sent_copy` says what becomes of the copy of a sent email.

It reads no email, opens no folder and changes nothing. It shows no password, and not the name you log in with, unless the mail server's own words have it. A server that is silent for `IMAP_CONNECTION_TIMEOUT` (15 seconds) ends its part. After a refused login, correct the setting before you try again, since a mail server can lock an account after several.

## Keywords

A keyword is a mark of your own on an email, such as `$todo`. `mark_email` sets it with `add_keywords` and takes it away with `remove_keywords`, each a list of up to 20. Other mail programs see it too: Thunderbird shows some as tags.

- **Finding them:** `list_emails` and `search_emails` take `keywords`, for email with any of them, and `without_keywords`, for email with none of them. The `flags` of each email have its keywords, but for compact lists, which don't show them.
- **Which there are:** `list_folders` with `keywords: true` lists each folder's, as your mail server gives them. It opens up to 100 folders for that, and `keywords_error` says why one has none listed.
- **What one looks like** (not on Gmail)**:** no spaces, only plain English letters, digits and signs, and none of `( ) { % * ]`. Letter case doesn't count. `\Seen` and the like aren't keywords: use `seen` and `flagged`.
- **When your mail server doesn't keep them:** some take only a few, or none. Such a keyword is refused before anything is changed. If the mail server says yes and doesn't keep it, that is an error too, or with `uids` the email is in `not_updated`. With one `uid`, `keywords_added` and `keywords_removed` have the changes that were made; with `uids`, those asked for, made on the emails in `updated`.
- **`$Junk` and `$NotJunk`** mean something to many mail programs and spam filters.

**On Gmail they are labels,** since Gmail keeps no keywords. The same arguments add, remove and find labels, and a label may have spaces and any letters, but no quotes or backslashes. `keywords_as` in the result says which it was: `gmail_labels`, or `imap_keywords`.

- A label is a folder there, so an email with a new label is in that folder too. They aren't in `flags`. When you change labels with one `uid`, `labels` in the result lists all that the email has now; Gmail leaves out that of the folder it was read from. `list_folders` with `keywords: true` adds nothing, since the folders are the labels.
- `INBOX` and the folders under `[Gmail]` are refused, and so is taking away the label of the folder that the email is in. `move_email` does that. With [`MOVE_TARGETS`](configuration.md#where-mail-may-be-moved), only its labels can be added.
- Gmail's search takes a space, a hyphen and a slash in a label for the same. So `my-work` also finds `my work`.

## The text of an email

`get_email`, `get_draft`, and `get_thread`, `list_emails` and `search_emails` with `include_text` give an email's plain text. When it has only HTML, the text is made from that: each row of a table is a line, with a space between its cells, or a line break where a cell has paragraphs or other blocks in it.

A picture or another file written into the text or the HTML as a long `data:` address has `[left out]` in the place of its bytes.

HTML of over 524,288 characters (comments, style sheets and pasted pictures not counted), or with more than 25 quotes, lists, links and headings inside each other (fewer with very many lines in them), isn't turned into text: that could stop the server from answering for a long time. `html_skipped` then says why, next to the text there is. `get_email` with `include_html: true` gives the HTML itself; beside a plain text of over 524,288 characters, the HTML comes without that text in it and with its `cid:` links as they are. An ordinary email comes nowhere near these limits.

In a conversation, and in a list with `include_text`, `has_html: true` marks an email that has HTML but no text, for example one with only pictures.

`get_email` and `get_thread` also say what your mail server found out about the sender: [Who an email is really from](configuration.md#who-an-email-is-really-from).

### Bounces, encrypted mail and forwarded emails

Some emails need more than their text. `get_email` says so, and `include_text` too, but for `delivery_status`: a bounce's text nearly always has the same fields. Only the rare report for addresses outside ASCII (`message/global-delivery-status`) isn't in the text, and is an attachment to save.

- **`encrypted`** is `"smime"` or `"pgp"`. The server decrypts nothing: the text is missing, or is the encrypted one. Read such an email in your mail program.
- **`no_text`** says why there is no text, such as an email inside an S/MIME signature, also when it is the attached one, that this server doesn't open.
- **`body_from_attached_message: true`:** the email has no text of its own, only another email attached. The text is that one's, with its From, Subject, Date and addresses above it. When several are attached it is the first one's. The attachment is still listed. A reply still quotes nothing, and a forward carries the attachment.
- **`delivery_status`** is what a bounce says of each `recipient`, for the first 20: `action` (`failed`, `delayed`, `delivered` and so on), `status`, such as `5.1.1`, and `diagnostic`, the other server's words. Anyone can send an email that looks like a bounce.

## Conversations

`get_thread` gives the conversation that an email is in, the oldest first. It lists at most 50 emails: with more, the 50 newest, `truncated: true`, and their number in `total`. [Reading less](configuration.md#the-texts-of-a-conversation-or-a-list) says how to get their texts too.

**On Gmail** (`method: "gmail_thread_id"`) it asks for Gmail's own conversation, in All Mail. The UIDs and folders in the result are those of All Mail. If you start from an email in Spam or Trash, which All Mail leaves out, that email is listed from its own folder.

**Elsewhere** (`method: "headers"`), and on Gmail when All Mail is missing or gives nothing, it searches the email's own folder, Sent and `INBOX`. It looks for the same subject, without `Re:`, `Fwd:`, `Fw:`, `AW:`, `WG:`, `SV:` and `Antw:`, and for the IDs in Message-ID, In-Reply-To, References and X-Forwarded-Message-Id. It follows every ID it finds. So a long Outlook conversation, where each reply names only the one before, is found whole. **Only emails that are linked by an ID are listed,** never another conversation with the same subject.

`folders_searched` names the folders, and `folders_failed` those where a search failed.

**When emails may be missing,** the result has `links_not_followed: true`. That is so when one of these limits was reached:

- on Gmail: 1,000 emails in the conversation. The newest 1,000 are read.
- elsewhere: 500 IDs, 1,000 emails, 1,000 emails with the same subject in a folder, or 100 searches in a folder;
- an email with a longer list of References than its first ID and its newest 50;
- an ID that a search can't take: with a quote, a backslash or a letter outside ASCII, or over 900 characters.

An email in two folders is listed once, by its Message-ID, from the copy that arrived first. When a copy differs in From, Subject or Date, the listed one has `duplicate_message_id: true`, and the email you started from is listed too if it is the later copy. `message_id` and `in_reply_to` are the first ID of each line, of at most 900 bytes.

## Replies

With `reply_to_uid`, `create_draft` and `send_email` write a reply to that email, in the same conversation.

**Who gets it:**

- To is the original's Reply-To, or its From when it has none. When that Reply-To isn't the From, the result has `reply_to_differs`: the sender chose where your reply goes, so check it.
- `reply_all: true` adds the original's To to To, and its Cc to Cc.
- The account's own addresses are left out (those in `EMAIL_FROM`, `SEND_AS`, `SMTP_USER` and `IMAP_USER`), and each address is there once. The addresses of your other accounts stay.
- A `to` or `cc` that you give takes the place of that line. An empty one counts as not given.
- When only Cc is left, its first address moves to To.
- The addresses come from the original's address lines, never from its text or from a sender's name.
- When the original's recipients are written wrong, as in `To: Ann <ann@example.com> Bob <bob@example.com>` without a comma, a reply that would leave one of them out is refused. The error names the address: give `to` or `cc` with everyone who should get the reply. An address that stands where a name should, as in `ann@example.com <ann@example.org>`, counts as a name. A name without an address (`Bob`) is left out, since no email can reach it.

**The subject** gets `Re:` before it, unless it starts like a reply already: with `Re:`, German `AW:`, Nordic `SV:` or Dutch `Antw:`, in any letter case and also with a space before the colon. A reply to a forward, `WG: Budget`, is `Re: WG: Budget`.

**The quote.** The original's plain text stands below yours, with `On <date>, <sender> wrote:` above it and `> ` before each line. It has at most 50,000 characters, and `[quoted text truncated]` marks a cut. `[the original is HTML that could not be turned into text]` stands there for [HTML that isn't made into text](#the-text-of-an-email). With `html`, the same text is added there too, as text. The original's own HTML is never copied, so its images and scripts stay out of your mail. `quote_original: false` leaves the quote out.

**The conversation.** In-Reply-To names the original. References keeps the first ID of the conversation and the newest 19. An ID of over 900 bytes is left out, so that no line gets too long for a mail server.

A reply to an email that isn't the newest of its conversation [is refused](configuration.md#a-reply-to-an-email-that-isnt-the-newest), and a sent reply [marks its original as answered](configuration.md#the-original-is-marked-as-answered).

## Forwards

With `forward_uid`, and `forward_folder` when it isn't in `INBOX`, `create_draft` and `send_email` forward that email. You must give `to`: it is never taken from the original. A forward doesn't go together with the arguments of a reply.

**The subject** is the original's with `Fwd:` before it, unless it starts like a forward already: with `Fwd:`, `Fw:` or German `WG:`, in any letter case and also with a space before the colon. A forward of a reply, `AW: Budget`, is `Fwd: AW: Budget`. A `subject` that you give is taken as it is; an empty one counts as not given.

**The text** is yours, then your signature, then a line `---------- Forwarded message ----------` with the original's From, Date, Subject, To, Cc and plain text. That text isn't quoted, and has at most 50,000 characters; `[forwarded text truncated]` marks a cut, and the line for HTML that isn't made into text is the same as in a quote. If you give `html`, or the original has HTML, there is an HTML part too, with the same block as text. The original's HTML, images and scripts are never copied, and a line break or a hidden character in its headers becomes a space.

**The attachments** of the original come along, as `download_attachment` would save them, each with its name and type; an invitation (`text/calendar`) keeps its `method`, so it can still be accepted. They stand before any files from `outbox/`. `forwarded_attachments` lists them, with `risky: true` for a type that runs code: it goes out from your address, so check it. `include_attachments: false` leaves them out.

- At most 100 attachments, and 25 MiB for the whole email once it is encoded. Over either, nothing is saved or sent.
- An original of over 50 MiB is refused. So is one whose structure the mail server doesn't give, unless `include_attachments` is `false`.
- An attached email (`.eml`) that can't travel as it is, for example because of a line of over 998 bytes, goes as a plain file of the same name. In one that can, a line break that is only LF becomes CRLF when it is sent. The draft and the copy in Sent keep it.

**The conversation.** A forward starts a new one. The original's Message-ID is kept in the header X-Forwarded-Message-Id, so that `get_thread` can link the two. The people who get the forward see that header, and an ID can name the sender's mail server. Don't forward an email if that must stay private.

`update_draft` on a forward keeps its attachments and that header. A new `body` replaces the whole text, the forwarded part too, in the plain text and in the HTML (see [Changing a draft's text](#changing-a-drafts-text)). Reading the original doesn't mark it as read.

## Markdown

With `body_format: "markdown"`, `create_draft`, `update_draft` and `send_email` read `body` as Markdown. The email then has it twice: as HTML, and as plain text, which is the Markdown itself with each link as `text (address)`. You must give `body`, and can't give `html`. The default, `"text"`, sends the body as you typed it.

- **It knows** headings, lists, quotes, code, tables, emphasis and links. Each line break is kept. The HTML has no styles, classes or scripts, and HTML in the body is shown as text.
- **A link** goes only to an `http:`, `https:` or `mailto:` address. Another one is left as text, and so is an address that stands alone without `<` and `>`.
- **An image** becomes a link with its description, so opening the email loads nothing. One whose description has a link in it stays as typed.
- **Your signature, a quote and a forwarded text are never read as Markdown.** So the body stays as typed from the first line that is `-- ` or `---------- Forwarded message ----------` on, and in a quote at its very end (`… wrote:`, then lines with `>`). That is so wherever such a line comes from: a lone `-- ` in a code block too.
- **What only the plain text has:** a line that defines a link's address, `[1]: https://example.com "Title"`, when no link uses it. Nothing else is left out: a table row with text in more cells than the header is refused.
- **It has limits:** 1,000,000 characters (what stays as typed isn't counted), lists and quotes nested 99 levels deep (a list counts as two), 10,000,000 characters of link addresses and titles in all (one that is used ten times counts ten times), and 5 seconds to read, which only a text built to be slow needs. Over one, nothing is saved or sent.

**Changing a draft made with Markdown.** Give `body_format: "markdown"` again with each new `body`. Without it, the draft becomes plain text.

- With it, both parts are replaced. An image in the old HTML is then no longer shown, but stays attached unless you give `attachments`.
- `get_draft` gives the plain text, in which the links are no longer Markdown. Write them again to keep them as links.

## Changing a draft's text

An email can hold its text twice, as plain text and as HTML, and most mail programs show the HTML. So `update_draft` never leaves the old text in one part beside the new text in the other:

| You give                              | The draft then has                                                            | The result says                                 |
| ------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------- |
| `body` alone                          | Only the new plain text. The HTML is removed, whichever program made it       | `html: "removed: …"`, when there was HTML       |
| `body` with `body_format: "markdown"` | The new text and the HTML made from it                                        |                                                 |
| `html` alone                          | The new HTML, and plain text made from it. The result says when there is none | `text: "replaced: …"`, or `text: "left out: …"` |
| `body` and `html`                     | Both, as you gave them                                                        |                                                 |
| Neither                               | Both, as they were                                                            |                                                 |

**The images embedded in the old HTML go with it** when it is removed, since they were part of the text that you replaced, and `removed_images` lists them. A file that was attached stays, also when the HTML showed it.

## Many emails at once

`move_email`, `copy_email`, `mark_email` and `delete_email` take `uids`, a list of 1 to 200 UIDs, in place of `uid`. A bad entry is refused before anything is changed, and the error gives its position. One that is there twice counts once.

Each email is handled on its own, so the result has the outcome of each UID:

| Field                           | Tools              | What it lists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `updated`                       | mark               | Changed. `flags_added` and `flags_removed` say what was asked for                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `moved`                         | move, delete       | Moved. `new_uids` has their new UIDs, or `null` when the mail server doesn't give them. `source_message` says what became of each original                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `copied`                        | copy               | Copied. `new_uids` has the UIDs of the copies that the mail server gave, or is `null` when it gave none                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `not_found`                     | all                | Not in the folder. When none is there, the call is an error                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `not_checked`                   | mark               | Those of `updated` that the mail server said `OK` for, and that the tool couldn't look up again afterwards. An `OK` comes for an email that is gone too, so look at them before you rely on it. `reason` says why                                                                                                                                                                                                                                                                                                                                                                   |
| `not_updated`                   | mark               | The mail server refused a change or asked to wait, or the connection was lost during it, or it didn't keep a [keyword](#keywords), or the email was gone. The other change may have been made. Marking again is safe. `reason` has the mail server's words for the first refusal that came with any                                                                                                                                                                                                                                                                                 |
| `partial: true`, `partial_uids` | move, delete       | Copied, but still in the old folder too, or perhaps so. **Don't try these again,** or there will be one more copy                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `failed`                        | move, copy, delete | A reason for each. `nothing changed` means that the mail server refused it, and `asks to wait` that you can try again in a few minutes. `its state is unknown` means that the connection was lost during it: look in both folders before you try again. `is gone from its folder` means that another program may have taken the email away just before, and that the mail server didn't say that it moved or copied it: look in the other folder. For a copy, `nothing was copied` or `was not copied` says that there is none, and else [the copy may be there](#copying-an-email) |
| `not_attempted`                 | all                | Not reached, since the connection was lost or the mail server asked to wait                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

`delete_email` with `uids` only ever moves to Trash, and names that folder in `deleted_to`. `permanent: true` isn't allowed with `uids`, not even with `ALLOW_PERMANENT_DELETE`. Neither are `uids` that are already in Trash.

With one `uid`, `mark_email` gives the email's `flags` as they are after the change. When the mail server doesn't give them, `flags` is `null` and `flags_error` says why: the email was marked if it was still in its folder, unless `not_updated` names it. An email that is gone by then is an error.

**When the mail server asks to wait,** as Microsoft 365 does, a tool that changes or sends email waits for no more than 5 seconds in all on a connection to the mail server, so that your client hears what was done before it gives up. A sent email's copy in Sent is saved over a second connection. The tools that only read wait as long as they are asked to, up to half of `IMAP_SOCKET_TIMEOUT` for each command.

## Copying an email

`copy_email` takes one `uid`, or up to 200 `uids`, the `folder` that they are in (`INBOX` when you leave it out), and a `target_folder`. The original stays where it is, unchanged.

- **On Gmail a copy is a label.** There is still one email, now in both folders, and deleting it in one deletes it in the other. `copied_as` in the result says which it was: `separate_email` or `gmail_label`.
- **Refused before anything is copied:** its own folder, Trash and Spam and what is inside them, a folder that doesn't exist, and one that [`MOVE_TARGETS`](configuration.md#where-mail-may-be-moved) doesn't have. On Gmail also a copy out of Trash or Spam, since Gmail then takes the email out of it, and one to its other own folders, such as All Mail and Starred.
- **Copying again makes one more copy,** but not on Gmail, where the email only keeps its label. When the connection is lost during a copy, the result says that the copy may be there. Look in the folder before you copy it again.
- With `uids`, the result lists `copied`, `not_found`, `failed` with a reason for each, and `not_attempted`, those that weren't reached. `new_uids` has the UIDs of the copies that the mail server gave, by the UID of the original, or is `null` when it gave none. With one `uid`, that is `new_uid`.

## Making a folder

`create_folder` makes one folder; on Gmail that is a label. Write its `path` as `list_folders` shows the others:

| Your mail server's folders look like | A folder `2026` inside `Projects`                   |
| ------------------------------------ | --------------------------------------------------- |
| `Projects/Old`                       | `Projects/2026`                                     |
| `INBOX.Projects.Old`                 | `Projects.2026`, or the whole `INBOX.Projects.2026` |

- `created: true` says that it was made. When it was there already, in any letter case, the result has `already_existed: true`, and nothing was done. `path` is the folder's name for the other tools, and `separator` the sign between a folder and one inside it.
- `Projects` is made too when it isn't there. The mail server is also asked to subscribe the account to the new folder, so that your mail programs show it.
- **Refused before anything is made:** a path with `*`, `%`, a control character or half of a character, with an empty part or a space at the start or end of a part, with `/` where your mail server uses `.`, inside Trash, or among the folders that others share. The last two also when the folder is there already. So is a path of a new folder that could be in two places, where your own folders are under more than one prefix.
- There is no tool to rename or delete a folder. Do that in your mail program.

## Moving, deleting and sending drafts

**A folder is known by any spelling that the mail server would take:** with or without the prefix that some servers add (`Trash` and `INBOX.Trash`), and in another letter case, unless the server has both. So a move into the same folder, or a "deletion" from Trash to Trash, is refused under every name. Only [`MOVE_TARGETS`](configuration.md#where-mail-may-be-moved), when it is set, takes a folder's name just as it is written there.

**Removing one email** never removes another. When the mail server can't remove a single email (it lacks UIDPLUS), the server only marks the old one as deleted, and a permanent delete is refused. [Troubleshooting](../guide/troubleshooting.md) explains the messages.

**An email that is gone** when it is to be deleted for good is an error, not `deleted: true`: another program may have moved it to another folder just before, where it still is. The tool first flags the email as deleted and looks that it has the flag, and then removes that one. When it can't look, nothing is removed, and the result has `partial: true`.

**Deleting for good on Gmail.** Removing an email from a folder there only takes the label off, and the email stays in All Mail. So with `permanent: true` the server moves it to Trash first, which takes it out of every other folder, and then removes it there, once Gmail's own ID shows that it is the same email. When only the first part works, the result has `deleted: false` and `partial: true`, and `source_message` says where the email is: in Trash, or in both folders. When the connection is lost after the move, the error says where it may be.

**Recipients are read whole, or refused.** In `to`, `cc` and `bcc`, separate addresses with commas or give each its own line. When one can't be read, nothing is saved or sent, and the error names it: a name without an address (`Bob`), or two addresses with only a space between them. Put a name that holds an address in double quotes: `"ann@example.com" <ann@example.org>`. A double quote that is out of place, as in `5" pipes <bob@example.com>`, is refused too, since it can hide the next recipient: write `"5\" pipes" <bob@example.com>`. `create_draft` and `update_draft` answer with the draft's `to`, `cc` and `bcc` as they were saved, which is who `send_draft` sends it to. A draft from your mail program can hold a recipient that can't be read too, such as a name that you were still typing: `send_draft` refuses it, and `update_draft` too until that field is given again.

**`update_draft`** changes only an email that is marked as a draft. What you leave out stays: recipients, Reply-To and attachments too. A draft whose Reply-To can't be read is refused, not saved without it. Not so the sender: a draft that you began in your mail program from another address gets `EMAIL_FROM`, unless that address is in [`SEND_AS`](configuration.md#sending-from-another-address), and `from_changed` says so (its `from` is `null` when the draft had no sender). Its importance and a request for a read receipt go too. The new version is saved before the old one is removed.

**`send_draft`** sends only an email that is marked as a draft, exactly as it was saved, and then removes it from Drafts. Only the date changes, and Bcc isn't shown to the others. The notes that a mail program writes into a draft for itself are left out: `Fcc`, `X-Mozilla-…`, `X-Identity-Key`, `X-Account-Key` and `X-Unsent`.

**After a send,** `accepted` and `rejected` list the addresses that the sending server took and refused, at most 100 of each: `accepted_not_listed` and `rejected_not_listed` count the others.
