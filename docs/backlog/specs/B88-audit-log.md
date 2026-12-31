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
