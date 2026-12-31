# B88: audit log

**Size:** M. **Decisions:** D72, D93. In 3.1. **Base:** B87.

## What it does

`AUDIT_LOG_DIR`, for the whole server: a folder that exists. Each call of a tool that changes the mailbox or sends appends one JSON line to `audit-YYYY-MM.jsonl` (UTC), also when it was refused. `move_email`, `mark_email` and `delete_email` take `reason` only then.

## How

- `src/lib/auditLog.ts` has all of it: the tools, the fields, the folder's check and the write. `server.ts` calls it once a call has ended, with the arguments and what the tool gave or threw. No tool knows of it.
- **The fields are picked one by one,** each by its type, since a refused call's arguments are unchecked. Text is put on one line and cut. An error is written by its kind, code and the setting it names (D93).
- **The file** is `LogFile`'s, without its renaming: opened for each line with mode 600, checked, and written with one write.
- **A line that can't be written** gives `audit_error` in the result.

## Tests

`test/audit.test.ts`.

On real servers (2026-12-30, Gmail and a cPanel web host, with test emails of its own): the lines of a mark, a move, a move of a list with one UID that wasn't there, a refused move, a draft and three deletions to Trash, and that no address, subject or text is in them. Sending wasn't tried there.

## Review

**Full review** (cca1eae): not approved, with five defects and four nits. All are fixed.

- **UIDs given as text** (`"42"`), which the tools take, were left out. They are read by the tools' own `parseUid` now.
- **Of a list only 100 UIDs** were written, where a call takes 200.
- **A line that was cut,** as on a full disk, was joined with the next one: each call opened the file anew and didn't know of it. `LogFile` now looks at the file's last byte, so it also knows of a line that another process, or one before a restart, left cut. `IMAP_LOG_FILE` gains the same.
- **The setting** was the first in the list of settings, and not the first in the error, and it was also found inside a folder's name.
- **A `mark_email` that the server refused whole** was `partial`. It is `failed`, unless one of several changes shows.
- The nits: a blank folder was no folder, where the tool takes INBOX; arguments that a tool doesn't have were written; and two tests held less than they said.

**Check 1** (9bdbcc0): approved, with one nit, which is fixed: below a cut line, one byte too many went into a file before it was renamed. But CI failed on Linux. A process that looks at the last byte can see another one's line half written there, and it put an empty line in between. No line was lost. A file that doesn't end with a line
break is now looked at again after 20 ms, and only one that hasn't grown was cut.

**Check 2** (4c1bc1b): not approved, with one defect, while CI passed. A file that grew at each of five looks and never had an end was taken for whole, so a line could be joined to a cut one. It gets a line break now: an empty line at worst.

**Check 3** (188c5ff): approved, nothing new, and CI passed.
