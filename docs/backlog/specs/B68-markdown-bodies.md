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
entities (8.1.0): mailparser's are 4.5.0, 7.0.1 and 9.0.0, and none of them fits. No package has an install script.

### What the code has, and what differs from the spec

- **A body has no limit of its own**, though the spec counts on one. So a Markdown body has: 1,000,000 characters. The
  server answers nothing else while it renders; the slowest of the 92 inputs takes 1.6 s at that length (2.9 s with others
  running beside it).
- **Nesting:** past its limit (100) markdown-it leaves out what is inside, without a word. That is refused instead.
- **One long reference used many times** would grow a few hundred KB into gigabytes. All links' addresses and titles
  together are at most 10,000,000 characters, else the body is refused.
- **`[a]()`** is a link to nowhere that markdown-it doesn't ask `validateLink` about. It is left as text.
- **Titles** stay: in the HTML, and in the text as `text (url "title")`. An address that is the link's own text is written
  once. A link without text shows its address in both parts. An image in a link gives its alt text only, since a link can't
  hold a link.
- **Line breaks are kept** (`breaks`), as they are in the plain text: else "Thanks," and the name under it become one line.
- **Table alignment** is `align`, where markdown-it writes a style. A code block's language is left out: it would be a class.
- **update_draft gets the draft's own text back**, with the signature and the quote or the forwarded text in it. They would
  have been read as Markdown, and the HTML signed a second time. So the body is Markdown only up to the first of: a
  `-- ` line, a `---------- Forwarded message ----------` line, or a quote that ends the body (`... wrote:` and lines that
  start with `>`). The rest is as typed in both parts. The rule is the same for the other two tools.
- **Logging (B61):** a call's arguments are never logged, so neither is this one. No error quotes the body.
- **The tool list** grows by 724 bytes: 214 each on `create_draft` and `send_email`, 296 on `update_draft`.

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

(Filled in by the review stage.)
