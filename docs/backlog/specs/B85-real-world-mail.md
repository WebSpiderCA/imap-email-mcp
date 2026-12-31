# B85: reading real-world mail

**Size:** M. **Decisions:** D90. In 3.1. **Base:** B84.

## What was right already

Made-up emails of each kind in the plan were read with 3.1 as it was:

| Kind                                                    | Before                                                       | Now                          |
| ------------------------------------------------------- | ------------------------------------------------------------ | ---------------------------- |
| `format=flowed`, `DelSp`, space-stuffing                | Right                                                        | A test                       |
| Several text parts, digests                             | Right: joined in order                                       | A test                       |
| HTML's links, lists and tables                          | Right                                                        | A test                       |
| A bounce                                                | Its report was in the text, and counted as an attachment too | `delivery_status`            |
| S/MIME and PGP                                          | An empty text, or the encrypted one, and nothing said        | `encrypted`, or `no_text`    |
| Another email as the attachment, and no text of its own | An empty text                                                | Its text, marked             |

## How

- **`src/lib/mailKinds.ts`** has the three. `textToShow` gives the text and what to say of it, for `get_email` and for the texts of a list or a conversation. `deliveryStatus` reads a bounce's report, for `get_email`. A draft, a reply's quote and a forward go on as before.
- **S/MIME** is told by the first bytes of the file, which say if it is encrypted or only signed, and else by the header's `smime-type`. **PGP** by the type of the email or of a part, or by the text's first line. With a readable text beside it, an encrypted file is only an
  attachment.
- **An attached email** is read once by the same reader, with the same limits. One that it carries itself isn't read, so the work stays bounded.
- **A bounce's report** is marked `delivery_status` in the attachment list, and `has_attachments` doesn't count it. Neither does `download_attachment` without an index save it.

## Tried on the owner's mail servers

On Gmail and on a cPanel web host, 2026-12-30, with the built program: all checks passed on both, none failed.

- **Real mail, only read:** of 5,065 emails on Gmail 2 are bounces, and both have their status. None is encrypted, only carries another email, or has several texts. 8 of the 175 flowed emails and 8 of the 1,528 with HTML alone were read, each
  with its text. On the web host there were 8 emails, one of them flowed.
- **Five test emails,** made by the test and then moved to Trash: S/MIME, PGP, an attached email, a bounce and a flowed text. Each was right in `get_email` and in a list with `include_text`.

## Tests

`test/mailkinds.test.ts`; the schemas in `test/schemas.test.ts`.

## Review

**Full review** (c34eba9): not approved, with two defects and five nits. All are fixed.

- **`download_attachment` without an index** saved a bounce's report, though the documents say that only its index does. It now goes by the same rule as `has_attachments`.
- **`multipart/encrypted` without its first part** wasn't reported as encrypted. The email's own type is enough now.
- The nits: an S/MIME part inside another part was read by the email's header and not by its own; an attached email inside a signature had no `no_text`; a report's groups were all read before 20 were kept; the reference said that every report is in the text, which the form for addresses
  outside ASCII isn't; and a report that calls itself an attachment was counted as one.

**Check 1** (c8d6886): approved. Its one nit, a comment in `compose.ts` that the fix had made untrue, is corrected.
