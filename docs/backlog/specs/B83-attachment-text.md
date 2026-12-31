# B83: text from attachments

**Size:** M. **Decisions:** D45, D86. In 3.1. **Base:** B82.

`download_attachment` takes `as_text: true`, with `index`: it gives a file's text in windows, as `get_email` gives an email's, and saves nothing. With the setting `PDF_TEXT` of an account it reads PDFs too.

## Step 0: the package that reads PDFs

| Package | Licence | Size, with its own packages | Notes |
|---|---|---|---|
| `unpdf` 3.1.0 | MIT; Mozilla's pdf.js in it: Apache-2.0 | 2.5 MB, none | Published with provenance from its GitHub repository; new versions follow pdf.js within weeks |
| `pdfjs-dist` 6.5 | Apache-2.0 | 38 MB, and a native one for pictures | pdf.js itself. Most of it is for showing PDFs in a browser |
| `pdf-parse` 2.4 | Apache-2.0 | 21 MB, and both above | An older pdf.js, pinned |
| `pdf2json` 4.1 | Apache-2.0 | 12 MB | A changed copy of an old pdf.js |
| `mupdf` 1.28 | AGPL-3.0 | 14 MB | The licence doesn't fit |

`unpdf` it is, at exactly 3.1.0: 3.1.1 was a day old, and changes nothing here. `npm audit` knows of no fault in either, and the signatures and attestations of both were verified. It has no install script, and no `eval` or
`new Function` in it.

## How

- **`src/lib/pdfReader.ts`** starts **`src/lib/pdfChild.ts`** as a process of its own for each PDF, one at a time. The PDF goes in through its input, and JSON comes back.
- **What the process may do:** Node's `--permission` lets it read `dist/lib/`, this package's `package.json` and `unpdf`'s folder, and write and start nothing. `--disallow-code-generation-from-strings` is on. Of the environment it gets only
  `SystemRoot`, which Windows needs. This works from Node 22.18 on, which is the oldest version supported; from Node 25 on the network is refused too.
- **Time:** 20 seconds, then it is killed. A PDF of a page takes about 0.2 s.
- **Memory:** 512 MiB for its objects. That doesn't count blocks of bytes, and a PDF of 1 MB can unpack to 1 GB: measured, that took 2.1 GB of memory, and one of 8 MB over 6.5 GB in 5 seconds. So `pdfChild.ts` refuses blocks over
  64 MiB, and takes away Node's own unpacking, which has no limit: the library then uses its own. The same two then took under 200 MB. The library goes on without such a page and says nothing, so the refusal is noted, and
  the result has `text_incomplete`.
- **Texts:** a byte order mark decides, then the declared charset, then UTF-8, and Windows-1252 when it isn't valid UTF-8. `us-ascii` counts as no charset, since many programs write it without looking. A zero byte in the text means that it is none.
- **What counts as what:** by the declared type; by the name's ending when the type is `application/octet-stream`, or Excel's, which Windows gives a CSV. The plan had only the declared types.
- **A PDF stays behind a setting,** as planned: whoever doesn't need it never runs the library.

## Tried on the owner's mail servers

On Gmail and on a cPanel web host, 2026-12-30, with the built program. All checks passed on both.

- **Read-only:** the only PDF in the two mailboxes was read (Gmail; 1 page, 1.8 s with the connection). Nothing was marked as read.
- **With one test email,** made by the test and then moved to Trash, which had eleven files: texts in UTF-8 and Latin-1, Markdown sent without a type, PDFs of two and of 260 pages, one without text, one of 1 MB that unpacks to 1 GB, one that is
  none, a text that is none, an HTML file, and a PDF printed by Microsoft Edge with a table, Cyrillic and Japanese. Each gave the text, the notes or the refusal that it should. The one that unpacks to 1 GB took 0.6 s longer than a small one.

## Tests

`test/attachmenttext.test.ts`, with PDFs put together in `test/support/pdf.ts`, and `test/support/snooper.ts`, which stands in for the library and tries what a hostile PDF would. The lists in `test/schemas.test.ts`, `test/docs.test.ts`
and `test/credentials.test.ts`. `test/entry.test.ts` reads a PDF through the program as it is started, so the built one is tested too.
