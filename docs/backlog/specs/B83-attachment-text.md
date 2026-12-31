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
  `SystemRoot`, which Windows needs. Windows adds some of its own variables, which the process removes before it loads the library. A star in a path means any text to Node, so the process isn't started from a folder with one in its name. This works from Node 22.18 on, which is the oldest version supported; from Node 25 on the network is refused too.
- **Time:** 20 seconds, then it is killed. A PDF of a page takes about 0.2 s.
- **Memory:** 512 MiB for its objects. That doesn't count blocks of bytes, and a PDF of 1 MB can unpack to 1 GB: measured, that took 2.1 GB of memory, and one of 8 MB over 6.5 GB in 5 seconds. So `pdfChild.ts` refuses blocks of any kind over
  64 MiB, and more than 512 MiB of them together (those under 1 MiB aren't counted), and takes away `Buffer`, WebAssembly and Node's own unpacking, which has no limit: the library then uses its own. The same two then took under 200 MB. The library goes on without such a page and says nothing, so the refusal is noted, and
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

## Review

**omp's full review** (e834842) had three defects and five nits. All are fixed.

- **An answer that is no JSON stopped the server,** for example when the library wrote a note to the output. It is now checked, field by field, and anything else is a PDF that can't be read.
- **The limit on memory counted only one kind of block.** It now counts all of them, and their sum.
- **A star in the name of the folder** that the server is installed in let the process read more than its own code. It isn't started from there any more.
- **Nits:** `PDF_TEXT` was missing in four lists in the documents, and Windows gives the process some of its own variables.

**Check 1** (1fc22e7): approved, with one nit, for the end of the version.
