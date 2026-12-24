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
  concatenated ones, and matches a quote against whole strings, their gaps filled with a marker, a constant's number or
  another string of the same or an imported file. A changed word anywhere in the quote fails; so does a fragment.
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

(Filled in by the review stage.)
