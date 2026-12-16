# B28: The TypeScript toolchain (D35, D37, D49, D50)

## Goal

Add TypeScript so that converted `.ts` modules and not-yet-converted `.js` modules build and run together (D37), with
**no module converted yet** and **no change to the server's behaviour**. After B28: `tsc` type-checks `src/` and
builds `dist/` with declarations; the tests and `npm run dev` run `src/` directly through Node's own type stripping
(no `tsx`, D35); the package's entry points are `dist/`; CI type-checks, builds and tests the built files. One PR,
branch `b28-typescript-toolchain` off `b27-formatting`, against `b27-formatting`.

## What to build

### Dependencies (dev only)

- `typescript`: the latest stable release that supports every option below (`rewriteRelativeImportExtensions` is from
  5.7, `erasableSyntaxOnly` from 5.8). Record the version in Step 0. Not the native preview (`@typescript/native-preview`).
- `@types/node`: the major matching the lowest supported Node line (22), so code can't use an API Node 22 lacks.
- `typescript-eslint` (the flat-config package), latest within its major.
- Nothing in `dependencies`. `npm audit --omit=dev` still 0.

### `tsconfig.json`

As the plan's B28 row and D49 say: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` (Step 0
measures it: with no `.ts` yet it costs nothing now; keep it unless Step 0 finds it would force behaviour changes in the
conversion, and record the decision), `erasableSyntaxOnly`, `verbatimModuleSyntax`, `module` and `moduleResolution`
`NodeNext`, `rewriteRelativeImportExtensions` (plus `allowImportingTsExtensions` only if this TypeScript needs it beside
the former when emitting), `allowJs` (removed in B58), `checkJs` **false** (the `.js` modules are typed when converted,
not before), `target` and `lib` `ES2022` (or the newest that Node 22 fully supports, recorded), `rootDir` `src`,
`outDir` `dist`, `declaration`, `declarationMap`, `sourceMap`, `skipLibCheck`, `esModuleInterop`,
`resolveJsonModule`, `forceConsistentCasingInFileNames`, `include` `["src"]`. A second config for type-checking the
tests is not added now (B62).

**Step 0 must prove the mixed state works** before anything else: in `.run/tmp/`, a throwaway copy of the tree where
one leaf module (say `format.js`) is renamed to `format.ts` with one typed signature, its importers changed to
`./format.ts`, then (a) `npx tsc --noEmit` passes, (b) `npm run build` writes `dist/lib/format.js` and every importer
in `dist/` imports `./format.js` (the rewrite applies to the `.js` files `allowJs` emits too), (c) `node
dist/index.js` starts, (d) `npm test` passes against `src/` with Node's type stripping on Node 22.18+, 24 and 26 (on
this machine's Node, and say which; CI covers the others). If (b) fails for `.js` importers, record it and choose
the fix (for example: importers keep `./format.js` and tsc's `NodeNext` resolution maps it to `format.ts`, which
Node's type stripping does **not** do, so that alone won't run: find what does, or stop and report `SKIPPED` with
the facts). This throwaway is not committed.

### `package.json`

- `main` `dist/index.js`, `bin.imap-email-mcp` `dist/index.js` (the shebang survives `tsc`: Step 0 checks it),
  `types` `dist/index.d.ts`, `files` `["dist/", "scripts/", ".env.example", "CHANGELOG.md"]` (no `src/`).
- Scripts: `build` (`npm run lint && tsc`, so lint errors fail the build, as `AGENTS.md` says; it cleans `dist/`
  first with a Node one-liner or `tsc --build --clean`, no new dependency), `typecheck` (`tsc --noEmit`), `dev`
  (`node src/index.js`; B58 renames it to `.ts`), `start` (`node dist/index.js`), `prepare` (`husky && npm run build`
  or the equivalent that keeps both working: it must build `dist/` for `npx -y github:WebSpiderCA/imap-email-mcp`
  and for a clone's `npm install`, and must not fail where there is no `.git`, as in a GitHub install), `prepack`
  (`npm run build`). `test` unchanged (it runs `src/`).
- `engines.node` `>=22.18.0` (D50: the first Node 22 with type stripping on by default; Step 0 confirms the version
  from Node's changelog and records it).

### ESLint

Add a `**/*.ts` block to `eslint.config.js`: `typescript-eslint`'s parser with type information
(`parserOptions.projectService` or `project`, whichever this version recommends), its `recommended` rules, and
`AGENTS.md`'s: `@typescript-eslint/no-explicit-any` `warn`; `@typescript-eslint/no-unused-vars` `error` with
`argsIgnorePattern: "^_"` (and the core `no-unused-vars` off for `.ts`); `@typescript-eslint/ban-ts-comment` with
`ts-ignore` `allow-with-description`. Prettier stays last. `dist/` stays ignored by both tools.

### CI

- The `lint` job also runs `npm run typecheck` and `npm run build`.
- The test matrix runs `npm run build` after `npm ci` (so the build works on Windows too), then `npm test` as now.
- One new step or job that tests **the built files**: on Linux, Node 24, start `node dist/index.js` the way
  `test/credentials.test.js` starts `src/index.js` (no credentials: give it the environment that makes it start and
  then fail or list tools deterministically) and check its startup and `tools/list` through the MCP client, so the
  shipped `dist/` is tested, not only the sources. If the test helpers can take the entry path from one variable
  (say `IMAP_MCP_ENTRY`), use that and run the existing startup tests against `dist/` too; record what you chose.
- The matrix's Node versions stay 22, 24, 26 (D38); the 22 job uses the runner's latest 22.x, which is past 22.18.

### Docs

- README: Quick Start says `npm install` builds the server, and every client example runs
  `node /path/to/imap-email-mcp/dist/index.js`; Node 22.18 or later; the Development section names `npm run build`,
  `npm run dev`, `npm run typecheck`. The "What's new" line is left for the sweep.
- `CHANGELOG.md` `## [Unreleased]`: `### Breaking`: the entry point is now `dist/index.js` (built by `npm install` or
  `npm run build`; MCP client configs that run `src/index.js` must change); Node 22.18 or later. `### Changed`
  (development): the TypeScript toolchain.
- The plan's B28 Status cell.

## Gate

- `npm test` against `src/`: 761 tests on Windows, the same four skipped, all others pass.
- `npm run typecheck`, `npm run build`, `npm run format:check`, `npm run lint`: clean. `node --check` on every file
  in `dist/`. No file in `dist/` imports a `.ts` path (a grep in the PR body).
- `npm pack --dry-run` lists `dist/` and no `src/`; `node dist/index.js` starts (shown in the PR body).
- `npm audit --omit=dev`: 0.
- CI green: lint (with typecheck and build), the matrix (with build), and the built-files check.

## Step 0

Checked against `b27-formatting` at 11bddb1 on 2026-12-16 (Windows, Node 22.22.3, npm 10.9.8).

**Versions installed** (`devDependencies`): typescript 6.0.3 (`~6.0.3`), @types/node 22.20.8 (`^22.20.8`),
typescript-eslint 8.76.0 (`^8.76.0`, which brings `@typescript-eslint/parser` and the plugin). `npm audit --omit=dev`:
0. **TypeScript is 6.0, not the latest:** npm's `latest` is 7.0.2, the native (Go) compiler now published as
`typescript`; typescript-eslint 8.76.0's peer range is `typescript >=4.8.4 <6.1.0` (TypeScript 7 has no stable compiler
API for it to use), so the newest release that the linter supports and that has every option below
(`rewriteRelativeImportExtensions` 5.7, `erasableSyntaxOnly` 5.8) is 6.0.3; the tilde keeps it inside that range.
TypeScript 6.0 defaults `types` to `[]`, so `tsconfig.json` sets `"types": ["node"]`. `allowImportingTsExtensions` is
not needed: 6.0 accepts `.ts` import paths when `rewriteRelativeImportExtensions` is on, and emits with it.

**Mixed-state proof** (`.run/tmp/mixed/`, a copy of `src/`, `test/`, `scripts/` and the configs with `node_modules`
as a junction, no `.git`; not committed): `src/lib/format.js` renamed to `format.ts` with its signatures typed (strict
needed every parameter typed, and `codePointAt(i) ?? 0` for one `number | undefined`), all 13 importers (10 in
`src/lib/`, 3 in `src/lib/tools/` as `../format.ts`) changed to name `.ts`.
- (a) `npx tsc --noEmit`: passes.
- (b) `npm run build`: writes `dist/lib/format.js` (and `.d.ts`, maps); every importer in `dist/`, all `.js` files
  emitted through `allowJs`, imports `./format.js` or `../format.js` (13 of 13); no file in `dist/` names a `.ts` path.
  The rewrite does apply to the `.js` importers. `node --check` passes on every file in `dist/`.
- (c) `node dist/index.js` starts ("running on stdio", exit 0 when stdin closes), and so does `npm run dev` (`src/`,
  `format.ts` loaded by type stripping), with no ExperimentalWarning on 22.22.3.
- (d) `npm test` against `src/`: 761 tests, 757 pass, 4 skipped, on Node 22.22.3 (this machine; CI's matrix covers 24
  and 26, where type stripping is on as well).
- **Fragile, found on the way:** a `.js` importer left naming `./format.js` after the rename still passes `tsc`
  (`NodeNext` resolves `./format.js` to `format.ts`), but Node fails on it at runtime (`ERR_MODULE_NOT_FOUND`). The
  first pass missed the three `../format.js` importers in `tools/` this way. The tests catch it (every module is
  loaded through `server.js`), so each conversion PR must change every importer and run the tests, not only `tsc`.

**Node version:** type stripping is on by default from **22.18.0** (Node's release notes, 2025-07-31: "Type stripping
is enabled by default"; still marked experimental, `--no-experimental-strip-types` turns it off). `engines` is
`>=22.18.0`.

**`exactOptionalPropertyTypes`: kept.** With no `.ts` it costs nothing now; the trial conversion of `format.js` needed
no change because of it. Where a converted module passes `undefined` to an optional property, its type says
`?: T | undefined`, which is typing only and changes no behaviour. **`target`/`lib`: ES2022**, as the plan and
`AGENTS.md` say: Node 22 runs ES2024, but `src/` uses no API newer than ES2022 (no `toSorted`, `findLast`,
`Object.groupBy`, `Promise.withResolvers`, `isWellFormed`), so nothing needs the newer lib yet.

**`prepare` without `.git`:** `husky && npm run build`. Husky 9 prints ".git can't be found" and exits 0 when there is no
`.git` (shown in the throwaway copy, which has none), so the build still runs, as it must for `npx -y
github:WebSpiderCA/imap-email-mcp` (npm installs a git dependency's devDependencies and runs `prepare` before packing)
and for a clone's `npm install`. `build` is `npm run lint && npm run clean && tsc`; `clean` is a Node one-liner that
removes `dist/` (so a renamed module leaves no stale file), no new dependency. The shebang survives `tsc`
(`dist/index.js` starts with `#!/usr/bin/env node`).

**ESLint:** `typescript-eslint`'s `recommended` configs, each given `files: ["**/*.ts"]` (they carry none, so they
would otherwise reach the `.js` files), then a `.ts` block with `parserOptions.projectService` (this version's
recommendation) and `AGENTS.md`'s three rules; the core `no-unused-vars` is off for `.ts`. The core block now covers
`**/*.js` and `**/*.ts`, so a module keeps the same core rules (`js.configs.recommended`, `prettier/prettier`) before
and after its conversion. `@typescript-eslint/no-unused-vars` keeps `ignoreRestSiblings: true` beside
`argsIgnorePattern: "^_"`, as the `.js` rule has it (`const { _raw, ...rest } = m`), so a conversion raises no new
error. A probe `.ts` in the throwaway copy showed the three rules firing (unused variable error, `any` warning,
`@ts-ignore` without description error).

**Built-files test chosen:** `test/support/mcp.js` exports `INDEX_PATH`: `src/index.js`, or the file `IMAP_MCP_ENTRY`
names. The six places in `test/accounts.test.js`, `attachments.test.js`, `config.test.js` and `credentials.test.js`
that started `src/index.js` start `INDEX_PATH`. A new `test/entry.test.js` starts it through the SDK's
`StdioClientTransport`, as an MCP client does, and checks the server's version, the startup line and that `tools/list`
equals `toolDefinitions` for the same settings (with `ALLOW_SEND`, so the environment is shown reaching it). CI's new
`dist` job (Linux, Node 24) builds, runs `node --check` on every `dist/` file, fails on any `.ts` import path in
`dist/`, and runs those five test files with `IMAP_MCP_ENTRY=dist/index.js`. Proof: with no `dist/`,
`IMAP_MCP_ENTRY=dist/index.js node --test test/entry.test.js` fails ("Connection closed"); after `npm run build` the
five files pass (207 tests, 204 pass, 3 skipped on Windows).

## Review

(Filled in by the review stage.)
