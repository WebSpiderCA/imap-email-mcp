# B65: TSDoc checked in CI, and a generated reference

**Size:** S–M. **Decision:** D29.

## What to build

1. `eslint-plugin-jsdoc` (a new development dependency, allowed here) in `eslint.config.js` for `src/**/*.ts`: every function,
   method, class and exported type has a comment; every parameter is described under its own name; `@return` where something
   is returned; no `{types}` in tags. Errors, not warnings.
2. TypeDoc (a new development dependency) with `npm run docs:api`, writing to `docs/api/` (git-ignored), with
   `validation` for broken links set to fail. CI's lint job runs it and keeps the result as an artifact.
3. Fix what the rules find.

## Traps

- `AGENTS.md` writes `@param name What` with no hyphen, and `@return`, not `@returns`: set the plugin's tag preference to
  match, or it reports every comment in the code.
- The rules prove a comment exists, not that it is true. Where one is missing, read the code and write what it does; don't
  fill gaps with the function's name in other words.
- Check that the TypeDoc version supports the TypeScript in use (6.0.x) before anything else. If none does, build part 1
  and say so.
- `private` and unexported functions aren't in TypeDoc's output by default; the lint rule is what covers them.

## Proof

Remove one comment, one `@param` and one `@return` in a scratch copy: lint fails on each. `npm test` is unchanged and the
built `.js` files are identical to the base's.

## Docs

CHANGELOG: development only.

## Open questions

- Commit the generated pages, or keep them as a CI artifact? Default: an artifact, so diffs stay readable. The user-facing
  tool reference is B74 and is committed.

## Step 0

Built on 2026-12-24 on b95-attachment-folder-class (#100) with backlog-v3.0 merged in.

### The two tools

| | eslint-plugin-jsdoc `^63.3.3` | typedoc `^0.28.20` |
|---|---|---|
| ESLint 9.39, TypeScript 6.0 | peer `eslint` `^9.0.0` among others; needs no TypeScript | peer `typescript` up to `6.0.x` (support added in 0.28.18) |
| Node 22.18 | `^22.13.0 \|\| >=24` | `>= 18` |
| Licence | BSD-3-Clause | Apache-2.0 |

- **Not the plugin's newest major:** from 64.0.0 it needs Node 22.22.2, above this project's minimum (22.18.0). 63.3.3 is the last
  of 63. A Dependabot update to 64 or later raises what a contributor needs, not what the server does.
- They bring 34 packages, all for development only, none with an install script: MIT, BSD, Apache-2.0, BlueOak-1.0.0, and two data
  packages of `spdx-expression-parse` under CC0-1.0 and CC-BY-3.0. Nothing of them ships.
- `npm audit --omit=dev` stays 0. `npm audit` goes from 3 to 5 moderate: TypeDoc's `minimatch` 10 can be made slow by a hostile
  pattern (GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4). No fixed 10.x exists and TypeDoc asks for `^10.2.5`. The patterns it gets are
  those in `typedoc.json`, so nobody else's text reaches it. Accepted, not overridden.

### The rules, against AGENTS.md

| AGENTS.md | Checked by |
|---|---|
| Every function, method and class gets JSDoc; the spec's types | `require-jsdoc`: classes, type aliases (AGENTS.md doesn't ask for those; exported or not), methods, constructors, and every function that is declared or is the value of a variable or a property, inside another function too. Looser than AGENTS.md: a function that stands anywhere else (given to a call, with a name of its own or not; returned; in a list; a default value) needs none |
| A summary | `require-description`, in every comment there is, a file's and a constant's too |
| Every parameter, in signature order, with the declared name | `require-param`, `check-param-names`, `require-param-description`. A destructured parameter has one `@param`, whose name isn't checked |
| No `{type}` braces | `no-types`, for `@param` and `@return`; `check-tag-names` with `typed` refuses the tags TypeScript makes needless (`@type`, `@typedef`, `@private`, `@readonly` and others) |
| `@param name What`, no hyphen | `require-hyphen-before-param-description: never` |
| `@return`, not `@returns` | `tagNamePreference`, reported by `check-tag-names` |
| `@return` left out for plain `void`, there for a promise of nothing | `require-returns` with `forceReturnsWithAsync`, `require-returns-check`, `require-returns-description` |
| A small helper may use one line | below |
| Its example's form | `check-alignment`, `multiline-blocks` (no text beside `/**`), `empty-tags`, `no-bad-blocks` (not `/*` before tags). Stricter: AGENTS.md states none of these |

- **A small helper** is a function whose body is one expression, or has at most four statements at its top level. Its comment may be
  one line without tags. A comment of two lines or more names every parameter and the result, whatever the size. Four is the most
  that a function with a one-line comment had in `src/` (but for `answer` in `server.ts`, with 12, now written out), so the
  practice sets the figure. A selector can count statements but not lines, so a
  function with one long `try` counts as small (`withFile` in `logFile.ts`). A larger function without parameters or a result
  has nothing to name, so one line passes there too.
- `informative-docs` fails a description that only says the name again (`@param path The path.`). It found 17.
- **Off, since no rule fits:** that a summary starts with a verb, that a class's comment starts with its name, that a group of
  constants has a comment, that a changed function's comment is still true. The blank line before the tags isn't in AGENTS.md's
  example but is everywhere in the code, so neither is required.
- `require-jsdoc`'s fixer is off: it writes an empty comment.
- `no-types` misses exported function declarations, class declarations and the functions of properties and class fields when it is
  given the context `any`, as the other rules are (`export const f = (a) => a` is checked). A break showed it; it has the default contexts.
- **They prove little of the wording:** `TODO`, or `The value.` for a parameter not named `value`, passes. Only the name said again fails.

### What they found in `src/`

No top-level function, method, class or type lacked a comment. 52 functions inside others, or set as a property, did. Five had a
comment without its tags. 17 descriptions only said the name again. All are written from the code. Four comments had their
"Throws ..." below the last `@param`, where the reference shows it as part of that parameter: moved up.

**The code is the same:** `dist/` built before and after has the same 80 `.js` and `.d.ts` files, equal once comments are taken out
(compared as printed by TypeScript without comments, and token by token).

### Tests and scripts

The same rules would report 540 places in `test/*.test.ts` (most a named function inside a test), 15 in `test/integration/`, 43 in
`test/support/` and 9 in `scripts/`. 43 comments in the helpers aren't a small change, so the rules are for `src/` only, as the spec has it.

### The reference

- One page for each module, with what it exports: `typedoc.json`, `npm run docs:api`, about 4 MB in `docs/api/` (ignored by Git,
  Prettier and ESLint, and not in the npm package, whose file list is unchanged).
- Any warning fails it, a link that leads nowhere among them. `src/` has no `{@link}` today.
- Raw HTML is off (`markdownItOptions`): with TypeDoc's default the browser takes the `<name>` of a comment for a tag, and the word
  disappears. It was so in at least ten comments.
- TypeDoc never shows a file's own comment when that has `@license`, as all here do, so a module's page starts with its list.
  `docs/architecture.md` says what each module is for. A type that isn't exported is named without a link.

### The open question

An artifact, as proposed: `api-reference`, kept 14 days, from CI's lint job.

## Review

### B65 review (PR #102), step 1

omp (DeepSeek V4.1 Flash) on 6fc5ff6, 15 min 30 s, 126,000 tokens out, $0.09: no defect in what the server does, six findings.
Reviewed: this item's own commits, `33b9954..e7bda00`, and the merge's two conflicts. The last three rows are the review stage's own.

| Finding | Outcome |
|---|---|
| 1. `require-jsdoc` never asks about a function given to a call, returned, in a list or as a default value, with a name of its own or not; three texts said "every named function" | Fixed: `eslint.config.js`, CONTRIBUTING.md and the table above say what it covers. `src/` has no such function with a name |
| 2. A function of over four statements without parameters or a result passes with one line | By design: it has nothing to name. Said above |
| 3. Wrong comments: `read` of search_emails ("all its folders when the call names none": it is `all_folders`, and no folder means INBOX); `plainHtml`'s `text` left out a reply's quote; `failed` in `checkState.ts` left out "error"; `quote` in `common.ts` counts code points and adds "…"; `answer`'s `args` said an array counts as none | Fixed, each from the code |
| 4. "`no-types` skips every comment" with the context `any` is wrong | Fixed: it misses some forms (tried on each; which ones is above) |
| 5. Rules stricter than AGENTS.md that the table didn't name; a destructured parameter's name isn't checked | Fixed: in the table |
| 6. Four "Throws ..." moved, not five; the changelog's "everything in `src/`" | Fixed, and in the PR's text |
| `after` in `read.ts`: imapflow gives the folder's name as it was asked for, not "as the server has it" | Fixed |
| `mark` in `checkState.ts`: the higher UID is kept only under the same server too | Fixed |
| `lineAt` in `trim.ts`: "as `Row` has it" said nothing | Fixed: without its line ending |

No test: only comments, the rules' comments and texts changed.

### B65 review (PR #102), fix check 1

omp on 25618e0, 6 min 45 s, 53,000 tokens out, $0.03: findings 1, 2, 3, 5 and 6 fixed; the new text on `no-types` (finding 4) still isn't
exact. No defect and no failing gate: **confirmed**. That the last three rows above aren't in omp's file is right: they are the
review stage's own, as the text says. "Exported type" under "What to build" is the request; the table says what was built.

#### Leftover nits (fix check 1)

- `eslint.config.js`, the comment on `no-types`, and this spec's bullet and table row on it: with the context `any` it misses exported
  function declarations, class declarations and the functions of properties and class fields; `export const f = (a) => a` is checked.
- This spec's bullet on wording: `The value.` passes for a parameter with another name; for one named `value` it fails.
- `src/lib/tools/read.ts`, search_emails' `read`: "the folders searchAllFolders takes" is clearer as "searches".
- `CHANGELOG.md`, the entry on ESLint: "complete comments" is more than is asked of a small helper, and a callback needs none.
