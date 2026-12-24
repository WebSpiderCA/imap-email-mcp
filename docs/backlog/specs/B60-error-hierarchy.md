# B60: a typed error hierarchy

**Size:** M. **Decisions:** D29, D13. Tool results unchanged.

## Goal

Every error the server raises on purpose has a class that says what kind it is, and keeps the error that caused it. Code
decides by class, not by reading a message or a loose `outcomeUnknown` property. What a client sees stays word for word.

## What to build

1. In `src/lib/errors.ts`, a base `EmailMcpError extends Error` and under it: `ConfigError` (a setting),
   `InputError` (exists: an argument), `ImapError`, `SmtpError`, `SendOutcomeUnknownError` (D13: the message was handed over
   and the reply never came), and the existing `FolderChanged` and `EncodingMismatch`. Each sets `name`.
2. Where an error is rethrown with a better message (`loginError`, `imapTlsError`, `smtpLoginError`, `sendMessage`,
   credentials, accounts), pass the original as `cause`.
3. `tools/send` checks `instanceof SendOutcomeUnknownError` instead of `err?.outcomeUnknown`.
4. One shared helper that reads a field of an unknown error (`code`, `message`), replacing the three private copies in
   credentials, attachments and checkState.
5. At the top level, the fatal error's whole `cause` chain is printed, redacted (see Traps).

## Rules

- `err.message` is unchanged for every error a tool can return, and so is the order of checks.
- Library errors that pass through unwrapped today may stay unwrapped; wrap only where the server already changes the text.

## Traps

- **A cause can hold a secret.** imapflow and nodemailer errors carry the server's response, which can echo the password.
  Today's messages are redacted; the cause isn't. Print a chain only through `redactSecret` with every account's secret, and
  never put a cause in a tool result. Printing the error object itself (`console.error(err)`) prints the cause raw.
- `acrossError` in the server reads `err.code === "ETIMEOUT"` and the message: a wrapper must keep `code`.
- `erasableSyntaxOnly`: no parameter properties in the constructors; declare fields and assign them.
- `draftsOutcomeUnknown` must still be filled before the error is rethrown: a draft whose outcome is unknown must never be
  sent again from this process.
- Something non-Error can be thrown (a string, `null`): every catch that reads a message keeps today's text for those.

## Tests

- Each class: `instanceof` its base, its `name`, its `cause`.
- The existing suite passes unchanged: that is the proof that messages didn't change.
- A login refused by a server that echoes the password: neither the tool's result nor stderr contains it, chain included.
- A connection dropped after DATA: `SendOutcomeUnknownError`, and the second `send_draft` is refused.

## Docs

None for users. TSDoc on each class: when it is thrown and what a caller may do about it.

## Open questions

None.

## Step 0

Checked against c915b68 (B66's head, with B59a, FIX-B56 and FIX-LOWS in it).

- **The helper (4).** B66 had already moved `getErrorField` to `errors.ts`. The private copies left were in credentials,
  attachments, accounts and signatureFile, and the `ErrorFields` casts in imapClient, smtpClient, server, tools/send,
  search, thread and send. All use it now, with `getErrorMessage` for `err?.message || String(err)`. compose and move keep
  their own cast on purpose: a thrown null must still throw there.
- **`name`** is set once, in the base's constructor, from the class made (`new.target.name`).
- **`SendOutcomeUnknownError` is not under `SmtpError`**: an `SmtpError` says nothing was sent.
- **`EmailMcpError` itself** is thrown for a file or folder that fails while a tool runs (received/, state.json, its
  lock): it is no setting and no argument, and one class for two modules' messages would tell a caller nothing more.
- **The credential store's own error is not kept as a cause.** The spec asks for it, but execFile's message holds the
  command's stderr, which on macOS is the password, and at that point no redaction knows the password. Two tests
  already pin `cause === undefined`. `resolvePasswords` does keep `readCredential`'s error, which is safe.
- **`code` is not copied to a wrapper.** Today's wrappers have none, and `acrossError` would turn a STARTTLS that timed
  out into its own timeout text. No error with ETIMEOUT was wrapped before, and none is now. The code is on the cause.
- **"The existing suite passes unchanged" can't hold with `name` set.** Six assertions in accounts, drafts, newsince and
  organise match `String(err)`, which starts with the name. They now expect the class's name; the message part is as it
  was. A tool's result never has the name.
- **Several accounts in one text.** Replacing one password after another shows the rest of a password that holds
  another one. `redactSecret` takes all logins and replaces the longest form first.
- **Found while proving the secrets: a leak that was there before.** An SMTP server that echoes the password in a refusal
  other than the login's (the greeting, EHLO, MAIL, RCPT, DATA, the message), or in an answer that is no SMTP reply, had
  it shown in `send_email`'s and `send_draft`'s error: nodemailer's message carries the whole reply and was passed on.
  Fixed in a commit of its own: `[password]` in its place, in the server's reply only, so nodemailer's own words stay as
  they are whatever the password is, and every other text as it was. IMAP had no such path (imapflow keeps the reply
  beside its message).
- **B59b** names 4294967295 (`MAX_UID` in constants.ts), so nothing was left to do for B32 here.
- **The certificate wording** (B64's finding) is a commit of its own. test/tls.test.js needed no change: the names come
  from `certificateAdvice`'s template, as STARTTLS's already do.

### Proof

Base ca3996a (B59b, merged in) against this branch, on the mock servers:

- **Messages.** 100,649 results of calls against a server that closes every connection, 99,195 of them errors, are the
  same. So are 1,429 calls where a server refuses, garbles or drops one IMAP or SMTP step (775 errors), but for one
  successful `search_emails` with `all_folders`. So are 118 of 120 connection failures (TLS on, required or not;
  refused, reset, silent, closed, not TLS, an untrusted certificate); the other two are the certificate wording.
- **Real calls.** 366 results, the sent messages and the folders afterwards are the same in the gmail layout; in the plain
  one a single `all_folders` search differs, and it does so as well with the base compared with itself (6 of 6 runs):
  the merge goes by the second a message arrived in, which is chance for messages the run saves.
- **Secrets.** The same 1,429 calls with servers that answer with the password as it is, quoted, and in the base64 of AUTH
  PLAIN and LOGIN, two accounts: none in a result or on stderr. Before this item 32 of the 48 SMTP ones showed it.
- **Mutants.** 16 of 17 changes to the new code fail a test. The one that doesn't is older code: `acrossError`'s ETIMEOUT
  check, whose message check alone catches imapflow's timeout.

## Review

### B60 review (PR #81), step 1

omp on a5a7aad: 17 minutes, 126 turns, 140,638 tokens in, 132,018 out, 17,985,408 cached, $0.11. No defect; four low findings
and four notes. The last two rows are the review stage's own.

| Finding | Outcome |
|---|---|
| 1. Comments still name `Error` where a class is thrown; `ImapError` and `SmtpError` don't say what a caller may do | Fixed, in those named and two more; both classes say it |
| 2. An optional `cause` that isn't given makes an own `cause: undefined` | Fixed in `EmailMcpError`'s constructor, for every class. Test |
| 3. `describeOne` prints part of a message twice when a line of it looks like a stack frame | Fixed: the frames are looked for after the message. Test |
| 4. The missing-file test names a fixed path in the source tree | Fixed: a folder of its own, made and removed |
| Note: `getErrorField` takes any string, so a misspelled field compiles | Fixed: a union of the fields read |
| Note: a thrown object that is no `Error` prints as `[object Object]` | Fixed: its message, as `getErrorMessage` reads it. Test |
| Note: a password that is a word of nodemailer's own text stays there | By design: that text isn't the server's and shows nothing of the password |
| Note: the base has moved by two commits | Merged once the fixes are confirmed |
| **Defect**: with STARTTLS required, a STARTTLS reply that the close cuts off (`454 <password>`, no line end) is in nodemailer's message, and `smtpSend`'s wrapper passed it on whole | Fixed: `messageWithoutPassword` there too. Test |
| Whose passwords are taken out of a result: only those of the login the connection sent, not the account's other one or another account's | By design: a server can echo only what it was sent. stderr's chain takes out all of them |

### B60 review (PR #81), fix check 1

omp on 6c7ab67: 6 minutes, 47 turns, 60,864 tokens in, 40,926 out, 3,266,304 cached, $0.03. Every fix confirmed; two new findings.

| Finding | Outcome |
|---|---|
| N1. `describeOne` loses frames when a message changed after the stack was read is also in a frame's path, and can't print an `Error` whose message was set to null | Fixed: the frames start where the message is followed by one, else at the first. Test |
| N2. **Defect (test)**: the "changed after the error was made" check passes with that case broken, as the stack is made when first read | Fixed: the stack is read first, and every frame compared |

#### Leftover nits (fix check 1)

- `src/lib/errors.ts`, `describeOne`: a stack read before the message changed, whose old message had a line like a frame, still prints
  the rest of that old message among the frames. Nothing tells the two apart, and the passwords are taken out all the same.

### B60 review (PR #81), fix check 2

omp on a6014f4: 2 minutes, 13 turns, 17,324 tokens in, 9,509 out, 366,208 cached, $0.01. **Confirmed**: both fixes hold, no new finding.
