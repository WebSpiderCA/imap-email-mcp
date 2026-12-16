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

(Filled in by the build stage: the versions installed, the lint findings and what was done with each, any Markdown
file kept out of Prettier and why, the AST proof's result.)

## Review

(Filled in by the review stage.)
