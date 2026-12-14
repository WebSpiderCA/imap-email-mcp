# B19: The `src/` layout (D27 part 1)

## Goal

Move the code into `src/` in modules, the scripts into `scripts/` and the tests into files by the same groups, with
**no behaviour change**: the same tools, descriptions, results, errors and startup messages, and the same tests
passing under the same names. One PR, branch `b19-src-layout` off `b18-deps-ci-speed`, against `b18-deps-ci-speed`.
Every later 2.3 item is written in this layout, and 3.0 converts it module by module (D37), so the module boundaries
chosen here are the ones 3.0's PRs follow.

## Step 0

Checked against B18's head (d071702) on 2026-12-14. Nothing needs the owner: built as specified, with the findings
below recorded where a rule couldn't be kept to the letter.

**Module map** (`src/`; what each holds, then what it imports from `src/lib/`; the exports and their importers are
listed after it). The modules follow `server.js`'s own sections; a module imports only from the ones listed for it:

| Module | Holds | Imports |
|---|---|---|
| `index.js` | the composition root: config, its checks, the passwords, the attachment folders, the server, run (B18's `index.js`, `git mv`) | `config`, `constants`, `credentials`, `server` |
| `lib/constants.js` | `VERSION`, `MAX_SEND_BYTES`/`MAX_SEND_MIB`/`MAX_ENCODED_FILE_BYTES`, `NO_CONTENT_ACCESS` (several modules use each) | none |
| `lib/errors.js` | `InputError`, `FolderChanged`, `EncodingMismatch`; `TLS_CERT_ERROR` and `certificateAdvice`, which both clients use | none |
| `lib/config.js` | `loadConfig` and its `env*` readers, `TOOL_GROUPS`/`TOOL_NEEDS`/`toolSelection`, `validateConfig`, `prepareAttachments`, the attachment-size defaults | `attachments`, `signatureFile`, `validation` |
| `lib/credentials.js` | B18's `credentials.js` (`git mv`) | none |
| `lib/signatureFile.js` | `readSignature`, `signatureInAttachmentDir` (SIGNATURE_FILE from one handle; used by `validateConfig` and every compose) | none |
| `lib/validation.js` | the argument parsers (`parseUid`, `parseUidTarget`, `parseFolder`, `parseLimit`, `parseWindow`, `parseDate`, `textArg`, `optionalString`/`Bool`, `searchText`, `oneLine`) and their limits | `errors` |
| `lib/imapClient.js` | `withImap` (TLS, client ID, logout), `imapTlsError`, the special folders, `sameFolder`, `hasCap`, `searchUids` | `constants`, `errors` |
| `lib/smtpClient.js` | `smtpTransport`, `smtpSend`, `sendMessage` and D13's unknown outcome | `constants`, `errors` |
| `lib/format.js` | `formatAddresses`, `isoDate`, `displayAddresses`, `hasFlag`, `dateValue`, `codePointCut` | none |
| `lib/messageIds.js` | `extractMessageIds`, `replyableId`, `firstId` | none |
| `lib/messageParts.js` | `messageParts`, the attachment rule, `attachmentList`, previews (`previewText`, `fetchPreviews`), `CHARSET`, `htmlLinks`, `shownInHtml` | `format` |
| `lib/search.js` | `summarize`, the has_attachment scan, arrival-date order, `listMessages`, `searchAllFolders` | `format`, `imapClient`, `messageParts` |
| `lib/thread.js` | `readThread` and its two paths (X-GM-THRID, IDs and subject), its bounds | `errors`, `format`, `imapClient`, `messageIds`, `messageParts`, `search` |
| `lib/message.js` | `readMessage`, its text windows, `MAX_READ_BYTES`, `publicMessage` | `errors`, `format`, `messageParts` |
| `lib/move.js` | `removeOne`, `originalState`, `moveOne`, `assertExists`, `partitionExisting`, `moveMany`, `SOURCE_MESSAGES` | `errors`, `format`, `imapClient` |
| `lib/attachments.js` | ATTACHMENT_DIR: the folder checks, `safeFileName`, `riskyName`, `markFromInternet`, received/ writes and `saveAttachment`, and outbox/ (`parseAttachments`, `readAttachments`, `outboxAttachments`, `keptAttachments`) | `constants`, `errors`, `messageParts`, `validation` |
| `lib/compose.js` | `buildRaw`, `checkMessageSize`, replies (`replyContext`, `replyRecipients`, the quote), forwards (`forwardOptions`, `forwardContext`, `forwardedAttachments`), the signature blocks, `mailFromArgs` | `attachments`, `constants`, `errors`, `format`, `message`, `messageIds`, `messageParts`, `signatureFile`, `validation` |
| `lib/send.js` | the Sent copy (`sentCopySkipped`, `appendSent`), send_draft's `restamp` and envelope | `errors`, `format`, `imapClient` |
| `lib/tools/common.js` | the schema pieces and description hints two or more groups use, `draftFromArgs`, `forwardedResult`, `requireDraftFlag` | `attachments`, `compose`, `constants`, `errors`, `format`, `message`, `messageParts`, `validation` |
| `lib/tools/read.js`, `drafts.js`, `organise.js`, `attachments.js`, `send.js` | each group's tool objects (`readTools(config)` ...) and handlers (`readHandlers` ...), and what only that group uses (`uidsProp`, `SOURCE_FLAGGED`; `OLD_DRAFT_MESSAGES`, `keptAddresses`; `SENT_DRAFT_MESSAGES`, `draftsInFlight`, `draftsOutcomeUnknown`, `SEND_RESULT_HINT`, `SEND_DISABLED`) | the feature modules, the clients, `validation`, `errors`, `tools/common` |
| `lib/server.js` | `toolDefinitions` (the groups' tools in B18's order, then attachments with ATTACHMENT_DIR, send with ALLOW_SEND, then IMAP_TOOLS), `handlers` (the groups spread in the same order), `ok`, `fail`, `createServer`; the safety-model header | `attachments`, `config`, `constants`, the five tool files |

Exports, and who imports each (`tests` = a test file):

- `index.js` (78 lines): exports nothing
- `lib/attachments.js` (853 lines): MAX_RECEIVED_FILES, MAX_DOWNLOAD_CALL_BYTES, ATTACHMENT_SUBFOLDERS, MAX_LISTED_FILES, MAX_NAME_CHARS, MAX_PART_INDEX, checkFolder, listFolderFiles, saveAttachment → tools/attachments; MAX_SAVES → compose, tools/attachments; ATTACHMENTS_DISABLED → server; checkAttachmentDir → config; attachmentFolders → config, tools/attachments; safeFileName, riskyName → compose, tests; markFromInternet → tests; fetchAttachment, leastSize, MIME_TYPE → compose; MAX_ATTACHMENTS, MAX_OUTBOX_NAME → tools/common; outboxAttachments, attachedList → tools/drafts, tools/send; keptAttachments → tools/drafts
- `lib/compose.js` (651 lines): checkMessageSize, forwardOptions, attachFiles → tools/drafts, tools/send; buildRaw → tests, tools/drafts, tools/send; MAX_QUOTE_CHARS, replyContext, MAX_FORWARDED_ATTACHMENTS, forwardContext → tools/common; oneMessageId, signatureOption, composeSignature, withSignature, storedSignatureBlocks, textHasSignature, htmlHasSignature → tools/drafts; ownAddresses → tests; replyGiven, replyOptions, mailFromArgs → tools/common, tools/send
- `lib/config.js` (288 lines): loadConfig, validateConfig, prepareAttachments → index, tests; TOOL_GROUPS → tests; toolSelection → index, server, tests
- `lib/constants.js` (29 lines): VERSION → imapClient, index, server, tests; MAX_SEND_BYTES, MAX_SEND_MIB → attachments, compose, tools/common, tools/send; MAX_ENCODED_FILE_BYTES → tools/common; NO_CONTENT_ACCESS → compose, smtpClient, tools/drafts
- `lib/credentials.js` (288 lines): CREDENTIAL_TIMEOUT_MS, WINDOWS_NAME_VAR, MARKER, SECRET_TOOL_PATHS, WINDOWS_SCRIPT, credentialCommand, parseMacPassword, readCredential → tests; resolvePasswords → index, tests
- `lib/errors.js` (26 lines): InputError → attachments, compose, imapClient, message, move, send, thread, tools/attachments, tools/common, tools/drafts, tools/organise, tools/read, tools/send, validation; TLS_CERT_ERROR, certificateAdvice → imapClient, smtpClient; FolderChanged → attachments, tools/attachments; EncodingMismatch → attachments, compose
- `lib/format.js` (47 lines): formatAddresses → compose, search, thread; isoDate → message, search, thread; displayAddresses → tools/drafts; hasFlag → move, search, thread, tools/common, tools/send; dateValue → compose, send; codePointCut → compose, messageParts
- `lib/imapClient.js` (127 lines): withImap → tools/attachments, tools/drafts, tools/organise, tools/read, tools/send; resolveSpecialFolder → thread; requireSpecialFolder → send, tools/drafts, tools/organise, tools/send; sameFolder → tools/organise; hasCap → move, search, tests, thread, tools/organise; searchUids → move, search, thread
- `lib/message.js` (89 lines): MAX_READ_BYTES → compose; MAX_READ_MIB → compose, tools/common, tools/drafts, tools/read; readMessage, publicMessage → tools/drafts, tools/read
- `lib/messageIds.js` (25 lines): extractMessageIds, firstId → compose, thread, tools/drafts; replyableId → compose, tools/drafts
- `lib/messageParts.js` (385 lines): PREVIEW_CHARS → tools/common; PART_NUMBER, CHARSET → attachments, compose; messageParts → compose, search, tests, tools/attachments; notAttachment → compose, tools/attachments; hasAttachments → search; decodedSize → attachments; attachmentList → message; previewText, htmlLinks → tests; fetchPreviews → search, thread; shownInHtml → tools/drafts
- `lib/move.js` (150 lines): removeOne → tools/drafts, tools/organise, tools/send; SOURCE_MESSAGES, moveOne, partitionExisting, moveMany → tools/organise; assertExists → tools/organise, tools/send
- `lib/search.js` (357 lines): summarize, LIST_FETCH, arrival → thread; ATTACHMENT_SCAN_LIMIT, attachmentScanBudget, MAX_SEARCH_FOLDERS, searchAllFolders → tools/read; SCAN_BATCH → thread, tools/read; listMessages → tools/drafts, tools/read
- `lib/send.js` (118 lines): SERVER_ID_NAME_CHARS → tests; sentCopySkipped → tests, tools/send; appendSent, splitHeaders, restamp, envelopeRecipients, envelopeSender → tools/send
- `lib/server.js` (91 lines): toolDefinitions, createServer → index, tests; handlers → tests
- `lib/signatureFile.js` (87 lines): readSignature → compose, config
- `lib/smtpClient.js` (103 lines): sendMessage → tests, tools/send
- `lib/thread.js` (408 lines): MAX_THREAD, MAX_THREAD_IDS, MAX_THREAD_SCAN, MAX_SUBJECT_SCAN, MAX_THREAD_SEARCHES, MAX_LINK_IDS, readThread → tools/read
- `lib/tools/attachments.js` (147 lines): attachmentTools, attachmentHandlers → server
- `lib/tools/common.js` (214 lines): quotedKey, partialHint → tools/drafts, tools/organise, tools/send; flaggedHint → tools/drafts, tools/organise; UNTRUSTED → tools/attachments, tools/drafts, tools/read; uidProp → tools/attachments, tools/drafts, tools/organise, tools/read, tools/send; folderProp → tools/attachments, tools/organise, tools/read; limitProp, previewsProp, LISTED, windowProps → tools/drafts, tools/read; composeProps, signatureProp, replyProps, forwardProps, attachmentsProp, draftFromArgs, forwardedResult, requireDraftFlag → tools/drafts, tools/send
- `lib/tools/drafts.js` (289 lines): draftTools, draftHandlers → server
- `lib/tools/organise.js` (275 lines): organiseTools, organiseHandlers → server
- `lib/tools/read.js` (258 lines): readTools, readHandlers → server
- `lib/tools/send.js` (257 lines): SEND_DISABLED, sendTools, sendHandlers → server
- `lib/validation.js` (144 lines): MAX_LIMIT, DEFAULT_LIMIT → tools/common; parseUid → compose, tools/attachments, tools/common, tools/drafts, tools/read, tools/send; MAX_BULK, parseUidTarget → tools/organise; parseFolder → compose, tools/attachments, tools/common, tools/organise, tools/read; parseLimit, parseWindow → tools/drafts, tools/read; MIN_CHARS, MAX_CHARS_CEILING → config, tools/common; parseWholeNumber → tools/attachments; parseDate, MAX_SEARCH_TEXT, searchText → tools/read; oneLine, textArg → compose, tools/drafts; optionalString → attachments, compose, tools/send; optionalBool → compose, tools/drafts, tools/read

**Dependency direction and cycles.** The clients import only `constants` and `errors`; the tool files are imported
only by `lib/server.js`, and it only by `src/index.js`. `config.js` imports `attachments` (`validateConfig` checks
ATTACHMENT_DIR and `prepareAttachments` makes its folders, as in B18). The proof script parses every `src/` file's
imports: no cycle.

**Where a rule couldn't be kept to the letter:**

- `toolDefinitions` splits like `handlers`: its one array became one function per group returning that group's tool
  objects, which `lib/server.js` concatenates as B18 did (read, drafts, organise; attachments with ATTACHMENT_DIR;
  send with ALLOW_SEND; then IMAP_TOOLS's filter, its two statements unchanged). So `toolDefinitions`'s body is new;
  each tool object is byte-for-byte the old one, and the output is identical for the three configs (proof, 1 and 2).
- `handlers` is spread in the tool list's group order, so its key order differs from B18's (which had
  `list_attachments`/`download_attachment` between `get_draft` and `create_draft`); `createServer` looks a handler up
  by name only, so the order isn't observable.
- The section dividers (`// ---- Configuration ----` ...) are dropped, each module has a header comment, and B18's
  header (the safety model) is `lib/server.js`'s. The comment on imapflow's `lib/` imports is split by the modules that
  import them. Every other comment moved with its code (proof: leading comments all identical).
- `encodePowerShell` and `storeName` in `credentials.js` were exported but used by no other module or test: their
  `export` is dropped (the exports rule); `parseUid` and `htmlLinks` stay exported (other modules, a test).
- Tests: a test whose name names an old file (`SERVER_SETTINGS names every variable server.js reads, so index.js never
  inherits one`, `index.js says attachments are enabled at startup`, ...) keeps its name, since the names must not
  change; the SERVER_SETTINGS check now reads `src/lib/config.js`, where every variable is read. B18's `for (const
  layout ...)` loop holding B6, B7 and B13 is written twice (B6 in `read.test.js`, B7 and B13 in `organise.test.js`),
  each with the loop constants its describes use. `createRequire(import.meta.url)` is made in each file that uses
  `require`. `test/tools.test.js` keeps B18's end-to-end suite for both layouts whole: it covers every group in tests
  that share one mailbox in order, so splitting it would change what each test runs against.
- `npm test` is `node --test --import ./test/support/nodelay.js "test/*.test.js"` (Node 22's own glob, so it works in
  cmd and sh; `test/support/` isn't matched). node --test runs the files in parallel: locally 30 s became about 15 s.
- The scripts' own examples name `scripts/...`; the Windows script's credential comment `(save-password.ps1)` is the
  mark it recognises its credentials by, so it is unchanged, as is `credentials.js`'s message naming the scripts.

**Bugs found:** none.

**Proof** (`.run/b19/proof.cjs` and `jsparse.cjs`, run with `node --expose-internals` for Node's bundled acorn; the
scripts are in the PR description, since they compare against B18's head once and aren't kept). Its output on this
branch:

```
export dropped: credentials:encodePowerShell (src/lib/credentials.js)
export dropped: credentials:storeName (src/lib/credentials.js)
1. pieces: 364 in B18's server.js, credentials.js and index.js (each tool object and handler method counted alone): 224 identical, 138 identical with export added, 2 identical with export dropped; 0 missing, different or new
   leading comments: all identical
   handlers spread: ...readHandlers ...draftHandlers ...organiseHandlers ...attachmentHandlers ...sendHandlers
2. toolDefinitions, default: identical (12 tools: list_folders, list_emails, get_email, search_emails, get_thread, list_drafts, get_draft, create_draft, update_draft, move_email, mark_email, delete_email)
2. toolDefinitions, everything on: identical (16 tools: list_folders, list_emails, get_email, search_emails, get_thread, list_drafts, get_draft, create_draft, update_draft, move_email, mark_email, delete_email, list_attachments, download_attachment, send_email, send_draft)
2. toolDefinitions, IMAP_TOOLS=read: identical (5 tools: list_folders, list_emails, get_email, search_emails, get_thread)
3. tests: before 496 (494 pass, 2 skip, 0 fail), after 496 (494 pass, 2 skip, 0 fail); 0 gone, 0 new: the same set
4. modules: 26 files in src/; import cycles: none; imapClient.js imports constants.js, errors.js; smtpClient.js imports constants.js, errors.js; tools/ imported only by src/lib/server.js; lib/server.js only by src/index.js; exports no module or test imports: none
PROOF CLEAN
```

## Layout

Today: `index.js` (stdio entry, 56 lines), `server.js` (≈ 4,990 lines: config, validation, IMAP and SMTP helpers,
search, compose, attachments, tool definitions, the `handlers` object, `createServer`), `credentials.js`,
`save-password.ps1`/`.sh`, `test/server.test.js` (≈ 7,000 lines), `test/credentials.test.js`, `test/support/nodelay.js`.

Target (D27's split rules; the names are a starting point, the build settles them and records the map in Step 0):

- `src/index.js`: the composition root, from today's `index.js` (config, validation, passwords, attachment folders,
  server, run). Nothing else is a composition root.
- `src/lib/`, camelCase file names, split **by responsibility, not length**:
  - `version.js` or `constants.js` (VERSION and limits shared by several modules), `config.js` (`loadConfig`,
    `validateConfig`, `toolSelection`, `TOOL_GROUPS`/`TOOL_NEEDS`), `credentials.js` (today's file, `git mv`),
    `validation.js` (argument parsers: `parseUid`, `textArg`, folder and address checks), `errors.js` if the error
    classes are shared;
  - `imapClient.js` (connection, `withImap`, capability checks, folder resolution, `normalizePath`/`sameFolder`),
    `smtpClient.js` (transport, `sendMessage`, the D13 unknown-outcome logic);
  - `messageParts.js` or `mime.js` (body structure, parts, previews, `htmlLinks`), `search.js` (criteria, all-folder
    and has-attachment scans), `thread.js` (`get_thread`'s two paths), `compose.js` (`buildRaw`, replies, forwards,
    signature), `attachments.js` (`received/` and `outbox/`, `safeFileName`, `riskyName`, `markFromInternet`);
  - `tools/` (or `tools*.js`): the tool definitions and handlers **by B16's groups** (one file per group), and
    `server.js` (`toolDefinitions`, `handlers` assembled from the groups, `createServer`).
- **Dependency direction:** client modules (`imapClient`, `smtpClient`) wrap IMAP and SMTP and hold no tool rules;
  feature modules (search, thread, compose, attachments) depend on the clients; tool files depend on those; `server.js`
  depends on the tool files; `src/index.js` on `server.js`, `config.js` and `credentials.js`. **No import cycles**
  (check with a script and say so in Step 0).
- **Exports:** each module exports only what another module or a test uses. A test that imports a name today imports
  it from the module that now holds it.
- **Imports:** grouped third-party, then `node:` built-ins, then local, each with its `.js` extension.
- `scripts/save-password.ps1`, `scripts/save-password.sh` (`git mv`), and every path that names them (README, tests,
  the scripts' own help text).
- **Tests:** `test/server.test.js` split into files by the same groups (`test/read.test.js`, … plus the config,
  credential and startup tests), with the shared mock setup and helpers in `test/support/` (e.g. `mocks.js`,
  `mcp.js`). The same test names, the same count (496 on B18's head: 494 pass, 2 POSIX skips); `npm test` runs them
  all with the B18 preload (`node --test --import ./test/support/nodelay.js "test/**/*.test.js"` or an explicit list;
  check Node 22's glob support).
- `package.json`: `main` and `bin` to `src/index.js`, `files` to `src/`, `scripts/`, `.env.example` and the docs it
  lists today, `start` and `test`. The README's config examples become `node /path/to/imap-email-mcp/src/index.js`.
  `.env.example`, `.gitattributes` and CI follow if they name a path.

## Rules

- **No behaviour change.** Moving a function, splitting the `handlers` object into per-group objects spread back
  together in the same tool order, and adding `import`/`export` lines are the only changes. No renames, no
  reformatting, no fixes (a bug found goes in Step 0 for a later item), no new dependencies.
- **Byte-for-byte proof.** A script (kept in `scripts/` only if it stays useful; otherwise in `.run/` and pasted into
  the PR) extracts every top-level function, class, constant and handler method from `server.js`, `credentials.js` and
  `index.js` on B18's head and from `src/**` on this branch, and shows each body is identical apart from an added
  `export`. It also checks the tool list (names, order, descriptions, input schemas) is identical by comparing
  `toolDefinitions(config)` output before and after for the default, everything-on and `IMAP_TOOLS=read` configs, and
  that the test names before and after are the same set. Its output goes in Step 0 and the PR.
- **History:** `git mv` where a file moves whole (`credentials.js`, the scripts, `index.js` → `src/index.js`), so
  `git log --follow` works; `server.js`'s pieces are new files.
- Startup messages that name a path (`index.js`) keep their words; only a path that is now wrong changes.
- Line endings and the `.gitattributes` rules unchanged.

## Tests

No new behaviour, so no failing-first test. The gate: `npm test` (same names, same count, same skips), `npm audit
--omit=dev`, `node --check` on every file in `src/`, CI green on all six jobs, the proof script clean.

## Docs

README (config examples, the Development section's file names, any link to `server.js`), `CHANGELOG.md`
`## Unreleased`: **Breaking:** the entry point is now `src/index.js` (MCP client configs that run
`node …/index.js` must change), the scripts are in `scripts/`. `docs/backlog/` specs keep their historical
`server.js:line` references. `docs/backlog/PLAN-2.3.md`: B19's Status cell to `PR #<n>` and its Spec cell linked.

## Review

(The review stage fills this in.) For omp: review the seams (module boundaries, imports, exports, cycles, the test
split, package.json and docs), not each moved function: the proof script shows they're unchanged. Run it yourself.

### B19 review (PR #28), step 1

omp (DeepSeek V4.1 Flash) on 558d7bd, 2026-12-14 01:50:41–02:01:23 (10 min 42 s), 118,482 input, 83,316 output and
8,261,248 cache-read tokens, $0.0604. Verdict: approve; one minor test finding, three nits. omp ran the gate and the
proof (PROOF CLEAN), compared `toolDefinitions` for 11 configurations and every test, hook and helper body of B18's
`test/server.test.js` against the split files (all identical apart from import paths and `settingsRead`'s path).

| Finding | Outcome |
|---|---|
| 1. `test/config.test.js:426`: the "an existing file too" `SIGNATURE_FILE` case names `test/server.test.js`, which this PR deletes, so it no longer tests an existing relative file | Fixed: it names `test/config.test.js`, and a new assertion checks that the path exists (from the repository root), so it fails if the file goes again (it fails with `test/server.test.js`). The test's name is unchanged |
| 2. Comments naming the old layout: `test/support/mcp.js:62` (quotedKey), `mcp.js:81-82` and `test/credentials.test.js:32-33` (which files keep SERVER_SETTINGS), `test/config.test.js:22` and `test/credentials.test.js:44` (settingsRead), `test/attachments.test.js:526` (node:fs bindings), `test/support/nodelay.js:5` | Fixed: they name `src/lib/tools/common.js`, `src/lib/config.js`, `src/lib/attachments.js`, and "the code in src/" |
| 3. The PR description says `npm test` runs eight files in parallel; it runs nine (with `test/credentials.test.js`) | Fixed in the PR description (and the handoff) |
| 4. `test/send.test.js:3`'s header says two IMAP layouts are covered; the file uses only gmail | Fixed: the header says gmail only, as B18's send tests were (no coverage lost) |

omp's notes (handlers' key order, one process per test file, `HOW_TO_CREATE` and the ps1 usage line still naming the
scripts without `scripts/`) restate decisions recorded in Step 0 and the PR: by design, nothing changed.

### B19 review (PR #28), fix check 1

omp on 8cd26ff, 2026-12-14 02:04:39–02:08:55 (4 min 16 s), 31,690 input, 32,745 output and 896,512 cache-read
tokens, $0.0154. Verdict: all four findings fixed, no new bug: **CONFIRMED**. omp reran `npm test` (496: 494 pass,
2 skipped), the changed case alone, `node --check` and `npm audit --omit=dev`, and checked the new existence guard.

#### Leftover nits (fix check 1)

- `docs/backlog/specs/B19-src-layout.md:194`: the "(The review stage fills this in.)" placeholder is still above the
  filled review section.
