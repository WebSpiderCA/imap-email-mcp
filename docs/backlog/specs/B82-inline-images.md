# B82: images inline

**Size:** S–M. **Decisions:** D45, D85. In 3.1. **Base:** B81.

`download_attachment` takes `inline: true`, with `index`: it gives one attached image as MCP image content, and saves nothing.

## How

- **`src/lib/attachmentContent.ts`** reads one attachment into memory (`fetchAttachment`, B9) and checks it. **`src/lib/imageResult.ts`** is what the handler returns: `server.ts` gives its data as the text item, as for any result, and then the image.
- **What an image is** is told by its first bytes: PNG, JPEG, GIF or WebP. The type in the result is the one that the bytes show. The declared type only rules out what can't be an image. `application/octet-stream` can be, since
  many mail programs send any file as that. SVG is refused: it is text that can have scripts and links in it.
- **At most 5 MiB** of decoded bytes. One whose stored size shows that it is larger isn't fetched.
- **Nothing is decoded.** An image that claims to be enormous costs the server nothing. What the client does with it is the client's.
- **Without `ATTACHMENT_DIR`** the tool is listed too, with a description that speaks only of images, and as a tool that only reads. With several accounts, an account without the folder can show images, and saving there is refused as
  before. `list_attachments` still needs the folder.
- **`inline` without `index` is refused.** An email can have a hundred images, and each one costs the model a lot.

**What this changes for a setup without `ATTACHMENT_DIR`:** one tool more in the list, about 250 tokens, and `IMAP_TOOLS=attachments` gives a tool there where it gave none. `IMAP_TOOLS` can leave it out.

## Tried on the owner's mail servers

On Gmail and on a cPanel web host, 2026-12-30: all checks passed on both, none failed.

- **Read-only:** an image that was attached to an email in the inbox came with the server's own bytes (one on each). Other files were refused (3 on Gmail; the web host had none), nothing was saved without `ATTACHMENT_DIR`, and
  nothing was marked as read.
- **With one test email,** made by the test and then moved to Trash, which had ten files: a PNG, JPEG, GIF and WebP, a PNG sent as `application/octet-stream`, and a PNG of exactly 5 MiB were given, their bytes the same. An SVG, a
  text named `.png`, a PNG sent as a PDF and a PNG of one byte more were refused. The one of 5 MiB took 5.9 s on Gmail and 1.0 s on the web host.

## Tests

`test/inlineimage.test.ts`; the lists in `test/config.test.ts`, `test/schemas.test.ts` and `test/plugin.test.ts`; and `test/docs.test.ts` for a tool that does less without a setting.

## Review

**omp's full review** (a1d28ed): the code is as it should be. Three sentences in the documents weren't true any more, and it had four nits, in documents and a comment. All are fixed.

**Check 1** (239ee06): six of the seven were fixed. The new sentence for the last, a nit, wasn't exact either, and was written again.
