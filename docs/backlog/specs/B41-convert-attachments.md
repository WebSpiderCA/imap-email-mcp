# B41: Convert `attachments` to TypeScript (D37)

## Goal

Convert `src/lib/attachments.js` (912 lines) to `src/lib/attachments.ts` **without changing behaviour** (`AGENTS.md`: "Convert
without changing behaviour; refactor afterwards"; D37, D50). One module, one PR: branch `b41-convert-attachments` off `b40-convert-credentials`,
against `b40-convert-credentials`. Follow the pattern B29 set for `constants.ts` (read `docs/backlog/specs/B29-shared-types-constants.md`
and the converted modules already in `src/` before starting).

It imports today: `./constants`, `./errors`, `./messageParts`, `./validation`. Every one of those is already converted (dependency order, leaves first), so its
types are available.

## What to build

1. `git mv src/lib/attachments.js src/lib/attachments.ts` in a commit of its own (so history follows the file), then the conversion
   in the next commit.
2. **Types, from what the code does today:** every function and method gets explicit parameter and return types
   (`void` and `Promise<void>` included); shared shapes come from `src/types/index.ts` (add a type there only if another
   module will need it, and say which); module-private types stay at the top of the file. `type` only, no `interface`
   or `enum`; string-literal unions for fixed value sets; discriminated unions for results with variants; `unknown`
   narrowed explicitly for external data (imapflow, mailparser, nodemailer results, JSON, the environment); `null` for
   "searched, not found" and `undefined` for "not set", exactly as the code returns them today. **No `any`**: a
   library type that forces one gets a narrowing helper or a local type, and any remaining `no-explicit-any` warning
   has a comment saying why.
3. **TSDoc on every function, constant group and exported type (D29):** what it does, each parameter, the result
   (what `null`/`false` mean), what it throws, and the safety rule it keeps (single validated UIDs, bounded loops,
   validate before side effects, email content untrusted, no secrets in results or logs) where it keeps one. Keep
   every fact the existing JSDoc states; move `{types}` out of the comments into the signatures. Tags as `AGENTS.md`
   writes them: `@param name What it is for` (no hyphen) and `@return` (not `@returns`).
4. **Importers:** every `./attachments.js` / `../attachments.js` import in `src/` and `test/` becomes `.ts` (B28's form).
   List them with `git grep` before and after; the "after" list of `.js` imports of this module must be empty (B28:
   a missed one passes `tsc` and fails at runtime).
5. **Not allowed in a conversion PR:** renaming an export, changing a message, reordering logic, turning functions into
   classes (D50: that is the refactor after B58), new dependencies, or fixing a bug found on the way. A bug found:
   record it in Step 0 and in the PR body as a finding for its own item, and leave the code as it is.

## Proof of no behaviour change (in the PR body)

- The exported names before and after (identical), from a `.run/tmp/` script that imports the old file
  (`git show b40-convert-credentials:src/lib/attachments.js`) and the new one through Node's type stripping.
- `npm test`: the same count as on `b40-convert-credentials`, all pass, the same four skipped; no test changed except its import
  paths (`git diff --stat test/` and a diff showing only import lines).
- `npx tsc --noEmit` clean with this module typed; `npm run build` writes `dist/lib/attachments.js` and `.d.ts`; no `dist/` file
  imports a `.ts` path; `node dist/index.js` starts; the CI `dist` job green.

## Docs

None unless an export's documented behaviour is clarified by its TSDoc (README unchanged). No CHANGELOG line. The
plan's B41 Status cell.

## Step 0

Checked against `b40-convert-credentials` at 11b53ec on 2026-12-17 (Windows, Node 22.22.3, TypeScript 6.0.3). The
spec matches the code: 912 lines (the plan's table says 871); local imports `./constants`, `./errors`, `./messageParts`,
`./validation` (all converted), plus `nodemailer/lib/mime-funcs/mime-types` (typed by nodemailer itself), `node:fs`,
`node:path` and `node:child_process`; 24 exports (`ATTACHMENTS_DISABLED`, `ATTACHMENT_SUBFOLDERS`, `MAX_ATTACHMENTS`,
`MAX_DOWNLOAD_CALL_BYTES`, `MAX_LISTED_FILES`, `MAX_NAME_CHARS`, `MAX_OUTBOX_NAME`, `MAX_PART_INDEX`,
`MAX_RECEIVED_FILES`, `MAX_SAVES`, `MIME_TYPE`, `attachedList`, `attachmentFolders`, `checkAttachmentDir`,
`checkFolder`, `fetchAttachment`, `keptAttachments`, `leastSize`, `listFolderFiles`, `markFromInternet`,
`outboxAttachments`, `riskyName`, `safeFileName`, `saveAttachment`).

**Import form:** `git grep -n "attachments\.js\b" -- . ':!docs/backlog'` listed 28 lines before: 11 importers
(`compose.js`, `config.js`, `server.js`, `tools/attachments.js`, `tools/common.js`, `tools/drafts.js`, `tools/send.js`
through `./attachments.js` or `../attachments.js`; `test/accounts.test.js`'s static import and three dynamic
`import("../src/lib/attachments.js")` in `test/attachments.test.js`), comments naming this module in `accounts.ts`,
`constants.ts`, `errors.ts` (two), `messageParts.ts` and `src/types/index.ts` (eight), the lines naming
`tools/attachments.js`, one README line and a comment in `test/attachments.test.js`. After, every importer names
`attachments.ts`, and so does every comment in `src/` that names this module (`tools/attachments.js` stays: it is not
converted). Left as they are: README (unchanged, as B39 and B40 left it) and the test's comment (so each test's
change is its import line only). No `.js` import of this module is left. **No config names the file**
(`eslint.config.js` names `test/attachments.test.js` only; `.prettierignore`, `package.json`, `tsconfig.json`,
`scripts/`; `ci.yml` names only the test), so the rename commit holds only the rename. `dist/lib/attachments.js`
imports nodemailer's mime-types, `node:fs`, `node:path`, `node:child_process` and `./constants.js`, `./errors.js`,
`./messageParts.js`, `./validation.js`; `attachments.d.ts` imports types from `imapflow`, `mailparser`,
`./messageParts.js` and `../types/index.js`; `fix-dts-imports` rewrites 14 paths in 10 of 31 `.d.ts` files (12 in 9
on the base). No `dist/` `.js` or `.d.ts` imports a `.ts` path.

**No type added to `src/types/index.ts`.** Its importers are JavaScript until B47 (compose), B53 (tools/attachments),
B55 and B56 (tools/drafts, tools/send); each can derive what it needs from the exports (`ReturnType<typeof
attachmentFolders>`, `Awaited<ReturnType<typeof saveAttachment>>`, `NonNullable<ReturnType<typeof
outboxAttachments>>`) or move a shape there when it is converted. Derived here rather than written again:
`AttachmentSubfolder` (`(typeof ATTACHMENT_SUBFOLDERS)[number]`, so `ATTACHMENT_SUBFOLDERS` gets `as const`: read-only
to the compiler, the same array at runtime), `MarkOptions` (`NonNullable<AccountConfig["markOptions"]>`, so the
module-private `MarkExecFile` in types/index.ts stays the one definition, and markFromInternet's callback reads
`err.code` as before under its type), and `PartAttachment` (`ReturnType<typeof messageParts>["attachments"][number]`,
through an `import type` of `messageParts`: messageParts.ts keeps the type module-private). `TestSettings`' hook stages
(`"start" | "checked" | "resolving" | "opened"`, `"created"`) are call-site literals here, not a constant to derive
from; `tsc` checks each call against them. `FileId` (B29: B41) is isAccountsFile's id type, a BigIntStats fits it.

**Module-private types** at the top of `attachments.ts`: `AttachmentSubfolder`, `AttachmentFolders` (`rootPath`,
`root` and a `Record` of the subfolders and their `…Path` keys), `FolderConfig`, `CheckAttachmentDirOptions`,
`FolderChangedOptions`, `MarkOptions`, `PartAttachment` and its `Pick`s `FetchPart`, `SizedPart`, `SavePart`,
`DownloadClient` (`Pick<ImapFlow, "download">`), `TransferDecoding`, `FetchedAttachment`, `ListedFile`,
`FolderListing`, `ReceivedUsage`, `SaveCall`, `SaveConfig`, `SaveEntry`, `SaveResult` (a union: `failed`, `refused`,
or `saved_as` with `size`, `risky?: true`, `mark_failed?`), `OutboxFileConfig`, `OutboxConfig`, `OutboxFile`,
`FileAttachment` (`contentDisposition: "attachment"`, `contentTransferEncoding: "base64"`), `AttachedFile`,
`AttachedEntry`, `KeptAttachment` (`filename: string | false`). keptAttachments takes `Pick<ParsedMail,
"attachments">` (mailparser's own types).

**Narrowing, and every runtime change** (a code-only diff, `.run/tmp/b41/codediff.mjs`: both files through
`ts.transpileModule` with comments removed, then Prettier; nothing else differs):
- A module-private `getField(value, field)` (credentials.ts's `getErrorField` body, with any field name, since it also
  reads parsed header values) replaces every `err.code` / `err.message` of a caught value (`Reflect.get` on an object or
  function; undefined for null, undefined and primitives) and keptAttachments' `declared?.value`,
  `declared?.params?.charset` (mailparser's HeaderValue may be text, a Date or an array: each read gives what the
  optional chain gave). Each read stays where it was, so a getter sees the same reads. The one difference: a caught
  null or undefined made the old code throw TypeError ("Cannot read properties of null (reading 'code')"), and the new
  code reads undefined, so it reports "(error)" or "(undefined)" instead. Only Node's fs functions, this module's own
  Errors, imapflow's download and the test hooks throw there, and none throws null or undefined; markFromInternet now
  keeps its "never throws" for an injected execFile that throws null.
- saveAttachment's `failed: err.message` (twice) is `failed: String(getField(err, "message"))`: the same for anything
  with a string message, which is everything that can be caught there (writeReceived's, safeFileName's and Node's
  Errors); only a test receivedHook throwing a non-Error (a string, an object without `message`) gave `failed:
  undefined` before and gives `failed: "undefined"` now, and one whose `message` isn't a string (`{ message: 5 }`) gave
  that value and gives its string form ("5"). checkFolder's `reason` is `unknown` and goes to folderChanged
  as `` `${reason}` `` (the same text the old template made inside folderChanged).
- **From B34:** `a.size` (`number | undefined`) is read through a module-private `isFiniteNumber` guard
  (messageParts.ts's, the same `Number.isFinite` call) in clearlyOver and leastSize, and clearlyOver is a type predicate
  (`a is SizedPart & { size: number }`: true only for a finite size), so the refusal's `Math.ceil(a.size / 3)` reads a
  number with no assertion. The EncodingMismatch branch's `decodedSize(a) > max` (`number | undefined`) is now
  `const decoded = decodingOf(a.encoding) === "base64" ? decodedSize(a) : undefined; if (decoded !== undefined && decoded
  > max)`: the same evaluation order, decodedSize called once instead of twice (it is pure), and a missing size (no
  measure: `undefined > max` was false) still not a refusal. The compare's parts with a missing, NaN and finite size in
  every encoding show it.
- riskyName: `/\.([^.]+)$/.exec(…)?.[1]` read into `ext`, tested `!== undefined` (the group always takes part when the
  pattern matches; `Boolean(m)` gave the same).
- parseAttachments: `Array.isArray` types the list `any[]`, so it is read as `unknown[]` (`const list: unknown[] =
  value`); the name check is `problem !== null || typeof name !== "string"` (outboxNameProblem refuses every non-string,
  so the `typeof` adds no case: a Defensive check that types `name`), and it returns `[...seen]` (the names in the order
  given; a name given twice was refused) instead of the argument's own array. Only a JavaScript caller passing a Proxy
  list could tell: readAttachments no longer iterates the argument a second time.
- fetchAttachment: Readable's async iterator is typed `any`, so each chunk is read into `const bytes: Buffer` (no
  assertion; imapflow's content stream, with no encoding set, gives Buffers).
- checkFolder and prepareAttachmentDir read `folders[`${sub}Path`]` through a `const pathKey: `${AttachmentSubfolder}Path``
  (a template literal type, so no assertion); checkFolder makes it inside the `try` where the old made it, once instead
  of twice.
- **Assertions, exactly** (`.run/tmp/b41/assertions.mjs`, a TypeScript AST count): one `as const`
  (`ATTACHMENT_SUBFOLDERS`), one `as AttachmentFolders` (prepareAttachmentDir's object, whose four subfolder fields the
  loop sets before it is returned, or the loop throws), one non-null `!` (`ids.get(id)!`, right after `ids.has(id)`);
  two type predicates (`isFiniteNumber`, `clearlyOver`); no other `as` (the two in the imports are renames), no
  `satisfies`, no `any`, no `no-explicit-any` warning.

**TSDoc:** every fact of the old JSDoc kept (D3, D16, B9, B10, B12/CO12, 2.1.1 FS1–FS9, the 2.3 audit's AC3; the safe
name's rules; the risky extensions; the Mark-of-the-Web and quarantine values; the create, check and remove order; the
outbox checks and the hook stages), with each parameter and result, what throws (Error, FolderChanged, InputError,
EncodingMismatch, or a TypeError for a null `options`) and the bounds (MAX_NAME_TRIES, the read and write loops, the
stream's maxBytes). TSDoc added for `ATTACHMENT_SUBFOLDERS`, `ATTACHMENTS_DISABLED`, `nameFits` and `GRAPHEMES`.

**Types, checked against the callers:** a throwaway probe (`.run/tmp/b41/probe/probe.ts`, not committed) calls every
export as config.js (checkAttachmentDir with and without `subfolders`, attachmentFolders on an AccountConfig),
tools/attachments.js (listFolderFiles over ATTACHMENT_SUBFOLDERS, checkFolder, saveAttachment on messageParts' entries
with its `call`, each result's variant read after narrowing, FolderChanged caught), compose.js (leastSize,
fetchAttachment on an ImapFlow, safeFileName with one and three arguments, riskyName, MIME_TYPE), tools/drafts.js and
tools/send.js (outboxAttachments, attachedList, keptAttachments on simpleParser's result, kept entries through
messageParts' shownInHtml), and the tests (markFromInternet with a recording execFile, Node's execFile and no options)
do; `tsc` passes, and 22 `@ts-expect-error` lines hold (a numeric ATTACHMENT_DIR; an unknown option; a subfolder "sent";
reading `folders.sent`; a config without attachmentDir; writing ATTACHMENT_SUBFOLDERS; a numeric filename; a text
index; riskyName on a number; platform "plan9"; an execFile with a numeric file; the mark's result unnarrowed; a text
size; a part without its number; a text UID; a call without `max`; a result read as saved unnarrowed; the outbox
result unnarrowed from undefined; attachedList on names; keptAttachments on text; a kept filename as a string; a
listing's `time`). A copy with the first one removed fails `tsc`.

**Found and left as it is (notes, not defects; D50):** (1) checkFolder fails open on a caught value with neither a
code nor a message (its `reason` is then falsy, so no FolderChanged): realpathSync.native and requireRealFolder never
throw one (Node's errors carry a code, requireRealFolder's a message), and the compare's `{}` case shows it before and
after. A `reason ?? "unknown"` would close it. (2) markFromInternet on Windows leaves an empty Zone.Identifier stream
when the write into it fails (the result names the failure, mark_failed); the compare's writeSync cases show it before
and after. For the owner to decide whether either is an item.

**No behaviour change:** `.run/tmp/b41/compare.mjs` imports `git show b40-convert-credentials:src/lib/attachments.js`
(its four local imports pointed at the same `src/lib/*.ts`, so both share one `errors.ts`) and the new module through
Node's type stripping, and compares **16,218 results** (the value, or the error's class, message and `code`; with the
scenario folder's whole tree afterwards, each file's size, hash and Zone.Identifier stream; the fake client's and fake
execFile's calls; the hook's stages; `call` after a save). The exported names and values (each function's name and
length, each constant's JSON, each regex's source and flags) are the same. **16,154 are identical; the 64 that differ
are all the one kind above** (the script checks each: the old threw "Cannot read properties of null|undefined (reading
'code'|'message')", or gave `failed: undefined` for a test hook's non-Error). The cases, on real folders under
`.run/tmp/b41/fs` (rebuilt for each module, deleted afterwards): safeFileName 7,942 (102 hostile names: `..`, absolute,
drive letters, drive-relative, UNC and `\\?\`, NUL, every reserved Windows name with and without extensions and
after NFKC (COM¹), trailing dots and spaces, full-width and other slash lookalikes, bidi overrides and isolates,
zero-width, BOM, line separators, lone surrogates, 5,000 characters, astral and combining characters at the 150- and
200-byte cuts, 20- and 21-character extensions; × 16 content types × 3 indexes; plus 3,000 seeded random names from a
hostile alphabet, 45 non-text calls and one with no arguments); riskyName 3,512; leastSize 199; attachedList 5; keptAttachments 35 (15 header
forms, 10 Content-IDs, 7 filenames, odd `headers`, two real simpleParser parses); markFromInternet 96 (17 callback
errors, called once and twice; 14 thrown values; 11 platforms; non-function execFiles; null options; a real
Zone.Identifier on a file, a folder and a missing folder; openSync and writeSync failing with each of 14 thrown
values); checkAttachmentDir 481 and attachmentFolders 169 (12 trees: missing, empty, a file, junctions inside and
outside, a dangling junction, ATTACHMENT_DIR a junction or under one, subfolders that are files; × 10 path forms:
under a junction, a trailing separator, forward slashes, upper case, `x\..`, relative, drive-relative, empty, NUL;
× 4 options; mkdir and lstat failing with each thrown value); checkFolder 68 (10 changes after startup: a subfolder
removed, a junction, a file, a new folder, ATTACHMENT_DIR moved with a junction or a new folder at its path, removed,
a file; × outbox, received and two bad names; realpath failing); listFolderFiles 34 (hidden, device and trailing-dot
names skipped in outbox/, a folder, a junction, a hard link, 620 and 510 files over MAX_LISTED_FILES with tied times;
readdir and lstat failing); outboxAttachments 235 (65 attachments arguments: not a list, 11 names, every name problem,
duplicates, a case variant of one file (named twice), a missing file, a folder, a junction, a hard link, the 8.3 name
HIDDEN~1.TXT of a hidden file, 255/256-character and 255/256-emoji names, sizes at MAX_ATTACHMENT_BYTES ± 1, 12–26 MiB
files at MAX_SEND_BYTES with both messages, the accounts file by id, by path, both, an id without ino and another
file's id; 12 hook scripts swapping the file or outbox/ between the checks and the read (replaced, a junction, removed,
renamed, grown, cut, rewritten at the same length, a junction for outbox/ and back), hooks that throw; lstat, open,
realpath, fstat, read and the accounts file's stat failing; no file ids; fstat not a file; a short read);
fetchAttachment 2,958 (17 download behaviours: bytes, no meta, a stream that fails, not found, null, rejections with
an Error, text, objects, null, undefined; × 29 parts × 6 limits, with the stream's destroy and every download call
compared); saveAttachment 483 (the same behaviours × 17 parts with hostile filenames; header and structure encodings
disagreeing at sizes around the limit; file, byte and per-call quotas with usage counted forward; names taken up to
all 1,000; 8 received hooks: the file replaced, received/ swapped for a junction, removed, hooks that throw; the
Windows mark, macOS through a fake, Linux; open, write (partial), realpath, unlink, lstat and readdir failing with each
thrown value; no file ids; a realpath elsewhere; a different file at the real path; a null call and part). The built
`dist/lib/attachments.js` gives the same 16,218 (the same 64 of the same kind). Mutants show the script sees a change:
`.run/tmp/b41/mutant.ts` (names to 149 characters, CONIN$ no longer reserved, two hard links allowed, the file quota
with `>`) 299 differences outside that kind; `mutant2.ts` (quoted-printable no longer decoded, `<` allowed in a kept
Content-ID, the accounts file's path not checked, macOS's "exit" reported as "code") 364. **Not run here:** file
symlinks (creating one needs a privilege this Windows account lacks, EPERM: junctions and hard links stand in, and
O_NOFOLLOW is 0 on Windows anyway), FIFOs, POSIX modes, macOS's real `/usr/bin/xattr` (only fakes: the real one is never
run) and Linux's `O_NOFOLLOW`. CI's ubuntu jobs run attachments.test.js's file-symlink case (a file link can be made
off Windows) on the converted module with real `O_NOFOLLOW`; its quarantine test uses a fake execFile everywhere.

## Review

**From B34 (PR #46):** imapflow's and mailparser's own types (now used by `messageParts.ts`) allow `body.encoding`, `body.size` and an attachment's `a.size` to be undefined; where this module reads them, narrow explicitly in a way that keeps today's behaviour for a missing value, and show it in the comparison.

### B41 review (PR #53), step 1

omp (B41-review-1) reviewed 8d53928: 2026-12-17 00:53:52 to 01:00:52 (7 min); 37 turns, 99,295 input, 28,408 output
and 2,794,112 cache-read tokens (22,433 reasoning), $0.0263. Verdict: no blocking findings, three minor notes. It
compared the old and new modules with comments and types stripped (typescript.transpileModule, a probe under
`.run/tmp/`) and found only the narrowings Step 0 records. Its gate in its worktree: tsc, lint, format:check and build
clean; attachments.test.js alone (source and dist: 78 tests, 77 pass, 1 skipped), then `npm test`: 766 tests, 762 pass,
4 skipped; audit 0; node --check clean. Every call on its allowlist (read-only git and text tools, the checks, one
probe; writes only under `.run/tmp/`, `.run/logs/`, `dist/` and its review file; no `xattr`, tmpdir or ATTACHMENT_DIR
path outside the worktree). It named the two pre-existing cases (checkFolder failing open on a value with no code or
message; an empty Zone.Identifier stream after a failed mark write) as recorded, not defects: for after B58 (D37).

### B41 review (PR #53), step 2

| Finding | Outcome |
| --- | --- |
| F1 (nit) markFromInternet's TSDoc summary says "never throws" while its `@return` says it rejects with a TypeError for a null `options` | Fixed: the summary says a failed mark never throws and only a null `options` rejects (the base's sentence, now qualified) |
| F2 (nit) `MAX_NAME_BYTES` is the only constant with no TSDoc | Fixed: a one-line TSDoc (200 bytes as UTF-8, with MAX_NAME_CHARS, so ext4's 255 fits) |
| F3 (note) `String(getField(err, "message"))` turns a test hook's non-string `message` into its string form | By design, recorded in Step 0 (the thrown-value narrowing; unreachable through the module's real paths); Step 0 now names the non-string `message` case too |

Comments and the spec only: no runtime change, so no new test (Step 0's compare stands; the gate reruns).

### B41 review (PR #53), fix check 1

omp on 1befdb2, 2026-12-17 01:02:52 to 01:04:48 (2 min); 15 turns, 23,056 input, 7,577 output (4,734 reasoning) and
430,848 cache-read tokens; $0.0058; every command within its allowlist (read-only git and text tools, tsc, lint,
format:check and attachments.test.js; writes only under `.run/logs/` and its review file). **Verdict: CONFIRMED**:
F1 and F2 fixed, F3 recorded as by design; no defect and no failing gate; two new documentation nits, recorded below.

#### Leftover nits (fix check 1)
- `src/lib/attachments.ts:171` (N1): MAX_NAME_BYTES's TSDoc says a saved name is at most 200 bytes, but writeReceived
  may append " (2)" to " (1000)" after the cap (up to 207 bytes, 157 code points; still within ext4's 255); the
  base's MAX_NAME_CHARS line at :168 says the same.
- `src/lib/attachments.ts:507` and `:513` (N2): "only a null `options` rejects" is not strict: on win32 a `closeSync`
  that throws in the `finally` also rejects (pre-existing code; the `@return` sentence says the same).
