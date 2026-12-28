# B96: mailparser's fixed release

**Size:** M. **Decision:** D60. In 3.0.1. **Base:** `main` at 3.0.0 (f709c24).

## What was found (2026-12-27)

- **`mailparser` has its fix:** [#490](https://github.com/nodemailer/mailparser/issues/490) was closed on 2026-12-25 with 3.15.11. It has
  `html-to-text`, `htmlparser2` 10.1.0 and `domutils` 4.1.2 inside it, as one file, `dist/vendor/html.cjs`. They aren't dependencies any
  more, so npm has nothing to report, and nothing to resolve wrongly as with our own bundle (B91). `postal-mime` isn't needed.
- **That alone leaves 2 high findings,** since we ask for `htmlparser2` 10 ourselves, for the nesting check in `mailText.ts`.
- **`htmlparser2` 12 can't take its place there.** It reads HTML as browsers do: an `<a>` or a heading closes the one before, and an
  `<iframe>` or a `<noembed>` has no elements in it. The converter still reads with 10.1.0. Of 900 levels that the converter sees, 12
  counts 1 or none, so the check would let them through. Measured on a desktop computer: 30 KB of such HTML held the server up for 1.1 seconds
  and gave 7 MB of text.

## What was done

1. `mailparser` is asked for as exactly 3.15.15, and `htmlparser2` and the `overrides` are gone from what is installed.
2. The check uses the `HtmlParser` that `mailparser` has inside it: the converter's own copy, and the version of 3.0.0, so its limits don't
   have to be measured again. The file isn't documented, which is why the version is exact. When it is missing, the server doesn't start.
3. `htmlparser2` 12 is a development dependency, for `markdown.test.ts` only.

Raising `mailparser` from now on: check that `dist/vendor/html.cjs` still exports `HtmlParser`, and run the tests; `mailtext.test.ts` compares
where the check and the converter stop.

## The comparison: 3.15.5 with nodemailer 10.6.7, and 3.15.15 with nodemailer 11.4.1

- **Every message that the tests parse** (1,839, each with four sets of options): the same results, except one. Its inner message has an empty
  HTML part, and `mail.html` has two line breaks more.
- **33,000 comparisons of made messages** (parts, charsets, encodings, broken and cut-off mail): besides addresses, only a message that ends
  inside a part's or its own headers differs. The cut-off line is now text, and no longer a header.
- **Addresses do differ.** nodemailer 11 gives an entry that can be read in two ways no address, where 10.6.7 picked one: `Ann @ Work <a@x.test>`,
  `b@x.test <a@x.test>`, `<a@x.test> <b@x.test>`, `a@b@c.test`, and `A@X.test <a@x.test>` (only the case differs).
- **What that means for `send_draft`,** with 60,000 random To headers through `envelopeRecipients` and `refuseNameless`: never another
  recipient, and never one left out without an error. It refuses more. 69 that were refused are now sent, to the one address they have: a
  stray `>` between separators no longer counts as a recipient.
- Whom a reply goes to comes from the mail server's own reading of the addresses, not from `mailparser`.

The plan says that the recipients must be identical, or the owner accepts each difference. **The owner accepted it** (D66): `send_draft` and
`update_draft` refuse such an entry, and `get_email` and `get_draft` show it as one text in quotes. Every fixed `mailparser` has nodemailer 11,
and a new install of 3.0.0 gets it already, through `^3.15.5`.

## Not done

Our own `nodemailer` stays at 10, so an install has two copies. 11 is a new major version, with changes of its own to what is sent.

## Review (omp, 2026-12-27, of f359840, B97 too)

6.5 minutes. No high or medium finding; two low and four nits.

| # | Finding | Outcome |
|---|---|---|
| 1 | Low: with `htmlparser2` 12, `markdown.test.ts` can't see a link in a link any more | Fixed: the tags are counted as written, and a test shows that the check fails |
| 2 | Low: how `get_email` and `get_draft` show a recipient with two readings is untested | Fixed: `recipients.test.ts` |
| 3 | Nit: the CHANGELOG's compatibility leaves out `update_draft` | Fixed |
| 4 | Nit: "no longer a dependency" leaves out the development dependency | Fixed |
| 5 | Nit: the plan's B96 still reads as open | Fixed |
| 6 | Nit: a missing `html.cjs` is untested, and a test's name says more than it checks | The test is renamed. No test for the missing file: `mailparser` loads it itself, so it can't start without it either |

It saw one failure in `npm test`, in `attachmentfolder.test.ts`, which this release doesn't touch.
