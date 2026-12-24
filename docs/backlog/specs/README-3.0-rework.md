# README-3.0: the README checked and rebuilt for a new reader

**Size:** M. **Comes from:** PLAN-3.0's Close, step 2 (D29). Documentation only.

## Why

The README has 912 lines (112 KB): history of features, every setting with every corner case, and the guide in one. A new reader, on GitHub or on
npm's page, should know in a minute what this is, why it can be trusted with a mailbox, and how to start it.

## What to build

1. **`README.md`, about 250 to 300 lines,** in this order:
   - What it is, in three sentences; what it can do; what it can't do until you turn it on.
   - Why it is safe to give it a mailbox: the defaults, the limits, and the honest "what no setting prevents", each with its link.
   - "Trust, but verify" stays near the top: it was the owner's.
   - Quick start: one path (Claude Code), the other clients in one line each with a link to the guide. The Windows form of the command.
   - The tools in a short table, with a link to the tool reference.
   - **What makes it enterprise:** a list where every claim links to something a reader can check: strict TypeScript, the tests and the coverage floor
     in CI, real mail servers in CI, CodeQL, the attested and signed release with its SBOM, the threat model with the test for each measure, the
     documented code and its reference, the deprecation-free support policy, SECURITY.md. No adjective without a link. No number that goes out of
     date without a test or a script behind it.
   - Links: guide, references, security, contributing, changelog, licence and the upstream project, with thanks.
2. **`docs/reference/configuration.md`:** every setting, from the README's Configuration part: the table first, then one section for each subject (several
   accounts, new mail, ignoring senders, compact lists, unanswered and safe replies, reading less, logging, passwords, provider settings, Proton
   Bridge, signature, attachments). Nothing is lost: each fact is moved, or is in a guide already, or is wrong and gets corrected. Keep a list of where
   each README section went in the spec's Step 0.
3. **Every link** to a README anchor in the repository (guides, CHANGELOG's current section, plugin, messages in `src/`, tests) leads to the right
   place. Old CHANGELOG entries point at anchors of their time: leave those that have a tag, and say so.
4. **The setup commands:** `claude mcp add` in the README and `docs/guide/getting-started.md` get `-e ALLOW_SEND=false -e
   ALLOW_PERMANENT_DELETE=false`, with one sentence why (a project folder's settings can otherwise turn them on: docs/guide/security.md) and how
   to turn one on later. Then what security.md says about it fits.

## Checked line by line

Every sentence of the new README and the new reference is compared with the code (`src/lib/config.ts` for each setting's name, default, values and
range; the tool definitions; the messages). List in the spec what was wrong.

## Traps

- `test/naming.test.ts` and `test/docs.test.ts` read the README's code blocks and links; some tests may look for a sentence. A test changes only
  where the text it reads moved.
- npm's page shows the README without the repository around it: relative links must work there too (check how npm resolves them for this package's
  `repository` field) or be absolute.
- The README and the guide must not give two versions of the same steps: the guide has the long one.
- Outside readers: plain words, short sentences. No "blazing", no "seamless", no emoji.
- 3.0.0 isn't on npm until the owner publishes it; the text is for the released state.

## Proof

The commands and the JSON configs of the Quick start are run against the mock mailbox as B73a did. All relative links and anchors resolve (docs.test.ts).

## Step 0

Written on 2026-12-24 on bbaeefb (the sweep's head), with 57b5461 (its review fixes) merged in. Documentation, the tests that
read it, and four places in `src/` that named the README (below).

### Where each part of the old README went

| Old section | Now |
|---|---|
| The introduction, the fork, What's new | `README.md`, the top. What's new is a line that leads to the changelog |
| Trust, but verify | `README.md`, the owner's words. The two sentences on npm and the tag are one, with a link |
| Verify a release; What `npm audit` shows | `docs/guide/checking-a-release.md` |
| Quick Start, Claude Code | `README.md` (short), `docs/guide/getting-started.md` (long). The clone: getting-started, "Run it from a copy of the code" |
| Quick Start, the plugin | `README.md`, and `plugin/README.md` as before |
| Quick Start, Cursor and Claude Desktop | getting-started had them. The settings file's folders were added there |
| Features | `README.md`, What it can do |
| Configuration, the tables | `docs/reference/configuration.md`, How to give a setting and Every setting |
| Fewer tools; Several accounts; New mail; Ignoring senders; Compact lists; Unanswered mail; Reading less; Logging; Provider settings; Proton Bridge; Signature; Attachments | `docs/reference/configuration.md`, a section each |
| Keeping your password out of the config | `docs/reference/configuration.md`, Passwords |
| Available Tools, the table | `docs/reference/tools.md` had every fact. A short table in `README.md` |
| Available Tools, the paragraphs (Many at once, Listing and search, Markdown, Replies, Forwarding), and `get_thread`'s row | `docs/reference/tool-behaviour.md` (new) |
| Usage Examples | `README.md`, The tools; `docs/guide/recipes.md` |
| Security Best Practices | `README.md`, Why you can give it a mailbox; `docs/guide/security.md` had them |
| Troubleshooting | `README.md`, Documentation |
| Development | `CONTRIBUTING.md` had most. How a release is made: there. Embedding the server: `docs/architecture.md` |
| License, Links | `README.md` |

**Left out on purpose:** sizes and times that no script renews (the compact list's and the conversation's from the specs of B24 and
B26, and "about 3 ms" for the check before a reply); `docs/guide/saving-tokens.md` has measured ones. The IMAP search expressions, and
parts of errors, that a reader can't use. The list of modules, which `docs/architecture.md` has.

### What was wrong or missing in the old text

| Old text | The code |
|---|---|
| From a line `Forwarded message` on, nothing is trimmed | `trim.ts`: an Outlook header **above** that line cuts to the end, the forwarded text too (tried). Corrected |
| The TLS settings take "only `true`, or exactly `false`" | `config.ts`: `true` in any letter case, with spaces around it too. Corrected |
| An accounts file: `true`/`false` are for the TLS settings and the two switches | `HIDE_AUTOMATED` too. Corrected |
| The `claude mcp add` lines had no switches | A project folder's settings could turn them on (row 83 of the sweep). Added, with why |
| The JSON configs for Cursor and Claude Desktop had the password in plain text | The guide's have a stored one. Only the guide has them now |
| `IMAP_STATE_DIR` can't mark a folder whose name is too long or has a line break | A NUL character too (`checkState.ts`). Added |
| A signed email's signature is `application/pkcs7-signature` or `pgp-signature` | `x-pkcs7-signature` too (`messageParts.ts`). Now "S/MIME or PGP" |
| Not said: a file can't be attached from a drive without file IDs | `attachmentFolder.ts` refuses it. Added |
| Not said: a draft isn't a "newer message" that stops a reply | `thread.ts`. Added |
| Not said: a log file of another user stops the server | `logFile.ts`. Added |
| The scripts replace only what they made | On macOS and Linux they go by the mark, so an entry made by hand counts. Added |

**Found, not changed:** `get_email`'s and `get_thread`'s descriptions say "A forward's text is never cut", which has the first row's
exception. It is in the tool list, so it is for 3.1.

### Decisions

- **Two more pages than the text above names.** `tool-behaviour.md`: the rules of the tools aren't settings, and `tools.md` is
  written by a script. `checking-a-release.md`: both parts change with a release, and a new reader doesn't need them first.
- **README.md has about 175 lines,** not 250 to 300. Its paragraphs aren't wrapped, as in the guides.
- **"Deprecation-free support policy"** isn't claimed: `SECURITY.md` says which versions get fixes, no more. **"Signed"** is said of
  the attestations only: 3.0.0 is published by hand, so npm has no provenance for it.
- **Old changelog entries** (2.3.0 and older, all tagged) keep their links into the README of their time. The changelog's top says
  so, and `docs.test.ts` checks the links above `[2.3.0]` only.
- **Links in the README are relative.** npm's own renderer
  ([marky-markdown](https://github.com/npm/marky-markdown)) says that it makes such links into full ones on GitHub, from the
  package's `repository` field, which this package has. npm's site refuses automated reading, so no page of it was looked at: worth one
  look after 3.0.0 is published.
- **`src/`:** one message (`credentials.ts`: a password that can't be read now names "Passwords" in the configuration reference), and
  comments in `accounts.ts`, `index.ts` and `tools/read.ts`. "see the README" in Gmail's login error stays: Quick start's step 2 answers it.

### Tests

- `docs.test.ts`: new: every setting is in the configuration tables once, with the default the code uses; the groups' tools in the README and
  the reference are the code's. Its link and name checks now cover the new pages, the README and the plugin's README, with that
  one's full addresses on GitHub.
- `naming.test.ts`: new: each `claude mcp add` line gives both switches as `false`. The others read the text where it moved.
- `plugin.test.ts`: iCloud's row is read from the configuration reference.

### Proof

As in B73a: a small registry on this machine served the packed tarball, Claude Code 2.1.314 had a scratch profile, and
the stored password was a scratch one under another name, deleted afterwards. The mailbox was the tests' mock.

| What | How | Result |
|---|---|---|
| The README's two `claude mcp add` lines, and getting-started's two | pasted in PowerShell and in Git Bash | added, with both switches as `false` |
| What the README's lines wrote | started by the MCP SDK's client, with the mock's address | 12 tools; folders and 5 emails listed; `send_email` refused |
| Getting-started's three JSON configs | the same | the same |
| The configuration page's accounts file and numbered settings | started | the startup line that the page shows |
| Its `IGNORE_SENDERS` line | started, and listed | taken |

**Not tried:** macOS and Linux, Claude Desktop, Cursor, a real mailbox, the page on npm. The three commands that save the password were not run again (only `cmdkey`, with the password on the line).
