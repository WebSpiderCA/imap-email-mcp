# B107: save an email as a file

**Size:** S. **Decisions:** D73, D87. In 3.1. **Base:** B83.

A new tool, `save_email`, in the `attachments` group: `uid` and `folder`. It writes one email to `received/` as an `.eml` file.

## How

- **`src/lib/emailFile.ts`** asks for the size, the arrival and the subject first, and refuses an email that is too large or has no room before anything of it is fetched. Then it fetches the source with BODY.PEEK, in a folder opened read-only.
  At most one byte more than the limit is fetched, so a server that states a wrong size, or none, can't fill the memory.
- **The bytes are the server's.** They aren't parsed or converted.
- **The name** is the day the email arrived and its subject, through `safeFileName` (B9). A slash in the subject becomes a hyphen, because `safeFileName` keeps only what is after the last one.
- **Writing it** is `download_attachment`'s code. `saveAttachment` in `attachments.ts` was split for it: `roomProblem` says why there is no room, and `storeReceived` writes the file and marks it. What `download_attachment` does is the same as before.
- **A refusal is an error,** and not a field as in `download_attachment`, since there is only one email.

## Tried on the owner's mail servers

On Gmail and on a cPanel web host, 2026-12-30, with the built program: all checks passed on both, none failed.

- **Real mail, without changing the mailbox:** six emails of the inbox on each, from the smallest to the largest of the newest 400 (7 to 241 KiB), were saved byte for byte, each as large as the server had said. That took 1.2 to 1.9 s on Gmail
  and 0.3 s on the web host, with the connection. Nothing was marked as read, and the files were removed afterwards.
- **One test email,** made by the test and then moved to Trash, of 1.2 MB, with 8-bit text, and a slash and a hidden character that turns text around in its subject: the name was as it should be, the bytes the same, and a second save got
  another name. It was refused over a smaller `MAX_ATTACHMENT_BYTES`.

## Tests

`test/saveemail.test.ts`; the lists in `test/config.test.ts`, `test/schemas.test.ts`, `test/accounts.test.ts` and `test/plugin.test.ts`; and the tests that call every tool: `test/guards.test.ts` (nothing is marked as read),
`test/logging.test.ts` (no content in the log) and `test/answered.test.ts`.

## Review

**Full review** (9255e24): not approved, with two defects and four nits. All are fixed.

- A full-width slash in a subject cut off the name before it. The subject is normalized before its slashes are replaced.
- Without a date, a subject such as `.` gave a file named `eml`. It is `no subject.eml` now.
- The nits: `list_attachments`' description, six documents and the architecture's map didn't name `save_email`, and a test passed without the limit on the bytes fetched.

**Check 1** (417f090): approved. Its one nit, a wrong count in this section, is corrected.
