# Backlog 3.0.1: plan

**Focus:** dependencies only. A patch release after 3.0.0 and before 3.1, so that 3.1 holds features only (D60, the owner,
2026-12-24: "Make it a 3.0.1 release so 3.1 is just features not dependants"). No new feature, and no tool changes. It starts when the
owner says so (3.0's D65). Since then the owner widened it (D67, D68): it also tests what 3.0 already does on real mailboxes, and fixes what that finds. New features still wait for 3.1.

**Why:** an install of 3.0.0 shows 5 high `npm audit` findings, all from `domutils` under `mailparser`. This repository's
`overrides` don't reach an install, and packing `mailparser` inside the package broke npm commands for users
([B91](specs/B91-bundle-mailparser.md)).

**Base:** branch `backlog-v3.0.1`, cut from `main` at 3.0.0. **Reviewer:** `omp` (D23); a task's branch is made once the one before is approved (D69), and a
review ends when no defect is left ([D75](PLAN-3.1.md#decisions), the rules in [CONTRIBUTING.md](../../CONTRIBUTING.md#how-a-change-is-reviewed)). The gate is
[3.0's](PLAN-3.0.md#gate-every-item).

| Item | What | Size | Status |
|---|---|---|---|
| **[B96](specs/B96-mailparser-fixed-release.md)** | Replace `mailparser`, or take its fixed release | M | Built with its fixed release, 3.15.15; reviewed by omp |
| **B97** | The IMAP ID holds the name and version only, with the newest `imapflow` too | S | Built; reviewed by omp |
| **B98** | `hide_automated` works on Gmail | S | Built; reviewed by omp |
| **B99** | Previews of newsletters | S | Built; reviewed by omp |
| **B100** | `permanent: true` on Gmail really deletes | S | Built; reviewed by omp |
| **B101** | A refusal gives the mail server's reason | S | Built; reviewed by omp |
| **B102** | The faults found while the fixes were carried back to 2.x (D70) | M | Built; reviewed by omp, and all of 3.0.1 by pi |

## B96

Done with the first choice; what was found and decided is in [its spec](specs/B96-mailparser-fixed-release.md). The rest of this section is the
plan as it was: the converter stays, so its guard and limits do too, and `htmlparser2` is left as a development dependency only.

**First choice: `mailparser`'s own fix,** if it is released by then
([mailparser#490](https://github.com/nodemailer/mailparser/issues/490), which waits for
[html-to-text#332](https://github.com/html-to-text/node-html-to-text/issues/332)). Then `overrides` goes from `package.json`, and
an install of the release's tarball must show 0 findings.

**Otherwise `postal-mime`** (4.3.0 on 2026-12-24, no dependencies, MIT-0), but a comparison comes before any change:

1. Parse every fixture and every mock message of the tests with both. Compare the text, the HTML, the addresses (a header that is
   there twice too), dates, IDs, attachments, charsets, and broken mail.
2. Do it for each place in `src/` that calls `simpleParser` (`compose`, `message`, `thread`, `tools/send`), and look at each
   one that uses its types (`attachments`, `messageParts`, `send`, `tools/drafts`).
3. Switch only when the tools' results stay the same, or the owner has accepted each difference. The recipients `send_draft`
   finds in a draft must be identical: they decide who gets the mail.

**Open question:** where HTML becomes text. `mailparser` does it for a message that has no text part, with `html-to-text`, which is
what brings in `domutils`. `postal-mime` has a converter of its own; the comparison has to show whether it is good enough.

**With the converter goes its guard:** `src/lib/mailText.ts` counts the HTML's nesting with `htmlparser2`, a direct dependency since
3.0 only because `html-to-text` uses it, reads `mailparser`'s undocumented tree of parts, and has limits measured on that
converter. Another converter needs its own measurements; `htmlparser2` goes when nothing uses it.

**Docs:** the CHANGELOG, and "What `npm audit` shows" in `docs/guide/checking-a-release.md` goes, with the README's words on it.

## B97

Found while testing B96 with the newest versions that an install can pick: `imapflow` 2.14 and later add `os` and `os-version` to the
IMAP ID by themselves, where the server cleared only `vendor` and `support-url`. The CHANGELOG of 2.1 promises "name and version
only", and two tests in `config.test.ts` say so, but the lock file had 2.12.4, so they passed. Now `imapClient.ts` clears both fields, and
`package.json` asks for `imapflow` ^2.15.2: the same two tests fail without the change.

**Done with B102 (the owner, 2026-12-28):** `nodemailer` goes to 10.6.11 in `package.json` and the lock file (10.6.7 before). It words one
refusal differently: for `Ann <ann@x.com> Bob <bob@x.com>` in a call it names the whole entry, not the second address. Still
refused; the test in `recipients.test.ts` takes both.

## B98

Found on 2026-12-27 by the reading part of the [Gmail live validation](PLAN-3.1.md#gmail-live-validation), which the owner started early, in an
INBOX of about 62,000 emails. Everything else in it passed. With `hide_automated` every listing failed: Gmail answers `HEADER List-Id ""` with
`NO infeasible query`. The other criteria aren't refused but are of no use either: `HEADER List-Unsubscribe ""` and `HEADER Precedence bulk` took 45 to 47
seconds each over the folder, and `HEADER Auto-Submitted ""` gave no answer in 50. Reading the four headers of 200 emails took 0.2 seconds.

**What it does now.** On a server with `X-GM-EXT-1` the rule is no part of the search. `MatchScan`, which checks `has_attachment` and
`unanswered`'s other accounts, reads the four headers of the matches (`BODY.PEEK`), with the same limits: a full count up to 2,000 matches, else
the newest until `limit` are found. `src/lib/automated.ts` holds the rule once, as search criteria and as a check of headers.

- **The mark.** With `new_only`, a check that stops at 2,000 may have listed nothing, and the mark would never move again. So it moves to the last
  email checked: all up to there were listed, or hidden and counted. `more_new` is then true.
- **Not chosen:** Gmail's own `category:` or `list:` searches. They are fast, but hide other emails than the documented headers.
- **Unchanged:** any other server that refuses the search still gives an error, never an unfiltered list.
- An email whose headers the server doesn't give is shown.

**Checked on the real mailbox**, read-only, against a separate reading of the headers: the same emails for limits 20, 50 and 100 (1.6 to 2.5 seconds), a
full count for 30 days, all folders, `has_attachment`, and 299 new emails in 3 pages, each shown once. No flag changed.

**Review (omp):** nothing high. Its medium finding is older than B98 and documented: with `unanswered` and several accounts a check that stops
at 2,000 gives `scan_limit_reached`, and `more_new` may be missing. Left as it is: a mark is refused with `unanswered`, so nothing can be passed over.
Two lows: a mark stays where it is when all new mail was hidden, as on every other server and with the ignore list, and it is documented
(accepted); and sentences in the docs that were wrong for Gmail (fixed). A nit on malformed headers (`List-Id :`) hides too much rather
than too little (accepted).

## B99

From the same test: 28 of the newest 100 emails had no preview, though `get_email` gave their text. All are HTML only, and their text starts 4 to 12 KB in,
after the styles, where a preview read 4 KB. Now the HTML bodies of 4 KB or more whose first 4 KB show no text are fetched once more, up to 32 KB. The
others are read as before. On the real mailbox none of the 100 is blank now; the list took 3.1 to 3.5 seconds, 1.5 to 2.1 without previews.

- **Fillers:** 25 of the 100 then showed `&zwnj;`. That reference and `&zwj;` and `&shy;` are decoded, and U+00AD and U+034F are dropped like the zero-width
  characters before them.
- **Time:** the pattern that removes styles took 49 ms for 32 KB of unclosed `<head`, so 5 seconds for a list of 100. It is linear now, and gives the same text on
  400,000 generated pieces of HTML.

**Review (omp):** nothing high or medium. Accepted: a mail server that sends the whole part when asked for its start, and an HTML part of exactly 4 KB, are
asked twice (one read too many, the right preview); and dropping the invisible characters also joins some Persian words and splits joined emoji, in
previews only, as it did for the raw characters before (the soft hyphen, U+034F and the three named references are new). Fixed: wording, and tests for part numbers, encoded HTML, an email that vanishes between the two
reads, and a server that sends the whole part. Its fix check of B98 found three more inexact sentences (fixed); that of B99 found nothing new.

## B100

Found by W9 below: on Gmail, `delete_email` with `permanent: true` answered `deleted: true`, and the email was still in All Mail. An EXPUNGE there only takes the folder's
label off; Gmail really deletes only from Trash and Spam. Now the server moves the email to Gmail's own Trash (by SPECIAL-USE, never a label that is only named so),
and removes it there by the UID that the move gave. When the second step fails, the result says that the email is in Trash. Without Trash over IMAP it is refused, and
nothing changes. Tested on the real mailbox: from a folder, from All Mail, from Trash, and an email with two labels: each gone everywhere, its neighbours unchanged.

**Review (omp):** one high finding, fixed: the second step trusted the UID that the move gave. With a wrong one, or with Trash numbered anew in between, another email in Trash would
have been gone for good. Now the message there must have the same Gmail ID (`X-GM-MSGID`) as the one that was moved, else nothing is removed; without an ID it is refused before any
change. Also fixed: a connection lost while the original of a copy is removed is an error that says so, no longer "still in" its folder; the tool's description and the docs; tests for a wrong,
an unknown and a missing UID, a refused move, and a lost connection. Left, and older than B100: `move_email` says "still in the source folder" too when the connection is
lost at that point. Its advice, not to try again, is right either way (fixed as B102).

**The fix on the real mailbox,** 2026-12-28, with five test emails: three were deleted for good, from a folder, from All Mail and from Trash. Each was gone from every folder, and of 124,631 entries
in 11 folders, compared by UID and flags, none was gone and none had changed.

## B101

From the same tests. When Gmail refuses a command, the error is only `Command failed`, or `Server refused to save the draft`, without Gmail's own words. Two cases:

- Gmail refuses a whole read (`NO Some messages could not be FETCHed`) when another connection removes an email from that folder at that moment. Trying again works, and
  the error should say so.
- Twice Gmail refused to save a draft, while many connections were open at once. The reason wasn't recorded, and it didn't come back in the later runs.

Now every refusal has the server's words: on one line, at most 300 characters, the password replaced, as a refused login already had. `imapflow` gives only `false` for a
refused search, flag change, copy, move or expunge, so [`refusals.ts`](../../src/lib/refusals.ts) takes the words where each command ends, on `imapflow`'s internal `exec`
(`search.ts` calls it too). The advice to read again is only given for a refused read, and speaks only of reading.
Unchanged: `the mailbox is full` and `it is larger than the server takes` stand in place of the words.

**Review (omp):** nothing high. Fixed: each error keeps its own words (a folder whose LIST was refused got an older refusal's, and a COPY refused without words got the MOVE's); the words
that were still missing for a refused EXPUNGE, for Drafts or Trash that can't be opened again, and for the original of a copy on Gmail; the advice to read again is conditional, and left out of the
result of a sent email; wording in the docs. Accepted: no extra warning about the words in every tool's description. They are one line in quotes, named as the server's, and a mail server that wants
to mislead can write the emails themselves. `mark_email` with several UIDs gives the words of one refusal, not one for each UID.

**Fix check (omp):** two leftovers, fixed: an original that had `\Deleted` already lost the words of a refused flag, and one whose EXPUNGE and next read were both refused was said not to be flagged. An operation of `imapflow`
that gives `false` without sending anything can't get an earlier one's words any more. Accepted: "Check its name" also stands after a refused LIST, and the words are kept by a promise nobody waits for, which can't fail with `imapflow`'s errors.

## B102

While the fixes were carried back to 2.0 to 2.3 (D70), each fault found in one version was tried on all of them. 3.0.1 had these too. The tests are in `results.test.ts`, `recipients.test.ts`, `read.test.ts`, `send.test.ts`, `drafts.test.ts`, `organise.test.ts`, `refusals.test.ts`, `mailtext.test.ts`, `config.test.ts`, `credentials.test.ts`, `statelock.test.ts` and `docs.test.ts`.

- A connection lost after the copy: `move_email`, `delete_email` and `send_draft` said that the server refused. The original may be gone or not, so the result says that it may still be there.
- Two calls on one draft whose UID changed meanwhile: `send_draft` could send a draft that `update_draft` was replacing.
- Recipients: an address without a domain, two addresses with blanks at the `@`, and a group without a name were taken; a valid name with a quoted address in it was refused; `update_draft` dropped a group that names no one.
- Results without a limit: a draft's recipients and files, `accepted` and `rejected`, a reply's subject.
- A mail server that asks to wait (Microsoft 365) was said to have refused, and `send_draft` could wait 5 minutes for a silent one after the send.
- Many moves or deletes with `uids` went on when the server asked to wait while an original was being removed; no more emails are copied then.
- A login that Gmail's sending server refuses didn't say that an app password is needed.
- A forward that Gmail or Thunderbird saved as a draft: `update_draft` took its sender's signature for the owner's and left the owner's out.
- A certificate refused in a STARTTLS that isn't required had Node's error alone, without the setting.
- A double quote out of place in `to`, `cc` or `bcc` (`5" pipes <ann@x.com>, 6" pipes <bob@x.com>`) hid a recipient in the name of the next, or made another address of the pieces. Such a text is refused as a whole, in a stored draft too, also when its recipients could be read (`5"x 6" monitor <bob@x.com>`): telling those apart was tried, and each exception let another one through.
- A comma missing before a recipient without a domain (`Ann <ann@x.com> Bob <bob>`): only Ann was read, with Bob in the name (found by omp in this review).
- `mark_email` gave the first refusal's words when the server asked to wait after it, so not that the rest can be marked in a few minutes (the same).
- `update_draft` left the owner's signature out of a forwarded email of the owner's own (the same).
- HTML as text: the cells of a table were run together (12 and 34 as `1234`), and so were its rows. Found, as the next two, by comparing our tests with those of
  nikolausm/imap-mcp-server and its forks on 2026-12-28 (read only, no code taken).
- A picture written into the text or the HTML as a `data:` address used up what a tool shows, so the words after it were missing.
- An invitation lost its `method` when it was forwarded or its draft was updated, so a mail program didn't offer to accept it.
- `save-password.ps1` could say that it had not saved the password: Windows can say for a moment that a credential isn't there while another program deletes one.
- Four tool descriptions said "still in the folder" where the result can say that it isn't known.
- A preview was empty when the mail server sent less than was asked for; 4 KB exactly was read twice.
- `from_changed` was missing for a draft without a sender; a header over 1 MiB gave the parser's own error; `MAX_RECEIVED_BYTES` was counted for each server in a process, not for the folder; an unfinished state lock stayed for ever; a damaged state file of any size was copied.

## Tests on real mailboxes

What D68 covers, on two of the owner's mailboxes: Gmail (an INBOX of about 62,000 emails) and a Dovecot server at a web host (17). Each result was compared with
what the mail server itself says.

| Part | Date | Gmail | Dovecot | Both in one server |
|---|---|---|---|---|
| Reading: folders, lists, searches, emails, conversations, new mail, the ignore list, automated mail | 2026-12-27 | Passed, but for B98 and B99 | Passed | Passed |
| Changing: marking, moving, archiving, attachments, drafts (new, updated, reply, forward), deleting to Trash, what is refused | 2026-12-28 | Passed | Passed | Passed (W7) |
| Sending, and the rest of what writes: W1 to W10 below | 2026-12-28 | Passed, but for B100 and B101 | Passed | Passed |

The changing part used only emails that it made itself, in folders of its own. No other email was changed, and what it made is in Trash. Not covered: a Google
Workspace account, and long conversations with much quoted text, which neither mailbox has.

### Sending, and the rest of what writes

The owner, 2026-12-28: send emails back and forth between the two accounts, and plan a test of everything that writes. G is the Gmail account, W the one at the web
host. Each part ran in both directions where that makes a difference.

| # | Part | What is tested | Emails sent |
|---|---|---|---|
| W1 | A new email | Plain text, HTML, Markdown, accents and emoji; Cc and Bcc (Bcc never shown to the others); the signature, and `signature: false`; one copy in Sent, not two and not none (`SMTP_SAVE_SENT` differs between G and W); it arrives in the inbox, not in spam | 8 |
| W2 | A nested conversation | Ten turns between G and W, by `send_email` and by `create_draft` with `send_draft`. After each: In-Reply-To and References, the growing quote, `\Answered` on the original, `unanswered` before and after. Then a branch from an older email (refused, then with `reply_to_latest: false`), a second email after one's own reply, a changed subject, and a forward out of the conversation with a reply to it. `get_thread` must find the same emails on G (Gmail's conversation) and W (by headers), and `get_email` must cut the long quote rightly | 16 |
| W3 | Who gets a reply | `reply_all`, own addresses left out, a `to` or `cc` that is given, `quote_original: false`, an HTML reply; a Reply-To that differs (`reply_to_differs`), as a draft only | 3 |
| W4 | Forwards | With and without attachments, an attached email (`.eml`), embedded images left out, a type that runs code marked `risky` (as a draft only) | 3 |
| W5 | Attachments | From `outbox/` to the other account and saved there, byte for byte: an accented name, a 5 MB file, several files; a file that isn't in `outbox/` is refused | 2 |
| W6 | Drafts | Each row of "Changing a draft's text"; attachments, Bcc and signature kept; a draft from another program; the same draft can't be sent twice; an email that isn't a draft is refused | 2 |
| W7 | Both accounts in one server | Each tool that writes changes only the account it names; each account sends as itself; an account without `ALLOW_SEND` is refused; `unanswered` leaves out the other account's emails; no `account` is refused | 4 |
| W8 | Many at once | 200 emails marked, moved and deleted in one call on W, 50 on G, all made by the test | 0 |
| W9 | Deleting for good | `ALLOW_PERMANENT_DELETE` on, for the test's own server only: one test email from a folder and one from Trash, and its neighbours stay. On G: is it really gone, or still in All Mail? The docs don't say | 0 |
| W10 | Settings and refusals | Sending by STARTTLS on port 587; recipients that can't be read; no recipient; an address given twice | 2 |

**Result, 2026-12-28:** every part passed at the end, W9 on G with the fix (B100). What else came out:

- About 60 emails were sent, not 40: some parts ran again after a mistake in the test itself.
- Every entry in every folder was compared before and after, by UID and flags: 124,472 on G and 42 on W. None was gone, and none had changed.
- G put several of W's first emails in Spam, though SPF, DKIM and DMARC pass: its own judgement of short emails from a new sender.
- W's host refuses `.eml` attachments, when sending and when receiving. An attached email was therefore tested in drafts only.
- `get_thread` on G leaves out replies whose subject was changed, since Gmail starts a new conversation there. On W all 15 were found.
- An address given twice in another letter case gets the email twice on W. The same address in To and Cc gets it once.

The rules:

- **Recipients:** only the two accounts, also as G's address with `+cc` in it, which arrives in G. The test program refuses any other address before it calls the server, also one that a reply works out by itself.
- **Emails changed:** only those that carry the test's own mark in the subject. Afterwards they go to Trash, the test folders are removed, and the owner's emails
  are compared with how they were before.
- **Settings:** sending and deleting for good are on only in the test's own servers. The everyday setups keep both off.
- **G and W are both the owner's.** With both in one server, neither counts as "someone else", so W2 and W3 use one server for each account.

**Left to the automated tests,** as they need a broken connection, a server that refuses, or a stranger's address: a recipient that the sending server refuses, a
connection lost while sending or moving, and mail servers without UIDPLUS or MOVE.

## Decisions

| # | Date | Decision |
|---|---|---|
| D66 | 2026-12-27 | The owner ("Accept it"): with the fixed `mailparser`, a stored draft's recipient that can be read in two ways is refused by `send_draft` and `update_draft`, and shown as one text in quotes when read ([B96](specs/B96-mailparser-fixed-release.md)). |
| D67 | 2026-12-27 | The owner ("Fix it"): `hide_automated` on Gmail is fixed in 3.0.1, as B98, though the release was to hold dependencies only. |
| D68 | 2026-12-27 | The owner ("We can do more in 3.0.1 better to test existing functionality before 3.1"): the Gmail live validation, planned for 3.1 (3.0's D63), is done in 3.0.1, with its fixes. |
| D69 | 2026-12-28 | The owner ("Moving forward on this project we branch of the previous task only after it is approved by omp"): the next task's branch is made only once `omp` has approved the previous task, which means that its last check leaves no defect (D75 in `PLAN-3.1.md`; at first: nothing at all). 3.0.1's four branches were made before this. |
| D70 | 2026-12-28 | The owner ("If the older releases need fixes please create backlog branches for them", "Fix any issues not just issues that we are backporting"): 2.3, 2.2, 2.1 and 2.0 get one more release each (2.3.2, 2.2.1, 2.1.2, 2.0.2) with these fixes and those of 3.0, and tests for each version's own features. Every fault found in one version is tried on all. This is an exception to "only the newest release gets fixes", and SECURITY.md says so. All four were released on 2026-12-28 ("Merge the approved PRs and create release except for 3.0.1"), each tagged on its own `backlog-v2.x.y` branch; 3.0.0 stays the latest until 3.0.1 is out. |
| D71 | 2026-12-28 | The owner ("Yes update all packages to latest in 3.1"): 3.1 starts with two items that take every package to its latest version, `nodemailer` 11 included (B103, B104 in `PLAN-3.1.md`). `@types/node` follows the lowest Node.js supported, 22. This changes D60, by which 3.1 has features only. |

## Close

Started by the owner on 2026-12-28, with pull request [#121](https://github.com/WebSpiderCA/imap-email-mcp/pull/121), after `omp` and `pi` had approved it (`pi`: no defect, two small remarks).

The version in every place at once, as in [3.0's close](PLAN-3.0.md#close-after-b95-the-owner-starts-it-d36), then the merge, the tag
`v3.0.1`, the GitHub Release and the email. The release's address changes with the version, in the README, the guide and the plugin
(`npm test` names each one that was forgotten). Nothing goes to npm, as with 3.0.0 (3.0's D64).
