# FIX-LOWS: the low bugs found during the conversion

**Size:** M. **Order:** after FIX-B56, before B59. **Kind:** bug fixes. **Status in the plan:** proposed; the plan has no
row for these yet (D37 says each gets fixed after B58 but names no item). Add one row for it.

## Goal

Fix the low findings in `FOUND-DURING-CONVERSION.md` that don't belong to another item, one commit per module, each
with a test that fails without it. Read that file first: it has each bug's detail and suggested fix.

## What to fix

| Module            | Fix                                                                                                                         |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------- |
| validation        | `parseUidTarget` refuses a list with holes; `parseDate` refuses years before 1900 instead of reading 0050 as 1950           |
| messageParts      | the HTML entity lookup ignores `Object.prototype` names (`&constructor;`)                                                   |
| format            | an empty group shows its name without `<>`                                                                                  |
| signatureFile     | the ATTACHMENT_DIR rule compares the open handle's device and file id, as the accounts file does (D16)                      |
| accounts          | `duplicateKey` stops at the end of the text                                                                                 |
| credentials       | Linux refuses a stored value that isn't UTF-8; "timed out" only when the timeout fired                                      |
| attachments       | `checkFolder` fails closed on an error with neither code nor message; a failed Zone.Identifier write leaves no empty stream |
| imapClient        | `searchUids` treats `undefined` as it treats `false`; the callers' `as number[]` then go                                    |
| smtpClient        | a STARTTLS that fails for a reason other than the certificate says nothing was sent                                         |
| send              | `appendSent` treats APPEND's `false` as a failed copy                                                                       |
| tools/organise    | `mark_email` with one uid reports a refused STORE as the list form does                                                     |
| tools/attachments | `download_attachment` lists the files already saved when a later save fails, with that error on its own entry               |
| tools/read        | `\Noselect` matched in any letter case; `include_html` checked as a boolean, as every other flag is                         |
| config            | see the open question                                                                                                       |

Not here: `keepCorrupt`'s loop (B66), the three error-field helpers (B60), nodemailer's `any` fields (B62's refactors),
README's module list (the 3.0 close).

## Traps

- Each fix changes behaviour on purpose: name the old and the new result in the PR, and add a CHANGELOG line for each a
  user could see.
- `include_html: "true"` works today by accident; after the fix it is an error. That is a visible change: list it under
  `### Changed`.
- mark_email: an error after some flags were set must not read as "nothing happened".
- If a fix turns out larger than about 40 lines of code, leave it out, say so in Step 0, and give it its own item.

## Tests

One or more per row, each run against the old code once to show it fails.

## Open questions

- **Settings read loosely** (`IMAP_TLS=False` stays on, `ALLOW_SEND=yes` counts as off, numbers accept `0x10`). Default:
  an unrecognised value stops the server at startup with a message naming the setting and the values it takes. This can
  stop a server that starts today, so it goes under `### Breaking`. **Decided by the owner, 2026-12-23: the server stops
  (D53).**

## Step 0

Checked against `b64-codeql-tls-lint` at facb664 on 2026-12-23 (Windows, Node 22.22.3, imapflow, nodemailer and
mailparser as locked), then merged with its later head 103cfc4 (FIX-B56 and B64's review fixes) before the two send rows.
Every row of the table is in the code as described, but for the two notes under "Settings".

**What each fix does, where the spec left a choice**

- `parseDate`: every year before 1900 is an error of its own (`must be a date from 1900-01-01 on`), 0100 to 1899 too.
- `format`: a bare name with an `@` is written as an empty group (`"evil@x.example":;`). nodemailer's addressparser reads
  `"evil@x.example"` alone, and `"evil@x.example" <>` as shown until now, as that address, so a listing's `to` given back
  as `to` could gain a recipient the sender chose (against CS3).
- `signatureFile`: the path must still lead to the file the handle holds (device and file id), else `was replaced while it
  was read; try again`. A hard link is looked for only when the file has more than one link: the attachment folder is
  walked, at most 50,000 entries, and past that the file is refused. Without an attachment folder nothing changes.
- `credentials`: `killed` is set only by `execFile`'s own timeout (a test runs both cases); another signal is named.
- `imapClient`: `resolveSpecialFolder` had the same one-case `\Noselect` match as `list_folders`, so it is fixed too.
- `mark_email` with one uid: a result, not an error, since one of two changes may have been made: `not_updated: [uid]` as
  with `uids`, and `flags` as fetched afterwards. A STORE or fetch that rejects still rejects with its own error.
- `download_attachment`: the later attachments are still tried. The entry says the file may have been saved, because the
  one known way to get there (a test setting) throws after the write.
- `smtpClient`: nodemailer reports a TLS error during the handshake and one after it alike, and after it the password may
  have been sent. Only its log tells them apart. As built, a `logger` looked for the entry "Connection upgraded with
  STARTTLS"; the review turned that round (a missing entry read as "nothing was sent"): the logger now looks at the
  commands nodemailer logs before it sends them (`transactionLog`; it hides the credentials), and "neither the password
  nor the message was sent" is said only while the last one is `STARTTLS`. No such entry: nodemailer's own error. A reset
  or a timeout during the handshake is reported the same way.

**Settings** (the open question). Built as the spec's default. The owner's answer, 2026-12-23: an unrecognised value stops
the server at startup, as built, not a warning (D53).

- `ALLOW_SEND=yes` counted as on, not off as the spec says; it still does, with `true`, `on` and `1`.
- `False` for `IMAP_TLS`, `SMTP_SECURE` and `*_TLS_REJECT_UNAUTHORIZED` is reported, not taken as `false`: it left the
  protection on until now, and an upgrade must not turn it off silently. `IMAP_REQUIRE_TLS` and `HIDE_AUTOMATED` take any
  case already and are unchanged.
- A blank `IMAP_CONNECTION_TIMEOUT` no longer hides `IMAP_AUTH_TIMEOUT` (B43's third point).
- B64's check let the certificate settings be named only in `accounts.ts` and where `config.ts` reads them. As built, the
  new check took its names from `ACCOUNT_SETTINGS` by a pattern, which B64's check couldn't see. Since the review it
  names them plainly in `TLS_SETTINGS`, and `test/tls.test.js` pins that list and its one use, and refuses any assignment
  to `env[...]` in `config.ts`.

**Rows added after the spec**

- B57's review (a read that throws a value with no text): done, in `server.ts`.
- B55 (update_draft loses an address group's name): **not done.** nodemailer drops a structured `{ name, group }` entry
  without a word, members included (tried: the existing CO11 test then loses its Cc), so it needs the header written as
  text, which the rule on structured recipients forbids, or a change in nodemailer. It is cosmetic and every address is
  kept; for the nits sweep to decide.
- B57's cut emoji (nits sweep), `keepCorrupt` (B66) and B64's certificate wording (B60) are other items'.

**Tests.** 25 new tests in the build (the review's are in its section). Against the base's `src/` 24 fail; the other one ("a TLS failure after the upgrade") guards against
saying too much and fails when the upgrade check is removed. No existing assertion was edited.

## Review

### FIX-LOWS review (PR #75), step 1

omp reviewed d18daa4 on 2026-12-23 (15 minutes, 99 commands, $0.09); the findings marked "own" are the reviewing agent's.

| Finding | Outcome |
| --- | --- |
| own, defect: if a later nodemailer (`^10.6.7`) changes or drops the log text "Connection upgraded with STARTTLS", a TLS failure after AUTH says the password was not sent | Fixed: said only while the last command nodemailer logged is `STARTTLS`; without that entry its own error is passed on. Tests with the log silent, reworded and relabelled |
| own: a reset or timeout during the handshake kept its own error, though the CHANGELOG says "whatever the reason" | Fixed by the same change; a test with a reset |
| own: the certificate settings' names were taken by a pattern B64's check can't see | Named plainly in `TLS_SETTINGS`; `test/tls.test.js` pins the list and its one use, and refuses an assignment to `env[...]` in `config.ts` |
| 1 (and own), defect: a number of 309 digits or more is read as Infinity and accepted | Fixed: `Number.isSafeInteger`, as the accounts file has it |
| 2 (and own): an attachment folder that can't be searched is reported as SIGNATURE_FILE's error; a file removed during the read is "does not exist" | Fixed: its own text; "was replaced while it was read" |
| 3: without file ids (inode 0) every file compares the same | Fixed for hard links: refused, naming the reason. A re-pointed path can't be told there: the real path alone decides, as `attachments.ts` does; documented |
| 4, 5: stale comments in `search.ts` and `accounts.ts` | Fixed |
| 6: `unexpected error ()` for an empty message | Fixed: "no error text" |
| 7: `formatAddress` can return undefined | Fixed: "" (the listing is the same) |
| 8: the docs don't say a blank setting counts as not set | Fixed in README, CHANGELOG and .env.example |
| 9: the 50,000-entry cap comes after the whole folder is read | Fixed: read one entry at a time |
| own: a comment in `send.test.js` was left above the wrong `describe` | Fixed |

### FIX-LOWS review (PR #75), step 3: fix check 1, confirmed

omp checked 6f74e42 at 7cec4d0 (which merges #73's final head) on 2026-12-23: every finding fixed, no defect, two nits
(14 minutes, 62 commands, $0.05).

#### Leftover nits (fix check 1)

- `README.md` (the line under the settings table, and the "positive whole number" troubleshooting entry), `CHANGELOG.md`
  (Breaking) and `.env.example`: the numbers' upper limit, 9007199254740991, isn't mentioned.
- `src/lib/signatureFile.ts`, `hasLinkTo`: its three errors never show SIGNATURE_FILE's path, also at startup, where the
  others do.
