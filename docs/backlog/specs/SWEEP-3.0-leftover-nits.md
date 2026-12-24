# SWEEP-3.0: leftover nits and the version 3.0.0

**Size:** M. **Comes from:** PLAN-3.0's Close, step 1. Model: `SWEEP-2.3-leftover-nits.md`.

## Goal

Every nit recorded during 3.0 is fixed or has a written reason why not, and the version is 3.0.0 in every place.

## Step 0: one table of everything

Columns: number, where it was recorded, the nit, checked against the code now (still true / gone / wrong), outcome. The rows come from:

1. Every line under a `Leftover nits` heading in `docs/backlog/specs/` for 3.0's items: B27 to B74, B91 to B95, FIX-*, and the ones 2.3's
   sweep left (its own fix check's nits, R2.3's). Earlier sweeps closed the older ones: check that, don't redo them.
2. `.run/backlog-3.0/kit/FOUND-DURING-CONVERSION.md` in C:/Code/imap-email-mcp (outside git, read only): every row that names the sweep, or that no
   later item closed. Many were closed by FIX-B37, FIX-B56, FIX-LOWS, B60 and B66: check each in the code.
3. "Recorded for after B58" in C:/Code/imap-email-mcp/.run/handoff/B58.md.
4. The specs' "What stays open", "Known limit" and "for the sweep" sentences.

A nit that turns out to change behaviour a user sees, or to need a design, isn't fixed here: it goes in the table as "own item" with a proposal.

### The table (2026-12-24)

Checked against the code at 38d702c. "Gone": a later item fixed it. "Own item": a user would notice the change or it needs a design, so it isn't
made here; the proposals are below the table. FOUND is `FOUND-DURING-CONVERSION.md`, B58h the list "for after B58" in B58's handoff (both outside git).

| # | Recorded in | The nit | In the code now | Outcome |
|---|---|---|---|---|
| 1 | B27 | The spec's code span after "now reads" holds a literal U+FEFF | True | Fixed |
| 2 | B32, B58h | `4294967295` is a literal in `parseUid` | Gone: `MAX_UID` in `constants.ts` (B59b) | None |
| 3 | B40, B58h | `errorField` in `accounts.ts` isn't verb-first; several copies of it | Gone: one `getErrorField` in `errors.ts` (B60, B66) | None |
| 4 | B41 N1 | The comments of `MAX_NAME_CHARS` and `MAX_NAME_BYTES` leave out the " (2)" to " (1000)" added after the cap | True, in `fileNames.ts` | Fixed: comments |
| 5 | B41 N2 | `markFromInternet`: "only a null `options` rejects", but a `closeSync` that throws does too | True | Fixed: comment |
| 6 | B57 | `acrossError`'s comment says it throws for a `message` that can't be made text | Gone: it catches that (FIX-LOWS) and says so | None |
| 7 | B57 | Type `toolSelection`'s result from `config.ts`, not by hand | Gone: `config.ts` has the type, and `server.ts` infers it | None |
| 8 | B60 | `describeOne`: a stack read before the message changed can print part of the old message among the frames | True | Left, by design: nothing tells the two apart, and the passwords are taken out all the same |
| 9 | B61 | `logFile.ts`, `append`: a line after a cut one that makes the file rotate starts the new file with an empty line | True | Fixed, with a test |
| 10 | B61 | `logging.test`: "plain on stderr" checks only the file | True | Fixed: the title says only what it checks (`tools.test` has the other) |
| 11 | B61 | A comment of 121 characters in `index.ts` | True | Fixed, and two more |
| 12 | B62 | `echo.ts`, `ask`: its return type is `unknown` | True | Fixed |
| 13 | B62 | Three slips in the specs of B94 and B95 | Gone: each one's Step 0 corrects them | None |
| 14 | B63 | `servers.sh` and `servers.ts` can choose different folders on Windows | True | Fixed: `servers.ts` looks in the script's order. No test: it needs Docker |
| 15 | B64 | `tls.test`: a `"boolean"` entry is accepted in any file | True | Fixed, with a case |
| 16 | B64 | `config.test`, "SMTP_SECURE=true an untrusted certificate": `smtp.errors` isn't looked at | True | Fixed |
| 17 | B65 | `no-types`: what it misses with the context `any` isn't exact (config, spec) | True | Fixed: comment, spec |
| 18 | B65 | The spec's `The value.` example fails for a parameter named `value` | True | Fixed: spec |
| 19 | B65 | `read.ts`: "the folders searchAllFolders takes" | True | Fixed: "searches" |
| 20 | B65 | CHANGELOG: "complete comments" is more than is asked | True | Gone with the entry: 3.0.0 has no development notes |
| 21 | B66 | `keepCorrupt`: "a power cut can't take both" says too much for Linux (comment, spec) | True | Fixed: comment, spec |
| 22 | B66 | Windows: a rename of the lock that keeps failing with `EPERM` is reported as "held for all of 5 seconds" | True | Own item (below) |
| 23 | B67, FOUND | README, CHANGELOG, a test's title: no mail server is "ever" told another account's address | True (the title is in `answered.test.ts`); `docs/architecture.md` has it right | Fixed: all three |
| 24 | B67 | Past 2,000 matches "only the newest are checked"; with `new_only` and a stored UID it is the oldest of the new | True: README, and the tools' description | Fixed in the README. The description is an own item (below), since the tool list doesn't change here |
| 25 | B67 | `answered.test`: "20 accounts with three addresses each"; the first has two | True | Fixed: title |
| 26 | B67 | One `all_folders` call can check up to 4,000 | True | Fixed: README |
| 27 | B67 | `more_new` is absent when the scan stops first; the README could say so | True | Fixed: README |
| 28 | B68 | README: an image whose alt text holds a link stays as typed | True | Fixed: README |
| 29 | B68 | `markdown.test`, `render`: the pattern takes `https:` with nothing after it | True | Fixed |
| 30 | B68 | `markdown.test`, "in proportion": the 0.05 seconds on top hide a slowdown of the fastest sources | True | Left: without it the test would fail by chance on a slow runner. What it can hide is under 0.05 seconds for 100,000 characters |
| 31 | B69 | The plan's close, "so merging it changes no file" | Gone: the text was rewritten | None |
| 32 | B69 | `naming.test`: a line break inside "(Enterprise Fork)" fails it, though its comment says it is fine | True | Fixed |
| 33 | B70 | The skill: `/mcp` shows no failure when a required setting is empty | True | Fixed: skill |
| 34 | B70 | The skill: "wrong version number" can stand inside `STARTTLS … failed`, with `SMTP_SECURE=false` already | True | Fixed: skill |
| 35 | B70, FOUND | `.env.example` shows an Outlook account | True | Fixed: iCloud in its place; a test |
| 36 | B69's review, FOUND | `.env.example` says to copy it to `.env`, which nothing reads | True | Fixed, with a test |
| 37 | B71 | `changelog-section.js`, `RULE`: an underline of one `-`, or `=` and spaces, is joined | True | Fixed, with a test |
| 38 | B71 | `RELATIVE_LINK`: a title in single quotes or parentheses leaves the link relative | True | Fixed, with a test |
| 39 | B71 | CHANGELOG: "both are attested" | True | Fixed |
| 40 | B74 | `docs.test`: the Type column of the fields several accounts add isn't compared | True | Fixed |
| 41 | B74 | `docs.test`: a bounds cell is compared by its numbers, not its words | True | Fixed: whole cells |
| 42 | B91 | `release.test`, `writeSbom`: npm still gets the `npm_config_*` of whoever runs it | True | Fixed |
| 43 | FIX-LOWS | The numbers' upper limit (9007199254740991) isn't in the documents | True | Fixed: README, Troubleshooting, `.env.example`, CHANGELOG |
| 44 | FIX-LOWS | The hard-link search's three errors don't show `SIGNATURE_FILE`'s path at startup | True | Fixed, with Troubleshooting and a test |
| 45 | SWEEP-2.3 N1, N2 | The second password pass; the connection log | Gone (R2.3) | None |
| 46 | R2.3 N1 | README: a refusal's recipients leave out own addresses and repeats ("no one but you") | Half true: own addresses are said, "no one but you" isn't | Fixed: README |
| 47 | R2.3 N2 | README's state folder: the folders holding a symlink's steps | Gone: it says so | None |
| 48 | R2.3 N3 | CHANGELOG 2.3.0: "Two behaviours" | Gone: "Three" | None |
| 49 | B9 New-1 to New-5 | The attachment folder's | Gone (the 2.1 sweep, its rows 64 to 68) | None |
| 50 | FOUND, B30 | `undisclosed-recipients <>` | Gone (FIX-LOWS) | None |
| 51 | FOUND, B32 | A hole in `uids`; years 0000 to 0099 | Gone (FIX-LOWS) | None |
| 52 | FOUND, B34 | `&constructor;` in a preview | Gone: a `Map` (FIX-LOWS) | None |
| 53 | FOUND, B36 | An empty From for a list that begins with a hole | An accepted change | None |
| 54 | FOUND, B37 | A repeated To, Cc or Bcc | Gone (FIX-B37) | None |
| 55 | FOUND, B38, B39 | A hard link to a signature; `duplicateKey`'s endless loop | Gone (FIX-LOWS) | None |
| 56 | FOUND, B40 | A password that isn't UTF-8; "took longer than 30 s" | Gone (FIX-LOWS) | None |
| 57 | FOUND, B41 | `checkFolder` passes an error without text; an empty mark stream | Gone (FIX-LOWS) | None |
| 58 | FOUND, B42 | A lost mark; `keepCorrupt`'s loop without a bound | Gone (B66) | None |
| 59 | FOUND, B43 | Settings read loosely | Gone (FIX-LOWS, D53) | None |
| 60 | FOUND, B44; B46, B58h | `searchUids` passes `undefined` on, and `assertExists` then fails | Gone (FIX-LOWS): the same error as `false` | None |
| 61 | FOUND, B45 | A failed STARTTLS upgrade's text | Gone (FIX-LOWS) | None |
| 62 | FOUND, B45 | nodemailer's `SMTPSentMessageInfo` lets undeclared fields read as `any` | True | Left: the type is nodemailer's, and a type of our own is a refactor |
| 63 | B45, B58h | `ErrorFields` is written in several modules | True in two, `compose.ts` and `move.ts`, one line each | Left: a refactor; the shared reader `getErrorField` exists |
| 64 | B46, B58h | A foreign error marked `unchanged` with a `message` that isn't text | True; nothing makes one | Left: unreachable |
| 65 | FOUND, B50, B52, B53 | A Sent copy refused with `false`; a refused flag; a save that throws | Gone (FIX-LOWS) | None |
| 66 | FOUND, B54 | `\noselect`; `include_html` unchecked | Gone (FIX-LOWS) | None |
| 67 | FOUND, B55 | `update_draft` loses an address group's name | True | Left, by design: nodemailer drops a structured group with its members, and a header written as text breaks the rule on recipients. Every address is kept |
| 68 | FOUND, B56 | A draft sent twice; a call that rejects after the send | Gone (FIX-B56) | None |
| 69 | FOUND, B57 | An unknown `account` cut in the middle of an emoji | True; `quoted` in `accounts.ts` does the same | Fixed: both use one function that cuts between code points; a test |
| 70 | FOUND, B57 | A thrown value without text fails a read across accounts | Gone (FIX-LOWS) | None |
| 71 | FOUND, B58h | README's Development names `.js` modules; CHANGELOG "No module is converted yet"; test titles | Gone (B62, B72) | None |
| 72 | B58h | `process.exit()` in `index.ts` | True | Left, by design: B61 keeps exit 0 on a closed pipe, and `stop()` must not go on to start the server |
| 73 | B31, B58h | The error classes set no `name` | Gone (B60) | None |
| 74 | FOUND, B59a | Switches that aren't checked; maximums not in the schemas | Gone (B59b) | None |
| 75 | FOUND, B63a | A hanging test has no time limit | Gone: `--test-timeout` (B63b) | None |
| 76 | FOUND, B64 | A certificate refused under TLS from the start names no setting | Gone (B60) | None |
| 77 | FOUND, B71 | 5 high findings for people who install; the first publish by hand | Settled: D60 and 3.0.1; the plan's close, step 5 | None |
| 78 | FOUND, B72 | macOS: `xattr` gets the whole environment, `IMAP_PASSWORD` included | True | Fixed, with a test |
| 79 | B72, FOUND | The documents' paths and test titles aren't checked in CI | True: `docs.test.ts` checks links and anchors | Fixed: paths and titles, in `docs.test.ts` (`npm test`, so on every push) |
| 80 | B72, FOUND | `SECURITY.md`'s versions | True | Fixed |
| 81 | B72, FOUND | `bugs` in `package.json` links to Issues, which are off | True | Fixed: it names CONTRIBUTING.md. Taken out, npm would fill in the Issues page itself |
| 82 | FOUND, B69 | A version bump starts no dry run of the release | True | Fixed, with a test. `release-check.js` then refused an undated `[3.0.0]` in a dry run too: now only for a tag |
| 83 | FOUND, B73b | The `claude mcp add` lines don't give the two switches as `false` | True | The next step of the close, the README's rework, as recorded there |
| 84 | FOUND, B91 | `dom-serializer` 2.0.0 has two medium advisories npm doesn't list | To look at in 3.0.1 (B96), which replaces what brings it in | None |
| 85 | FOUND, B92 | `npm audit` got an HTTP 400 in CI | True | Fixed (below), with a test |
| 86 | FOUND, B95 | README: a swapped `outbox/` "can't attach a file from elsewhere" | True | Fixed: README, `docs/architecture.md` |
| 87 | FOUND, B65 | `lint-staged` asks for Node 22.22.1, CONTRIBUTING says 22.18 | True | Fixed: CONTRIBUTING says 22.22.1, and why |
| 88 | FOUND, owner | PLAN-3.1's close doesn't name the GitHub Release | True | Fixed |
| 89 | B66 | What stays open: an empty `.tmp` folder; a power cut; network drives; 2.3 and older | True | By design: README and the threat model say it |
| 90 | FIX-B56 | Recorded: another name of one server counts as another mailbox; a draft whose flag a user takes off | True | By design (that spec) |
| 91 | B73c | The sizes in Saving tokens aren't renewed by a test | True | Fixed: measured again with 3.0.0; no figure changed. README's own, older figures too |

FOUND also holds five notes that aren't nits, so they have no row. For the close, and in B71's spec: npm taking this repository's OIDC token
is unproved until 3.0.1, and a tag's run that packs other bytes than the tarball published by hand can't attest 3.0.0. Documented, in the
plugin's README and the guide on security: a trusted project's `env` block can turn on sending. Settled in their items: `getErrorField`'s copies
(row 3), and the CodeQL run on B69's last commit.

**Own items, proposed for 3.1** (each a few lines):

- **22:** a state-folder lock that Windows keeps refusing to rename is reported as "held for all of 5 seconds". Give the system's code instead.
  `takeLock` has to hand on why it failed, and the message is one a user sees.
- **24:** the description of `list_emails` and `search_emails` says "only the newest are" checked. With `new_only` it is the oldest of the new
  ones. One clause, but it changes the tool list.

**`npm audit` in CI (85).** The failed job was Windows with Node 22 (run 51546742966, attempt 1), so npm 10. Its log: "400 Bad Request - POST
.../security/audits/quick", with npm's notice "This endpoint is being retired. Use the bulk advisory endpoint instead."

- npm's pages ([v11](https://docs.npmjs.com/cli/v11/commands/npm-audit), [v12](https://docs.npmjs.com/cli/v12/commands/npm-audit), read
  2026-12-24) say that npm asks the bulk advisory endpoint since version 7, and still describe the old one as what it falls back to. npm's changelog says otherwise:
  from 11.0.0 on it doesn't fall back ([npm/cli#7911](https://github.com/npm/cli/pull/7911)). So no npm that CI uses depends on the
  old endpoint, and nothing breaks when it is gone; in that job the bulk endpoint had failed first, and npm 10 hides that behind the 400.
- Tried with a stand-in registry that answers 503, 400 or no JSON: npm 10.9.8, 11.21.3 and 12.2.3 all exit with 1 ("audit endpoint returned
  an error"), and with 0 only for a real answer without findings. A fault never passed as "no findings".
- A finding exits with 1 too, so CI tells the two apart by npm's words, "audit endpoint returned an error", the same in all three. Only that
  is asked again, three times in all, and then the job fails. A finding, or anything else, fails at once. `release.yml` asks once: a person
  reruns it.

**The changelog's date.** `[3.0.0]` has none until the release pull request. `release-check.js` and `changelog-section.js` stopped at such a
heading, in a dry run too, and a version bump now starts one. They take it now, and a pushed tag is still refused for it.

**No development notes in `[3.0.0]`:** the seven bullets on tools, tests and CI are gone, since no user notices them. The TypeScript
sources are named where the entry point is.

**Not done here:** 83 (the README's rework). **For the release pull request:** the date in `[3.0.0]`, and its own number in the line of pull requests.

## Must be in it

- **Security, low:** `markFromInternet`'s `xattr` child on macOS gets the whole environment, `IMAP_PASSWORD` included. Give it the trimmed one the
  credential reader's child gets, with a test that would have caught it.
- **README and CHANGELOG say no mail server is "ever" told another account's address.** Only the searches keep it private; a reply_all keeps
  your other address, and those servers see it. Correct both.
- **README's Attachments section** says a folder swapped for a junction and back during the checks "can't attach a file from elsewhere".
  Say what is refused, without "can't", and add to `docs/architecture.md`, "What is not covered": a program that already runs as you, may
  rename folders in ATTACHMENT_DIR and times several swaps exactly could still get past the checks, for `outbox/` and `received/`. In plain words,
  without the order of steps.
- `.env.example`: no Outlook account, and nothing that says the server reads a `.env` file.
- README's Development section names `.ts` modules. (The README's rework is the next step of the close: only what is wrong is changed here.)
- release.yml's dry run also starts on a changed `package.json`.
- The docs path checker of B72 (C:/Code/imap-email-b72/.run/tmp/b72/check-docs.mjs): see what `test/docs.test.ts` doesn't check yet, and add only that there.
- `package.json`'s `bugs` links to Issues, which are off: point it at a page that exists, or take it out.
- `lint-staged` 17.7 asks for Node 22.22.1: CONTRIBUTING says 22.18 is enough to contribute. Make the two agree.
- CI's `npm audit` got an HTTP 400 once, and npm says that the endpoint is being retired: find out from npm's own pages which npm versions use
  the new one, and what CI must do. A registry fault must not pass as "no findings".
- `docs/backlog/PLAN-3.1.md`, Close: it makes the GitHub Release too. PLAN-3.0's statuses are right for every item.

## The version

- 3.0.0 in `package.json`, the lock file, `plugin/.claude-plugin/plugin.json` and `plugin/.mcp.json` (`test/plugin.test.ts`), and wherever
  `git grep -n "2\.3\.0"` shows the current version rather than history.
- `CHANGELOG.md`: `[Unreleased]` becomes `[3.0.0]`, without a date (the release PR sets it; check what `scripts/release-check.js` says of that and
  that nothing in CI fails). It starts with what it means for an existing setup, then Breaking (the npm name, the `dist/` entry point, the
  Node minimum, unrecognised settings, and 2.3's upgrade note AC4 and ST8), and says nothing twice. Every item B27 to B95 that a user notices is in
  it, and nothing that they don't.
- `SECURITY.md`: 3.0.x gets fixes, 2.3.x and older: update.
- `npm run docs:sizes` again: the figures, the version and the date in `docs/guide/saving-tokens.md`.
- `npm run docs:tools` changes nothing.

## Traps

- A nit's text can be out of date: read the code first. "Gone" and "wrong" are good outcomes.
- No refactor, no new feature, no reworded message that a test or the troubleshooting page quotes without changing both.
- 2.3.0's users read the CHANGELOG to decide: facts, not marketing.

## Tests

One for each fixed nit that a test would have caught; say in the table where none makes sense.

## Review

### SWEEP-3.0 review (PR #103), step 1

omp on bbaeefb, 2026-12-24 08:34 to 08:43: 156,645 tokens in, 65,470 out, 10,787,840 cached, $0.07. No defect; five low findings and a nit.
The rows marked "own" are the review stage's.

| Finding | Outcome |
|---|---|
| 1. CHANGELOG: "tells no mail server another account's:" has no noun | Fixed: "address" |
| 2. "Not released yet: on `01234567`." reads badly | Fixed: "Not released yet; made from ..." |
| 3. `findProblems`' comment is out of date; new lines over 120 columns in the two release scripts | Fixed. Older long lines stay |
| 4. The `.env.example` test looks for names as parts of the text, so a deleted `IMAP_TLS` or `IMAP_PASSWORD` isn't missed; the indented examples aren't read | Fixed: whole names before their `=`, indented ones too |
| 5. The wait for the test server's TLS error is 2 seconds | Fixed: 10 seconds; it ends as soon as the error is there |
| 6. `LogFile` asks for the file's size twice per line | Fixed: once. The buffer made only for its length at a rotation stays: a rotation is rare |
| One test of `attachmentfolder.test.ts` failed in omp's run | Not the code: alone it passes, 30 of 30, in omp's worktree and in the PR's |
| Own: CI's `npm audit` asked again for a finding too, 40 seconds and two runs for nothing | Fixed: only "audit endpoint returned an error" is asked again. Tests; and the step tried with npm 10 and a stand-in registry that is clean, has a finding, or doesn't answer |
| Own: README's 50,000 characters for "every tool" is with `IMAP_STATE_DIR` too, which it didn't name | Fixed |
| Own: CHANGELOG didn't say that the tool list is a fifth larger than 2.3.0's (28,500 to 34,100 characters, measured with v2.3.0's code) | Fixed: under structured results, which are most of it |
| Own: CHANGELOG didn't say that the move to TypeScript changed nothing by itself | Fixed: one clause at the entry point |
| Own: 2.1.1's CHANGELOG entry said that a folder swapped "can't redirect a write or an attachment", as the README did (row 86) | Fixed |
| Own: five notes in FOUND have no row | Named below the table: none is a nit |

Rows marked "gone" checked again in the code by the review stage: 2, 3, 6, 7, 47, 48, 50, 51, 52, 55, 56, 57, 58, 60, 61, 65, 66, 70, 71, 73, 74, 75
and 76. All are right.

### SWEEP-3.0 review (PR #103), fix check 1

omp on 57b5461, 2026-12-24 08:47 to 08:50: 44,783 tokens in, 22,348 out, 1,199,744 cached, $0.01. **Confirmed**: no defect, no failing gate.

| Finding | Outcome |
|---|---|
| `changelog-section.js:83` is still over 120 columns, and it is a line of this PR | True: recorded below |
| Note: a network error (DNS, a reset) prints another message, so CI wouldn't ask again | Wrong: npm ends every failed request with "audit endpoint returned an error". Tried with a closed port and an unknown host |

#### Leftover nits (fix check 1)

- `scripts/changelog-section.js:83`: the error's text makes the line 123 characters.
