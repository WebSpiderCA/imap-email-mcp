# What older versions could get

Features and fixes of a newer version that a released one could use too. An entry is written on the day it is found or built, after it was tried in each
version by running it. Being on this list decides nothing: the owner says what goes into which version, and when.

## Open

| Item | What | Kind | Built in | Versions that have the fault, or lack the feature | Decision |
|---|---|---|---|---|---|
| B103 | `update_draft` loses a Reply-To that it can't read, such as `Desk <desk@example..com>`, without a word. The fix refuses such a draft and leaves it as it is | Fix, low: it needs a draft with a malformed Reply-To | 3.1, commit 344c171 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B103 | A stored draft with a single quote before an address and other words beside it, such as `Ann 'ann@example.com`, is sent to `'ann@example.com`. The fix refuses such a draft in `send_draft` and `update_draft`, and names the entry | Fix, low: it needs a typing mistake in a mail program, and the wrong address hardly ever exists | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B75 | `list_folders` with `counts: true`: how many messages and unread ones each folder has | Feature, small: one new argument, off by default, no setting and no package | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 (2.2.1 and older without `account: "all"`) | None yet |
| B109 | Folders outside the account's own tree (shared, public or another user's) can't be listed or opened on a server with a prefix such as `INBOX.` | Fix, medium: a new module, one new argument, and `all_folders` leaves such folders out | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B109 | On a server without a prefix that lists shared folders among the account's own, a deleted email goes to a shared Trash, where others see it: when the account has none of its own, and also when it has one but the server marks only the shared one as Trash (`\Trash`). The same search finds Drafts and Sent. The fix leaves shared folders out of it, and the error names the setting | Fix, small: two conditions. Rare: few servers list shared folders like that | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 (both cases were run in each) | None yet |
| B76 | `get_email` and `get_thread` say who an email is really from: the mail server's SPF, DKIM and DMARC results, its spam score, and whether replies go to another domain | Feature, medium: a new module and two optional settings; `get_thread` asks for each email's headers | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 (2.0.2 has fewer tools) | None yet |
| B77 | `get_email` finds an email by its Message-ID, also after it was moved | Feature, small: a new module and one argument | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B78 | `sender_stats` counts who sends the most mail | Feature, small: a new module and one tool | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B79 | Keywords: `mark_email` adds and removes them, the listings find them | Feature, medium: a new module and seven arguments | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B80 | `create_folder` makes a folder | Feature, small: a new module and one tool | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B105 | `MOVE_TARGETS`: the only folders that emails may be moved to | Feature, small: one setting | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B108 | `copy_email` copies emails to another folder | Feature, small: a new module and one tool | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B106 | No `Re:` before `AW:`, `SV:` and `Antw:`, no `Fwd:` before `WG:`; `get_thread` and `trim` know `WG:` too | Fix, very small: four patterns, in `compose.ts`, `headerThread.ts` and `trim.ts` | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B81 | `include_text` in `list_emails` and `search_emails`: the texts of a whole list in one call | Feature, small: `get_thread`'s code moved to its own module, two arguments | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B82 | `download_attachment` with `inline: true`: the assistant looks at an attached image, without `ATTACHMENT_DIR` too | Feature, small: two new modules and one argument | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B83 | `download_attachment` with `as_text: true`: the text of a text file, and with `PDF_TEXT` of a PDF | Feature, medium: three new modules, one setting, and the new package `unpdf`. Without the PDF part it is small and needs no package | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B107 | `save_email`: a whole email as an `.eml` file in `received/` | Feature, small: one module and one tool, on the code that saves attachments. Not for 2.0.2, which has no attachment folder | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2 | None yet |
| B86 | `check_account`: whether an account's logins, folders and space are as they should be | Feature, small: one new module, one tool, and a function in the SMTP client | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 (2.2.1 and older without `account: "all"`) | None yet |
| B84 | Newsletters and automatic mail are marked, and `get_email` gives the unsubscribe addresses | Feature, small: the headers are read with the listing | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 (2.2.1 and older have no `hide_automated` to share the rules with) | None yet |
| B85 | A bounce's status, a word on encrypted mail, and the text of an email that is only attached | Feature, small: one new module, used where an email's text is read | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B90 | `SEND_AS`: `from` on the composing tools, one of the addresses that the owner lists | Feature, small: two settings and one argument | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B87 | `SEND_LIMIT`: at most 30 emails in an hour, unless another number is set | Safety, small: one module and one setting. It changes what an existing setup can do, so only if the owner wants it there | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B88 | `AUDIT_LOG_DIR`: one line for each call that changes or sends mail | Feature, small: one new module on the log's file code, one setting, and `reason` on three tools. 2.3.2 and older have no log file to build on | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B110 | The installer for Claude Desktop (`.mcpb`) with each release | Feature, medium: a form, a start file, a build script and the release workflow; nothing in the server itself. A form for an older line has fewer fields | 3.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 (2.x releases aren't made by the workflow) | None yet |
| B124, B139 | An email that another program takes away just before it is moved or deleted is called moved, and nothing is in the other folder. `mark_email` says nothing about one that is gone either. The fix believes only the new UID, or looks for the email | Fix, medium: `move.ts` and `organise.ts`. It needs two programs at the same moment | 3.1.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B124, B139 | The mail server asks to wait and then closes the connection: only "Connection not available" is said, in every tool | Fix, small: what is said only | 3.1.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B115 | The account's own folders have a prefix with an accent in it: `list_folders` is empty, and no folder but INBOX opens | Fix, small, but rare | 3.1.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B139 | An email that is gone between the search and the reading is counted in `total_matches`, and where there are previews it can be listed with an empty one | Fix, small: what is listed only. It needs two programs at the same moment | 3.1.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B118, B139 | A mail server that searches or gives only a part of a large folder at a time (MESSAGELIMIT, RFC 9738): the part is taken for everything, and with `new_only` and `mark_checked` the other new emails are passed over. No server is known to do it to these versions: Yahoo names the limit, and doesn't apply it | Fix, small: `searchUids` and `fetchByUid` | 3.1.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 (`new_only` from 2.3 on) | None yet |
| B126 | `update_draft` gives a `new_uid` that is the old draft's, when Drafts is made anew between the saving and the removing | Fix, very small. It needs a repair of the folder within milliseconds | 3.1.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B126, B139 | The mail server asks to wait instead of sorting: the same folder is searched at once in another way, and nothing is said | Fix, very small | 3.1.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B119 | `get_email`: `No message with UID …` when the mail server gave no source for an email that is there | Fix, very small: what is said only | 3.1.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B139 | The connection is lost while a draft is saved: `create_draft` and `update_draft` say only "Connection not available", though the draft may be there, and a second try makes a second one | Fix, small: what is said only | 3.1.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B139 | A reply's `answered` says `set` for an original that is gone, and that the server refused when the connection was lost; a `send_draft` whose original has a Message-ID like an encoded word doesn't find it | Fix, small: `send.ts` | 3.1.1 | 3.0.2, 2.3.2 (older ones don't mark the original) | None yet |
| B121 | `update_draft` loses a Reply-To that has only a name, without a word. The fix refuses such a draft, as B103's does | Fix, very small: one condition on top of B103's | 3.1.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B134 | `unanswered` lists the account's own emails when its address has an accent in its domain | Fix, very small: one line | 3.1.1 | 3.0.2, 2.3.2 (older ones have no `unanswered`) | None yet |
| B121, B139 | `update_draft` on a reply whose original has a Message-ID like an encoded word (`=?UTF-8?…`): the changed reply names another ID, so it leaves the conversation, and from 2.3 on `send_draft` can mark another email as answered | Fix, very small: one line | 3.1.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B121 | `update_draft` keeps only the first of two Reply-To headers, without a word. The fix refuses such a draft | Fix, very small | 3.1.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |
| B139 | A reply's `answered` says `set` when the mail server said `OK` and marked nothing. The fix reads the flags | Fix, very small: `send.ts` | 3.1.1 | 3.0.2, 2.3.2 (older ones don't mark the original) | None yet |
| B139 | The mail server asks to wait before the copy for Sent is saved, and closes the connection: `sent_copy` says that the copy may be there, and it isn't | Fix, very small: what is said only | 3.1.1 | 3.0.2, 2.3.2, 2.2.1, 2.1.2, 2.0.2 | None yet |

A feature of 3.1 gets a line here if the owner wants it in an older version, or if it would be safe
and useful there: small, no new setting that changes what exists, and no package that the older version doesn't have.

The rest of B103 is not for older versions: its other fixes are about what `nodemailer` 11 and `markdown-it` 15.2 do, and those versions keep the packages
that they have.

## Decided against

| Item | What | Versions | Decision |
|---|---|---|---|
| B111 | An email can be copied twice when Microsoft 365 asks to wait and the client gives up first | 2.3.2, 2.2.1, 2.1.2, 2.0.2 | D78 |
| B112 | A reply to all can leave someone out when the original's `To` is malformed | 2.3.2, 2.2.1, 2.1.2 | D78 |
| B113 | A search of all folders can leave out an email that is in two folders | 2.3.2, 2.2.1, 2.1.2 | D78 |
| B114 | `mark_email` can report a failure after the email was marked | 2.3.2, 2.2.1, 2.1.2, 2.0.2 | D78 |

## Done

Nothing since this list was begun, on 2026-12-29. What went into older versions before that is in the plans of [3.0.1](PLAN-3.0.1.md) and
[3.0.2](PLAN-3.0.2.md).
