# B64: CodeQL, and a check that TLS verification stays on

**Size:** S. **Decisions:** D29, D47.

## What to build

1. `.github/workflows/codeql.yml`: JavaScript/TypeScript with the `security-extended` queries, on pull requests, on pushes to
   `main` and weekly. Actions pinned by commit SHA as in `ci.yml`; permissions `contents: read` and `security-events: write`
   for that job only.
2. `test/tls.test`: two halves.
   - **By reading the source** (TypeScript's parser, not a regular expression): `new ImapFlow(` appears only in `imapClient`
     and `createTransport(` only in `smtpClient`; each passes a `tls` option whose `rejectUnauthorized` comes from the
     config; no source file sets it to a literal `false`, sets `NODE_TLS_REJECT_UNAUTHORIZED`, or lowers `minVersion`.
   - **By running it:** with default settings, a mock server with a self-signed certificate is refused before the password is
     sent, for IMAP and SMTP, over TLS and over STARTTLS; with `*_TLS_REJECT_UNAUTHORIZED=false` it connects.
3. Read CodeQL's first results. Fix a real one in this PR if it is small, else give it its own item. Dismiss a false one on
   GitHub with a reason, and list each in the PR.

## Traps

- Some of the running half exists already: find those tests and extend them rather than copy them.
- If the repository has CodeQL's default setup turned on, a workflow of our own clashes with it: check first (the owner's
  setting; report, don't change it).

## Proof

Change `rejectUnauthorized` to `false` in a scratch copy: both halves fail.

## Docs

CHANGELOG: development only. The README badge waits for the 3.0 close.

## Open questions

None. The owner may need to turn off CodeQL's default setup in the repository's settings.

## Step 0

Checked against `fix-b56-draft-sent-twice` at 20d9d33 on 2026-12-23 (Windows, Node 22.22.3). CodeQL's default setup is
`not-configured`, so a workflow of our own doesn't clash with it. No repository setting was changed. No file under `src/`
changed: both clients already pass `tls: { rejectUnauthorized: config.<section>.rejectUnauthorized }`.

**Where the tests are.** `test/tls.test.js` holds the half that reads the source. The running half stays in
`test/config.test.js`, where six of its eight cases were already: STARTTLS refused and accepted, and TLS from the start
accepted, each for IMAP and SMTP. Added there: TLS from the start refused by default, for IMAP and for SMTP, and a test
that only `false` turns a setting off, and only for its own server. `startSmtp` gets an 'error' listener when `secure`,
since smtp-server raises an event there when a client refuses its certificate.

**The mocks' certificates.** Both are self-signed. smtp-server's has also expired, so Node reports the expiry for it.

**The rule is stricter than the text above**, so there is less to get round:
- The `tls` option must be exactly that one property. Any other, a raised `minVersion` included, fails the test and has
  to be allowed there on purpose.
- `tls` and `rejectUnauthorized` may appear nowhere else in the code (a type's field aside), not only not as `false`. This
  also catches a later spread or an assignment.
- `config.ts` must set each from its own variable, compared with `!== "false"`.
- `ImapFlow` and `createTransport` may not be renamed, and nodemailer's own SMTP modules (`nodemailer/lib/smtp…`) may not
  be imported.
- `IMAP_TLS_REJECT_UNAUTHORIZED` and `SMTP_TLS_REJECT_UNAUTHORIZED` (numbered ones too) may be used only by that line of
  `config.ts` and as `"boolean"` in `accounts.ts`, so code can't set or default one (added in review).
- `checkServerIdentity` may not be used (added in review).

A client's name used as a type is fine anywhere. Every kind of `.ts` and `.js` file under `src/` is read.

Not caught: a name put together at run time (`x["t" + "ls"]`), and a dependency's own code.

**Proof.** 27 changes to the real source (21 at first, 6 added in review), each made in memory, are tests in `tls.test.js`. Eleven were also made in
copies of the tree and both halves run. The source half failed for all eleven. The running half failed for the nine that
change a client's option or its setting. The other two add a second client that no tool calls, which only the source half
can see.

**Seen, not changed:** with TLS from the start, a refused certificate is reported as the library words it
(`Error: self-signed certificate`, with advice added by Node 24 and later), without naming the
setting as the STARTTLS error does.

**CodeQL's first results.** The first run (PR #73, CodeQL 2.27.7, 103 rules) read all 31 files in `src/` and raised no
alert, so there was nothing to fix or dismiss.

**Open questions:** none.

## Review

### B64 review (PR #73), step 1

omp on facb664: 4.5 minutes, 1.08M tokens (1.0M of them cached), $0.016. No blocking finding, five nits. The last three
rows are the review stage's own.

| Finding | Outcome |
|---|---|
| 1. The `tls` option is compared as text, so a line break or comment in it fails the test | By design: it fails safe, Prettier keeps the line as it is, and the message gives the text wanted |
| 2. `checkServerIdentity` isn't forbidden, nor a raw `node:tls` connection | Fixed for `checkServerIdentity`. A raw connection isn't one of the two clients, and Node checks its certificate by default |
| 3. SMTP's refused-certificate test accepts any error with "certificate" in it | Fixed: it must be "self-signed certificate" or "certificate has expired" |
| 4. `startSmtp` drops every server error when `secure` | Fixed: it keeps them in `errors`, and the test where the certificate is accepted checks there are none |
| 5. A private repository would need `actions: read`; the pin wasn't checked | No change: the repository is public. The pins are the commits of v4.39.7 and v7.0.1 (checked on GitHub) |
| Code that sets `*_TLS_REJECT_UNAUTHORIZED` itself (`env.IMAP_TLS_REJECT_UNAUTHORIZED ??= "false"`, a defaults object) turned checking off unseen | Fixed |
| Only `.ts` files were read, so a `.js` or `.mts` file under `src/` was missed | Fixed |
| False alarm: `typeof ImapFlow`, `ReturnType<typeof nodemailer.createTransport>`, `import("imapflow").ImapFlow`, `export type` | Fixed |

### Fix check 1: confirmed

omp on 4fbfad9: 4 minutes, 815K tokens (762K of them cached), $0.012. No defect. It could run only Node 22; CI passed on
Node 22, 24 and 26.

#### Leftover nits (fix check 1)

- `test/tls.test.js`, `typed` in `tlsProblems`: a `*_TLS_REJECT_UNAUTHORIZED: "boolean"` entry is accepted in any file, not
  only `accounts.ts`. It can't turn checking off.
- `test/config.test.js`, "with SMTP_SECURE=true an untrusted certificate is refused": doesn't check that `smtp.errors` holds
  the server's TLS error.
