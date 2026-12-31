# B86: does the account work

**Size:** S. **Decisions:** D88. In 3.1. **Base:** B107.

A new tool, `check_account`, in the `read` group, without arguments but for the account, which can be `"all"`.

## How

- **`src/lib/accountCheck.ts`** checks the IMAP and the SMTP side at the same time, so a silent server costs the time once.
- **IMAP:** the login by `withImap`, as every tool makes it, with its errors. Then LIST for the special folders, by the function that the other tools use; STATUS for a folder that a setting names, since the others take the setting's word for it; and the quota.
- **SMTP, only with `ALLOW_SEND`:** `checkSmtp` in `smtpClient.ts` uses nodemailer's `verify`: EHLO, STARTTLS where it applies, AUTH and QUIT. The errors are `sendMessage`'s, but speak only of the password. The server may be silent for
  `IMAP_CONNECTION_TIMEOUT`, and has 45 seconds in all; nodemailer's own limits are minutes.
- **A server without a login** isn't a fault: a local relay is one, and email goes out through it.
- **What isn't shown:** the login name and the passwords. A connection's error can name the host, and quotes the mail server's words, as everywhere.

## Tried on the owner's mail servers

On Gmail and on a cPanel web host, 2026-12-30, with the built program: all checks passed on both, none failed. It took 1.1 s on Gmail and 0.3 s on the web host. The folders, the capabilities and the quota were those that the server itself gives, both SMTP
logins were accepted and nothing was sent, a Trash folder in the settings that isn't there was named, and nothing was marked as read. No wrong password was tried there: the mail servers could lock the account.

## Tests

`test/checkaccount.test.ts`; the lists in `test/config.test.ts`, `test/schemas.test.ts`, `test/accounts.test.ts` and `test/multiread.test.ts`; `test/logging.test.ts` and `test/answered.test.ts`, which call every tool.

## Review

**Full review** (49e6073): not approved, with one defect and six nits. All are fixed but one.

- A folder in `IMAP_SENT_FOLDER` that isn't there was a problem also when no copy of a sent email is saved. It is only shown as missing then.
- The nits: the text on several accounts didn't say that `check_account` gives a failed login as a result; a test passed when the two logins were made one after the other; the number of tools in two guides; two tools missing in `.env.example`; and this spec
  said that hosts are never shown.
- Left: the sizes in `docs/guide/saving-tokens.md`, which `npm run docs:sizes` measures again for each release.

**Check 1** (968b862): approved. One nit, the sentence on several accounts, is corrected: it holds for a failed connection too.
