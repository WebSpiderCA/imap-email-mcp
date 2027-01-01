# Backlog 3.1: plan

**Focus:** features found by comparing with nikolausm/imap-mcp-server (MIT, D45), codefuturist/email-mcp
(LGPL-3.0, D46) and samihalawa/email-smtp-imap-mcp (MIT, D47): ideas only, no code taken from any. They
help an assistant judge a message before acting on it (sender authentication), see what's waiting cheaply (folder
counts, sender statistics), read more per call (message text in lists, images and attachment text), and keep order
without moving mail (keywords, folder creation, lookup by Message-ID). From the second comparison: sort mail
without reading it (bulk-mail markers), read real-world mail correctly (body formats), diagnose an account (check
tool), keep an assistant's sending bounded and accountable (send limit, audit log), and test against real servers
repeatably (a live smoke script). From the third: send from an account's aliases. From the first one's later releases (D72):
limit where mail can be moved, and keep German subject prefixes. From its forks and issues (D73): save a whole email as a file,
copy an email to another folder, open folders outside the account's own folder tree, and install in Claude Desktop with one click. Before the features, all packages go to
their latest versions (D71). Released as **3.1.0**.

**State:** released on 2026-12-31, on GitHub only. `omp` approved each pull request. `pi` hasn't read this version, no Opus audit was made, and the installer for Claude Desktop
wasn't tried by hand (D96).

The safety model is unchanged:

- single validated UIDs, and no folder-wide purge;
- sending, permanent delete and attachments are opt-in per account;
- email is treated as untrusted;
- the model never changes its own account setup.

**Started on 2026-12-29** (D79), after 3.0.2. The owner started 3.0 too (D42). This plan is committed when 3.0's backlog branch
is cut, alongside 3.0's own plan, and its items were renumbered then from P1–P16 to B75–B90, to follow 3.0's last
item (B74). 3.0 moves the code to TypeScript, built by `tsc` with zod schemas (D35). The specs are written for that layout,
each just before its build, and each one's Step 0 checks it against 3.0's actual code.

**Base:** branch `backlog-v3.1`, cut from `main` at 3.0.2 (D60, D79). Items are **stacked** as in 2.2 and 2.3: the first item
branches off `backlog-v3.1`, and each later item branches off the previous item's branch once that one's review is
confirmed. 3.1 is built one item at a time, never in parallel (D35).

**Reviewer:** `omp` (D23), one review step at a time, by the rules in [CONTRIBUTING.md](../../CONTRIBUTING.md#how-a-change-is-reviewed) (D75): one full review,
then only defects are fixed, at most five checks of the fixes, and the nits wait for the sweep. **Emails:** one summary when 3.1.0 is merged and tagged, plus
one whenever a run stops and needs the owner (D36).

**Close:** like 2.2's and 2.3's (D31, D36), if the owner authorizes it for 3.1 when 3.1 starts. It is a nits sweep
(3.1.0, CHANGELOG), an Opus audit of `main...` the stack head, the audit's fixes in their own PR, then the merge,
the tag `v3.1.0`, the GitHub Release and the email.

**Size:** 24 items, then the sweep, the audit and its fixes. One PR and one omp review each.

| Item | What | Size | Spec | Status |
|---|---|---|---|---|
| **B103** | The packages that the server runs with go to their latest versions, `nodemailer` 11 included | M | [B103](specs/B103-server-packages.md) | Merged, #125 |
| **B104** | The development packages go to their latest versions, ESLint 10 included; TypeScript 7 waits for two tools | M | [B104](specs/B104-development-packages.md) | Merged, #126 |
| **B75** | Folder counts: `list_folders` with `counts: true` (STATUS, no SELECT), across accounts with `"all"` | S | [B75](specs/B75-folder-counts.md) | Merged, #127 |
| **B109** | Folders outside the account's own folder tree, such as shared ones: listed, and opened as any other | M | [B109](specs/B109-shared-folders.md) | Merged, #128 |
| **B76** | Sender authentication on read: `get_email` (and `get_thread`) report the receiving server's SPF, DKIM and DMARC results from `Authentication-Results`, its own spam score when it writes one, and a Reply-To or List-Unsubscribe domain that differs from From | S–M | [B76](specs/B76-sender-checks.md) | Merged, #129 |
| **B77** | `get_email` by `message_id` instead of folder and UID, searching INBOX, then the other folders by B20's rules | S | [B77](specs/B77-message-id.md) | Merged, #130 |
| **B78** | Sender statistics: the top sender addresses or domains in a folder over a date range, counts only | S | [B78](specs/B78-sender-stats.md) | Merged, #131 |
| **B79** | Keywords: set and clear a custom IMAP keyword, search by keyword, and a folder's keywords from PERMANENTFLAGS | S–M | [B79](specs/B79-keywords.md) | Merged, #132 |
| **B80** | Create folder, in the organise group (no rename, no delete) | S | [B80](specs/B80-create-folder.md) | Merged, #133 |
| **B105** | A per-account list of the only folders that `move_email` may move to (`MOVE_TARGETS`, off by default) | S | [B105](specs/B105-move-targets.md) | Merged, #134 |
| **B108** | Copy an email to another folder of the same account, in the organise group | S | [B108](specs/B108-copy-email.md) | Merged, #135 |
| **B106** | German subject prefixes: `AW:` counts as `Re:` in a reply, and `WG:` as `Fwd:` in a forward | S | [B106](specs/B106-subject-prefixes.md) | Merged, #136 |
| **B81** | Message text in `list_emails` and `search_emails` (`include_text`, B26's trimming and shared budget) | M | [B81](specs/B81-list-text.md) | Approved, #137 |
| **B82** | Image attachments returned as MCP image content, size-capped, raster types only | S–M | [B82](specs/B82-inline-images.md) | Approved, #138 |
| **B83** | Text from attachments: plain text, CSV and PDF returned inline, capped; PDF behind a setting | M | [B83](specs/B83-attachment-text.md) | Approved, #139 |
| **B107** | Save a whole email as an `.eml` file in the attachment folder | S | [B107](specs/B107-save-email.md) | Approved, #140 |
| **B84** | Bulk-mail markers in lists and reads: `newsletter` or `automated` from the standard headers, the unsubscribe address and RFC 8058 one-click flag (reported, never acted on) | S | [B84](specs/B84-bulk-mail.md) | Approved, #142 |
| **B85** | Reading real-world mail: `format=flowed` unwrapped, several text parts joined, a bounce's delivery status, encrypted mail said plainly, a forwarded-as-attachment message as the body | M | [B85](specs/B85-real-world-mail.md) | Approved, #143 |
| **B86** | `check_account`: login, latency, capabilities, quota, the special folders found and the Sent-copy decision, with no message content | S | [B86](specs/B86-check-account.md) | Approved, #141 |
| **B87** | A per-account send limit (`SEND_LIMIT`, messages per hour), so a looping assistant can't flood anyone | S | [B87](specs/B87-send-limit.md) | Approved, #145 |
| **B88** | An audit log of acting tools (`AUDIT_LOG_DIR`, off by default): what was done to which message, never the content, with an optional reason from the assistant | S–M | [B88](specs/B88-audit-log.md) | Approved, #146 |
| **B90** | Send-as aliases: a per-account `SEND_AS` allowlist, and `from` on the composing tools, which must match it; the aliases count as the account's own addresses | S | [B90](specs/B90-send-as.md) | Approved, #144 |
| **B110** | An installer file for Claude Desktop (`.mcpb`), attached to each release | M | [B110](specs/B110-desktop-installer.md) | Approved, #147 |
| **B89** | A live smoke test (`npm run smoke`, never in CI) driving every tool against a real account inside its own scratch folder | M | [B89](specs/B89-smoke-test.md) | Approved, #148 |

## Order

0. **B103, then B104, before any feature** (D71), so that the features are written and tested with the versions they ship with.
1. **B75 is the first feature.** It is the smallest, read-only, and touches only `list_folders`, so it is the first PR on 3.0's new
   TypeScript layout and tests the stacking and review loop there. **B109** follows it: it changes which folders are listed.
2. **B76 and B77** are read-only changes to `get_email`.
3. **B78 and B79** both work on search criteria and flags. B78 before B79, because B78 reads only envelopes.
4. **B80** is the first new acting tool, kept apart from the reads. **B105** follows it, because both are about folders that mail is moved to,
   then **B108**, which obeys B105's list, and **B106**, a small change to subjects.
5. **B81, B82, B83 next.** They change what the read tools return in size, and B82 and B83 share the attachment-reading
   code. B83 is last of these because it adds the only new dependency (a PDF parser), which needs its own review. **B107** follows them, on the code that
   saves attachments.
6. **B86** comes first among B84–B89: it is small and read-only, and the owner's setup checks use it.
7. **B84, B85** change what reads return (markers, body text), after B81, whose budget they share.
8. **B90, B87, B88** wrap sending. The aliases come first, because B25's own-address rules use them. Then the send
   limit, then the audit log, which records the limit's refusals too.
9. **B110** packs the finished server, so it comes after every tool and setting.
10. **B89 last.** The smoke test exercises every tool, so it is written once they all exist.

## Items

### B103: the server's packages

`npm outdated` when it starts names the versions; on 2026-12-28 they were `nodemailer` 11.4.1 (from 10.6.11), `markdown-it` 15.2.2,
`mailparser` 3.15.16 and `@modelcontextprotocol/sdk` 1.32.3. `smtp-server`, which only the tests use, goes along.

- **`nodemailer` 11 was tried on 2026-12-28** with 3.0.1's code: it compiles, and 1,410 of 1,423 tests pass, 9 are skipped and 4 fail.
  - `Ann@X.com <ann@x.com>`, a name that repeats the address in other letters, is refused. Address books have such names, so it must
    still be taken: a fix in the server.
  - The error for some recipients that can't be read names another part of the entry. Still refused: a change in the test.
  - An attachment without a name is called `attachment-0.bin`, not `attachment-0`: a change in the test, and in the CHANGELOG.
- **Its other changes** are read in its CHANGELOG and tried: 11 refuses addresses that 10 repaired. Who gets an email must stay the same, or
  the call must be refused.
- **`mailparser` stays at an exact version** (B96): the check for HTML that is nested too deeply uses the parser inside it. Its limits are
  measured again with the new version.

### B104: the development packages

On 2026-12-28: `typescript` 7.1.2 (from 6.0.3), `eslint` and `@eslint/js` 10 (from 9), `eslint-plugin-jsdoc` 65 (from 63), and small steps of
`typescript-eslint`, `globals` and `lint-staged`. None was tried yet.

- **Step 0** checks that `typescript-eslint` and `eslint-plugin-jsdoc` work with TypeScript 7 and ESLint 10. One that doesn't yet
  keeps its version, and the PR says why.
- **What is published stays the same:** the built JavaScript and types are compared with those of the old compiler.
- **`@types/node` stays at 22**, the lowest Node.js that the server supports: with newer types the compiler would accept what Node.js 22
  doesn't have.

### B75: folder counts

`list_folders` with `counts: true` adds `messages` and `unseen` per selectable folder from one `STATUS` per folder.
STATUS does not open the folder, so nothing changes on the server. It works across accounts with B22's `"all"` or a
list, grouped as B22 groups reads. A server with `LIST-STATUS` (RFC 5819) gives them all in the answer to one `LIST` (B75's spec).

- **Bounds:** at most the folders `list_folders` already lists, one STATUS at a time on the one connection. A folder
  whose STATUS fails gets `counts_error` and is never shown as 0.
- **The spec measures** the time on a 100-folder mock.
- `counts` is off by default, so today's call stays as it is.

### B109: folders outside the account's own tree

Some mail servers keep the account's folders under a prefix such as `INBOX.`, and others beside it: folders that another user shares, or public ones. `imapflow`
lists only what is under the prefix and puts the prefix before every other name, so today such a folder isn't listed, and opening it fails with "Mailbox does not exist".
Tried on the mock server on 2026-12-28: all versions have it.

- **`list_folders`** gives them too, marked as shared or as another user's (NAMESPACE, RFC 2342).
- **Every tool that takes a folder** can open them by the path listed. A name without the prefix still means the account's own folder. When a shared folder has that very path too,
  the name is refused (B109's spec).
- **`all_folders`** leaves them out unless asked: a shared tree can be very large.
- **The checks on Trash and on the source of a move** must know both spellings of a folder, as they do now for the prefix.
- **Step 0** decides how to get past `imapflow`'s prefix without a change to its code, and what an access right that is missing looks like (reading allowed, deleting not).

### B76: sender authentication on read

`get_email` and `get_thread`'s messages gain `authentication`.

Built with a stricter rule than this section's: the topmost header counts only above the first `Received` line, or with `AUTHSERV_ID`. On a mail server that writes none,
such as the owner's web host, the topmost one is the sender's. See the spec.

- **Source:** the SPF, DKIM and DMARC results (`pass`, `fail`, `softfail`, `none`, ...) from the topmost
  `Authentication-Results` header added by the receiving server. The account's `AUTHSERV_ID` names that server when
  it is set; otherwise only the topmost header is read, and the README says why.
- **Mismatches:** `reply_to_domain_differs` and `unsubscribe_domain_differs`, when a Reply-To or a List-Unsubscribe
  address's domain is not the From domain.
- **The server's spam score** (D74): `spam`, with the server's verdict, its score and the score from which it counts as spam, from the headers that a mail server's
  filter writes (SpamAssassin's `X-Spam-Status`, `X-Spam-Score` and `X-Spam-Flag`; Microsoft's `X-MS-Exchange-Organization-SCL`). Each is given as the server's
  own, and left out when there is none, as on Gmail.
- **A sender can write such headers too.** So they count only where the receiving server wrote them, and the tool description says that a low score proves
  nothing. Step 0 finds out how to tell the two apart, from the headers' order and from what real servers do with a sender's own, and
  checks which headers the owner's web host writes. What can't be told apart isn't shown.
- **What it never does:** compute a verdict or a score of its own, contact DNS, move or delete anything, or claim more than the header says. A message
  with no such header says `authentication: "not reported by the server"`.
- **Untrusted input:** the header is parsed as untrusted text with a length cap. A sender can add a fake
  `Authentication-Results` header lower down, and that is why only the topmost one (or the named authserv-id's) is
  read.
- **Description:** the tool description tells the model that a failed DMARC result is a reason for care, not proof.

### B77: get_email by Message-ID

`get_email` takes `message_id` as an alternative to `folder` and `uid`; giving both forms is refused.

- **Search:** `SEARCH HEADER Message-ID` in INBOX first, then every folder B20's `all_folders` searches.
- **Duplicates:** the first-arriving copy is chosen, as B20 chooses it. The result says `found_in` and lists any
  other folders holding the same ID.
- **Validation:** the ID must pass `get_thread`'s `THREAD_ID` check before it reaches a SEARCH.
- **Not found:** an `InputError` naming the folders searched.

### B78: sender statistics

A read-only `sender_stats` tool takes `folder` (or `all_folders`), `since_date` and `before_date`, and `group_by`
(`address` or `domain`). It returns the top 50 senders with counts and the newest date.

- **Bounds:** envelopes only (no bodies), at most 10,000 messages scanned, newest first. Hitting the cap says
  `scan_limit_reached`.
- **Grouping:** counted by the From address, lower-cased.
- **Output:** the result suggests nothing and changes nothing. The README shows how to use it to build
  `IGNORE_SENDERS` (B24).
- It works across accounts with `"all"`.

### B79: keywords

- **Setting and clearing:** `mark_email` gains `add_keywords` and `remove_keywords`. These are custom keywords only,
  as IMAP atoms (`$todo`, `$cl_1`). System flags (`\Seen`, `\Deleted`, ...) are refused here, since the existing
  arguments cover them.
- **Searching:** `list_emails` and `search_emails` gain `keywords` (any of) and `without_keywords`.
- **Listing:** `list_folders` (with B75's `counts`) can show each folder's `PERMANENTFLAGS` keywords.
- **When the server won't keep it:** the change is refused before it is tried if `PERMANENTFLAGS` lacks `\*` and
  the keyword. If the server answers OK but doesn't keep the keyword, a re-fetch after STORE catches it, and the call
  fails instead of reporting success.
- **Gmail:** its IMAP maps labels to folders, not keywords. On a server advertising `X-GM-EXT-1`, the same
  arguments add and remove Gmail labels through `X-GM-LABELS` instead (D46, from codefuturist/email-mcp's
  provider-aware labels), and searching uses `X-GM-LABELS` too. The result says which form was used. Elsewhere, IMAP
  keywords as above.

### B80: create folder

A `create_folder` tool in the organise group (`IMAP_TOOLS`) takes one `path` and the account. It sends CREATE and
nothing else.

- **Refused:** a path with `*` or `%`, or a control character. A path under `IMAP_TRASH_FOLDER` is refused too.
- **Path form:** the server's separator is taken from LIST, and the README shows `Projects/X` against `INBOX.Projects.X`.
- **Already exists:** the result says `already_existed: true`, not an error.
- **Out of scope:** renaming and deleting folders. Each would need its own safety design.

### B105: where mail can be moved

`MOVE_TARGETS`: a per-account, comma-separated list of the only folders that `move_email` may move to, so that an assistant that works
alone can file mail but not hide it anywhere else. Unset, every folder is allowed, as today.

- **The check** comes before any connection, for one `uid` and for `uids`. A refusal names the folders that are allowed, and so does the
  tool's description.
- **Names** must be the folder's full path, letter for letter; only `INBOX` is taken in any letter case. An empty list stops the server at
  startup, so that a mistake never means "every folder".
- **Not covered:** `delete_email`, which only moves to Trash. The README says so.
- **With `create_folder` (B80):** a new folder isn't added to the list.
- **What it doesn't do:** it limits the assistant, not the account. Any other mail program can still move mail anywhere.

### B108: copy an email

A `copy_email` tool in the organise group: one `uid` or up to 200 `uids`, `folder`, `target_folder` and the account, as `move_email` has them. It sends COPY and nothing else, so
the original stays as it is.

- **Refused:** a copy to its own folder, to Trash or Spam, and to a folder that doesn't exist. `MOVE_TARGETS` (B105) counts for it too.
- **On Gmail** a folder is a label, so a copy adds a label and there is still one email. The result and the README say so. A copy out of Trash or Spam is refused
  there, because Gmail takes the email out of it.
- **A lost connection:** the result says that the copy may be there, and not to try again, as `move_email` does.
- **The result** has the new UID when the server gives it (UIDPLUS).

### B106: German subject prefixes

Outlook in German writes `AW:` for a reply and `WG:` for a forward. Today a reply to `AW: Budget` gets the subject `Re: AW: Budget`.

- **A reply** adds no `Re:` to a subject that starts with `Re:` or `AW:`; **a forward** adds no `Fwd:` to one with `Fwd:`, `Fw:` or `WG:`. In any
  letter case, also with a space before the colon.
- **Only the same kind counts:** a forward of `AW: Budget` is still `Fwd: AW: Budget`, and a reply to `WG: Budget` is `Re: WG: Budget`.
- **Conversations:** `get_thread` already ignores `AW:` when it compares subjects (B17). `WG:` is added there.
- **Step 0** decides whether `SV:` and `Antw:`, which `get_thread` ignores too, count as `Re:` as well.

### B81: message text in lists

`list_emails` and `search_emails` gain `include_text`. It gives each listed message's text, read and trimmed as
B26's `get_thread` `include_text` does: the same trim default, the same per-source 1 MiB cap, and one shared
`MAX_BODY_CHARS` budget filled newest first, with `text_omitted` for the rest.

- **`all_folders`:** with `all_folders`, only the messages returned are read.
- **Several accounts:** with B22's several-account calls, the budget is shared across accounts, and B22's result cap
  counts the text.
- **Compact:** with `format: "compact"` (B24), the text is a separate `texts` array beside `lines`, never inside a
  line.
- **The spec measures** a 20-message triage call against 20 `get_email` calls.

### B82: images inline

`download_attachment` gains `inline: true`. For a `image/png`, `image/jpeg`, `image/gif` or `image/webp` attachment
whose declared and actual size is at most 5 MiB, it returns MCP image content instead of saving a file.

- **Type checks:** the type is checked from the bytes' signature, not just the declared type. SVG and any other type
  is refused with `inline` and still saved as today when `ATTACHMENT_DIR` allows.
- **No decoding:** nothing is decoded, resized or re-encoded by the server.
- **Setting:** this works without `ATTACHMENT_DIR`, since nothing is written to disk, but needs the attachments group
  in `IMAP_TOOLS`.
- **Description:** the tool description says the image is untrusted content like the text.

### B83: text from attachments

`download_attachment` gains `as_text: true`. It returns the text of `text/plain`, `text/csv` and `text/markdown`
attachments inline, in the attachment's charset, capped at `MAX_BODY_CHARS` with the usual window fields.

- **PDF:** only with the per-account setting `PDF_TEXT=true`, using one maintained parser chosen in the spec's
  Step 0 (license, maintenance, known issues).
- **PDF caps:** 20 MiB, 200 pages, and a time limit, run so that a hostile PDF can't stall the server.
- **What it returns:** text only, never images or scripts, and never a file written.
- **Other types:** anything else is refused with `as_text` and saved as today.
- **The dependency:** the review covers the parser itself, and the PR states its size and what it pulls in.

### B107: save an email as a file

A `save_email` tool in the attachments group: `uid`, `folder` and the account. It writes the email as the server has it, headers and attachments included, to
`received/<name>.eml`, which any mail program opens. For keeping a record, or for handing an email to a person or another program.

- **The same rules as `download_attachment`:** only with `ATTACHMENT_DIR`, never over an existing file, a safe name (from the date and the subject), the mark of a file
  from the internet, and the limits on size and on what `received/` holds.
- **The email stays unread** (BODY.PEEK), and the result has the file's name and size, never its content.
- **One email for each call.** A whole folder isn't exported.

### B84: bulk-mail markers

`list_emails`, `search_emails`, `list_drafts`, `get_email` and `get_thread`'s messages gain `bulk: "newsletter"` or
`bulk: "automated"`. It is absent for ordinary mail.

- **Newsletter:** `List-Unsubscribe` (RFC 2369), `List-Id` (RFC 2919) or `Precedence: list`.
- **Automated:** `Auto-Submitted` other than `no` (RFC 3834), or `Precedence: bulk` or `junk`.
- **Unsubscribe:** the `List-Unsubscribe` address (`https:` or `mailto:` only, the first of each, capped at 2,000
  characters) and `one_click: true` when `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058) is present.
  The server **never** fetches, posts to or mails an unsubscribe address. The description says the address comes
  from the sender and is untrusted.
- **Cost:** the headers are added to the listing's existing FETCH, so there is no extra round trip. The spec
  measures the listing's added time.
- **B24's `hide_automated`** uses the same rules, now shared, so hiding and marking never disagree.
- The headers are the sender's claims. The README says the marker is a signal, not a verdict.

### B85: reading real-world mail

Step 0 feeds a corpus to today's `readMessage` (mailparser) and records what it already gets right. Only what it
gets wrong is fixed, each with a test:

- **`text/plain; format=flowed`** (RFC 3676): soft line breaks undone, with `DelSp` and space-stuffing honoured.
- **Several text parts** in `multipart/mixed` (Apple Mail's text either side of an inline image, digests): joined in
  order, not cut at the first.
- **HTML-only mail:** the text keeps link targets, as `label (url)`, and list and table structure. Most real mail is
  HTML-only; codefuturist measured 165 of 169 messages in one mailbox. This overlaps D33's 3.0 Markdown item; if 3.0
  has done it, this point is dropped.
- **Bounces** (`multipart/report`): the `message/delivery-status` part is returned as `delivery_status` (action,
  status, final recipient), not left in the attachment list.
- **Encrypted mail** (S/MIME, PGP/MIME): the result says `encrypted: "smime"` or `"pgp"` and that it is not
  decrypted, instead of an empty body.
- **Forwarded as attachment** (`message/rfc822`): used as the body only when the message has no text of its own,
  marked `body_from_attached_message: true`.

### B86: check_account

A read-only `check_account` tool takes the account (or `"all"`) and reports:

- whether login worked, with the server's own error text if not (the 2.3 sweep's login-error fix);
- the connect and login time in ms;
- TLS or STARTTLS;
- the capabilities that matter here (IDLE, UIDPLUS, MOVE, SORT, QUOTA, X-GM-EXT-1, CONDSTORE);
- `QUOTA` usage and limit when the server reports them;
- which folder each special use resolved to;
- whether a Sent copy would be saved, and why;
- whether SMTP accepts the login. This is EHLO and AUTH only, nothing sent, and only where sending is enabled.

It reads no message and lists no addresses. It never shows a password, or the credential's value.

### B87: send limit

`SEND_LIMIT`: a per-account setting giving the most messages `send_email` and `send_draft` may send in a rolling
hour.

- **Default: 30**, which is the owner's call (D46). `0` means no limit.
- **What counts:** a message to several recipients counts once, as it is one SMTP transaction. A forward counts
  too.
- **Over the limit:** the call is refused before anything is sent. The refusal says when the next send is allowed.
- **Where the count lives:** in memory, per server process. The README says that two processes, or a restart, each
  start their own count. With B23's `IMAP_STATE_DIR` set it may persist there; Step 0 decides.

### B88: audit log

`AUDIT_LOG_DIR`: a server-wide absolute path, off when unset. Every acting tool call (`send_email`, `send_draft`,
`create_draft`, `update_draft`, `move_email`, `mark_email`, `delete_email`, `create_folder`, the keyword changes)
appends one JSON line to `audit-YYYY-MM.jsonl`.

- **Each line holds:** the time, the account, the tool, the folder and UID, the Message-ID, the recipient *count*,
  the outcome (`ok`, `refused` with the reason, `failed` with the error, or `partial`), and for a move its target
  folder.
- **The reason (D72):** `move_email`, `mark_email` and `delete_email` take an optional `reason`, only while `AUDIT_LOG_DIR` is set. It is
  written on one line, at most 200 characters, and changes nothing about what the tool does. The assistant writes it, so it can
  repeat something from an email: the README says so.
- **Never logged by the server itself:** subjects, bodies, addresses, attachment names or any secret.
- **File handling:** files are owner-only (`0o600`) and appended with one write per line. A failed write is
  reported in the tool's result, but the action stands.
- **Retention:** the owner's. The README says how to rotate the files.

### B90: send-as aliases

`SEND_AS`: a per-account, comma-separated allowlist of addresses the account may send as, each optionally with a
display name (`Sales <sales@example.com>`). At most 20.

- **The `from` argument:** `send_email`, `create_draft` and `update_draft` take `from`. It must parse to exactly one
  address that matches the allowlist case-insensitively, or it is refused, listing the allowed addresses.
  - Without `SEND_AS`, `from` is refused, as today, and `EMAIL_FROM` stays the only sender.
  - A configured display name is used unless `from` gives one.
- **Replies:**
  - A reply to mail sent to one of the aliases may default to that alias, if the account sets `REPLY_FROM_ALIAS=true`
    (the default is `false`: the sender stays as configured).
  - The result says which address was used.
- **Own addresses:** the aliases join the account's own addresses for B25's `unanswered`, the reply guard and
  reply-all's de-duplication.
- **What it doesn't do:** the allowlist is a guardrail for the assistant, not a security boundary. The SMTP server
  decides what it accepts, and Gmail rewrites a From that isn't a verified alias. The README says both.
- Seen in two of the servers compared (nikolausm's `allowedFrom`, samihalawa's `sender_emails`). B25's build found
  we have no such setting.

### B110: installer for Claude Desktop

One file, `imap-email-mcp-<version>.mcpb`, that Claude Desktop opens and installs: the person fills in a form (server, address, password) and edits no settings file.

- **Built by the release workflow** from the same files as the npm package, with its checksum, and attached to the GitHub Release. Nothing is uploaded elsewhere.
- **The password** is a field marked as sensitive, so Claude Desktop keeps it, not this server; `IMAP_PASSWORD_CREDENTIAL` still works in its place. Step 0 checks where
  Claude Desktop stores it on Windows and macOS, and the README says it.
- **Sending and permanent delete are off** in the form, as everywhere, each with a line on what it allows.
- **One account.** Several accounts still need the configuration file, whose path the form can take.
- **A test** opens the built file, checks that it holds only the files it should, starts the server in it and lists the tools. Installing it is tried by hand on Windows
  before the release, and on macOS if the owner has one.
- **Step 0** reads the file format's current rules, and which Node.js Claude Desktop brings: this server needs its own minimum version.

### B89: live smoke test

`npm run smoke`, a script never run in CI, drives every tool over stdio against one real account the owner names
(`SMOKE_ACCOUNT`). It turns 2.3's ad-hoc live check into a repeatable one.

- **Where it writes:** only inside a scratch folder it creates (`imap-email-mcp-smoke-<time>`), and in drafts it
  makes itself.
- **Sending:** only when `SMOKE_SEND=true`, and only to the account's own address.
- **Clean-up:** at the end it removes the scratch folder's messages (moved to Trash) and its drafts. It reports
  anything it couldn't clean, never deletes anything it didn't create, and never touches the INBOX's existing mail
  beyond reading.
- **Results:** pass or fail per tool, with no content and no addresses, so they can be pasted into a PR.
- It is run by hand against the owner's test accounts before each release (Gmail on Workspace, and WHC).

### Gmail live validation

**Started early, in 3.0.1** ([its D68](PLAN-3.0.1.md#decisions)): the reading part ran on 2026-12-27. What is below is the plan as it was.

Moved here from 3.0's close (3.0's D63, the owner, 2026-12-24: "We can do Gmail in v3.1 and backport any fixes"). It has no PR of its own unless it finds
something.

- **When:** as early in 3.1 as it can be, before its first item if the owner has saved the app password by then, so that what is wrong in 3.0 is fixed
  there soon. B89 makes it repeatable later.
- **What:** login, the special-use folders, reading across accounts, new mail since the last check, the ignore list, unanswered mail and
  replies, trimmed reading and conversations, all on the Workspace test account, and two accounts at once. Reading comes first; every send needs the owner's OK.
- **Fixes:** each goes in a 3.0.x patch release from `main`, with its test and an omp review, and `main` is then merged into `backlog-v3.1`.

### First publish on npm

**Not in 3.1.0:** it waits for the owner's steps below. 3.1.0 is a GitHub Release only, as 3.0.0 was.

Moved here from 3.0's close (3.0's D64). 3.0.0 is a GitHub Release only, and `"private": true` in `package.json` keeps the package off npm. The release workflow
has all the rest ready.

What it needs, in this order:

1. **The owner:** the npm organization `webspiderca`. Until it is registered, anyone else can take the name and publish under it, so the sooner the better.
2. **The owner:** the GitHub environment `npm`, with a required reviewer (themself, with "Prevent self-review" off), and deployment from tags `v*` only.
   `npm login` on the owner's machine.
3. **A PR:** `private` goes out of `package.json`. The documents and the plugin go back to the package's name in place of the release's address,
   and "it isn't on npm yet" goes (`test/naming.test.ts` has the places). How people change from the address to the name is in the CHANGELOG. With `npx` and a
   name, new versions come by themselves again, and what a project folder can do differs a little: R3.0c's spec has what was tried.
4. **The first publish,** by hand, from the tarball that the tag's own run built, while its `publish` job waits for approval: npm takes no trusted publisher for a
   package that doesn't exist. The steps are in [B71's spec](specs/B71-release-workflow.md), "For the close: the first publish", with 3.0.0's names.
5. **The owner:** the trusted publisher, within the 2 days before the release after that one.

Look up B71's facts about npm again before starting: they are of 2026-12-23.

## Sweep, audit and close

- **Sweep:** after B89, one PR: every `Leftover nits` line in 3.1's specs, the version 3.1.0, `CHANGELOG.md`'s
  `## 3.1.0` entry, and README's "What's new" line.
- **Audit:** an Opus audit of `main...` the stack head (4 lenses), then its fixes in their own PR with an omp review.
- **Close:** then the close as above.

### The sweep (2026-12-31)

Started by the owner ("Start the clean-up"). Fixed: every nit of 3.1's reviews (B76, B77, B83, B87, B88 and B89), CodeQL's alert 13 on `test/installer.test.ts`
(a false alarm, now two plain checks), and of the older ones the wording and an invitation's `method` with a digit in it. `docs/guide/saving-tokens.md` has new sizes: the
usual list of tools is 62% longer than 3.0.0's. The CHANGELOG has no date for 3.1.0 yet: that, and its pull requests, come with the release. The README has no
"What's new" line.

### Sending tested on real accounts (2026-12-31)

With the owner's OK, on the head of the stack: about 110 emails between a Gmail account and one at a cPanel web host, both ways, all
moved to Trash afterwards. `npm run smoke` with `SMOKE_SEND=true` passed on both, and so did tests of texts, recipients and signatures,
files up to the 25 MiB of an email, forwards, conversations of seven emails, drafts (also six sends of one at the same time), `SEND_AS`,
`SEND_LIMIT` (30 by default, and 5) and the audit log. No fault was found in the server. What the mail servers do themselves:

- The web host refuses every email with an `.eml` file, one that it sends as well as one that it gets.
- Gmail puts the account's own address in place of a `SEND_AS` address that isn't confirmed there, and keeps the name.
- The web host reports no SPF, DKIM or DMARC results, so `authentication` says "not reported by the server".

### Known limits, left as they are

From the reviews of 3.0.1 and 3.0.2. All are rare, and none loses or misdirects an email without a word but the one with two `From` lines. The recipients' rules get no exceptions
(AGENTS.md), and a wrong guess at a picture's end would take words away.

- A picture written into a text or HTML that isn't base64 (an SVG as `data:image/svg+xml,%3Csvg...`) still uses up what is shown. HTML with over 512 KB of
  such a picture between its tags isn't turned into text.
- Of a picture folded into lines, a last line of fewer than 60 characters stays after `[left out]`: it could be the text after the picture.
- A preview reads only the first 4 KB of a text, so words after a long picture in it are still missing there.
- `Ann <foo <bob@x.com>` is taken as `bob@x.com`.
- A stored draft whose recipient has a comment with an address in single quotes, `Ann <ann@x.com> (was 'ann@old.com')`, is refused since B103, and needs its field given again.
- Two of `pi`'s in [3.0.2's plan](PLAN-3.0.2.md#leftover-nits): `Dr. ann@example.com <ann@example.org>` without quotes, and an email with two `From` lines.

## Not in 3.1 (recorded, for a later decision)

From the same comparison (D45):

- **Bulk move or mark of an explicit UID list:** needs the owner's decision on the one-UID-per-action invariant
  first. If it goes ahead: at most 100 UIDs, `dry_run` by default, never delete by search.
- **Provider presets** (`IMAP_PROVIDER=gmail` fills host and port): a preset table, not a setup web page.
- **Connection reuse between calls:** measure first.
- **HTML to Markdown:** belongs with D33's 3.0 Markdown item.
- **Per-account default BCC.**
- **A file-upload tool for attachments.**
- **The MCP registry listing:** with the first publish on npm.

From codefuturist/email-mcp (D46):

- **Calendar invites:** read-only extraction of a `text/calendar` part into structured events. This is useful, but
  needs an iCalendar parser or a careful small one. Adding to a calendar is not considered.
- **Contacts from headers** (`extract_contacts`).
- **MCP prompts** (triage, summarize a thread, cleanup) and **resources** (unread summary, stats). These are cheap,
  but they overlap D33's 3.0 plugin with its usage skill.
- **Streamable HTTP transport:** remote access is attack surface; only with authentication designed for it.
- **Email templates.**

From samihalawa/email-smtp-imap-mcp (D47): nothing else new as a feature. Its batch `emails_modify` is the bulk
action recorded above. Its folder counts and base64 attachments in search results are covered by B75 and B82, or not
wanted.

From nikolausm/imap-mcp-server's later releases (D72), read again on 2026-12-28 (2.3.0, 2.4.0 and what isn't released yet):

- **A DMARC report reader:** the zipped reports that mail providers send to a domain's owner, as a summary.
- **Reply drafts as Outlook writes them,** with the original's formatting and embedded images in the quote. This server never copies a
  sender's HTML; that would have to be decided first.

From the 72 forks of nikolausm/imap-mcp-server, with their pull requests and issues (D73), read on 2026-12-28. Recorded only: sorting mail into folders by rules, a bulk
clean-up by sender and age, and an export of a whole mailbox.

**For 3.0's plan** (not 3.1): structured tool results (`outputSchema` and `structuredContent`), defined from 3.0's
zod schemas (D35) for the list and search tools. Noted in `.run/backlog-3.0/NOTES-3.0.md`.

Not taken:

- an encrypted credential file (the OS credential store is stronger);
- heuristic spam scoring and domain lists (B76 reports the server's own results and spam score instead);
- tools that let the model add, remove or connect accounts;
- one provider's broken-SEARCH workaround;
- from codefuturist/email-mcp:
  - scheduled sending (it needs a daemon);
  - the IDLE watcher with AI hooks and desktop or webhook alerts;
  - verification codes copied to the clipboard (a one-time code belongs to the person, not the assistant);
  - macOS Calendar and Reminders bridges;
  - the local SQLite mail cache;
  - renaming or deleting folders and labels.

**OAuth2 (XOAUTH2)** for Gmail and Microsoft 365 is still the largest gap. nikolausm's server lacks it, and
codefuturist's has it marked experimental, with the client secret and refresh token in its config file. A fork of nikolausm's (LukvonStrom) has it working
for Microsoft, with a code that the person types in the browser (D73): worth reading first. It needs
its own design (tokens in the OS credential store, the refresh flow, Google's and Microsoft's app registration) and
is a candidate for its own backlog, not one item.

## Decisions

D1–D44 are in `PLAN-2.2.md`, `PLAN-2.3.md` and 3.0's plan; they still apply where they say so.

| # | Date | Decision |
|---|---|---|
| D45 | 2026-12-14 | The owner: a 3.1 backlog from nikolausm/imap-mcp-server (MIT; read 2026-12-14; ideas only, no code taken), with the nine items Claude recommended (B75–B83) ("Yes, write the plan"). It is not started before 3.0 is released, and is committed with 3.0's plan when 3.0's branch is cut. The order, the bounds and the defaults above are Claude's, and the owner may change any of them before an item is built. Bulk actions, provider presets, connection reuse, HTML to Markdown, default BCC, file upload, the registry listing and OAuth2 are recorded, not planned. |
| D46 | 2026-12-14 | The owner: review codefuturist/email-mcp (LGPL-3.0; read 2026-12-14; ideas only, no code taken) for more 3.1 enhancements ("Please review https://github.com/codefuturist/email-mcp for additional 3.1 enhancements"). Claude added B84–B89 and Gmail labels to B79. These are Claude's proposals; the owner may drop any before its item is built. `SEND_LIMIT`'s default of 30 an hour in particular is the owner's call. The other ideas are recorded under "Not in 3.1" or not taken, with the reasons. |
| D47 | 2026-12-14 | The owner: review samihalawa/email-smtp-imap-mcp (MIT; read 2026-12-14; ideas only, no code taken) for more 3.1 enhancements ("And another one"). Claude added B90 (send-as aliases), placed before B87. Its release-assurance practices (npm provenance, signed attestations, an SBOM, third-party notices, a TLS lint rule) and its Claude Code plugin's `userConfig` go to 3.0's notes, because 3.0 starts npm publishing and D33's plugin. These are Claude's proposals; the owner may drop any. |
| D72 | 2026-12-28 | The owner: look at nikolausm/imap-mcp-server's latest version (MIT; ideas only, no code taken) for features that are in neither this server nor this plan, then: add the first three ("Lets add the first 3 to 3.1 backlog"). They are B105 (the folders mail can be moved to), B106 (German subject prefixes) and a reason in B88's audit log. The names, bounds and defaults are Claude's, and the owner may change any before an item is built. The DMARC report reader and Outlook's reply format are recorded under "Not in 3.1". |
| D73 | 2026-12-28 | The owner: look through the forks of nikolausm/imap-mcp-server and their pull requests for features (read only; ideas only, no code taken), then: add the four that Claude recommended ("Add all four"). They are B107 (save an email as a file), B108 (copy an email), B109 (folders outside the account's own tree) and B110 (the installer for Claude Desktop). The names, bounds and defaults are Claude's, and the owner may change any before an item is built. |
| D74 | 2026-12-28 | The owner: B76 also reports the spam score that the mail server itself wrote into the email ("Add it"). This server still computes none of its own, looks nothing up, and acts on none. |
| D75 | 2026-12-28 | The owner ("Switch to it", then: "The rules state only do fixes and nits until it returns only nits then round them up for end of version. I think we are wasting a lot of tokens here."): reviews follow the rules of the owner's other project, now in `CONTRIBUTING.md`. One full review by `omp`, whose nits are fixed too; after that only defects and failing checks are fixed; at most five checks of the fixes, then the owner decides; the nits are fixed in one sweep at the end of the version; `pi` reads a version once, after `omp`. The same fix in several versions is reviewed in one of them. A pull request has one comment with the state of its review ("there is way too much noise on them"). Why: 3.0.1 and the 2.x patch releases had about 20 rounds each, and small fixes made after a review caused new faults. This replaces the part of 3.0.1's D69 by which a check had to leave nothing at all to fix; a task's branch is still made only once the one before is approved. |
| D78 | 2026-12-29 | The owner ("Leave them as they are"): 2.3.2, 2.2.1, 2.1.2 and 2.0.2 don't get the fixes of 3.0.2, though the first three have B111 to B114 and 2.0.2 has B111 and B114. SECURITY.md already says that no more releases of those lines are planned; who is affected moves to 3.0.2. |
| D79 | 2026-12-29 | The owner ("Start 3.1"): `backlog-v3.1` is cut from `main` at 3.0.2, and B103 is built first. |
| D80 | 2026-12-29 | The owner ("Keep a list of features that need to be backported"): [BACKPORTS.md](BACKPORTS.md) lists what older versions could get, and what was decided on each. |
| D81 | 2026-12-30 | The owner ("Merge them and delete local and remote branches", then: "Please build the first 3 then stop once they are approved"): #125 and #126 are merged into `backlog-v3.1`; B75, B109 and B76 are built, and work stops when `omp` has approved them. |
| D82 | 2026-12-30 | The owner ("Merge all three", then: "Lets build the next 7"): #127, #128 and #129 are merged into `backlog-v3.1`; B77, B78, B79, B80, B105, B108 and B106 are built, and work stops when `omp` has approved them. |
| D83 | 2026-12-30 | The owner ("Merge all seven", then: "Start B81"): #130 to #136 are merged into `backlog-v3.1`, and B81 is built. |
| D84 | 2026-12-30 | The owner ("Run until the end of the backlog but use the mail servers for testing each task. Also test the ones you have already completed."): every item that is left is built, one after the other, and each item, the merged ones too, is tried on the owner's two mail servers. Only test emails that the test made are changed; a run that sends or deletes for good is still asked for first, and so is each merge. What was tried goes into the item's spec, as passes, failures and counts. |
| D85 | 2026-12-30 | Claude (B82): `download_attachment` is listed without `ATTACHMENT_DIR` too, but only for images, as the plan asks; a setup with none of these settings gets one tool more. `inline` needs `index`. SVG and what isn't an image by its bytes are refused | B82 |
| D86 | 2026-12-30 | Claude (B83): PDFs are read with `unpdf` 3.1.0, pinned (MIT, 2.5 MB, no packages of its own, built from Mozilla's pdf.js, published with provenance), and not `pdfjs-dist` (38 MB). A process of its own reads them, without passwords or files. A text sent as `application/octet-stream`, or a CSV sent as Excel's type, counts by its name | B83 |
| D87 | 2026-12-30 | Claude (B107): the limit on one saved email is `MAX_ATTACHMENT_BYTES`, with no setting of its own. The day in the file's name is the one on which the email arrived, in UTC, not the Date header's, which the sender writes. A saved email is refused, not cut, when it is too large. |
| D88 | 2026-12-30 | Claude (B86): a login that fails is in `check_account`'s result, and not an error of the call, so that one broken account doesn't hide what is known of the rest. `problems` has every fault in words. The connect and the login are one time, since the mail library doesn't tell them apart. |
| D89 | 2026-12-30 | Claude (B84): the unsubscribe addresses are in `get_email` only, since a list of 20 newsletters would carry up to 80,000 characters of them. `hide_automated` still hides an email with `Auto-Submitted: no`, which has no mark: a mail server's search can't tell it apart. |
| D90 | 2026-12-30 | Claude (B85): flowed text, several text parts, and HTML's links, lists and tables were right already, so they only got tests. A bounce's report has a mark of its own: as more of the body (`body_part`) a forward would leave it out. An email in an S/MIME signature isn't encrypted, and `no_text` says so. |
| D91 | 2026-12-30 | Claude (B90): a draft from an address of `SEND_AS` keeps it when `update_draft` gives no `from`, and `send_draft` gives the server that address as the sender, so that refusals go back to it. With `REPLY_FROM_ALIAS`, a reply is from `EMAIL_FROM` when the original went to the account's own address too. The result has `from` only for an account with `SEND_AS`. |
| D92 | 2026-12-30 | Claude (B87): the count is in memory only, also with `IMAP_STATE_DIR`: a file that every copy of the server reads and writes under a lock before each email could itself stop one, for a guard against accidents. It is kept for each sending login. An email whose outcome is unknown counts; one that failed doesn't. |
| D93 | 2026-12-30 | Claude (B88): an error is written by its kind, its code and the setting that it names, and never by its words, which can quote an email or an argument; the plan had asked for the words. The Message-ID is written only for a sent email: for the others it would take one more request, and a sender wrote it. `copy_email` is logged too, and an outcome `unknown` was added for an email that may have been sent. `download_attachment` and `save_email` change nothing in the mailbox and aren't logged. |
| D94 | 2026-12-31 | Claude (B110): the form has no required field, since the accounts file is the other way to give an account and a saved credential the other way to give a password. The settings that few need, `PDF_TEXT` among them, aren't in it: Claude Desktop's own Node.js refuses to start another process, which reading a PDF needs. The file isn't signed in the format's own way, which would need a certificate to buy; GitHub's attestation says where it was built. |
| D95 | 2026-12-31 | Claude (B89): the smoke test makes two folders, since moving and copying need a second one, and at the end deletes both itself when they are empty, which no tool of the server can. Permanent delete stays off, so the test can't delete an email for good. The account's settings that would hide the test's emails or tools from it (`IGNORE_SENDERS`, `MOVE_TARGETS`, `IMAP_TOOLS` and the like) are left out. |
| D96 | 2026-12-31 | The owner ("Release without both"): 3.1.0 is released without `pi`'s review, whose model server was off, and without the installer tried by hand in Claude Desktop. If `pi` reads it later, its defects go into a patch release. |
