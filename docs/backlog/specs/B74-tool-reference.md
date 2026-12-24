# B74: the generated tool reference, troubleshooting and FAQ

**Size:** M. **Decision:** D29. **Needs:** B59's definitions.

## What to build

1. `scripts/gen-tool-reference`: reads the tool definitions with every setting on and writes `docs/reference/tools.md`: for each
   tool its description, the setting it needs, a table of arguments (type, required, bounds, default, meaning), the result's
   fields for the tools with an `outputSchema`, and whether it reads, changes or can't be undone. Written deterministically.
2. `npm run docs:tools`, and `npm run docs:check`, which writes to a scratch file and fails when the committed one differs. CI's
   lint job runs the check.
3. `docs/guide/troubleshooting` and `docs/guide/faq`: moved out of the README and extended with every startup error and the
   common run-time ones, by the text the user sees, so a search finds it. The README keeps a short pointer.

## Traps

- Descriptions change with the settings (`IMAP_STATE_DIR`, `ATTACHMENT_DIR`, several accounts): generate from one fixed
  config, and mark what depends on a setting.
- Descriptions hold `|`, backticks and `<why>`: escape them for a Markdown table.
- Line endings: the check must pass on Windows and Linux alike. Prettier must leave the generated file as it is.
- README anchors that other pages, error messages or old releases link to: `git grep` them, and keep the headings or fix the
  links.

## Proof

Change one description: `docs:check` fails, and passes after `docs:tools`. A test that every error text quoted in
troubleshooting still exists in `src/`.

## Docs

CHANGELOG. This is the last item: afterwards the backlog waits, since the owner starts the 3.0 close (D36).

## Open questions

None.

## Step 0

Built on 2026-12-23 on b68-markdown-bodies, with b69-rename and then b72-security-architecture
merged in (B72 left the generator's commands in CONTRIBUTING.md and the links from docs/architecture.md to this item). Three items are built at a time now, and this one
comes before the other documentation items: CI keeps the reference current, so they needn't come first.

### The reference

- **Where each fact comes from:** the definitions a client gets (`toolDefinitions`), made from fixed settings. A setting's
  part is found by leaving that setting out and comparing the two lists: the tools, arguments, result fields and sentences
  that go are the ones that need it. The effect is the tool's annotations, the group is `TOOL_GROUPS`.
- **Two lists are by hand,** the settings to leave out (`SWITCHES`) and those that only change a number (`LIMITS`). A test
  tries every setting the server has, and fails when one that changes the tool list is in neither.
- **Defaults** are not in the schemas, since the server applies them and the descriptions state them. The column is read
  from the description. A test fails when a description says "default" and the column is empty. Putting them in the schemas
  would change the tool list for every client.
- **Result fields** have a type and no meaning: the schemas leave that to the descriptions. `list_emails` and
  `search_emails` have no field that is always there, because `account: "all"` gives another shape.
- **The text is the server's, word for word**, though it speaks to the AI. The page says so. A test reads the page back as
  Markdown and compares.
- A schema keyword, or a change by a setting, that the script has no words for stops it, so nothing is left out unseen.
- `docs:check` compares in memory and writes no scratch file. It ignores CRLF, which Git on Windows checks out.
- The script formats with Prettier's own API, so `format:check` and lint-staged leave the file alone. A Prettier update may
  need `npm run docs:tools`.
- The script ships in the npm package, as all of `scripts/` does, but can't run there: `src/` isn't in it.

### Troubleshooting and the FAQ

- The README had no FAQ to move, so it is new. Its Troubleshooting section moved. The heading stays as a pointer, since
  the changelog links to it. The old entries were bold text, not headings, so no anchor is lost. The errors in `src/` that
  name the README mean sections that stay there.
- The README quoted most messages in part. The new page quotes them whole, with `<...>` for what changes and `…` where a
  long one is cut.
- **How the quotes are checked:** `test/support/messages.js` reads every string of `src/` with TypeScript's parser, joins the
  concatenated ones, and matches a quote against whole strings, their gaps filled. A gap that a constant fills takes that
  constant's value only; any other takes a marker, or a string or a constant's number of the same or an imported file. A changed word anywhere in the quote fails; so does a fragment.
- A second test goes the other way: a startup problem that isn't quoted fails. A later item that adds one has to add it
  to the page.
- Errors from the network and from the mail libraries aren't quoted, since their text isn't in `src/`.

### Where the FAQ's answers come from

| Answer | Source |
|---|---|
| Sending, deleting, approval | `config.ts` (`envSwitch`, off by default), `organise.ts`, README "Security Best Practices" |
| Not marked as read | every read opens the folder with `readOnly: true`; `\Seen` is set only in `organise.ts` and on new drafts and Sent copies |
| Trash, a draft's old version | `delete_email`'s description, `update_draft`'s annotation |
| Emails that give instructions | `UNTRUSTED` in `tools/common.ts`, server.ts's safety model |
| Missing tools | `TOOL_NEEDS`, `toolSelection`, index.ts's startup line |
| Finding email | `tools/read.ts`, `DEFAULT_LIMIT` and `MAX_LIMIT`; the search is the server's (`searchUids`) |
| Tokens | README's measured sections |
| Providers, OAuth | `imapClient.ts` and `smtpClient.ts` log in with a user and a password only |
| 20 accounts; two clients | `MAX_ACCOUNTS`; `stateLock.ts`, README "Logging" |
| Mail twice in Sent | `sentCopySkipped` in `send.ts` |
| Where mail goes | `src/` opens connections with imapflow and nodemailer only, and nodemailer's file and URL access is off |
| The password | `redactSecret` and `logger.ts`; README "Keeping your password out of the config" |
| Files | the settings that take a path; `attachments.ts`, `signatureFile.ts`, `accounts.ts`, `checkState.ts`, `logFile.ts` |

### Proof

- `mark_email`'s `seen` reworded: `docs:check` fails and names line 366; after `docs:tools` it passes, and that line is the
  only one changed.
- One word changed in a `SIGNATURE_FILE` error: both quote tests fail, each naming the message.
- The file checked out with CRLF, and the check run from another folder, with other settings, locale and time zone: passes.

## Review

### B74 review (PR #88), before step 1

b72-security-architecture was merged in again with B68, B69 and B71. The review stage's own reading, before omp's:

| Finding | Outcome |
|---|---|
| The quote test let wrong quotes pass: any setting's name or any constant's number of the same or an imported file filled any gap. Of 2,366 wrong quotes made from the page's (another setting, another number), 796 passed, such as `IGNORE_SENDERS has <n> entries; the most is 500`. So a limit could change and its old number stay on the page | Fixed: a gap that a constant fills takes only that constant's value. 221 pass now. Most of those are another setting's name in a message the code can print about that setting too; the rest are gaps filled by a parameter, whose value can't be read from the source |
| It also failed for a right quote whose number is worked out in the message (`${MAX_NESTING - 1}`) | Fixed: the number is worked out |
| With several accounts `list_emails` and `search_emails` say one sentence more since B67's review, and the reference left it out unseen | Fixed: the section on several accounts shows it, and the script stops at any other difference it can't show |
| Troubleshooting lacked B68's Markdown errors, and what to do about `it doesn't exist yet: in a shared folder such as /tmp …`; it said that a folder in `/tmp` can't be used | Fixed with the merge |
| The FAQ said that the log never holds email content | Fixed: unless `IMAP_LOG_CONTENT` is on |

### B74 review (PR #88), step 1

omp's review of cd872c4 (2026-12-23, 13 min 43 s, $0.07; 156,668 tokens in, 9,535,232 cached, 106,664 out). Every finding is right.

| Finding | Outcome |
|---|---|
| 1. Startup messages put together from parts were missing from the page (`outbox is not a folder`; the folder above `IMAP_STATE_DIR`, `IMAP_ACCOUNTS_FILE` or `IMAP_LOG_FILE` owned by another user or not checkable), and the test couldn't see it | Fixed: 11 messages added. A new test makes each form (the three problems of `othersMayWrite` at each place, `outbox` as a file and as a link) and looks for it on the page: 9 were missing. The other test also takes `...Problems` functions, `unshift` and messages without words of their own |
| 2. The generator passed over a changed `required`, a changed or removed result field, and other differences by a setting or by several accounts | Fixed: `requireSameRest` stops it at any difference that isn't text or something only one of the two has. A test for each kind |
| 3. The tests didn't check the type, bounds and default cells, the "Needs" and "Its numbers depend on" lines, or the section on several accounts | Fixed: all are compared with the definitions |
| 4. The same `<n>` twice in one message for two values | Fixed in 9 messages, and a test finds a repeated marker |

### B74 review (PR #88), fix check 1

omp on 5070740 (2026-12-23, 8 min 9 s, $0.03; 55,468 tokens in, 2,109,696 cached, 60,312 out): all four fixed, no new finding. Confirmed.

#### Leftover nits (fix check 1)

- `test/docs.test.js`, "shows what several accounts add": the Type column of the added fields, and the type and bounds beside each group of tools, are not compared with the definitions.
- `test/docs.test.js`, "shows every description word for word": a bounds cell is compared by its numbers, not its words (`items`, `characters`, `no item twice`).
