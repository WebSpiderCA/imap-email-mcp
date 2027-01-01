# Backlog 3.1.1: plan

**Focus:** fixes only. After the release, GPT-6.2 Sol read 23 of 3.1's 24 pull requests again, one by one (B104 was left out, as too small for it). What it found and what
then happened on 3.1.0 is fixed here. No new feature. A tool's arguments change only where a fix needs it.

**What goes in** (D97): each finding that could be made to happen on 3.1.0, against the tests' mock servers, also the small ones. What couldn't be isn't fixed.
There are 109 points in 23 groups, B115 to B128 and B130 to B138: 76 in the code, 11 rare ones, 14 in the documents and 8 in the tests. The shared tests (B129) found 11 more
in the code, B139.

**State:** opened on 2026-12-31 (D98). The table below has what is built.

**Base:** branch `backlog-v3.1.1`, cut from `main` at 3.1.0. **Reviews:** the rules in [CONTRIBUTING.md](../../CONTRIBUTING.md#how-a-change-is-reviewed), run as
[REVIEWS.md](REVIEWS.md) says, and a second one for some groups (D100). A pull request's branch is made once the one before is approved
([D69](PLAN-3.0.1.md#decisions)). The gate is [3.0's](PLAN-3.0.md#gate-every-item).

"Rare" marks what happened only with a mock server that breaks the standard, or with a mailbox rebuilt between two commands of one call.

## Order

Groups that touch the same code are built together, so that they are reviewed once (as D77 did).

| # | Groups | About | Second review | Status |
|---|---|---|---|---|
| 1 | B129 | The shared tests | Yes, at the owner's word | Approved, #151 |
| 2 | B115, B120 | Folders that others share, and the folders' counts | Yes | Approved, #152 |
| 3 | B122, B123, B124, B139 | Making folders, moving and copying; what a lost connection or a vanished email leaves | Yes | Approved, #153 |
| 4 | B138 | The smoke test | Yes | Approved, #154 |
| 5 | B131, B118, B119, B126 | Checking an account, counting and finding | No | Approved, #155 |
| 6 | B121, B134, B135, B136 | Drafts, sending and the audit log | Yes | In review, #156 |
| 7 | B116 | Keywords | No | |
| 8 | B117, B125, B132, B133 | What an email says about itself | No | |
| 9 | B127, B128, B130 | Attachments and saved emails | No | |
| 10 | B137 | The installer | No | |

Then the leftover nits, and the close.

## The shared tests

### B129: one set of "things go wrong" tests for every tool (built first)

Each tool that reads or changes a mailbox is run against the mock server in each of these cases, where it applies:

- an email is gone between the check and the action, and between the search and the reading;
- the connection is lost before, during and right after the command that changes something;
- the server asks to wait (`throttled`), also when it closes the connection after that;
- the mailbox is rebuilt (another UIDVALIDITY) between two openings;
- the server refuses;
- unusual folders: shared ones, accented names, a prefix, several own namespaces, a second Trash or Spam, names that differ only in capitals, one that can't be opened.

In each case the result must say what really happened: never done when it wasn't, never "nothing was done" when it may have been. The test takes the tools from the server's own list and fails for one that has no entry, so that a new tool can't be forgotten. The fixes below then make it pass.

**How it grows with the fixes.** What fails today is listed in the test with its group's number, and the test also fails when a listed fault no longer happens. So each
fix takes its lines off the list, and at the end of 3.1.1 it is empty.

## Fixes

### B115: folders that others share (from B109)

- A shared namespace with an accented name (`Équipe/`) counts as the account's own: a draft and a deleted email went into the shared Drafts and Trash. With a prefix such as `INBOX.`, those folders are missing. **The most serious one.**
- A shared folder that can't be opened has the short name of an own one: the own one is used, also to delete for good.
- A namespace that begins with the separator: the same name is listed twice, and opens the own folder.
- A shared Trash with a second special use is searched.
- Rare: the shared folder disappears while a reply is sent, and an email in the own folder of that name is marked as answered.

### B116: keywords (from B79)

- `mark_email` with one uid says that a keyword was added or removed when the email couldn't be read back.
- Its error for a keyword that wasn't kept says "seen and flagged were changed" when only one was asked for, and doesn't name the keywords that were kept.
- After the server asked to wait, a bulk call still reads the emails back. (`list_folders` with `counts` and `keywords` still opened every folder: fixed with B120, the same code.)
- Half of a surrogate pair in a Gmail label is sent as U+FFFD, which can be another label.
- Rare: a server that keeps the keyword `NIL`: the change is made and called not made.

### B117: who an email is from (from B76)

- One email with a very large number of small header lines takes the sender checks away from the others read with it.
- The connection is lost while the headers are read: the whole conversation fails, though it was found already.
- Results are missed: a server's name in quotes, a comment as the only thing between two words, and on Gmail when another server's ARC line comes first.
- The spam score is wrong when the header is cut at 256 KB, when there are two scores, and is missing when a comma has no space after it.
- The unsubscribe warning counts an address in a comment, and misses `mailto:?to=`.
- Rare: the mailbox is rebuilt during the call, and one email is shown with another's results.
- Documents: a `pass` doesn't say that the From address is true. The limit of 8,192 characters is measured without the folding.

### B118: `sender_stats` (from B78)

- Emails that are gone between the search and the reading are counted in `total_matches`.
- With `all_folders`, `newest` is that of the first copy found and not of the newest.
- `newest` is missing for 1 January 1970, and is the sender's own date when the server gives none.
- Domains in brackets with an @ in them are cut in the wrong place.
- Rare: an OK without the search's answer is taken for an empty folder.
- Documents: the limit of 10,000 is for each account, and for the emails read, not those searched.

### B119: an email by its Message-ID (from B77)

- An ID that looks like an encoded word is shown decoded, and isn't found by what was shown.
- A search that the server cut short (`MESSAGELIMIT`) is taken for a whole one, so another copy isn't named.
- Rare: the mailbox is rebuilt during the call, and another email is opened.

### B120: the folders' counts (from B75)

- After the server asked to wait, one more `LIST` is sent, and a request to wait in answer to that is missed.
- A folder that is gone isn't said to be gone.
- Rare: another folder's numbers are taken; a `BYE` in answer to the command gives a list without counts and no error; numbers that came before a refusal are kept.
- Documents: the listing isn't always one `LIST`.

### B121: drafts and names (from B103)

- `update_draft` drops a `Reply-To` that has only a name, without a word.
- A quoted name that has the recipient's address in other letters is rewritten.
- Two forms of a name in `EMAIL_FROM`: one stops the start, one loses a quote mark.
- Documents: the names of attachments without one; what `markdown-it`'s limit counts.

### B122: `create_folder` (from B80)

- With more than one folder marked as Trash, or a plain folder `Trash` beside the marked one, only one is protected: a folder is made inside the other.
- Two own namespaces with different separators: the first separator in the list is used for all, so a folder is made inside Trash. Where the own folders have no separator, a shared folder's is used, and `notes/2026` is refused.
- A second own namespace: `Archive.Notes` is made as `INBOX.Archive.Notes`.
- A name that starts with a backslash is sent without quotes, which isn't valid IMAP.
- Half of a surrogate pair: with UTF8=ACCEPT the folder gets U+FFFD in its name, and the result says the name that was given.

### B123: `MOVE_TARGETS` (from B105)

- A control character or line break at the start or end of an entry is cut off and not reported, against the spec.
- A folder whose name ends with a space can't be named: the space is cut off, and the other folder of that name is allowed instead.
- `mark_email` doesn't say that only these labels can be added on Gmail.

### B124: `copy_email` (from B108)

- An email that is gone between the check and the copy is called copied, and nothing is there. **The most serious one of these:** who then deletes the original trusts a copy that isn't there.
- The same when the server answers `NO [EXPUNGEISSUED]`.
- A second Trash or Spam folder isn't refused, nor on Gmail a copy out of one.
- Names that differ only in capitals: `RECYCLE` is refused when Trash is `Recycle`, and a folder that can't be opened gets through to the server when `parent` can.
- The server asks to wait and then closes the connection, during `LIST`, `SELECT` or `UID SEARCH`: only "Connection not available" is said.
- Rare: a broken answer after the copy was made: "nothing was copied", though it was.
- Documents: after "nothing was copied" for one of several emails, only that one may be tried again; on Gmail copying again makes no second email.

### B125: forwards (from B106)

- A conversation whose subject is only `WG:` or `Fwd:`, with over 100 emails: the newest one is missing.
- `trim` cuts the forwarded text when a no-break space stands before the colon (`WG :`), or first in the subject.

### B126: `search_emails` with texts (from B81)

- Rare: the mailbox is rebuilt between the listing and the reading: one email's subject with another's text.

### B127: images in a result (from B82)

- An image under 5 MiB is refused as too large when it is stored as quoted-printable, or in base64 lines of 12 characters. With lines of 40 or more it is given.
- With two accounts, a bad `inline` is answered with "Attachments are not set up".
- Rare: the server gives a far too small size for a quoted-printable image: 25 MB are read and 32 MB of memory used.
- Without `ATTACHMENT_DIR` the tool's schema says that `index` may be left out and that saving is the default; both are refused.
- With several accounts, the refusal to save doesn't say that `inline: true` would show the image.
- Documents: a file without any type isn't the same as `application/octet-stream`: it counts as text and is refused.

### B128: text of an attached file (from B83)

- A page whose text is damaged or gone is left out without a word: `text_incomplete` is missing.

- A PDF with a standard Japanese, Chinese or Korean character map (`90ms-RKSJ-H`) gives no text, and is called a scan.
- A PDF's replacement text (`/ActualText`) isn't used: "An offce" for "An office".
- A text file in `utf-16` without a byte order mark is read the wrong way round, and one in UTF-32 is refused as no text.
- Documents: the limit of 2,000,000 characters for a PDF's text isn't named.
- Tests: the one for a PDF that takes too long never has a good PDF after it.

### B130: `save_email` (from B107)

- Rare: the server gives fewer bytes than the size it named: the part is saved, and called the whole email.
- Rare: the server gives more bytes than were asked for: all are held in memory before the file is refused.
- Documents: the settings' table names only attachments for the two limits and for `received/`.
- Tests: the one for a full folder passes without the check before the download.

### B131: `check_account` (from B86)

- The server stops answering when it is asked for the space: `ok: true`, and no word about it.
- A space limit of 0 is left out.
- After the time limit the SMTP connection stays open, and can still log in.
- A server that is silent after STARTTLS holds the check longer than `IMAP_CONNECTION_TIMEOUT`.
- An old SMTP server without EHLO and without a login is called a refused login.
- A folder from a setting is named as it is set (`Sent`), not as it was found (`INBOX.Sent`).
- Documents: `smtp` doesn't have all the fields of `imap`.

### B132: bulk mail (from B84)

- An address in a comment of `List-Unsubscribe`, or `https://` alone, is given as the address to unsubscribe.
- `Auto-Submitted: no` after a comment with escaped brackets gets the mark `automated`.
- Documents: `one_click` is only what the sender says.
- Documents: `Precedence` is looked at for a part of its value, not the whole.
- Tests: the one for the first `mailto` address passes when the last is given.

### B133: bounces and attached emails (from B85)

- A bounce inside another email has no `delivery_status`, and one that brings back another bounce has that one's recipient too.
- An attached `message/global` email isn't shown, and one that is shown in the text has no `body_from_attached_message`.
- A plain email whose first line starts with the PGP line is called encrypted.
- Documents: a report that is sent as an attachment isn't in the text either.
- Tests: the one for a forwarded report only counts the attachments.

### B134: `SEND_AS` (from B90)

- An address with an accented domain: emails sent from it are listed as `unanswered`.
- A draft from `Sales@example.com` is sent, and rewritten, as `sales@example.com`, as the setting has it.
- Tests: the one for sending without `SEND_AS` passes when the sending failed.

### B135: `SEND_LIMIT` (from B87)

- The hour starts before the email is accepted, so one more can go out within an hour.
- An account without a limit that shares its login with one that has a limit isn't counted there.
- Two logins that differ only in capitals share one limit.

### B136: the audit log (from B88)

- `send_draft`'s line doesn't name the folder.
- `create_folder`'s line has the name as it was asked for, with double spaces made one, and not the name that was made.
- A change that was made in part is logged as `failed`.
- An email that one recipient's server refused, or whose copy for Sent failed, is logged as `ok`.
- Empty groups count as one recipient more.
- Tests: the one for several accounts passes without the setting.

### B137: the installer (from B110)

- A password that looks like one of the form's own references is dropped; so is any other variable of the computer that does.
- 164 readme and changelog files of the packages are in it, and aren't needed (1.3 MB unpacked).
- Documents: the help for the SMTP password says that it is only for another server; it is used for the same one too.
- Documents: the help for the attachment folder says that empty turns attachments off; images can still be looked at.
- Tests: the one with an accounts file asks the computer's real password store for `x`.
- Tests: swapped fields of the form aren't noticed.

### B138: the smoke test, `npm run smoke` (from B89)

- It can move an email that it didn't make to Trash: any that has its mark in the subject, such as someone's answer to a test email.
- With a fault in `send_draft`'s uid it can send its other test draft, to an address that isn't the account's.
- An error's words are shown as they are, with an address or a subject in them.
- A tool that gives an empty error passes.
- A move that only copies passes.
- A test folder that is left behind isn't always named.

## Left out

- **B103:** an address in a comment after the recipient makes a stored draft unsendable, and `Support" Desk" <...>` is refused. Both are refused on purpose: no exceptions for recipients (AGENTS.md), and 3.0.2's plan left the first as it is.
- **B80:** an error though the folder was made, when the connection is lost right after the server's OK. Tried five ways against a server: each said that the folder was made.
- **B107:** a file name that is too long for old Mac disks (HFS+). Counted to be so, but there is no such disk here to try it on.
- **B109:** two folders whose names differ only in capitals. It happens as Sol says, but each name opens the folder that the list shows under it.
- **B78:** the search itself has no limit. Only numbers come back from it, and the reading is limited, as decided.

### B139: what the shared tests found (B129)

- The connection is lost while a draft is stored (`create_draft`, `update_draft`): only "Connection not available", though the draft may be there. A second try makes a second one.
- The same for `create_folder`, and for `mark_email` with one uid.
- An email that is gone between the check and the change: `move_email` and `delete_email` say that it was moved, and nothing is in the other folder (as B124 for `copy_email`).
- The same for `mark_email`, for the `answered: set` of a reply, and, on a server without UIDPLUS, for the original or the old draft that is "flagged \Deleted, not removed" and was gone.
- An email that is gone between the search and the reading is counted in the `total_matches` of `list_emails`, `search_emails` and `list_drafts` (as B118 for `sender_stats`).
- `get_email` with a Message-ID names the folder that couldn't be searched, but not why: that the server refused, or asked to wait.
- Rare: `get_email` with a Message-ID gives another email, when the folder is rebuilt between the search and the reading (as B126 and B117 for the lists and `get_thread`).
- The connection is lost while a reply's original is flagged: `answered` says "failed: the server refused to set the flag", though it may be set, and no server refused.
- An email that is gone before its preview is read is listed with an empty preview, and nothing says why (`list_emails`, `search_emails`, `list_drafts`).
- `list_folders` leaves out the folders of a second own namespace, where the server lists only the one that it is asked for (see also B122 and B124). Fixed with B115, the same code.
- The server asks to wait and then closes the connection: only "Connection not available" is said, in every tool (as B124 for `copy_email`).

`check_account` also says `ok: true` when the connection is lost as it asks for the space, and not only when the server stops answering (B131).

## To check

Which of these 3.0.2 and the older versions have too. Most are in code that is new in 3.1; B121's may not be. What is found goes into [BACKPORTS.md](BACKPORTS.md).

After a request to wait, `search_emails` and `sender_stats` with `all_folders`, `get_thread` and `get_email` with a Message-ID try the next folder at once, and name the one that failed.
`list_folders` stops there (B116). Whether these should stop too is decided with B116.

## Leftover nits

None yet.

## Decisions

| # | Date | Decision |
|---|---|---|
| D97 | 2026-12-31 | The owner ("we should fix all issues you can reproduce not just worth fixing ones"): 3.1.1 fixes every finding that happens on 3.1.0, and leaves out what can't be made to happen. |
| D98 | 2026-12-31 | The owner ("Start 3.1.1"): `backlog-v3.1.1` is opened from 3.1.0, after all the reviews were in. |
| D99 | 2026-12-31 | The owner ("Add both"): one set of "things go wrong" tests for every tool, built first (B129). Most of the faults have the same few causes, and each task's own tests missed them. |
| D100 | 2026-12-31 | The owner ("Add both"): a change that moves, copies, deletes or sends email gets a second full review by another model, GPT-6.2 Sol at medium without helpers. [REVIEWS.md](REVIEWS.md#the-second-review-of-what-moves-copies-deletes-or-sends) has how. |
| D101 | 2026-12-31 | Claude: the 23 groups are built in ten pull requests, by the code they touch, and the smoke test isn't run on a real mailbox before B138 is fixed. |
| D102 | 2026-12-31 | Claude: what the shared tests find in 3.1.0 is fixed in 3.1.1 too (D97), as B139, with the pull requests that touch the same code. |
| D103 | 2027-01-01 | Claude: an `OK` to a `MOVE` counts only with the new UID (`COPYUID`), on a server with UIDPLUS, which must give it (RFC 6851). Without it the email may have been gone already, so it is reported as failed: "It may be in …: look there". A server without UIDPLUS is believed. |
| D104 | 2027-01-01 | Claude: a refused `MOVE` is still tried again as a `COPY` when the email is in its folder. A server that copies and then refuses would give two copies, but RFC 6851 (section 3.3) says that it should not, none is known that does, and nothing tells it apart. |
| D105 | 2027-01-01 | Claude: an entry of `MOVE_TARGETS` in double quotes is the name between them, also for one who had a folder with quotes in its very name: the changelog says it. |
| D106 | 2027-01-01 | The owner ("before each remaining PR please run Pi over it and see what it finds, then omp, then after approved run sol"): pull requests 3 to 6 are read by three models in that order, also the fifth, which was to have no second review. It is a trial of `pi`'s new model. |
| D107 | 2027-01-01 | Claude: the smoke test takes two risks of a few milliseconds: Drafts numbered anew between its look at a draft and the call, and an email filed in its folder between the look and the folder's deletion. No tool takes more than a UID, and IMAP has no deletion of an empty folder only. |
| D108 | 2027-01-01 | Claude: four answers of a mail server are taken as they are. An `OK` to a search without a result is "nothing found", but for `sender_stats`: some servers leave an empty result out, and no mark moves for it. A source shorter than the size that the server names is read without a word: Exchange names an estimate. An `OK` without an answer about the space is "no limit", and the answer about another folder than the one asked for is believed: `imapflow` doesn't tell either. |
| D109 | 2027-01-01 | Claude: `send_draft` still sends a draft whose sender isn't one of the account's addresses as it is saved (B90). No tool can make such a draft: it is one that the user wrote in a mail program. The documents say so now. |
| D110 | 2027-01-01 | Claude: in an In-Reply-To that has an ID in angle brackets, an address without them is no ID. Older programs write a phrase there, such as `Your email to bob@example.com <id>`. |

## Close

As [3.0.1's](PLAN-3.0.1.md#close), with the version 3.1.1. Only when the owner says so.
