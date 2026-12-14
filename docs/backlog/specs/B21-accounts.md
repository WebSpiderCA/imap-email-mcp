# B21: Several accounts in one server (D27 part 2, D34, D41)

## Goal

One server process serves several mailboxes, each with its own host, user, stored password, SMTP and safety settings,
and every tool takes an `account` argument. Today's single-account settings keep working unchanged, as one account
named `default`. One PR, branch `b21-accounts` off `b20-all-folders-first-copy`, against it. Reading several
accounts in one call (`account: "all"` or a list) is B22, not this item.

## Step 0

Checked against the code on `b20-all-folders-first-copy` (0aeaf24), 2026-12-14. Nothing needs the owner; the
design holds, with the changes listed below.

**The settings as built** (`src/lib/accounts.js`'s `ACCOUNT_SETTINGS` and `SERVER_WIDE_SETTINGS`; a test checks that
the two lists together are exactly the variables `src/lib/config.js` reads):

| Setting | Scope | File type | Why, where not obvious |
|---|---|---|---|
| `IMAP_HOST`, `IMAP_USER`, `IMAP_PASSWORD_CREDENTIAL`, `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD_CREDENTIAL`, `EMAIL_FROM`, `IMAP_DRAFTS_FOLDER`, `IMAP_SENT_FOLDER`, `IMAP_TRASH_FOLDER`, `SIGNATURE_FILE`, `ATTACHMENT_DIR` | per account | string | |
| `SMTP_SAVE_SENT` | per account | string (`auto`, `true`, `false`) | three values, so a string as the variable is, not a boolean |
| `IMAP_PORT`, `IMAP_CONNECTION_TIMEOUT`, `IMAP_AUTH_TIMEOUT`, `IMAP_SOCKET_TIMEOUT`, `SMTP_PORT`, `MAX_RECEIVED_BYTES` | per account | number | `IMAP_AUTH_TIMEOUT` (the 1.x name) kept as the variables keep it; `MAX_RECEIVED_BYTES` is per account because `received/` is |
| `IMAP_TLS`, `IMAP_REQUIRE_TLS`, `IMAP_TLS_REJECT_UNAUTHORIZED`, `SMTP_SECURE`, `SMTP_REQUIRE_TLS`, `SMTP_TLS_REJECT_UNAUTHORIZED`, `ALLOW_SEND`, `ALLOW_PERMANENT_DELETE` | per account | boolean | |
| `IMAP_PASSWORD`, `SMTP_PASSWORD` | per account | refused | numbered variables only (`IMAP_1_PASSWORD`) |
| `MAX_BODY_CHARS`, `MAX_ATTACHMENT_BYTES`, `IMAP_TOOLS`, `IMAP_ACCOUNTS_FILE` | server-wide | not in the file | the per-call limits and the one tool list (D34 3); `MAX_ATTACHMENT_BYTES` is a per-call memory limit, so the server's |

In the file a value is checked against its type, then turned into the string the variable would hold, and in the
numbered way the variables are renamed to the single-account names; either way each account is read by the same
`loadOne` (today's `loadConfig` body, unchanged) from an environment of its own, so every default and check is the
single account's and nothing is inherited from another account. The server-wide settings are read once from the
real environment and copied into each account's config.

**How the account's config reaches the handlers.** `loadConfig` returns today's config, unchanged, for the single
account; with numbered variables or a file it returns `{ way, invalid, accounts, ...server-wide }`, each account a
config of today's shape plus `name`, `label` and `prefix`. `createServer` resolves `account` against the names
(exact match only, `chooseAccount`), checks the account's own switch for the tool (`accountRefusal`), and calls the
handler with that account's config object and the arguments without `account`; a handler never sees the list.
The tool list is built from `toolView(config)`: the server-wide settings and each switch as "any account's", with
`attachmentDir: true` (not a path), so it can never be used as an account's config. Each account's config object
is made once, so the attachment folders it resolved at startup (a WeakMap keyed by the config) stay its own.

**Where the design changed, and why:**

1. **With one account the tool list has no `account` property.** The spec says the input schema gains `account`;
   existing tests pin some schemas' properties exactly (`download_attachment`, `list_attachments`, `get_thread`), and
   the goal is that a single-account setup is exactly today's, tool list included. So `account` is added (required,
   an `enum` of the names) only with more than one account; with one it is still accepted, and must be that
   account's name (`default` for the single-account variables).
2. **`all` is a reserved name.** B22 gives the read tools `account: "all"`; an account named `all` now would break
   then. The name pattern is otherwise the spec's.
3. **`list_folders`' list is in `folders`** with several accounts (`{ account, folders: [...] }`), since its result
   is a list and "every result gains `account`" needs an object. Any other result that is not an object goes in
   `result`: `download_attachment`'s list is the one today (review finding 1: it went in `folders` at first).
   Errors carry no `account`.
4. **Problems are named by account, and in the numbered way by its own variables:** `account "home" (IMAP_2_*):
   Missing required environment variables: IMAP_2_HOST`; a file account's say `account "home" (IMAP_ACCOUNTS_FILE)`
   and "Missing required settings". The single account's problems are unchanged, word for word and in order.
5. **A duplicate key in the accounts file is refused.** `JSON.parse` keeps the last of two equal keys silently, which
   would let a second `"work"` entry (or a second `IMAP_HOST` in one) decide the mailbox without a word; a small scan
   of the (already valid) text finds any repeated key at any depth. An invalid file's message gives only the line
   and column, never the parser's text, which can quote the file.
6. **The per-account refusals are made in the server**, before the handler and before any connection, and only with
   several accounts (with one, the tool isn't listed and today's message stands): sending (`send_email`,
   `send_draft`), permanent delete (`delete_email` with `permanent: true`), attachments (`list_attachments`,
   `download_attachment`, and `attachments` given to `create_draft`, `update_draft` or `send_email`). The handlers'
   own checks stay as a second line.
7. **The other accounts' attachment folders are given to each account** as `otherAttachmentDirs` (paths only), so
   `readSignature` refuses a `SIGNATURE_FILE` inside any account's `ATTACHMENT_DIR` at every compose, as it does for
   its own; nothing else of another account is in an account's config.
8. **Numbered variables are upper case;** a lower-case `imap_1_host` is refused rather than ignored (Windows reads
   variables without case), an out-of-range number (`IMAP_21_`, `IMAP_0_`, `IMAP_01_`) and a server-wide setting
   with a number (`IMAP_1_MAX_BODY_CHARS`) are refused naming the variable. A blank variable is unset, as today, so
   it is never "another way".
9. **The test fixtures' `SERVER_SETTINGS` lists gain `IMAP_ACCOUNTS_FILE`, and `indexEnv` drops any `IMAP_<n>_`
   variable** from the developer's environment, so the existing check that the list matches what `config.js` reads
   still passes and no index.js test inherits an account. No existing test's assertions changed.
10. **No real stored credential is created by the tests.** The startup tests use a credential name that doesn't
    exist (`imap-email-mcp-test-missing-<uuid>`), which fails on every platform, and the file-way end-to-end test
    reads its credential names through `resolvePasswords`' injected reader, as `test/credentials.test.js` does.

## Configuring accounts: three ways, one at a time (D34 1–2, D41)

1. **Single account (today):** the existing variables (`IMAP_HOST`, `IMAP_USER`, `IMAP_PASSWORD_CREDENTIAL`,
   `SMTP_HOST`, `EMAIL_FROM`, `ALLOW_SEND`, …) make one account named `default`. Nothing about it changes: the same
   settings, defaults, errors, startup message and results, and **no `account` argument is required** (the existing
   test suite passes unchanged apart from tests added here).
2. **Numbered variables:** `IMAP_<n>_NAME` (required) and, for every per-account setting, the single-account name with
   `IMAP_<n>_` in front of the part after `IMAP_` (`IMAP_HOST` → `IMAP_1_HOST`, `IMAP_PASSWORD_CREDENTIAL` →
   `IMAP_1_PASSWORD_CREDENTIAL`) or of the whole name when it has no `IMAP_` (`SMTP_HOST` → `IMAP_1_SMTP_HOST`,
   `ALLOW_SEND` → `IMAP_1_ALLOW_SEND`). `n` is 1–20; gaps are allowed; a number with settings but no `NAME` is an
   error. Plain passwords are allowed here as they are in single-account variables (`IMAP_1_PASSWORD`), since they
   are in the same environment.
3. **An accounts file:** `IMAP_ACCOUNTS_FILE`, an absolute path to UTF-8 JSON:
   `{ "accounts": { "<name>": { "IMAP_HOST": "…", "IMAP_USER": "…", "IMAP_PASSWORD_CREDENTIAL": "…", "ALLOW_SEND": true } } }`.
   Keys are the single-account variable names, so one table in the README documents all three ways; values are typed
   (string, number or boolean as the setting is), each type checked. Every field is optional and resolved, with the
   same defaults as the variables, into the fully required per-account config (D27). **No passwords in the file:**
   `IMAP_PASSWORD` and `SMTP_PASSWORD` keys are refused (use the credential names). An unknown key, a wrong type, a
   relative path, a missing or unreadable file, invalid JSON, or a file over 1 MiB is a startup error naming the
   account and key.

**More than one way set is a startup error** (D41) naming what was found: `IMAP_ACCOUNTS_FILE` together with any
`IMAP_<n>_*` or any per-account single-account variable, or `IMAP_<n>_*` together with a per-account single-account
variable. A server-wide variable (below) is never "another way".

**Names:** `^[a-z0-9][a-z0-9_-]{0,31}$`, unique, at most 20 accounts. `default` is an ordinary name in the numbered
and file ways.

## Per account and server-wide (D34 3)

- **Per account:** every IMAP and SMTP connection setting (host, port, TLS, require-TLS, reject-unauthorized,
  timeouts), user, password or credential name (IMAP and SMTP), `EMAIL_FROM`, the folder overrides (Sent, Drafts,
  Trash), `SMTP_SAVE_SENT`, `ALLOW_SEND`, `ALLOW_PERMANENT_DELETE`, `ATTACHMENT_DIR`, `MAX_RECEIVED_BYTES`,
  `SIGNATURE_FILE`. Each off or unset by default in every account (no inheritance between accounts).
- **Server-wide:** `IMAP_TOOLS`, `MAX_BODY_CHARS`, `MAX_ATTACHMENT_BYTES` and the other per-call limits. The build
  lists the full table in Step 0 and the README.
- Every existing rule applies per account: SMTP uses the IMAP password only for the same host (2.1.1 CR10), the
  credential must be marked for this server, `SIGNATURE_FILE` absolute and outside every account's `ATTACHMENT_DIR`.
  **Two accounts may not share or nest an `ATTACHMENT_DIR`** (each `received/` and `outbox/` belongs to one account).

## Tools and the `account` argument (D41)

- A tool is listed when **at least one** account allows it (`ALLOW_SEND`, `ALLOW_PERMANENT_DELETE`,
  `ATTACHMENT_DIR`), then narrowed by `IMAP_TOOLS` as today. A call for an account that doesn't allow it is refused
  naming the account and the setting, before any connection.
- With **one** account configured (any way), `account` is optional and every result is exactly today's. With **more
  than one**, `account` is required on every tool; a missing or unknown one is refused listing the names; every
  result gains `account: "<name>"`.
- The input schema gains `account` (a string; with more than one account, an `enum` of the names). Its description
  says which accounts allow sending, permanent delete and attachments, so a client can choose without a failed call.
  B22 widens it for the read tools.
- Handlers keep their `(config, args)` shape: the server resolves the account and passes that account's config
  (with the server-wide settings) to the handler, so no handler reads another account's settings.
- One IMAP connection per call, to the chosen account's server, as today; no pooling.

## Startup

All accounts' settings are validated before **any** password is read; a problem in any account stops the server
(named). Then each account's stored credentials are read. The startup message lists the accounts and, per account,
what is enabled (send, permanent delete, attachments); with one `default` account from single-account variables it
is today's message.

## Tests (behaviour tests fail on B20's head)

- The whole existing suite passes unchanged (single account, no `account` argument).
- Numbered and file configs: two accounts against two mock IMAP servers (and SMTP), each tool group exercised with
  `account`; results carry `account`; each call reaches only its account's mock.
- Refusals: two ways set (each pair); unknown key; wrong type; password key in the file; relative, missing, unreadable,
  invalid or oversized file; bad, duplicate or too many names; a numbered account without `NAME`; shared or nested
  `ATTACHMENT_DIR`; `account` missing or unknown with two accounts; `send_email` for an account without `ALLOW_SEND`
  while another has it (refused, nothing sent, the tool still listed); permanent delete likewise.
- Startup: a credential problem in the second account stops the server before the first account's password is used;
  the startup message lists both accounts.
- Credentials in tests are named `imap-email-mcp-test-<uuid>` and deleted in a `finally`.

## Docs

README: a "Several accounts" section (when to use it, the three ways with one example each, the settings table
marking per-account and server-wide, the `account` argument, the D41 rules), the configuration table, `.env.example`
(a commented numbered example). `CHANGELOG.md` `## Unreleased`. `docs/backlog/PLAN-2.3.md`: B21's Status cell
`PR #<n>`, Spec cell linked.

## Review

### B21 review (PR #30), step 1

omp review of 9b61b32, 2026-12-14 03:04:40-03:15:40 (11 min): input 126,606 tokens, output 91,022, cache read
8,155,776, reasoning 74,652; cost $0.0631. Verdict: isolation sound (no path to another account's settings,
connection, password or folders); 7 findings.

### B21 review (PR #30), step 2

| Finding | Outcome |
|---|---|
| 1. Medium: with several accounts download_attachment's list came back as `folders` (server.js `withAccount`) | Fixed: `folders` only for list_folders, any other list in `result`; test in accounts.test.js (download_attachment's `result`, no `folders`); Step 0 item 3 reworded |
| 2. Low: errors carry no `account`, but README, CHANGELOG and the `account` description said "every result" | Fixed (docs): "every successful result", and an error does not |
| 3. Low: send_draft's in-flight key (host:port:user:uid) is shared by two accounts on one mailbox | By design: the key is the mailbox, so two accounts naming one mailbox can't send one draft twice; the comment in tools/send.js now says so |
| 4. Low: accountProblem renamed setting names inside quoted values | Fixed: a quoted value is matched whole and left as written; test (IMAP_2_SMTP_HOST "IMAP_HOST") |
| 5. Low: JSON `1e21` passed as IMAP_PORT (as the text "1e+21") | Fixed: a number in the file must be a safe integer; test (1e21, 1.5, 993) |
| 6. Low: `IMAP_<n>_` with nothing after it was ignored | Fixed: reported as not an account setting; test |
| 7. Low: a Windows named pipe as IMAP_ACCOUNTS_FILE could block the open | Wrong: CreateFile on a pipe never waits (a busy pipe is an error) and fstat then refuses a non-file, as SIGNATURE_FILE since 2.1.1 |

The new assertions fail on 9b61b32's code (5 failing tests there: the four checks above, the attachments one in both
end-to-end configurations) and pass with the fixes. Gate: npm test 550 pass, 0 fail, 2 skipped (platform-only);
npm audit --omit=dev 0 vulnerabilities; node --check on every changed .js.

### B21 review (PR #30), step 3: fix check 1

omp fix check of af8e190, 2026-12-14 06:08:33-06:16:03 (7.5 min): input 72,551 tokens, output 59,990, cache read
3,119,488, reasoning 51,372; cost $0.0339. Verdict: findings 1, 2, 4 and 6 fixed, 5 fixed for the case reported,
3 by design and 7 dismissed as recorded; no new functional or isolation bug. CONFIRMED: no defect, no failing gate.

#### Leftover nits (fix check 1)

- src/lib/tools/send.js:51-56: the comment says the Drafts folder is one per mailbox; two accounts on one mailbox with different IMAP_DRAFTS_FOLDER can have two drafts with one UID, and the shared key then refuses the other's (a false refusal, never a double send) (N1).
- src/lib/accounts.js:322-324: a negative non-safe number (-1e21, -1.5) is reported as "a whole number of at most ..." rather than "a positive whole number" (N2).
- src/lib/accounts.js:343-346: a value interpolated with plain quotes that holds a `"` (or ends in a backslash) isn't matched whole, so a setting name in it can still be renamed (finding 4's residual; cosmetic).
- src/lib/accounts.js:322-324: a safe integer such as 1e15 still passes as a port or timeout and fails only at connection, as the variables' check does (finding 5's residual).
- Finding 7 (named pipe) stays dismissed; omp notes the claim wasn't verified on a busy pipe.
