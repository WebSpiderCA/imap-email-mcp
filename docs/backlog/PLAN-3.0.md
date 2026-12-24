# Backlog 3.0: plan

**Focus:** the move to **TypeScript** with every function documented (D29, D35, D37), the clean-up to enterprise
quality for a portfolio (D29), the rename to **"IMAP Email MCP Server (Enterprise Fork)"** (D44) with the npm name
**`@webspiderca/imap-email-mcp`** (D48), publishing with provenance (D47), and the user guides (D29). Released as
**3.0.0**. The safety model is unchanged:

- single validated UIDs, and no folder-wide purge;
- sending, permanent delete and attachments opt-in per account;
- email treated as untrusted.

**Base:** branch `backlog-v3.0`, cut from `main` at 2.3.0 (`2c0d0b8`). It holds this plan and `PLAN-3.1.md`
(its P1–P16 renumbered B75–B90, after 3.0's last item). Each item's spec is added by that item's PR. Items are **stacked** as in 2.2
and 2.3. 3.0 is built one item at a time, never in parallel (D35).

**Reviewer:** `omp` (D23), one review step at a time, with the nits rule of D1.

**Emails:** one per confirmed PR (D36: "I want 3.0 to be special so every PR same as now"), plus one whenever a run
stops and needs the owner.

**Close:** does **not** start until the owner starts it (D36).

**Size:** 48 items (B27–B74), then the close. Most are small: 29 of them are the one-module conversions D37 asks for.

## Items

### A. Foundation

| Item | What | Size | Status |
|---|---|---|---|
| **B27** | Formatting only (D29): Prettier (tabs, width 120), ESLint 9 flat config, Husky + lint-staged, VS Code settings; the owner's `AGENTS.md` committed; one formatting commit listed in `.git-blame-ignore-revs`; no other change | M | PR #39 |
| **B28** | Toolchain (D35, D37, D50): TypeScript, `tsconfig` (below), `tsc` builds `dist/` with declarations; tests and `npm run dev` run `src/` by Node's type stripping, `npm start` runs `dist/`; `main`/`bin`/`files` point at `dist/`; scripts `build`, `typecheck`, `lint`, `format`; typescript-eslint; CI adds typecheck, lint, format check, build and a start of the built server; `engines` `>=22.18.0` | M | PR #40 |
| **B29** | Shared types and constants: `src/types/index.ts` (config, resolved account, tool results, the string-literal unions), `constants.ts` | S | PR #41 |

`tsconfig` (Claude's defaults, D49): `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` (B28's Step 0
measures the fallout; dropped if it would change behaviour), `erasableSyntaxOnly` and `verbatimModuleSyntax`
(Node's type stripping needs both: no enums, no parameter properties, which `AGENTS.md` bans anyway), `module` and
`moduleResolution` `NodeNext`, `allowImportingTsExtensions` with `rewriteRelativeImportExtensions` (imports name
`.ts`, `dist/` gets `.js`), `allowJs` until B58, `target`/`lib` `ES2022`, `outDir` `dist`, `declaration`.

### B. The conversion, one module per PR (D37)

Each PR converts its module without changing behaviour (`AGENTS.md`: "Convert without changing behaviour; refactor
afterwards"): `.js` to `.ts`, the JSDoc types moved into signatures, TSDoc on every function (what it does, its
parameters and result, what it throws, and the safety rule it keeps: D29), explicit return types, no `any`. The tests
pass unchanged except their import paths. The review gets the module's exported names before and after (as B19's
`.run/b19` proof did).

Order: dependency order, leaves first, so each module's imports are already typed.

| Item | Module (lines) | Item | Module (lines) |
|---|---|---|---|
| **B30** | `format` (46): PR #42 | **B45** | `smtpClient` (117): PR #57 |
| **B31** | `errors` (85): PR #43 | **B46** | `move` (149): PR #58 |
| **B32** | `validation` (143): PR #44 | **B47** | `compose` (664): PR #59 |
| **B33** | `messageIds` (40): PR #45 | **B48** | `search` (556): PR #60 |
| **B34** | `messageParts` (402): PR #46 | **B49** | `thread` (589): PR #61 |
| **B35** | `trim` (282): PR #47 | **B50** | `send` (191): PR #62 |
| **B36** | `compact` (101): PR #48 | **B51** | `tools/common` (279): PR #63 |
| **B37** | `message` (106): PR #49 | **B52** | `tools/organise` (274): PR #64 |
| **B38** | `signatureFile` (90): PR #50 | **B53** | `tools/attachments` (146): PR #65 |
| **B39** | `accounts` (492): PR #51 | **B54** | `tools/read` (544): PR #66 |
| **B40** | `credentials` (291): PR #52 | **B55** | `tools/drafts` (291): PR #68 |
| **B41** | `attachments` (871): PR #53 | **B56** | `tools/send` (296): PR #69 |
| **B42** | `checkState` (322): PR #54 | **B57** | `server` (377): PR #70 |
| **B43** | `config` (453): PR #55 | **B58** | `index` (89): PR #71; `allowJs` removed, no `.js` left in `src/` |
| **B44** | `imapClient` (151): PR #56 | | |

### C. Refactors on the typed code

| Item | What | Size | Status |
|---|---|---|---|
| **FIX-B37** | A repeated To, Cc or Bcc header shows every recipient in get_email and get_draft (B37's finding; D37) | S | PR #72 |
| **FIX-B56** | A sent draft that couldn't be removed from Drafts is never sent again by the same server process; after an accepted send no call rejects (B56's findings; D37) | S | PR #74 |
| **FIX-LOWS** | The low bugs recorded during the conversion (D37), one commit per module | M | PR #75 |
| **B59** | Tool schemas defined once in zod (D35); the existing validators kept on top. `outputSchema` and `structuredContent` for the list and search tools (D46) | L | a: PR #76, b: PR #80 |
| **B60** | A typed error hierarchy (D29): config, validation, IMAP, SMTP and "unknown whether sent" (D13) errors, with `cause` chains. Tool results unchanged | M | PR #81 |
| **B61** | Logging (D29): structured stderr, never stdout. An optional owner-only log file. Passwords and email content redacted by one replacer; a debug setting, off by default, may log content, with a startup warning. `process.exit(0)` on pipe close kept as a recorded exception | M | PR #83 |
| **B62** | Tests to TypeScript (D50), behaviour unchanged. Then the class refactors of `AGENTS.md` step 2 (D50), as items listed here when B58 is done | M | B62a: PR #91; B62b: PR #93; B62c: PR #95; B62d: PR #96 |
| **B92** | Class refactor: `SentDrafts`, the drafts a process is sending, has sent, or sent with an unknown outcome (from `tools/send`), one instance for each process | S | PR #97 |
| **B93** | Class refactor: `MatchScan`, the messages one listing checks itself and the budget its folders share (from `search`) | S | PR #98 |
| **B94** | Class refactor: `HeaderThread`, one lookup of a conversation by message IDs and subject (from `thread`) | M | PR #99 |
| **B95** | Class refactor: `AttachmentFolder`, one account's attachment folder and the checks before every use (from `attachments`) | L | PR #100 |

### D. Quality gates

| Item | What | Size | Status |
|---|---|---|---|
| **B63** | Integration tests against real servers in containers: Dovecot (IMAP) and Mailpit (SMTP), in a Linux CI job (Windows runners have no service containers), beside the mocks. A coverage report with a floor at the measured figure rounded down (D35) | L | a: PR #77, b: PR #78 |
| **B64** | CodeQL. The TLS lint (D47): a test that every ImapFlow and nodemailer transport keeps certificate checking on unless `*_TLS_REJECT_UNAUTHORIZED=false` is set | S | PR #73 |
| **B65** | TSDoc checked in CI (every exported and internal function documented). TypeDoc reference generated | S–M | PR #102 |

### E. Behaviour changes deferred from the 2.3 audit

| Item | What | Size | Status |
|---|---|---|---|
| **B66** | A cross-process lock for `IMAP_STATE_DIR` (ST3): two processes sharing one state folder no longer lose a first mark | M | PR #79 |
| **B67** | Every configured account's addresses count as "own" for `unanswered` and the reply-to-latest check (RS6). A missing `IMAP_STATE_DIR`'s parents checked the way an existing folder is (review note 3) | S | PR #82 |

### F. Features and the new name

| Item | What | Size | Status |
|---|---|---|---|
| **B68** | Markdown bodies rendered to text and HTML (D33; a new dependency, chosen in its Step 0) | S–M | PR #84 |
| **B69** | The rename (D44) in D28's places. The npm name `@webspiderca/imap-email-mcp` (D48); the `bin` stays `imap-email-mcp`. README install lines and client configs follow | S | PR #85 |
| **B70** | The Claude Code plugin (D33, D47): `.claude-plugin/plugin.json` with `userConfig` for credential *names* and hosts, never passwords; `.mcp.json` pinning the npm version; a skill with the usage rules; a "Data and credentials" section | M | PR #89 |

### G. Release engineering

| Item | What | Size | Status |
|---|---|---|---|
| **B71** | The release workflow (D29, D43, D47): on a tag, build, test, `npm pack`, then publish that exact tarball with `--provenance` through npm trusted publishing (OIDC, no token). An SPDX SBOM. `actions/attest` for the tarball and the SBOM. The GitHub Release body copied from the version's CHANGELOG section. A README "Verify a release" section (`gh attestation verify`). Dry-run only until the close | M | PR #86 |
| **B91** | The SBOM lists every production package, and the release stops when it differs from the lock file. The README and CHANGELOG say what `npm audit` shows for 3.0.0. It began as `mailparser` packed inside the npm package (D57); that was built, broke npm commands for users, and was dropped (D60, the spec) | S | PR #92 |

The owner's part, moved to 3.1 (D64): create the `webspiderca` npm organization and add this repository's workflow as
its trusted publisher.

### H. Documentation (D29)

| Item | What | Size | Status |
|---|---|---|---|
| **B72** | `SECURITY.md`, `CONTRIBUTING.md`, and `docs/architecture.md`: the architecture and the threat model of the safety model | M | PR #87 |
| **B73** | `docs/guide/`: getting started per client, providers, recipes with prompts, saving tokens (measured sizes), security (incl. the `Received` header's public IP, D33), several accounts end to end (memory per server copy measured, D33), instructions for the AI | L | B73a: PR #90; B73b: PR #94; B73c: PR #101 |
| **B74** | The tool reference generated from B59's definitions, which CI fails when stale. Troubleshooting and the FAQ moved out of the README and expanded | M | PR #88 |

## Order

B27 first, so no later diff mixes formatting with change. B28 before any `.ts` exists. The conversion (B29–B58)
before anything else touches the code, leaves first. Refactors (C) only once every module is typed, since
"refactor afterwards". B59's zod definitions come before B74's generated reference. The real-server tests (B63) come
before the behaviour changes (E, F), so those are tested against Dovecot too. The rename and npm name (B69) come
before the release workflow (B71) and the docs (H), which use the new names. The docs are last, written against the
finished code.

B92–B95 are the class refactors B62d lists (D50 (2), D58), each its own PR after it. No two change the same module but for imports
(B93 and B94 in `thread` and `tools/read`), so they can be built in any order; the numbers go from the smallest to the largest. What isn't on the list, and why, is in
B62's spec, "The list of refactors".

## Gate (every item)

- `npm test`: all pass, none skipped.
- `npm audit --omit=dev`: 0 vulnerabilities.
- From B27: `npm run format -- --check` and `npm run lint` show no changes or errors.
- From B28: `npx tsc --noEmit` passes and `npm run build` succeeds.
- The PR's CI run is green.
- A conversion PR: no behaviour change, with the same exported names before and after, and the tests unchanged
  except their imports.
- Any other PR: every new behaviour has a test that would fail without the change.

## Close (after B95; the owner starts it, D36)

1. **Nits sweep** `SWEEP-3.0`: PR #103. Every `Leftover nits` line, the version 3.0.0, and `CHANGELOG.md`'s `[3.0.0]`.
   The version changes in every place at once: `package.json`, the lock file, `plugin/.claude-plugin/plugin.json` and the
   pinned package in `plugin/.mcp.json` (B70; `test/plugin.test.ts` fails when one is forgotten).
   Under Breaking: the npm name, the `dist/` entry point, the Node minimum, and the 2.3 upgrade note (AC4, ST8).
2. **README review and rework** (D29) `README-3.0`: PR #104. Checked line by line against the server. It is reordered for a new reader:
   what it is and why it is safe, then a quick start, then reference. It gains the "What makes it enterprise"
   section, where every claim is backed by something a reader can check.
3. **Gmail live validation**: moved to 3.1 (D63). [3.1's plan](PLAN-3.1.md#gmail-live-validation) says what it covers.
4. **R3.0 audit**: Opus reviews of `main...` the stack head. Its fixes go in their own PRs, reviewed by omp: reading and files
   `R3.0a`: PR #105; sending, accounts, settings and the package `R3.0b`: PR #107.
   Last, `R3.0c`: PR #110, into the release's branch: 3.0.0 is released on GitHub, not on npm (D64).
5. **Release**: PR #109. The stack is merged bottom-up, then the release PR into `main`. Then the tag `v3.0.0`, the GitHub Release
   that B71's workflow makes from it, and the email. Nothing goes to npm (D64): `package.json` is `private`, so the workflow skips its
   `publish` job and waits for no approval. The npm steps are [3.1's](PLAN-3.1.md#first-publish-on-npm).
   The documents name the release's address from the merge into `main` on, so the tag follows the merge at once. Then try that
   address with `npx`, once in an empty folder and once through the plugin: it can't be tried before the release is there.
   3.0 ends there (D65).

## Decisions

D1–D47 are in `PLAN.md`, `PLAN-2.2.md`, `PLAN-2.3.md` and `PLAN-3.1.md`; they still apply where they say so.

| # | Date | Decision |
|---|---|---|
| D48 | 2026-12-16 | The owner: 3.0 starts now ("Lets start on the next version", D42's go-ahead). The npm package is **`@webspiderca/imap-email-mcp`**, replacing D35's `@drmadcow/imap-email-mcp`, which was never published. The GitHub account is WebSpiderCA. |
| D49 | 2026-12-16 | Claude's defaults for what D29, D35 and D37 left to this plan (the owner may change any before its item is built). Items continue 2.3's numbering, from B27. `module`/`moduleResolution` are `NodeNext`, not D29's `Bundler`, since D35 builds with `tsc`, not esbuild. Imports name `.ts` and `tsc` rewrites them, so `AGENTS.md`'s extension-less imports don't apply without a bundler (D29 foresaw this). The plan is reviewed by the owner before `backlog-v3.0` is cut. |
| D50 | 2026-12-16 | The owner took Claude's defaults for the plan's four open questions ("Use defaults and start"). (1) Every module keeps its own conversion PR, as D37 says, however small. (2) Stateful modules become classes (`AGENTS.md` step 2) in refactor items after B58, not inside the conversion PRs, so each conversion stays a no-behaviour-change diff. (3) The tests move to TypeScript in B62, after B58; until then the unchanged JavaScript tests are each conversion's proof. (4) `engines` becomes `>=22.18.0` in B28, the first Node 22 release with type stripping on by default. |
| D51 | 2026-12-16 | Claude's default (the owner may change it): `tsc` rewrites `.ts` import paths in emitted `.js` but not in `.d.ts` (found in B32: a type-only import of `../types/index.ts`, and a declaration re-export copying an importer's path). The build runs `scripts/fix-dts-imports.js` after `tsc` to rewrite them to `.js`, so the published declarations don't rely on a consumer's TypeScript resolving `.ts`; CI's check for `.ts` paths in `dist/` keeps scanning `.d.ts`. |
| D52 | 2026-12-23 | The owner: two items may be built at a time ("if you can built 2 tasks at a time lets push finishing 3.0 as fast as possible"), replacing D35's one at a time. Each is built in its own worktree and its own PR, stacked so the stack still merges in order, and each PR still gets its own omp review and fix checks. (B55 was built, and B56 begun, by pi, a local model, as a trial on 2026-12-22; Claude reviewed both in full.) |
| D53 | 2026-12-23 | The owner ("Stop the server"): a setting whose value isn't one it takes stops the server at startup, naming the setting and the values it takes, as FIX-LOWS (PR #75) built it; not a warning. It is a breaking change of 3.0 and in the CHANGELOG under Breaking. |
| D54 | 2026-12-23 | The owner ("On for everyone"): the structured results of `list_emails`, `search_emails`, `list_drafts` and `get_thread` (B59b, PR #80) are on for everyone, with no setting. The measured cost: a client that passes both copies to the model spends about 1.8 times the tokens on a 20-message listing (2 times for compact), one that passes only the structured copy about 18 % fewer, and the tool list grows by about 1,140 tokens. |
| D55 | 2026-12-23 | The owner ("Keep them private"): another account's addresses are never sent to a mail server. `unanswered` with several accounts (B67, PR #82) names only the account's own addresses in the search; mail from the owner's other accounts is left out by this server, from the From of the messages found. |
| D56 | 2026-12-23 | The owner: three items may be built at a time ("Add a third builder"), replacing D52's two. The rest of D52 is unchanged: each item in its own worktree and its own PR, stacked so the stack still merges in order, each PR with its own omp review and fix checks. |
| D57 | 2026-12-23 | The owner ("Fix it in this sprint in a branch"): installers get the fixed `domutils` in 3.0, by bundling `mailparser` (B91). Replaced by D60. |
| D58 | 2026-12-23 | The owner ("Do the cleanup here"): the class refactors that B62d lists (`AGENTS.md` step 2; D50 (2)) stay in 3.0, each its own PR after B62d; they don't move to 3.1. |
| D59 | 2026-12-23 | The owner ("Go down to 1 builder"): one item is built at a time again, replacing D56's three. |
| D60 | 2026-12-24 | The owner ("Make it a 3.0.1 release so 3.1 is just features not dependants"): `mailparser` isn't bundled in 3.0. It is replaced, or its fixed release taken, in a release of its own, 3.0.1 (`PLAN-3.0.1.md`, B96), before 3.1. Replaces D57. |
| D61 | 2026-12-24 | The owner ("Drop old HTML"): a new `body` for a draft, without `html` or `body_format: "markdown"`, removes the draft's HTML, whoever made it. Claude's defaults with it: `html` alone gets the plain text made from it; the images embedded in the removed HTML go with it, since they were part of the text the user replaced, and attached files stay; the result says each of these. |
| D62 | 2026-12-24 | The owner ("Also fix the issue in a 2.3.1 release"): the fix for email that can stop the server is released for 2.3 too, before 3.0.0: PR #106, tag `v2.3.1`, a GitHub Release and nothing on npm, where the name without a scope is the original project's. |
| D63 | 2026-12-24 | The owner ("We can do Gmail in v3.1 and backport any fixes"): the live test with Gmail doesn't hold up 3.0.0. It is done in 3.1, and what it finds is fixed in a 3.0.x release as well. |
| D64 | 2026-12-24 | The owner, asked whether to set up GitHub's `npm` environment ("We'll do that is 3.1 which is honestly something I am building for myself"): the npm steps move to 3.1, and 3.0.0 is a GitHub Release. Until then people start the server from the release's tarball (R3.0c). |
| D65 | 2026-12-24 | The owner ("Stop after 3.0 release"): 3.0.1 and 3.1 wait for the owner's word. |
