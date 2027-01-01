# Backlog 3.1.2: plan

**Focus:** fixes only: what was left of [3.1.1's plan](PLAN-3.1.1.md) when that was released ([D111](PLAN-3.1.1.md#decisions)). No new feature. A tool's arguments change only where a fix needs it.

**What goes in:** 46 points in 9 groups, each found by the second review of 3.1.0 and made to happen on it ([D97](PLAN-3.1.1.md#decisions)). The fixes in 3.1.1 touched some of the same code, so a few may be gone already, such as
B117's rebuilt mailbox: each is tried on 3.1.1 first.

**State:** not started. The owner says when.

**Base:** branch `backlog-v3.1.2`, to be cut from `main` at 3.1.1. **Reviews**, the gate and the meaning of "Rare" are as in [3.1.1's plan](PLAN-3.1.1.md).

## Order

| # | Groups | About | Second review | Status |
|---|---|---|---|---|
| 1 | B116 | Keywords | No | |
| 2 | B117, B125, B132, B133 | What an email says about itself | No | |
| 3 | B127, B128, B130 | Attachments and saved emails | No | |
| 4 | B137 | The installer | No | |

Then the leftover nits, and the close.

## Fixes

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

### B125: forwards (from B106)

- A conversation whose subject is only `WG:` or `Fwd:`, with over 100 emails: the newest one is missing.
- `trim` cuts the forwarded text when a no-break space stands before the colon (`WG :`), or first in the subject.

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

### B137: the installer (from B110)

- A password that looks like one of the form's own references is dropped; so is any other variable of the computer that does.
- 164 readme and changelog files of the packages are in it, and aren't needed (1.3 MB unpacked).
- Documents: the help for the SMTP password says that it is only for another server; it is used for the same one too.
- Documents: the help for the attachment folder says that empty turns attachments off; images can still be looked at.
- Tests: the one with an accounts file asks the computer's real password store for `x`.
- Tests: swapped fields of the form aren't noticed.

## To check

Which of these 3.0.2 and the older versions have too. What is found goes into [BACKPORTS.md](BACKPORTS.md).

After a request to wait, `search_emails` and `sender_stats` with `all_folders`, `get_thread` and `get_email` with a Message-ID try the next folder at once, and name the one that failed.
`list_folders` stops there (B116). Whether these should stop too is decided with B116.

## Leftover nits

None yet.

## Decisions

The next free number is D112.

## Close

As [3.0.1's](PLAN-3.0.1.md#close), with the version 3.1.2. Only when the owner says so.
