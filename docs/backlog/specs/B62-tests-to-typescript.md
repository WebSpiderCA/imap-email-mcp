# B62: the tests in TypeScript, then the list of class refactors

**Size:** L (the plan says M, but it is about 17,000 lines in 17 test files and three helpers): split as below.
**Decision:** D50. Behaviour and assertions unchanged.

## Goal

The tests are type-checked against the typed server, so a wrong test fails to compile. Then the plan gets one row per
class refactor (`AGENTS.md`, "Converting JavaScript", step 2), which can only be listed once every module is typed.

## What to build

One PR each, stacked, renamed first in a commit of its own as every conversion was:

| Part | Files                                                                                                                                                                |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B62a | `tsconfig.test.json` (extends the main one, `noEmit`, includes `test/` and `src/`), `test/support/*`, `entry`, `dtsimports`, `send`; the scripts, CI and lint set-up |
| B62b | `accounts`, `config`, `credentials`, `tools`                                                                                                                         |
| B62c | `read`, `thread`, `trim`, `ignore`, `answered`, `multiread`, `newsince`                                                                                              |
| B62d | `attachments`, `drafts`, `organise`; `allowJs` goes from `tsconfig.json`; the list of refactors                                                                      |

Update every place that names a test file: `package.json`'s `test` script, the preload's path, `ci.yml`'s `dist` job, and
the omp and pi rule files in `.run/`.

## The class refactors to list (B62d; Claude's candidates, to check against the code then)

- `tools/send`: the drafts in flight and those with an unknown outcome → one class holding both sets.
- `attachments`: the prepared folders and their checks → a class for one account's attachment folder.
- `checkState`: the functions that all take `dir` → a store class (B66's lock belongs in it).
- `imapClient`, `smtpClient`: client classes that wrap the connection and hold no rules.
- `thread`: the state of one search passed between functions → a class for one lookup.

Each row says what state moves and why a class is better there. A module of pure functions stays as it is.

The outcome is under "The list of refactors" below: not all of these are on it.

## Traps

- Don't change an assertion to satisfy a type. A deliberately wrong argument gets a cast with a comment.
- The type stripper runs the tests, so only erasable syntax; the helpers' imports name `.ts`.
- hoodiecrow-imap has no types: a small declaration for what the helpers use, not `any` everywhere.
- Tests that read a source file by its path, or start `src/index`: `git grep` for the string paths.

## Proof

The list of test names (`--test-reporter=tap`) before and after is identical, with the same counts of pass and skip. For
three tests per file, break the code they cover and show they still fail. The `dist` job still runs the same tests.

## Open questions

None. The class refactors are in 3.0 (D58, the owner, 2026-12-23: "Do the cleanup here"), each its own PR after B62d.

## Step 0

Checked by B62a's build against backlog-v3.0 at f183acd, then 64909a1 (B72 merged).

### What changed from the design

- **More tests than the table says.** Its files are 17; there are 26 now, and `test/integration/`. The parts below replace it.
- **`allowJs` is already gone** from `tsconfig.json` (B58). `tsconfig.test.json` has it, for the scripts a test imports
  (`scripts/*.js` stay JavaScript: their types are inferred). It stays there after B62d.
- **`test/tsconfig.json`** only extends `tsconfig.test.json`: ESLint's project service and editors look for that name.
- **`npm run typecheck`** checks `src/` as it is built, then `src/` and the tests' `.ts` files. A test in JavaScript isn't
  type-checked, but runs and is linted as before.
- **Both languages run.** The patterns are `test/*.test.{js,ts}` and `test/integration/*.test.{js,ts}`; the `dist` job lists its
  five with `ls …[jt]s`, which fails when one is missing (`node --test` says nothing of a pattern that finds no file).
  So B62b and B62c change none of `package.json`, the workflows and `eslint.config.js`.
- **No test is left out unseen:** `test/testfiles.test.ts` fails when a file in `test/` named `*.test.*` matches neither script's
  pattern, or when the coverage job's pattern isn't `npm test`'s.
- **`test/support/mcp.js` and `mocks.js`** re-export the `.ts` files, for B70's `plugin.test.js`, written before the rename.
  Nothing else may import them. B62d removes them.
- **hoodiecrow-imap's types** are in `test/support/hoodiecrow.ts`, not a `.d.ts`: `skipLibCheck` would leave a `.d.ts` unchecked.
- **`call` is typed by the tool's name**, from the handlers' own result types: a misspelt field, or one the tool doesn't
  have, doesn't compile. Every field is typed as if it were there (`Shown`), since whether it is there is what the tests assert.
- **The Node minimum** (22.18.0) has type stripping on by default. The `test` job runs the tests on Node 22 (its latest), 24 and
  26, `dist` and the integration job on 24, as before. The compiler refuses syntax that can't be stripped
  (`erasableSyntaxOnly`). No new dependency.
- **Coverage** counts `src/**/*.ts` only, so no test counts. The floors are as they were.
- **The rule files in `.run/`** are outside git: whoever starts the next review updates the test paths in them.

### The parts

Bytes with LF line endings, at f183acd (`plugin`, `docs` and `messages` at their branches' heads).

| Part | Files (KB)                                                                                                                                                                                                                                        | About  |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| B62a | `entry` (2), `dtsimports` (5), `send` (42), `support/`: `bash` (1), `echo` (5), `fatal` (1), `logwriter` (1), `marker` (2), `mcp` (10), `mocks` (14), `nodelay` (1)                                                                                           | 84 KB  |
| B62b | `accounts` (53), `config` (62), `credentials` (49), `tools` (50), `logging` (44), `errors` (16), `tls` (14), `schemas` (21), `statelock` (24), `naming` (5)                                                                                         | 337 KB |
| B62c | `read` (70), `thread` (48), `trim` (35) with `fixtures/trim/outlook-thread.js` (4), `ignore` (31), `answered` (61), `multiread` (26), `newsince` (54), `markdown` (26)                                                                              | 353 KB |
| B62d | `attachments` (106), `drafts` (90), `organise` (51), `release` (25), `integration/`: `compose` (13), `login` (4), `organise` (6), `read` (15), `servers` (8), with `integrationhosts` (3); `plugin` (10, B70), `docs` (15) and `support/messages` (13, B74), and B91's test | 359 KB |

`fixtures/trim/*.txt`, `integration/servers.sh` and `integration/dovecot/` stay as they are. A test that merges later is B62d's.

### How to convert a file (B62b, c, d)

1. **Before anything:** `npm ci`, then the names before:
   `node --test --test-timeout=120000 --import ./test/support/nodelay.ts --test-reporter=tap "test/*.test.{js,ts}" > .run/tmp/before.tap`
2. **Rename in a commit of its own:** `git mv` each file, and change every import and string path that names it
   (`git grep -n "<name>\.test\.js"`). Known ones: `config` names its own path in a test; comments in `accounts`, `credentials`,
   `naming`, `tls`, `support/mcp.ts` and `src/lib/config.ts` name `config`, `credentials`, `multiread` and `tls`;
   `trim` imports its fixture; `integrationhosts` and `integration/` import `integration/servers`. `"errors.test.js"` in `errors`
   is a test's data: it stays.
3. **The guides' links** (B74's test checks that each leads to a file): run this after the rename. It changes only the
   names of tests that are `.ts` now, so after a merge conflict in these files take the base's side and run it again:

   ```bash
   for t in $(git ls-files 'test/*.test.ts' | sed 's#^test/##; s#\.ts$##'); do
     T=$t perl -pi -e 's#(?<![\w/-]|integration/)((?:\.\./)?(?:test/)?)\Q$ENV{T}\E\.js\b#$1$ENV{T}.ts#g' docs/architecture.md CONTRIBUTING.md README.md
   done
   ```

4. **Add the types** in the next commit, until `npm run typecheck` is clean. Use the shared types, and add none that one
   of these files has:
   - `support/mcp.ts`: `Reply<"send_draft">` (what `call` gives), `AcrossReply` (with `account: "all"` or a list). The name must
     be known to the compiler: `for (const tool of ["list_emails", "search_emails"] as const)`.
   - `support/mocks.ts`: `LayoutName`, `Layout`, `AccountImap`, `CapturingSmtp`, `SmtpOptions`, `InspectedMessage`,
     `UnsolicitedState`.
   - `support/hoodiecrow.ts`: `MockImapServer`, `MockPlugin`, `MockStorage`, `MockFolder`, `MockMessage` (to start with),
     `StoredMessage` (in a running server), `CommandHandler`, `MockConnection`, `MockCommand`, `MockResponse`.
   - `support/echo.ts`: `EchoLogin`, `EchoServer`, `EchoStage`. The SDK's `Client`, and `src/types/index.ts`.

   A shared type that lacks something: add it, in a commit of its own, as the other parts may need it too.

5. **The usual errors,** and the answer to each (most are in `send.test.ts`):
   - `for (const layout of Object.keys(LAYOUTS))`: `Object.keys(LAYOUTS) as LayoutName[]`.
   - `new Promise((resolve) => server.close(resolve))`: `new Promise<void>`, but not for a `node:net` server's own `close`.
   - `server.address().port` of a `node:net` or SMTP server: `(server.address() as AddressInfo).port`.
   - `loadConfig(env)` where one account's config is wanted: `loadConfig(env) as AccountConfig`.
   - `getCommandHandler(…)`: `as CommandHandler` for a command the server has.
   - A variable set in a callback and read after it: `let during!: Reply<"send_draft">`.
   - An item that may be missing (`find`, `at`, `[0]`): `?.` only where the test fails without it. Never in an assertion that
     a missing value would pass (`!`, `doesNotMatch`, `notEqual`, equal to `undefined`), nor before one that expects an
     error: there `as InspectedMessage` (or the item's type), so it still throws.
   - A deliberately wrong argument to a typed function: a cast, with a comment that says so. `call`'s arguments need none.
   - No `any`, and no `@ts-expect-error`. A function with a name gets its parameter and return types; a callback only what
     the compiler can't infer. A function that returns a function has a return type too. Step 6 has a check for it.
6. **Check:** `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm test`. Then the names after, as in 1; this prints
   nothing when they and their outcomes are the same (for a file under `integration/`, compare the integration job's log):

   ```bash
   names() { sed -nE 's/^( *)(not ok|ok) [0-9]+ - (.*)$/\1\2 \3/p' "$1" | sort; }
   diff <(names .run/tmp/before.tap) <(names .run/tmp/after.tap)
   ```

   The return types (neither `typecheck` nor `lint` asks for them); this prints nothing when each function has one:

   ```bash
   cat > .run/tmp/returns.config.js <<'E'
   import base from "../../eslint.config.js";
   const options = { allowExpressions: true, allowHigherOrderFunctions: false };
   const rules = { "@typescript-eslint/explicit-function-return-type": ["error", options] };
   export default [...base, { files: ["**/*.ts"], rules }];
   E
   npx eslint -c .run/tmp/returns.config.js "test/**/*.ts"
   ```

   Then break the code three tests of each file cover, in a copy, and see them fail:
   `mkdir -p .run/tmp/mut && git archive HEAD | tar -x -C .run/tmp/mut`.

**B62d, last,** once B62b and B62c are merged: remove `support/mcp.js` and `mocks.js` (and correct what imports them), make the
patterns `*.test.ts` (`package.json`, `ci.yml`'s `dist` and `coverage` jobs, `eslint.config.js`), and the sentences on JavaScript tests
in `CONTRIBUTING.md`, `README.md` and `tsconfig.test.json`. `testfiles.test.ts` then fails for a test still in JavaScript, also one
that another branch brings. Then the list of refactors.

### For the refactor of `tools/send`

Its sets of drafts are the process's, not a server's, and no test in `send.test.ts` sends one mailbox's draft through two servers
in one process: a class made in `createServer` would pass them all and still protect less. Keep one instance per process, or
add that test first.

### Proof (B62a)

- **Names:** 1,114 tests in 168 suites before and after, 1,104 pass and 10 skip on Windows (outside `npm test`, which runs 1 of
  the 10): the same names, nesting and outcomes. The `dist` job's five files against `dist/index.js`: 226, 223 pass and 3 skip, the same.
- **`dist/` and the package:** the same 140 files with the same content; `npm pack` lists the same 150.
- **Coverage** on Windows: 99.5% of lines, 94.0% of branches, 99.3% of functions, as before (the branches of `credentials.ts` and
  `logFile.ts` differ by a point or two from run to run, on the old tests too).
- **Broken code, each time caught:** `entry`: the startup line, the server's title, a tool left out of the list. `dtsimports`:
  `.d.ts` paths rewritten, no entry limit, imports not rewritten. `send`: sent drafts not remembered, file and URL access allowed,
  the draft fetched without a limit. The helpers: no `structuredContent` (`call`), `nodelay` without its setting, passwords not
  taken out (`echo`), an old lock's file left (`marker`), the log's rotation (`logwriter`).

### B62b's record

Built on B62a at 628b47d, with its review fixes (c47a4d2, B70 in it) merged in. The steps above were followed as they are.

- **What the code runs is as it was.** With the types taken out, each new file differs from the old one only where a type needed it:
  `?.` where the test fails without the item, a table given a name so that it has a type, `loadAccount(env)` in `config` and
  `credentials` (`loadConfig`, typed as one account's config), and the port as a number for `envFor` in `accounts` and `schemas`.
  The timing tests in `credentials` and `statelock` have types only.
- **Shared types added,** in commits of their own: `ListedTool` and `JsonSchema` (`mcp.ts`: a tool of the tool list, its arguments by the
  names the handlers have; B62c has the same), `users`, `secureConnection` and `id` (`hoodiecrow.ts`), `startImap` with
  hoodiecrow-imap's own plugins by name (`mocks.ts`), and `MarkerOptions` exported (`marker.ts`).
- **Names:** 1,129 tests in 173 suites before and after, 1,119 pass and 10 skip on Windows outside `npm test`: the same names,
  nesting and outcomes.
- **Broken code, each time caught** (three for each file):
  - `accounts`: a 21st account, a name of 41 characters, the accounts file attached once it is moved.
  - `config`: STARTTLS not required, "proton" anywhere in the server's name, SMTP's certificate setting read from IMAP's.
  - `credentials`: passwords left in the child's environment, any SystemRoot, a shared credential read twice.
  - `tools`: UID ranges read as their first number, replies without In-Reply-To, a delete without UIDPLUS.
  - `logging`: passwords not taken out, content always shown, a file with a second hard link.
  - `errors`: nine causes, every error named alike, the SMTP server's reply passed on.
  - `tls`: `rejectUnauthorized: false`, the setting on only when "true", a `minVersion`.
  - `schemas`: a limit of 101, UID 0, a description lost.
  - `statelock`: a wait of one second, a lock never stale, the corrupt file's copy not flushed.
  - `naming`: the display name, the credentials' mark, the package's name.
- **For the refactor of `tools/send`:** a draft in flight is claimed by its UID, then by its content. Without the first claim, `tools`'s
  test of two calls at the same time still passes (before the conversion too), as the second refuses it; two of `send`'s fail.

### B62c's record

Built on B62a at 628b47d, with backlog-v3.0 (d0de62c: B62a, B62b, B70, B73, B74) merged in. The steps above were followed as they are.

- **What the code runs is as it was.** With the types taken out, each new file differs from the old one only where a type needed it:
  `?.` where the test fails without the item, a value or a table given a name so that it has a type, the folders of a layout's
  storage changed in place (`storage.INBOX.messages = …`), and two checks in `read` with their halves swapped, since after
  `!("preview" in msg)` the compiler takes `msg` for impossible. The timing tests in `markdown` and `trim` have types only, but for
  the next point.
- **One limit changed,** in a commit of its own, as it failed CI on correct code: in `markdown`, "many images in one link, or many
  quoted attributions, are read once each" allows the attributions 40 times the other lines' time, not 8. CI's Windows measured 8.2
  and 8.8 times, this machine 4; with the slowdown put back (`(?<!^>.*\r?\n)` out of `NOT_MARKDOWN`) it is about 330, and the test
  fails. The images keep their 8: 1.1 times on correct code, 13 to 18 with their slowdown put back (`isBlankLink` called for
  hidden links too), which fails at 8 each time and passed at 16.
  `trim`'s fixture (`outlook-thread.ts`) gives the same texts and messages as before.
- **Shared types added,** in commits of their own: `ListedTool` and `JsonSchema` (`mcp.ts`: B62b's text), `LayoutStorage` and
  `LayoutFolder` (`mocks.ts`: a layout's storage as a test changes it, each folder by its name) and `fetchFilters` (`hoodiecrow.ts`).
- **Names:** 1,145 tests in 176 suites before (backlog-v3.0 at d0de62c) and after, 1,135 pass and 10 skip on Windows outside
  `npm test`: the same names, nesting and outcomes.
- **Broken code, each time caught** (three for each file):
  - `read`: a preview of 200 characters, a \Noselect folder taken for Trash, two copies that differ not flagged.
  - `thread`: 60 messages listed, 1,000 searches a folder, `links_not_followed` left out.
  - `trim`: a forward trimmed, an Outlook header block kept, a source fetched though its size is over the limit.
  - `ignore`: `include_ignored` without effect, no `dup` column, a compact preview of 200 characters.
  - `answered`: answered mail listed as unanswered, the owner's other accounts' mail too, the original not flagged.
  - `multiread`: a stalled account waited for up to the socket timeout, `accounts_failed` left out, a cap of any type.
  - `newsince`: the mark moved back, a UID that is no number stored, a refusal that doesn't say the folder is one above.
  - `markdown`: raw HTML let through, links to any address, line breaks lost.

### B62d's record

Built on B62c at afe293a (PR #95), with backlog-v3.0 at e759fea (#95 merged) merged in. The steps above were followed as they are.

- **No JavaScript test is left.** `support/mcp.js` and `mocks.js` are gone, every pattern is `*.test.ts`, and `testfiles.test.ts` fails for a
  test in JavaScript (tried with one). `allowJs` stays in `tsconfig.test.json` only: `docs`, `dtsimports`, `naming` and `release` import
  scripts of `scripts/`, which stay JavaScript; without it the type check has no types for them.
- **What the code runs is as it was.** With the types taken out, each new file differs from the old one only where a type needed it:
  `?.` where the test fails without the item, a table given a name so that it has a type, a small function that finds an item and
  types it (`byUid`, `at`, `lastWith`), and `connectConfig` in `attachments`, a copy of `mcp.ts`'s, imported instead. Four `let` became
  `const`, as the lint rules for TypeScript want. `messages.ts` looks each file up once instead of twice.
- **Shared types changed,** in commits of their own: `Shown` (`mcp.ts`) reads a union of lists as one list, so `attachments[0]?.embedded`
  compiles; `listedTool` (`mcp.ts`) finds a tool in a client's list.
- **Names:** 1,145 tests in 176 suites before and after, 1,135 pass and 10 skip on Windows outside `npm test`: the same names,
  nesting and outcomes. The integration tests, old and new, against a stand-in made of the mocks (no Docker used here): the
  same 73 names and outcomes, 55 of them ok. CI runs them against the real servers.
- **Broken code, each time caught** (three for each file; those under `integration/` against the stand-in):
  - `attachments`: `.exe` not risky, a file with a second hard link attached, 600 files listed.
  - `drafts`: 1,000 attachments forwarded, `reply_to_differs` left out, a signature inside ATTACHMENT_DIR read.
  - `organise`: 300 UIDs taken, a move whose original stayed called moved, the same folder under another spelling not refused.
  - `release`: publishing on any event, a commit that isn't on `main`, an empty changelog section.
  - `plugin`: an older package version, a setting that reaches nothing, a tool name the server doesn't have.
  - `docs`: a startup message changed in `src/`, a default the reference doesn't show, a one-word text taken for a message.
  - `integrationhosts`: the SMTP host not checked, a name that only starts with `localhost`, only the first account checked.
  - `integration/compose`: a Bcc sent, a reply's original not flagged, an attachment's bytes changed.
  - `integration/login`: any certificate taken by IMAP, or by SMTP, and the error that doesn't say the password wasn't sent.
  - `integration/organise`: a missing UID not named, the same folder under another spelling not refused, missing UIDs moved.
  - `integration/read`: automated mail not hidden, `has_attachment` turned round, a mark one too low.
  - `testfiles` (its patterns changed): test files left out of `npm test`, of `test:integration`, and of the coverage job.

### The list of refactors

Each module was read as it is after the conversion. A class is on the list when state is changed in several functions that must keep
one rule together. The items are rows of `PLAN-3.0.md`, with a spec each:

| Item | Class | From | The state it holds | Size |
| ---- | ----- | ---- | ------------------ | ---- |
| B92 | `SentDrafts` | `tools/send` | The process's drafts being sent, sent, or of unknown outcome | S |
| B93 | `MatchScan` | `search` | What one listing may still check itself, and what it checked | S |
| B94 | `HeaderThread` | `thread` | One lookup: the IDs kept and searched, the messages waiting, the bounds | M |
| B95 | `AttachmentFolder` | `attachments` | The real paths found at startup, compared before every use | L |

**Not on the list, though named above as candidates:**

- **`imapClient`.** It holds nothing between calls: `withImap` opens a connection, runs the work and logs out, and the connection's
  state is imapflow's own object. A class around that object would only pass its methods on, and hold no rule itself. The other
  functions take only the methods they need (`Pick<ImapFlow, "search">`), so a test gives them a small stand-in; with a client class
  each would need the whole. Keeping the folder list for one connection could save a LIST, but that changes behaviour and needs no
  class.
- **`smtpClient`.** `sendMessage` makes a transport, sends once and closes it. Its two flags (STARTTLS under way, the message handed over)
  live in that one function. A class would be made, called once and dropped: the function under another name.
- **`checkState`.** The functions do take `dir`, but `dir` is all there is to hold: the file is read again for every call, on purpose,
  since other processes write it. A class would save one argument in a few calls, and invite someone to keep the entries, which would
  lose marks.
- **The state lock** (`stateLock`). Its state is the holder's folder, new for each try. `withStateLock` keeps it in one loop and always
  gives it back; the lock's safety rests on a name never being used twice (B66). An object with that folder in a field could be used
  after its lock was taken over.

**The other modules:** `Logger` and `LogFile` are classes already. In the rest no state is changed by several functions that must keep a
rule together: they stay modules of functions.


## Review

### B62a review (PR #91), step 1

omp on 628b47d: no defect, one nit. 8 minutes, 111 K tokens in (6.7 M cached), 57 K out, $0.05. The last three rows are the
review stage's own.

| Finding | Outcome |
| --- | --- |
| Nit: eight named functions in `test/send.test.ts` have no return type (`AGENTS.md`; step 5 above) | Fixed |
| The same in `test/support/echo.ts` (`refuse`, `ask`), which omp missed | Fixed. Neither lint nor the type check asks for it, so step 6 above now has a check |
| A test file that matches no pattern (`x.test.mts`, `test/support/y.test.ts`; after B62d, any `.test.js`) isn't run, and nothing says so | Fixed: `test/testfiles.test.ts`. It fails for each of the three |
| B70 (#89) merged meanwhile | Merged in. `plugin.test.js` is run and linted, and is in B62d's row |

### B62a review (PR #91), step 3: fix check 1

omp on 37c5396: the fixes hold. 3 minutes, 26 K tokens in (0.6 M cached), 15 K out, $0.01.

| Finding | Outcome |
| --- | --- |
| Step 6's check for return types passes a function that returns a function | Fixed as a defect, since B62b to d rely on it: `allowHigherOrderFunctions: false`. On the first version of `send.test.ts` it now finds all eight, not five; on `test/` and `src/` as they are, none |

#### Leftover nits (fix check 1)

- `test/support/echo.ts`, `ask`: its return type is `unknown`; a block body with `void` would say more.

### B62b review (PR #93), step 1

omp on b722f31 (B74 merged in): no defect, three nits. 10 minutes, 187 K tokens in (10.8 M cached), 60 K out, $0.07. The
review stage compared each file, its types taken out, with the old one: no assertion is weaker, and a wrong argument is
passed as it was.

| Finding | Outcome |
| --- | --- |
| Nit: `interleave`'s `@return` in `test/statelock.test.ts` has a type's braces | Fixed. It also says when the second outcome is missing |
| Nit: the same file, "a stale lock another process took over first": `?.` before an `equal` to `undefined` | By design: the old test's own line. Only the last round, where `second` never ran, has no second outcome |
| Nit: `ListedTool`'s `required` is `string[]`, so a misspelt argument compiles | Fixed: `ArgName[]`. B62c has the old text of this type: take this one when it merges |

### B62b review (PR #93), step 3: fix check 1

omp on 37a435f: confirmed, nothing new. 1 minute, 15 K tokens in (0.3 M cached), 4 K out, under $0.01. No nit is left over.

### B62c review (PR #95), step 1

omp on afe293a: no defect, three nits. 5 minutes, 112 K tokens in (4.7 M cached), 31 K out, $0.03. The review stage compared
each file, its types taken out, with the old one: no assertion is weaker, and a wrong argument is passed as it was. It also
measured the timing test's limits: with 48 processes on 32 cores, correct code took at most 13.3 times for the attributions (limit
40) and 1.8 for the images (limit 8), and the attributions' ratio stays 5 to 6 from 5,000 to 40,000 lines. With the slowdowns put
back it is 306, and 16 to 18: both fail.

| Finding | Outcome |
| --- | --- |
| Nit: `trimStorage` in `test/trim.test.ts` names the folder `Archive` itself, not by the layout's `archive` | Fixed: the old test's own lines, with a cast |
| Nit: `test/read.test.ts`, the cast of an attachment to `{ embedded?: boolean }` has no comment | Fixed |
| Nit: `test/newsince.test.ts`, the kept copies are typed as a list of one before their number is checked | Fixed: after it |

### B62c review (PR #95), step 3: fix check 1

omp on af24c7c: confirmed, nothing new. 2 minutes, 28 K tokens in (0.4 M cached), 10 K out, under $0.01. No nit is left over.

### B62d review (PR #96), step 1

omp on 70c0836: no defect, one minor finding and one nit. 10 minutes, 182 K tokens in (13.3 M cached), 63 K out, $0.08. The
review stage compared each file, its types taken out, with the old one: no assertion is weaker, and a wrong argument is passed as it
was (`organise` gives `organiseTools` `allowPermanentDelete: false` instead of nothing, which means the same). From CI's logs: the integration job ran the same 64 tests before and after, all pass, and the `dist` and coverage jobs as many as
before (220 and 1,139). The other rows are the review stage's own, from reading the four specs against `src/`.

| Finding | Outcome |
| --- | --- |
| Minor: `README.md`, "Development", still names the modules of `src/` as `.js` | Fixed in the three paragraphs that do |
| Nit: `test/docs.test.ts`, `account?.description` in an `equal` that a missing value could pass (step 5 above) | Fixed: a cast. The test's count of the tools caught it already |
| B95's spec moves functions that need name rules it leaves in `attachments.ts`: a cycle | Fixed: a trap says so, and that two uses are outside the folder's methods. It holds six paths, not five, and six functions take them |
| B94's spec: `startIds` isn't the lookup's alone (`findThread` uses it), and only one direction of import makes no cycle; `send` and `tools/read` import what moves | Fixed: what moves, and what it touches |
| B93's spec doesn't say that `checkEveryMatch` needs `DATE_BATCH`, which `search.ts` uses too | Fixed: it moves as well. So do the comments in `types` |
| B92 to B95: `docs/architecture.md` names every module in a diagram and a table | Added to what each touches. The rest of B92's spec is right |

### B62d review (PR #96), step 3: fix check 1

omp on 45c1dfe: confirmed, both findings fixed and no defect. 6 minutes, 75 K tokens in (2.8 M cached), 45 K out, $0.03. It found
three slips in the specs of the refactors, recorded here; the item that builds each one corrects it in its Step 0.

#### Leftover nits (fix check 1)

- `docs/backlog/specs/B94-thread-lookup-class.md`, "What moves": of what moves, `thread.ts` itself needs only `fetchThreadRows`, `startIds`,
  `THREAD_FETCH` and `MAX_THREAD_SCAN`, not `linkIds` or `THREAD_ID` (`send.ts` imports that one). Under "Touches", the module list in
  `docs/architecture.md` is a conflict too when two of the four are built at once.
- `docs/backlog/specs/B95-attachment-folder-class.md`, "Touches": the comments in `src/types/index.ts` that name `attachments.ts` for
  `readOutboxFile`, `writeReceived` and the accounts file's check are missing.
- The same spec, "Goal" and the first trap: the handlers pass the paths to `listFolderFiles`, `saveAttachment` and `checkFolder` only, the
  other functions get them from those; `showName` is used by `readOutboxFile` and `parseAttachments`, not by `listFolderFiles`.
