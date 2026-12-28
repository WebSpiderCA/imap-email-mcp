# Backlog 3.0.1: plan

**Focus:** dependencies only. A patch release after 3.0.0 and before 3.1, so that 3.1 holds features only (D60, the owner,
2026-12-24: "Make it a 3.0.1 release so 3.1 is just features not dependants"). No new feature, and no tool changes. It starts when the
owner says so (3.0's D65). Since then the owner widened it (D67, D68): it also tests what 3.0 already does on real mailboxes, and fixes what that finds. New features still wait for 3.1.

**Why:** an install of 3.0.0 shows 5 high `npm audit` findings, all from `domutils` under `mailparser`. This repository's
`overrides` don't reach an install, and packing `mailparser` inside the package broke npm commands for users
([B91](specs/B91-bundle-mailparser.md)).

**Base:** branch `backlog-v3.0.1`, cut from `main` at 3.0.0. **Reviewer:** `omp` (D23). The gate is
[3.0's](PLAN-3.0.md#gate-every-item).

| Item | What | Size | Status |
|---|---|---|---|
| **[B96](specs/B96-mailparser-fixed-release.md)** | Replace `mailparser`, or take its fixed release | M | Built with its fixed release, 3.15.15; reviewed by omp |
| **B97** | The IMAP ID holds the name and version only, with the newest `imapflow` too | S | Built; reviewed by omp |
| **B98** | `hide_automated` works on Gmail | S | Built; reviewed by omp |
| **B99** | Previews of newsletters | S | Built |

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

**Left:** `nodemailer` 10.6.11, which an install picks and the lock file (10.6.7) doesn't have, words one refusal differently: for
`Ann <ann@x.com> Bob <bob@x.com>` in a call it names the whole entry, not the second address. Still refused; a test in
`recipients.test.ts` has to change when it is raised.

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
after the styles, where a preview read 4 KB. Now the HTML bodies that go on after 4 KB and have shown no text are fetched once more, up to 32 KB. The
others are read as before. On the real mailbox none of the 100 is blank now; the list took 3.1 to 3.5 seconds, 1.5 to 2.1 without previews.

- **Fillers:** 25 of the 100 then showed `&zwnj;`. That reference and `&zwj;` and `&shy;` are decoded, and U+00AD and U+034F are dropped like the zero-width
  characters before them.
- **Time:** the pattern that removes styles took 49 ms for 32 KB of unclosed `<head`, so 5 seconds for a list of 100. It is linear now, and gives the same text on
  400,000 generated pieces of HTML.

## Tests on real mailboxes

What D68 covers, on two of the owner's mailboxes: Gmail (an INBOX of about 62,000 emails) and a Dovecot server at a web host (17). Each result was compared with
what the mail server itself says.

| Part | Date | Gmail | Dovecot | Both in one server |
|---|---|---|---|---|
| Reading: folders, lists, searches, emails, conversations, new mail, the ignore list, automated mail | 2026-12-27 | Passed, but for B98 and B99 | Passed | Passed |
| Changing: marking, moving, archiving, attachments, drafts (new, updated, reply, forward), deleting to Trash, what is refused | 2026-12-28 | Passed | Passed | To do |
| Sending: only to the owner's own addresses, each with their OK | | To do | To do | To do |

The changing part used only emails that it made itself, in folders of its own. No other email was changed, and what it made is in Trash. Not covered: a Google
Workspace account, and long conversations with much quoted text, which neither mailbox has.

## Decisions

| # | Date | Decision |
|---|---|---|
| D66 | 2026-12-27 | The owner ("Accept it"): with the fixed `mailparser`, a stored draft's recipient that can be read in two ways is refused by `send_draft` and `update_draft`, and shown as one text in quotes when read ([B96](specs/B96-mailparser-fixed-release.md)). |
| D67 | 2026-12-27 | The owner ("Fix it"): `hide_automated` on Gmail is fixed in 3.0.1, as B98, though the release was to hold dependencies only. |
| D68 | 2026-12-27 | The owner ("We can do more in 3.0.1 better to test existing functionality before 3.1"): the Gmail live validation, planned for 3.1 (3.0's D63), is done in 3.0.1, with its fixes. |

## Close

The version in every place at once, as in [3.0's close](PLAN-3.0.md#close-after-b95-the-owner-starts-it-d36), then the merge, the tag
`v3.0.1`, the GitHub Release and the email. The release's address changes with the version, in the README, the guide and the plugin
(`npm test` names each one that was forgotten). Nothing goes to npm, as with 3.0.0 (3.0's D64).
