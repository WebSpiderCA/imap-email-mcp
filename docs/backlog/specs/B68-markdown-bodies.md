# B68: Markdown bodies

**Size:** S–M. **Decision:** D33. A new runtime dependency is allowed here.

## Goal

An assistant writes Markdown by habit, and today it arrives as raw asterisks. With one argument the server turns a Markdown
body into a proper HTML part and keeps readable plain text beside it.

## What to build

1. `body_format: "text"` (the default, exactly today's behaviour) or `"markdown"` on `create_draft`, `update_draft` and
   `send_email`. With `markdown`: `html` can't be given too (refused before any connection), and `body` is required.
2. A new module `src/lib/markdown`: `renderMarkdown(source)` gives `{ text, html }`. The HTML comes from the library; the
   text part is the Markdown source with links as `text (url)`.
3. The signature, a reply's quote and a forward's text are added after rendering, exactly as they are for a body with `html`.
   They are never read as Markdown: they hold other people's text.

## Rules (each with a test)

- **Raw HTML in the source is shown as text**, never passed through.
- Links only to `http:`, `https:` and `mailto:`; anything else is left as text.
- **No images:** `![alt](url)` becomes a link. A remote image would let its host see the recipient open the mail, and the
  server itself fetches nothing.
- No styles, classes or scripts in the output. Input is bounded by the limits a body already has, and nesting by the library's
  limit; time a 1 MB hostile input (deep lists, long runs of `*`, `[` and `` ` ``) and put the worst figure in the PR.

## Choosing the library (Step 0)

Compare `markdown-it` and `marked` on: raw HTML off as an option, link checking, dependencies added, past advisories, last
release, types. Claude's default is `markdown-it`: raw HTML is off unless turned on, it checks links itself, and
`linkify-it`, one of its dependencies, is already installed through mailparser.

## Traps

- `update_draft` with a new Markdown body replaces both parts; an embedded image the old HTML showed is then no longer
  shown, so it goes by the existing rule. Say so in the description.
- Turn off anything that rewrites the user's text: smart quotes, automatic links on bare words such as `readme.md`.
- The tool descriptions grow for every user: keep it to one sentence, and measure.

## Tests

Each rule; headings, lists, code, tables, emphasis; a reply whose quoted text contains Markdown (stays as typed); the default
format byte-identical to the base's.

## Docs

README (arguments), CHANGELOG `### Added`.

## Open questions

- The library (above), and whether `body_format` should default to `markdown` one day. Default: no, `text`.

## Step 0

Built on 2026-12-23 on b67-own-addresses, with b61-logging merged in.

### The library: markdown-it 15.0.3

| | markdown-it 15.0.3 | marked 18.4.1 |
|---|---|---|
| Raw HTML off | an option, off by default | no option: its renderer must be overridden |
| Link checking | `validateLink`, for links, references and `<...>` | none: the renderer must do it |
| Packages added | 4 (itself, argparse 3.0.4, entities 8.1.0, mdurl 2.1.0; linkify-it, uc.micro and punycode.js are mailparser's) | 1 |
| Installed size | 2.7 MB | 0.7 MB |
| Advisories (GitHub) | 8, all slow input, 6 of them in 2026; none open for 15.0.3 | 18, among them script injection (to 2021) and one in 2026 (memory); none open for 18.4.1 |
| Last release | 15.2.1, 2026-12-23 | 18.4.4, 2026-12-22 |
| Types | its own | its own |
| 92 hostile inputs of 1 MB | all under 3.3 s | 4 not done after 20 s, 1 ran out of memory, 2 overflowed the stack |

markdown-it, the default, is also the better one. 15.0.3 (2026-10-16) and not a newer one: from 15.1.0 on it needs
linkify-it 6.1.2, and mailparser pins 6.1.1, so there would be two copies. There is one linkify-it now, but a fourth
entities (8.1.0): mailparser's are 4.5.0, 7.0.1 and 9.0.0, and none of them fits. No package has an install script. The licences (MIT; argparse PSF-2.0, entities BSD-2-Clause) are
fine beside this package's MIT.

package.json names exactly 15.0.3 (review): who installs the published package has no lock file, so a range would give them
15.2.1 today, which nothing here was tested with, and the module leans on markdown-it's inside. Dependabot proposes the
updates, and the tests decide. A rule the module needs that is gone stops the server at startup (markdown-it throws).

### What the code has, and what differs from the spec

- **A body has no limit of its own**, though the spec counts on one. So a Markdown body has: 1,000,000 characters. The
  server answers nothing else while it renders; the slowest of the 92 inputs takes 1.6 s at that length (2.9 s with others
  running beside it). What stays as typed isn't counted: it isn't rendered.
- **5 seconds** for markdown-it to read it (review): markdown-it reads some sources in quadratic time (`>-` and `b` on
  lines of their own, over and over: about 3 s at 48 KB, so many minutes at 1 MB). Past that the body is refused. 1 MB of
  ordinary text with links takes 0.13 s.
- **Nesting:** at its limit (100) markdown-it leaves out what is inside, without a word. That is refused instead, so 99
  levels are taken.
- **One long reference used many times** would grow a few hundred KB into gigabytes. All links' addresses and titles
  together are at most 10,000,000 characters, else the body is refused.
- **`[a]()`** is a link to nowhere that markdown-it doesn't ask `validateLink` about. It is left as text.
- **Titles** stay: in the HTML, and in the text as `text (url "title")`. An address that is the link's own text is written
  once. A link without text shows its address in both parts. An image in a link gives its alt text only, since a link can't
  hold a link; for the same reason an image whose alt text holds a link stays as typed around that link.
- **Line breaks are kept** (`breaks`), as they are in the plain text: else "Thanks," and the name under it become one line.
- **Table alignment** is `align`, where markdown-it writes a style. A code block's language is left out: it would be a class.
- **update_draft gets the draft's own text back**, with the signature and the quote or the forwarded text in it. They would
  have been read as Markdown, and the HTML signed a second time. So the body is Markdown only up to the first of: a
  `-- ` line, a `---------- Forwarded message ----------` line, or a quote that ends the body (`... wrote:` and lines that
  start with `>`). The rest is as typed in both parts. The rule is the same for the other two tools,
  and each tool's description says so.
- **update_draft with a new `body` alone** keeps the draft's HTML, as before. A draft made with Markdown has one, so its
  description and the README say to give `body_format` again.
- **Logging (B61):** a call's arguments are never logged, so neither is this one. No error quotes the body.
- **The tool list** grows by 1,175 bytes.

### The open questions

Put to the owner on 2026-12-22, unanswered. The defaults are built: markdown-it, and `body_format` stays `"text"`.

### Proof

- The default format: 1,891 messages (two server layouts, all three tools, with and without HTML, signature, reply and
  forward) are byte-identical to the base's, dates, Message-IDs and boundaries aside; with `body_format: "text"` and null too.
- Hostile input: test/markdown.test.js puts tags in every place Markdown has for text and reads the result with an HTML
  parser against a list of the allowed elements and attributes. Random sources, 2.7 million on the final code, were
  checked the same way with parse5: nothing else came through, and the text always had each link's address.
- Mutants: 43 changes to the new code, each caught by a test.

## Review

### B68 review (PR #84), step 1

omp (DeepSeek V4.1 Flash) on ed85b31, 2026-12-23 21:21 to 21:42, 6.9 million tokens (6.7 cached), $0.08. The rows marked
"Claude" are the reviewing agent's own.

| Finding | Outcome |
|---|---|
| 1. The 1,000,000 characters count only what is read as Markdown | By design: the limit is on rendering, and the rest isn't rendered. The error and the README say so now. Code units, as the constant says |
| 2. package.json takes any 15.x | Fixed: exactly 15.0.3, with a test |
| 3. "100 levels" is 99 | Fixed in the error and the README |
| 4. An image whose alt text holds a link isn't converted | By design: a link can't hold a link, and nothing is lost or loaded. Recorded above, with a test |
| 5. A link with only blanks in its marks shows nothing | Fixed: it shows its address, for a line break and blank code too |
| 6. JSDoc of readImage and readAutolink | Fixed. The two renderer rules keep one line, as AGENTS.md allows a small helper |
| Nit: `body` is described as plain text | Fixed |
| Nit: README on addresses without `<` `>` | Fixed |
| Nit: a lone CR becomes LF in the text | By design: a line break is LF or CRLF in a message |
| Nit: `[x@y.z](MAILTO:x@y.z)` has its address twice | Fixed |
| Claude: some sources of 1 MB block the server for many minutes (markdown-it, quadratic) | Fixed: refused after 5 s |
| Claude: many images in one link took 13 s at 1 MB (linkEdits, quadratic) | Fixed: 0.4 s |
| Claude: lines of `> wrote:` took 5 s at 144 KB, minutes at 1 MB (NOT_MARKDOWN, quadratic, before any limit) | Fixed: tried only at the first line of a quote (after fix check 1) |
| Claude: the tools don't say that a body stays as typed from a `-- ` line on, nor that a new body alone leaves the old HTML | Fixed in the descriptions and the README |

### B68 review (PR #84), step 3

Fix check 1 on a1a3c2d, 2026-12-23 21:50 to 21:55, 1.9 million tokens (1.8 cached), $0.02: every earlier finding closed, two
new ones, both from the fixes. CI then showed a third.

| Finding | Outcome |
|---|---|
| 1. A quote whose attribution starts with ">" (no date, a sender's name like that) is read as Markdown | Fixed, with a test: only a second quoted line in a row can't be one |
| 2. `[](MAILTO:)` has no address in the text | Fixed, with a test, for `mailto:` too |
| CI: the coverage run, many times slower, went over the 5 seconds in a test of 200 KB sources | Only overhead: each of those sources takes twice the time at twice the length, up to 400 KB. The timing tests now stop the deadline's clock and compare two times (n and 4n, or a like source), and each still fails with its fix undone |

#### Leftover nits (fix check 1)

- README, under Markdown: "An image becomes a link" doesn't say that one whose alt text holds a link stays as typed.

Fix check 2 on a370750, 2026-12-23 22:07 to 22:14, 1.5 million tokens (1.4 cached), $0.02: **confirmed**. Both fixes hold, no
defect.

#### Leftover nits (fix check 2)

- test/markdown.test.js, `render`: the pattern for an address also takes `https:` with nothing after it; only `mailto:` needs that.
- test/markdown.test.js, "in proportion to its length": the 0.05 seconds allowed on top hide a slowdown of the fastest sources
  (`*`, a backtick, `|a`), and with the clock stopped a much slower one runs long before it fails.
