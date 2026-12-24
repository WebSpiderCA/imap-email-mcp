# B27: Formatting and linting, no behaviour change (D29)

## Goal

Add the owner's formatting and linting toolchain from `AGENTS.md` (Prettier, ESLint 9 flat config, Husky with
lint-staged, VS Code settings) and apply it to the JavaScript code as it is today. **No behaviour change**: the same
tools, descriptions, results, errors and startup messages, and the same tests passing under the same names. D29:
"Prettier (tabs, width 120), ESLint 9 flat config and Husky with lint-staged come in a formatting-only PR of their own",
so that no later 3.0 diff mixes formatting with change. One PR, branch `b27-formatting` off `backlog-v3.0`, against
`backlog-v3.0`.

TypeScript's own lint rules (typescript-eslint, `parserOptions.project`) are **not** part of B27: they come with B28's
toolchain, once a `tsconfig` exists. B27's config is written so B28 only adds a `*.ts` block.

## What to build

### 1. Configuration (commit 1: `B27: Prettier, ESLint, Husky and lint-staged configuration`)

- **Dev dependencies** (the latest release of each within the major named; nothing in `dependencies`):
  `prettier` 3, `eslint` 9 (not 10: `AGENTS.md` says ESLint 9), `@eslint/js` 9, `globals`, `eslint-config-prettier`,
  `eslint-plugin-prettier`, `husky` 9, `lint-staged`. `npm audit --omit=dev` still reports 0.
- **`.prettierrc.json`**: exactly `{ "useTabs": true, "printWidth": 120, "endOfLine": "auto" }`. Prettier 3's defaults
  give double quotes, semicolons and trailing commas (`"all"`); don't restate them.
- **`.prettierignore`**: `node_modules/`, `dist/`, `coverage/`, `.run/`, `package-lock.json`, `docs/backlog/` (plans,
  specs and review records are records: reformatting their tables would rewrite history), `AGENTS.md` (the owner's
  standard, committed verbatim), `REVIEW_FINDINGS_PR*.md`, `test/fixtures/` (B26's trimming corpus counts characters;
  `.gitattributes` keeps it LF). First line: a comment that this list is kept in sync with `eslint.config.js`'s
  `ignores`.
- **`eslint.config.js`** (ESLint 9 flat config, ESM): `ignores` mirroring `.prettierignore` where it applies to code
  (with the same sync comment); a block for `**/*.js` with `@eslint/js`'s `recommended` rules,
  `languageOptions.globals` from `globals.node`, `ecmaVersion` `2022` or later, `sourceType` `module`; the
  `prettier` plugin with `"prettier/prettier": "error"`; `eslint-config-prettier` last; `no-unused-vars` `error` with
  `argsIgnorePattern: "^_"`. Test files get `globals.node` too (they use `node:test`, no browser globals).
- **`package.json` scripts**: `lint` (`eslint .`), `lint:fix` (`eslint . --fix`), `format` (`prettier --write .`),
  `format:check` (`prettier --check .`), `prepare` (`husky`). `build` is B28's. `start` and `test` unchanged.
- **Husky**: `.husky/pre-commit` runs `npx lint-staged`. Add the hook file (and the `prepare` script) in the **last** commit, after the formatting and the lint fixes, so the earlier commits are made before the hook exists and none needs `--no-verify`. **lint-staged** (in `package.json`): `prettier --write` on
  `*.{ts,js,json,md,css,html}`, then `eslint --fix` on `*.{ts,js}`.
- **VS Code**: `.vscode/settings.json` (Prettier, `esbenp.prettier-vscode`, as the default formatter, `formatOnSave`
  false, `editor.codeActionsOnSave` with `source.fixAll.eslint` and `source.organizeImports` both `"explicit"`) and
  `.vscode/extensions.json` recommending Prettier and ESLint. `.gitignore` today ignores `.vscode/`: change it to
  ignore `.vscode/*` except those two files.
- **`AGENTS.md`**: commit the owner's untracked `AGENTS.md` from the repository root **byte for byte**. Before any
  branch switch, copy it to `.run/tmp/AGENTS.md`; once it is committed on `b27-formatting`, switching to a branch
  where it isn't tracked deletes it from the working tree, so check it is still there (or restore it from the copy)
  whenever you switch back. Never edit it.
- **`.editorconfig`** is not added (Prettier is the one source).
- **CI** (`.github/workflows/ci.yml`): one new job `lint` (ubuntu-latest, Node 24, `npm ci`, `npm run format:check`,
  `npm run lint`), with the same pinned action hashes as the test job, `persist-credentials: false`,
  `permissions: contents: read`, `timeout-minutes: 10`. The test matrix is unchanged.

### 2. The formatting (commit 2: `B27: npm run format (formatting only)`)

- `npm run format`, and nothing else, in its own commit. Then add that commit's full hash to a new
  `.git-blame-ignore-revs` (with a comment line saying what it is and that `git config blame.ignoreRevsFile
  .git-blame-ignore-revs` uses it) in commit 3 or a commit of its own.
- **Proof of no change** (required, in the PR body): a script under `.run/tmp/` that, for every `.js` file the
  formatting commit changed, parses the file before and after with `espree` (installed with ESLint; `ecmaVersion:
  "latest"`, `sourceType: "module"`), drops `loc`, `range`, `start`, `end` and every Literal's `raw` and
  TemplateElement's `value.raw`, and compares the trees. Every file must be identical. `JSON` files compare as
  parsed values. Markdown: list the files changed and say they are formatting only (`git diff --word-diff` showing no
  changed words other than list markers, emphasis markers, escapes and table padding); read the rendered meaning of
  any table Prettier realigned. If a Markdown change alters meaning (a code block's content, a line break that
  matters), add that file to `.prettierignore` instead and say so.

### 3. Lint fixes (commit 3, only if needed: `B27: lint fixes (no behaviour change)`)

`npm run lint` must end with no errors. Fix what it reports without changing behaviour (an unused variable or
import removed, an empty `catch` given its reason comment as `AGENTS.md` says). **Never disable a rule inline.**
A recommended rule that flags code that is deliberate (for example `no-control-regex` on the header and
`\p{Cf}`-style sanitizing patterns) is set in `eslint.config.js` for the files that need it, with a comment saying
why; or, if a rewrite is provably identical (same regex source semantics), rewrite it. Each such case is listed in
Step 0 with its reason. Run the AST proof of commit 2 again on commit 3's files and explain every difference in the
PR body (each must be a removed unused binding or an added comment).

### 4. Docs

- `CHANGELOG.md` `## [Unreleased]`, `### Changed`: one bullet, "Development only: the code is formatted by Prettier
  and linted by ESLint, both checked in CI; no change to the server's behaviour." (Formatting `CHANGELOG.md` itself is
  part of commit 2.)
- README: nothing (the contributor docs are B72's `CONTRIBUTING.md`).
- The plan row's Status cell (`docs/backlog/PLAN-3.0.md`, B27) set to `PR #<n>`.

## Gate

- `npm test`: the same count as on `backlog-v3.0` before B27, all pass (761 tests on Windows, four POSIX-only ones skipped).
- `npm audit --omit=dev`: 0 vulnerabilities.
- `npm run format:check` and `npm run lint`: no changes, no errors.
- `node --check` on every `.js` file in `src/`, `test/` and `scripts/` (none in scripts today).
- The AST proof: every changed `.js` file identical (commit 2), every commit-3 difference explained.
- CI green, the new `lint` job included.
- A commit made in the checkout runs the pre-commit hook (show it in the PR body: one test commit's hook output, or
  `npx lint-staged --dry-run`'s; never `--no-verify`).

## Step 0

Checked against `backlog-v3.0` at 5cf8f6f on 2026-12-16 (Windows, Node 22.22.3, npm 10.9.8).

**Versions installed** (all `devDependencies`, caret ranges): prettier 3.10.3, eslint 9.39.5, @eslint/js 9.39.5,
globals 17.15.0, eslint-config-prettier 10.2.0, eslint-plugin-prettier 5.5.7, husky 9.1.7, lint-staged 17.7.0
(espree 10.4.0 comes with ESLint). `npm audit --omit=dev`: 0. lint-staged 17 needs Node `>=22.22.1`: it runs only in
the pre-commit hook, so the server's `engines` is untouched, but a contributor on an older Node 22 gets an engine
warning and should update Node (lint-staged 16, Node `>=20.17`, is the fallback if that matters).

**Design findings within the goal:**

- **Two tests read `src/lib/config.js`'s source** (`settingsRead` in `test/config.test.js` and
  `test/credentials.test.js`, behind "SERVER_SETTINGS names every variable server.js reads") with a regex that
  expected single quotes; after Prettier's double quotes they found 20 of the 36 names and failed. A commit before
  the formatting makes the regex accept either quote (`["']`). `.run/tmp/b27-settings-regex.mjs` shows the new regex
  finds the same 36 names in the old source and in the formatted one. Test code only; same test names and count.
- **`.prettierignore`** also lists the files a maintainer's checkout keeps out of git in `.git/info/exclude`
  (`REVIEW_PLAN_PR*.md`, `docs/ops/`, `tools/pi-reviewer.md`, besides the spec's `REVIEW_FINDINGS_PR*.md`):
  Prettier reads `.gitignore` but not `.git/info/exclude`, so `npm run format` would otherwise rewrite those local
  files. `eslint.config.js`'s `ignores` carries the paths that can hold code (`docs/ops/` among them).
- **`README.md` is kept out of Prettier.** `npm run format` rewrote the content of five JSON code blocks (two-space
  indent to tabs; the compact one-line `accounts` example inside a numbered list expanded to 14 lines with mixed
  space-and-tab indent; the one-line `lines` array split). Those are examples users copy, so by the spec's rule the
  file goes to `.prettierignore` (with a comment). Its other changes would have been table padding, `*x*` to `_x_`
  and `` ` FALSE ` `` to `` `FALSE` ``.
- **`CHANGELOG.md` is formatted.** Its three changed lines are continuation lines of list items that Prettier moved
  to column 0 because the line before ends inside a code span; as lazy continuation lines they render the same.
  `git diff --word-diff` shows no changed word, and `git diff -w` is empty. No table changed.
- **lint-staged** is written as `"*.{ts,js}": ["prettier --write", "eslint --fix"]` and
  `"*.{json,md,css,html}": "prettier --write"`: lint-staged runs different globs concurrently, so the spec's two
  overlapping globs could race on a `.js` file; an array runs in order, which is the spec's "then".
- **`.gitattributes`** gains `.husky/pre-commit text eol=lf`: Husky runs the hook with `sh`, which would read a CRLF
  checkout's `npx lint-staged\r`.
- `ecmaVersion` is `"latest"` (the spec's "2022 or later").

**Lint findings** (13 errors after the formatting, all fixed in the lint commit; no rule disabled inline):

| Finding | Files | What was done |
| --- | --- | --- |
| `no-unused-vars` on a key left out by a rest pattern (`const { _raw, ...rest } = m`, `{ all, ...criteria }` twice, `({ time, ...f }) => f`, `{ IMAP_REQUIRE_TLS, SMTP_REQUIRE_TLS, ...rest }`) | `message.js`, `search.js`, `attachments.js`, `test/config.test.js` | Deliberate: `ignoreRestSiblings: true` on `no-unused-vars` in `eslint.config.js`, with a comment. No code change. |
| `no-unused-vars`: `let m` only assigned in `while ((m = start.exec(css)))` | `src/lib/messageParts.js` (`cssUrls`) | Removed; the loop is `while (start.exec(css))` (same truthiness). |
| `no-unused-vars`: unused callback parameter `port` | `test/config.test.js` | Renamed `_port` (the spec's `argsIgnorePattern`). |
| `no-control-regex`: `[\s\u0000-\u001f\u007f-\u009f]` (the preview), `[\\/:*?"<>\|\0-\x1f]` and `[\r\n\u001b]` (test assertions) | `src/lib/messageParts.js`, `test/attachments.test.js`, `test/send.test.js` | Deliberate: the rule is off for those three files in `eslint.config.js`, with a comment saying why. |
| `no-irregular-whitespace`: a literal U+FEFF in a regex (`/^<BOM>/`) and in a template literal | `src/lib/accounts.js`, `test/accounts.test.js` | Rewritten as the escape `\uFEFF`: the same code unit, so the same regex (checked on five strings) and the same string. |

**AST proof** (`.run/tmp/b27-ast-proof.mjs`, espree `ecmaVersion: "latest"`, `sourceType: "module"`; `loc`, `range`,
`start`, `end`, Literal `raw` and TemplateElement `value.raw` dropped; comments compared with white space collapsed;
JSON as parsed values): the formatting commit `87a3fc7`, **49 of 49 identical** (48 `.js` files and `package.json`).
The lint commit: `test/accounts.test.js` identical; the four differences are `accounts.js`'s regex pattern (the BOM
escape), `messageParts.js`'s removed `let m` (and the `while` test that assigned it), `config.test.js`'s `port`
renamed `_port`, and `eslint.config.js` (configuration and its comments).

## Review

### B27 review (PR #39), step 1

omp review of cdf9477: 2026-12-16 12:45:42 to 12:49:36 (4 min), 45,296 input, 21,895 output and 890,624 cache-read
tokens, $0.0135. omp reran the gate (format:check, lint, audit, 761 tests: 757 pass, 4 skipped) and its own espree
AST comparison of the 48 `.js` files in 87a3fc7 (all identical). One finding, three observations it raised as not
findings.

| Finding | Outcome |
|---|---|
| Low: Step 0's `no-irregular-whitespace` row says the BOM was "rewritten as the escape" but the code span held a literal U+FEFF, so it renders empty | Fixed: the code span now reads `\uFEFF` (the PR body's same sentence fixed too). `test/ignore.test.js:627`'s literal U+FEFF is deliberate test data in a string, from the base, and stays |
| Observation: package-lock.json's root `bin` corrected to `src/index.js` | No change: npm's normalisation, matches package.json |
| Observation: lint-staged 17 needs Node >=22.22.1 while `engines` says >=22.0.0 | By design: recorded in Step 0 (hook only, lint-staged 16 the fallback) |
| Observation: .prettierignore entries with no ESLint counterpart | By design: none can hold lintable code; both files' comments say so |

### B27 review (PR #39), fix check 1

omp fix check 1 of 779a384: 2026-12-16 12:51:49 to 12:52:32 (43 s), 11,264 input, 4,348 output and 133,760
cache-read tokens, $0.0028. Verdict: the step-1 finding is fixed (line 138 now holds the six-character escape
text); no defect, no failing gate (format:check and lint pass). CONFIRMED.

#### Leftover nits (fix check 1)

- `docs/backlog/specs/B27-formatting.md:158`: the step-1 outcome row's code span after "now reads" holds a literal
  U+FEFF again (the editor turned the typed escape into the character), so it renders empty; write it as the
  six-character escape text.
