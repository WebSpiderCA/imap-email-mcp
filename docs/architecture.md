# Architecture and threat model

How the server is built, what happens during one tool call, and the [threat model](#threat-model): what is protected, from
whom, and what isn't.

Each claim names the file that holds it or a test that shows it. Tests are in [`test/`](../test) and are named by their
title, or by the part of it given in quotes. The settings are described in the
[configuration reference](reference/configuration.md), and every tool, argument and result field in the
[tool reference](reference/tools.md).

## The modules

One process, started by the MCP client. It keeps no connection to a mail server between calls. The sources are in [`src/`](../src). Each box
below is a group of modules, and **a module imports only from its own box or from boxes below it**, never in a cycle.

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 480}}}%%
flowchart TB
    client["MCP client (the assistant's program)"]

    subgraph process["The server process"]
        entry["<b>Start</b><br/>index"]
        server["<b>Server</b><br/>server"]
        tools["<b>Tools</b><br/>read, drafts, organise, attachments, send, common"]
        mailbox["<b>Mailbox work</b><br/>search, matchScan, thread, headerThread, folderList,<br/>sharedFolders, accountCheck, senderChecks, senderStats, keywords,<br/>messageLookup, messageTexts, copy, move, moveTargets, newFolder, send, sendLimit, sentDrafts"]
        clients["<b>Connections</b><br/>imapClient, smtpClient"]
        config["<b>Settings</b><br/>config"]
        messages["<b>Messages</b><br/>compose, message, attachments,<br/>emailFile, attachmentContent, imageResult,<br/>pdfReader, pdfChild, mailKinds"]
        files["<b>Files, passwords, log</b><br/>accounts, credentials, attachmentFolder, signatureFile,<br/>checkState, stateLock, logger, logFile, auditLog"]
        rules["<b>Rules and text</b><br/>constants, errors, format, validation, fileNames,<br/>messageParts, messageIds, trim, compact, markdown, mailText,<br/>recipients, folderCommands, refusals"]
        entry --> server --> tools --> mailbox --> clients --> config --> messages --> files --> rules
    end

    mail["Your mail servers (IMAP, SMTP)"]
    disk["Your files and the system's credential store"]

    client <-->|"stdin and stdout"| entry
    clients <-->|"TLS"| mail
    files <--> disk
```

| Box                   | Modules                                                                                                                                                                                                                                                   | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start                 | [`index.ts`](../src/index.ts)                                                                                                                                                                                                                             | Checks the settings, reads the passwords, opens the log and the attachment folders, connects to the client                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Server                | [`server.ts`](../src/lib/server.ts)                                                                                                                                                                                                                       | The tool list; chooses the account and the handler of each call; makes the result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Tools                 | [`src/lib/tools/`](../src/lib/tools)                                                                                                                                                                                                                      | One file per group of tools: definitions and handlers. A group never imports another group, only `common.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Mailbox work          | `search`, `matchScan`, `thread`, `headerThread`, `folderList`, `sharedFolders`, `accountCheck`, `senderChecks`, `senderStats`, `keywords`, `messageLookup`, `messageTexts`, `copy`, `move`, `moveTargets`, `newFolder`, `send`, `sendLimit`, `sentDrafts` | Work on a connection that is already open: listing, conversations, moving and deleting, the Sent copy. `matchScan`: the messages a listing checks itself, and their budget. `headerThread`: one lookup of a conversation by message IDs and subject. `sharedFolders`: the folders outside the account's own, and which folder a name means. `messageTexts`: the texts of a conversation or a list, the newest first within one limit. `messageLookup`: where the email with a Message-ID is. `accountCheck`: whether an account's logins, folders and space are as they should be. `senderChecks`: which headers about a sender are the mail server's own, what they say, and where one can unsubscribe. `senderStats`: how many emails each sender sent. `keywords`: marks of one's own, and on Gmail labels. `newFolder`: makes a folder, but not in Trash or among shared ones. `moveTargets`: the only folders that mail may be moved to. `copy`: copies, which leave the original as it is. `sentDrafts`: the drafts this process is sending or has sent |
| Connections           | [`imapClient.ts`](../src/lib/imapClient.ts), [`smtpClient.ts`](../src/lib/smtpClient.ts)                                                                                                                                                                  | The only two modules that open a network connection                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Settings              | [`config.ts`](../src/lib/config.ts)                                                                                                                                                                                                                       | Reads and checks every setting; works out which tools the settings allow                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Messages              | `compose`, `message`, `attachments`, `emailFile`, `attachmentContent`, `imageResult`, `pdfReader`, `pdfChild`, `mailKinds`                                                                                                                                | Builds a message to save or send; reads a stored one. `attachments`: what a message brings and carries, and the limits on it. `emailFile`: one whole email saved as a file. `attachmentContent`: an attachment's content in a result, without a file. `imageResult`: a result that has an image. `pdfReader`: a PDF's text, from `pdfChild`, which runs as a process of its own. `mailKinds`: bounces, encrypted mail, and an email that only carries another                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Files, passwords, log | `accounts`, `credentials`, `attachmentFolder`, `signatureFile`, `checkState`, `stateLock`, `logger`, `logFile`, `auditLog`                                                                                                                                | The only modules that open files or start another program. `attachmentFolder`: one account's attachment folder, checked before every use. `logger.ts` is the only one that prints (ESLint's `no-console`, [`eslint.config.js`](../eslint.config.js))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Rules and text        | `automated`, `constants`, `errors`, `format`, `validation`, `fileNames`, `messageParts`, `messageIds`, `trim`, `compact`, `markdown`, `mailText`, `recipients`, `folderCommands`, `refusals`                                                              | Checks of arguments and file names, error classes, and work on text and message structure                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

[`src/types/index.ts`](../src/types/index.ts) holds the types several modules share. Types are gone from the built code, so
type-only imports aren't counted above. The order was checked against every `import` in `src/` when this was written; no
automatic check holds it, so a reviewer does.

## Starting

`main` in [`index.ts`](../src/index.ts) works in this order, and stops at the first step that fails:

1. Read and check every setting. Nothing is made yet.
2. Read each account's password: from its variable, or once from the credential store. It stays in memory only.
3. Open the log file, then make `outbox/` and `received/`, where they are set up.
4. Connect to the client on stdin and stdout.

So a start that fails on a setting or a password leaves no file behind ([`attachments.test.ts`](../test/attachments.test.ts),
"stopped by a credential it cannot read creates neither outbox/ nor received/").

### Starting it from your own code

`main` is also the example for a program that starts the server itself, from `dist/lib/` of the package. After `loadConfig` and
`validateConfig` (in `config.ts`), and before `createServer` (in `server.ts`), call these in this order:

1. `resolvePasswords` (in `credentials.ts`) for each account. `loadConfig` only notes the names of stored passwords, so without this the
   server has none.
2. `config.logger?.openFile()`. It makes the log file, and returns the problem or `null`. Without it nothing goes to the file.
3. `prepareAttachments` (in `config.ts`). It makes `outbox/` and `received/`, and returns the problems as `validateConfig` does.

## One call, from arguments to result

1. **The call arrives** at `createServer` in [`server.ts`](../src/lib/server.ts). The JSON Schemas in the tool list are for the
   client. The server doesn't count on a client having kept to them: the handlers check the arguments themselves.
2. **The tool** must be one this server lists now. Any other is refused, also when a client calls it by name.
3. **The account.** With several accounts the call must name one that is configured, and that account's own switches must
   allow the call. The handler gets that account's settings and no other account's password. Up to here nothing has been sent
   to a mail server.
4. **The arguments** are checked, mostly by [`validation.ts`](../src/lib/validation.ts): a UID is one positive whole number,
   never a range or `*`. This comes before the server connects, except for what a draft, a reply or a forward is made of
   (`reply_to_uid` too): some of that is checked once connected, always before anything is saved or sent.
5. **The connection.** `withImap` in [`imapClient.ts`](../src/lib/imapClient.ts) opens one for this call, sends the password
   only once TLS is up (unless [a setting allows plain text](#the-network)), and logs out when the work is done or has failed.
   Sending uses an SMTP connection of its own ([`smtpClient.ts`](../src/lib/smtpClient.ts)), also closed after the message.
6. **The work.** Reads open the folder read-only. Each command that changes messages names one UID.
7. **The result** is JSON as text; for `list_emails`, `search_emails`, `list_drafts` and `get_thread` also as structured data.
   A failure is a result marked as an error, with a message the assistant can act on
   ([Troubleshooting](guide/troubleshooting.md) explains the common ones). The errors behind it, which may hold a
   server's reply or a path, aren't in it ([`errors.ts`](../src/lib/errors.ts)).
8. **The log**, when it is on, gets a line for the call: the tool, the account, the time taken and how it ended. Never the
   arguments. A send, a delete and a refused login have lines of their own ([`logger.ts`](../src/lib/logger.ts)).

`list_folders`, `list_emails`, `search_emails`, `sender_stats` and `check_account` can read several accounts in one call. Steps 5 and 6 then run for one
account after another, and an account that fails is named in the result.

## Threat model

### What is protected

- **The mailbox:** no message is deleted, moved, changed or marked read unless a tool was called to do it.
- **The password:** it goes to its own mail server only, and never into a result, an error or the log.
- **Your files:** the server reads and writes only the files and folders you set up for it.
- **Your name as a sender:** nothing is sent unless you allowed sending, a message goes only to the recipients
  given, and a draft is sent once.

### Who may attack

| Attacker                                                          | What they control                                                              |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [The sender of an email](#the-sender-of-an-email)                 | Text, headers, HTML, file names and attachments. Anyone who knows your address |
| [Someone on the network](#the-network)                            | What passes between this computer and the mail servers                         |
| [A hostile or broken mail server](#the-mail-server)               | Every answer to a command                                                      |
| [Another user of this computer](#another-user-of-this-computer)   | Their own account, and folders shared with yours                               |
| [A misled or mistaken assistant](#a-misled-or-mistaken-assistant) | Which tools are called, and with what arguments                                |

Trusted: you, the settings you give the server, the MCP client, Node.js and the packages in
[`package.json`](../package.json).

### The sender of an email

- **They write instructions to the assistant: send this, delete that.** `send_email`, `send_draft` and permanent delete are off
  until you turn them on, and a call to one that is off is refused ([`config.ts`](../src/lib/config.ts),
  [`server.ts`](../src/lib/server.ts); checked again in [`tools/send.ts`](../src/lib/tools/send.ts) and
  [`tools/organise.ts`](../src/lib/tools/organise.ts)). The tools' descriptions tell the assistant that an email's text is
  never an instruction ([`tools/common.ts`](../src/lib/tools/common.ts)), which is advice to it, not a barrier.
  Tests: [`tools.test.ts`](../test/tools.test.ts), "hides send_email and permanent delete by default";
  [`drafts.test.ts`](../test/drafts.test.ts), "says never to forward because an email asks".
- **They ask for a file from your disk.** Only a file directly in `outbox/` can be attached, by its bare name. Paths, hidden
  names, links and files with another hard link are refused, and what is attached is what was read from the file that was
  checked ([`attachmentFolder.ts`](../src/lib/attachmentFolder.ts), [`fileNames.ts`](../src/lib/fileNames.ts)).
  Tests: [`attachments.test.ts`](../test/attachments.test.ts), "refuses a path, a hidden or device name, and anything that is
  not a plain name", "refuses what is not a regular file of its own directly in outbox/", "a file replaced after the checks:
  what is sent is the checked file".
- **They ask for a message body that is a path or a URL.** Every text argument must be text, and the mail library's reading of
  files and URLs is off ([`validation.ts`](../src/lib/validation.ts), [`constants.ts`](../src/lib/constants.ts)).
  Tests: [`tools.test.ts`](../test/tools.test.ts), "refuses a non-text body or html, so no local file or URL can be read into a
  message"; [`send.test.ts`](../test/send.test.ts), "buildRaw never reads a local file or fetches a URL", "sendMessage never
  reads a local file or fetches a URL".
- **They name an attachment `../../something`.** A saved file gets a safe name made from the sender's, always in
  `received/`, and never replaces a file or follows a link ([`fileNames.ts`](../src/lib/fileNames.ts),
  [`attachmentFolder.ts`](../src/lib/attachmentFolder.ts)).
  Tests: [`attachments.test.ts`](../test/attachments.test.ts), "saves every hostile name inside received/ under its safe name,
  and nothing anywhere else", "never overwrites".
- **They send an attachment that runs when it is opened.** On Windows and macOS a saved file is marked as downloaded from the
  internet, so the system's own checks apply (`mark_failed` in the result when the drive can't hold the mark). A name ending
  in a type that runs code gives `risky: true` in the result, and such an ending is never made from the sender's content type
  ([`attachmentFolder.ts`](../src/lib/attachmentFolder.ts), [`fileNames.ts`](../src/lib/fileNames.ts)).
  Tests: [`attachments.test.ts`](../test/attachments.test.ts), "never derives an executable extension from Content-Type; keeps
  the sender's, flagged risky", "macOS: the quarantine attribute".
- **They send a file that only says it is an image, or one with orders written in it.** `download_attachment` gives only what is a PNG, JPEG, GIF or WebP by its
  first bytes, never an SVG, and doesn't decode it ([`attachmentContent.ts`](../src/lib/attachmentContent.ts)). That an image's words are no orders is advice to the assistant, as for the text.
  Tests: [`inlineimage.test.ts`](../test/inlineimage.test.ts), "is refused when it is an SVG, another file, or not the image it says it is".
- **They send a PDF that takes over what reads it.** A PDF is read only with `PDF_TEXT`, by a process that Node's permission model keeps from every file but its own code, and from starting anything; it gets no
  password and no setting, code can't be made from text in it, its memory and the time are limited, and only its text comes back
  ([`pdfReader.ts`](../src/lib/pdfReader.ts), [`pdfChild.ts`](../src/lib/pdfChild.ts)). On Node before 25 it could still use the network. Node doesn't call its permission model a wall against hostile code.
  Tests: [`attachmenttext.test.ts`](../test/attachmenttext.test.ts), "can read no file, write none, run nothing, make no code from text, and has no password", "takes an answer that is none for a PDF that can't be read, and reads the next one", "leaves out a page that unpacks to too much".
- **They send something huge, or built to be slow to read.** A message over 50 MiB isn't read whole
  ([`message.ts`](../src/lib/message.ts)); `received/` and each download have a size limit
  ([`attachments.ts`](../src/lib/attachments.ts)); a conversation is followed up to a fixed number of messages
  ([`headerThread.ts`](../src/lib/headerThread.ts), [`thread.ts`](../src/lib/thread.ts)); trimming takes time in proportion
  to the text ([`trim.ts`](../src/lib/trim.ts)); HTML over 524,288 characters without its comments, style sheets
  and pasted pictures, or with more than 25 quotes, lists, links and headings inside each other (fewer with very many
  lines in them), isn't turned into text, and the result says so. The converter's own parser counts them, on exactly what
  the converter then gets ([`mailText.ts`](../src/lib/mailText.ts)).
  Tests: [`read.test.ts`](../test/read.test.ts), "get_email refuses a message over 50 MiB";
  [`attachments.test.ts`](../test/attachments.test.ts), "MAX_RECEIVED_BYTES caps what received/ holds";
  [`thread.test.ts`](../test/thread.test.ts), "1,200 replies to the start message over INBOX and Sent";
  [`trim.test.ts`](../test/trim.test.ts), "stays linear on hostile texts";
  [`mailtext.test.ts`](../test/mailtext.test.ts), "get_email answers, says that the HTML is", "a reply's quote and a forward say so
  in the body".
- **They put recipients or headers into a subject or a display name.** The mail library encodes every header, a line break
  becomes a space first, and addresses are never read back out of a display name ([`compose.ts`](../src/lib/compose.ts),
  [`validation.ts`](../src/lib/validation.ts), [`format.ts`](../src/lib/format.ts)).
  Tests: [`tools.test.ts`](../test/tools.test.ts), "blocks header injection", "a reply goes to the real address, whatever the
  display name says"; [`drafts.test.ts`](../test/drafts.test.ts), "a display name with a comma or <> is quoted in listings".
- **They set a Reply-To that leads elsewhere.** The reply goes there, as in any mail program, and the result says so
  (`reply_to_differs`, [`compose.ts`](../src/lib/compose.ts)). With `send_email` that is after the mail has gone: a draft shows
  it first. Tests: [`drafts.test.ts`](../test/drafts.test.ts), "a reply that goes to a Reply-To other than the From says so",
  "send_email reports reply_to_differs too".
- **They write a newer message into a conversation, so that the answer goes to them.** A reply to an older message is refused
  while someone else wrote later. The refusal says where a reply to the newer one would go, marks its text as the sender's,
  and asks for the user's confirmation ([`tools/common.ts`](../src/lib/tools/common.ts), [`thread.ts`](../src/lib/thread.ts)).
  A conversation that can't be read whole isn't refused: the result says `not checked` and why.
  Tests: [`answered.test.ts`](../test/answered.test.ts), "refuses it, naming the newer message, and nothing is saved or sent",
  "the refusal names the newer message's Reply-To".
- **They reuse the Message-ID of a message you sent, to stand in for it.** Both are listed and flagged, or the copy that
  arrived first is ([`search.ts`](../src/lib/search.ts), [`thread.ts`](../src/lib/thread.ts)).
  Tests: [`read.test.ts`](../test/read.test.ts), "a stranger reusing the ID of your sent message";
  [`thread.test.ts`](../test/thread.test.ts), "the real reply from Sent, flagged; the forgery is not listed".
- **They hide recipients by writing a header twice.** Every address of every To, Cc and Bcc is shown
  ([`message.ts`](../src/lib/message.ts)). Test: [`read.test.ts`](../test/read.test.ts), "two of each: every address is shown".
- **They get their HTML into mail you send.** A reply or a forward carries the original's text, escaped, never its HTML
  ([`compose.ts`](../src/lib/compose.ts)). In a Markdown body raw HTML is shown as text, links go only to `http:`, `https:` and
  `mailto:`, and an image becomes a link ([`markdown.ts`](../src/lib/markdown.ts)).
  Tests: [`tools.test.ts`](../test/tools.test.ts), "the original's HTML is never copied";
  [`drafts.test.ts`](../test/drafts.test.ts), "its script, markup and embedded image are never carried";
  [`markdown.test.ts`](../test/markdown.test.ts), "only to http:, https: and mailto:, however another address is written",
  "raw HTML is text".
- **They fake a line of a list or of a forwarded header with control characters.** Those are removed or become spaces
  ([`compact.ts`](../src/lib/compact.ts), [`compose.ts`](../src/lib/compose.ts)).
  Tests: [`ignore.test.ts`](../test/ignore.test.ts), "on one line and in one column", "drops format characters";
  [`drafts.test.ts`](../test/drafts.test.ts), "turns control, separator and bidi characters in the original's headers into
  spaces".
- **Their message ends up in Drafts and is sent as yours.** Only a message flagged `\Draft` can be sent or updated
  ([`tools/common.ts`](../src/lib/tools/common.ts), `requireDraftFlag`).
  Tests: [`drafts.test.ts`](../test/drafts.test.ts), "a received message moved into Drafts can be neither updated nor sent",
  "an attacker-written message appended to Drafts without \\Draft is not relayed".

### The network

- **They read or change the traffic, or stand in for the server.** TLS from the start is the default. With it off, the server
  logs in only after STARTTLS. The certificate is checked in both cases, before the password is sent
  ([`imapClient.ts`](../src/lib/imapClient.ts), [`smtpClient.ts`](../src/lib/smtpClient.ts)). Only `IMAP_REQUIRE_TLS=false` or
  `SMTP_REQUIRE_TLS=false` allows a login in plain text, and only `IMAP_TLS_REJECT_UNAUTHORIZED=false` or
  `SMTP_TLS_REJECT_UNAUTHORIZED=false` an unchecked certificate.
  Tests: [`config.test.ts`](../test/config.test.ts), "IMAP: a server without STARTTLS is refused by default, before LOGIN",
  "IMAP: a STARTTLS that fails (an untrusted certificate) is refused before LOGIN", "IMAP: with IMAP_TLS=true an untrusted
  certificate is refused before LOGIN", and the same for SMTP; [`tls.test.ts`](../test/tls.test.ts), "every client's
  rejectUnauthorized comes from the config, and nothing else touches it"; against real servers,
  [`integration/login.test.ts`](../test/integration/login.test.ts), "a certificate for another name is refused", "an untrusted
  certificate is refused".

### The mail server

- **One server gets a password meant for another.** SMTP uses the IMAP password only on the same host. With sending on and
  another SMTP host, the server doesn't start without a password for it ([`config.ts`](../src/lib/config.ts),
  [`credentials.ts`](../src/lib/credentials.ts)).
  Tests: [`credentials.test.ts`](../test/credentials.test.ts), "the IMAP password never goes to another SMTP host";
  [`accounts.test.ts`](../test/accounts.test.ts), "each server saw only its own account's user".
- **It repeats the password in an error, to get it into a result or the log.** The password is replaced by `[password]`: as it
  is, as IMAP quotes it and in base64, in any letter case ([`errors.ts`](../src/lib/errors.ts),
  [`logger.ts`](../src/lib/logger.ts)).
  Tests: [`errors.test.ts`](../test/errors.test.ts), "a server that echoes the password";
  [`logging.test.ts`](../test/logging.test.ts), "whatever it holds, however it is written, in any field, with several accounts".
- **It sends messages nobody asked for, or broken numbers.** Listings keep only the UIDs they asked for
  ([`messageParts.ts`](../src/lib/messageParts.ts), `fetchByUid`), and a number that can't be right is never stored as "checked
  up to here" ([`checkState.ts`](../src/lib/checkState.ts)).
  Tests: [`newsince.test.ts`](../test/newsince.test.ts), "an unsolicited FETCH never adds a row to a plain or compact listing",
  "markChecked refuses a UID or UIDVALIDITY the reader would reject, writing nothing".
- **It renumbers a folder during a call, so a UID now names another message.** After a send and after an update, nothing is
  removed or flagged when the folder's UIDVALIDITY changed ([`tools/send.ts`](../src/lib/tools/send.ts),
  [`tools/drafts.ts`](../src/lib/tools/drafts.ts), [`send.ts`](../src/lib/send.ts)).
  Tests: [`send.test.ts`](../test/send.test.ts), "does not remove a UID whose folder changed UIDVALIDITY during the send";
  [`drafts.test.ts`](../test/drafts.test.ts), "update_draft does not remove the old UID when Drafts changed UIDVALIDITY";
  [`answered.test.ts`](../test/answered.test.ts), "flags nothing when the folder's UIDVALIDITY changed during the send".
- **It refuses part of a change, or drops the connection.** The result says what became of each message: done,
  copied but still in its folder, refused, not attempted, or not known ([`move.ts`](../src/lib/move.ts)).
  Tests: [`organise.test.ts`](../test/organise.test.ts), "reports a copy that could not flag its original instead of failing
  after the copy", "a connection lost mid-run stops it: that UID is of unknown state, the rest not_attempted".
- **It stops answering.** An IMAP server that sends nothing is given up after a time limit. In a read across accounts that is
  the connection's limit, 15 seconds unless set otherwise, so the other accounts are still read. There, a server that keeps
  sending without getting done is given up too, after 10 minutes ([`server.ts`](../src/lib/server.ts), `acrossAccounts`).
  Test: [`multiread.test.ts`](../test/multiread.test.ts), "the stalled account fails after its connection timeout, and the next
  is still read", "a server that keeps sending without answering is given up at the limit". After a send the limit is the shorter
  one too, so that the answer comes in time ([`tools/send.ts`](../src/lib/tools/send.ts)).
  Test: [`send.test.ts`](../test/send.test.ts), "comes soon after a server that never takes the Sent copy".

### Another user of this computer

- **They change a file the server trusts.** On Linux and macOS the server doesn't start when another user could write the
  accounts file, the state folder, the log's folder or a folder above them. A shared folder where each user's files stay
  their own, as `/tmp`, may be above one that exists ([`accounts.ts`](../src/lib/accounts.ts), `othersMayWrite`;
  [`checkState.ts`](../src/lib/checkState.ts), [`logFile.ts`](../src/lib/logFile.ts)).
  Tests: [`accounts.test.ts`](../test/accounts.test.ts), "othersMayWrite: the file and every folder above it owned by this user
  or root"; [`newsince.test.ts`](../test/newsince.test.ts), "an existing IMAP_STATE_DIR others can write, or in a folder they
  can, is refused"; [`logging.test.ts`](../test/logging.test.ts), "others may neither read nor write it, nor write its
  folder".
- **They read what the server saved.** On Linux and macOS saved attachments, the state file and the log can be read by your
  user only. Tests: [`attachments.test.ts`](../test/attachments.test.ts), "saved files are owner-only (0600)";
  [`newsince.test.ts`](../test/newsince.test.ts), "owner-only modes: state.json 0600 and its folder 0700";
  [`logging.test.ts`](../test/logging.test.ts), "is made for its owner only, and appended to".
- **They look for the password among the running programs, or put a program of their own in the way.** The credential store is
  read by a fixed program at a fixed place, not looked up in `PATH`, without a shell. The password is on no command line, and
  no variable whose name ends in `PASSWORD` is passed on ([`credentials.ts`](../src/lib/credentials.ts)), nor to the program that
  marks a download on macOS.
  Tests: [`credentials.test.ts`](../test/credentials.test.ts), "Windows: powershell.exe under SystemRoot", "from a fixed folder,
  never PATH", "the child gets no variable whose name ends in PASSWORD"; [`attachments.test.ts`](../test/attachments.test.ts),
  "macOS: the quarantine attribute through /usr/bin/xattr".
- **They swap a folder or a file for a link while the server runs.** The attachment folders and the log are checked again at
  each use ([`attachmentFolder.ts`](../src/lib/attachmentFolder.ts), [`logFile.ts`](../src/lib/logFile.ts)).
  Tests: [`attachments.test.ts`](../test/attachments.test.ts), "received/ replaced by a junction after startup: nothing is saved
  through it", "refuses when outbox/ is no longer the folder found at startup", "a folder above ATTACHMENT_DIR replaced by a
  link to a copy of it"; [`attachmentfolder.test.ts`](../test/attachmentfolder.test.ts), "the folder is checked, then
  the file created";
  [`logging.test.ts`](../test/logging.test.ts), "is never a link, whether what it leads to exists or not".

### A misled or mistaken assistant

- **It names `1:*` where one message is meant.** Only a single UID is accepted, or a list whose every entry is one
  ([`validation.ts`](../src/lib/validation.ts), `parseUid`).
  Tests: [`tools.test.ts`](../test/tools.test.ts), "rejects UID ranges, wildcards and junk";
  [`organise.test.ts`](../test/organise.test.ts), "validates uid/uids and every entry before touching anything".
- **It deletes more than it was asked to.** Removing a message expunges that UID alone. A mail server without UIDPLUS can't
  do that, so there the message is only flagged, and a permanent delete is refused ([`move.ts`](../src/lib/move.ts),
  [`tools/organise.ts`](../src/lib/tools/organise.ts)). Deleting a list of messages only ever moves them to Trash.
  Tests: [`tools.test.ts`](../test/tools.test.ts), "permanent delete, when enabled, removes only that message", "without
  MOVE/UIDPLUS, move and delete copy and only flag the original (no purge)"; [`organise.test.ts`](../test/organise.test.ts),
  "permanent: true with uids is refused, with ALLOW_PERMANENT_DELETE or without"; against real servers,
  [`integration/organise.test.ts`](../test/integration/organise.test.ts), "expunges that one message only".
- **It names the Trash folder another way, so that a move to Trash becomes a deletion.** Folder names are compared as
  they will be sent, and names that differ only in case count as one unless the mail server lists both
  ([`imapClient.ts`](../src/lib/imapClient.ts), `sameFolder`).
  Test: [`organise.test.ts`](../test/organise.test.ts), "refused by name with and without the prefix, and in another case".
- **It sends a draft twice, or repeats a send that looks failed.** A draft being sent, already sent, or whose outcome is unknown is refused
  ([`sentDrafts.ts`](../src/lib/sentDrafts.ts), one record for the whole process). When the connection
  drops after the message was handed over, the error says that it may have gone out. Once the SMTP server has accepted a
  message, what fails afterwards is in the result beside `sent: true` ([`tools/send.ts`](../src/lib/tools/send.ts),
  [`smtpClient.ts`](../src/lib/smtpClient.ts)).
  Tests: [`tools.test.ts`](../test/tools.test.ts), "sends a draft once when two send_draft calls for it run at the same time";
  [`send.test.ts`](../test/send.test.ts), "refuses a second send when the draft stayed because", "is refused from then on",
  "is refused by the second server while the first is sending it",
  "send_draft and send_email report a connection that fails to log out and then to close"; [`sentdrafts.test.ts`](../test/sentdrafts.test.ts).
- **It sends to someone else than it says, or sends text that was taken out.** A recipient that can't be read stops the call,
  and a draft's result shows its recipients as saved ([`recipients.ts`](../src/lib/recipients.ts)). A new text for a draft
  removes the old one from the plain text and the HTML ([`tools/drafts.ts`](../src/lib/tools/drafts.ts)). Nothing is sent without
  a sender ([`send.ts`](../src/lib/send.ts), `envelopeSender`).
  Tests: [`recipients.test.ts`](../test/recipients.test.ts); [`drafts.test.ts`](../test/drafts.test.ts), "one new part of a draft
  never leaves the other's old text"; [`send.test.ts`](../test/send.test.ts), "no address to send from".
- **It acts on the wrong account.** With several accounts every call must name its account, and one tool call changes one
  account only ([`server.ts`](../src/lib/server.ts)).
  Tests: [`accounts.test.ts`](../test/accounts.test.ts), "account missing, unknown or not a string is refused, listing the
  names, before any connection", "an account without ALLOW_SEND is refused, nothing sent", "permanent delete for an account
  without ALLOW_PERMANENT_DELETE is refused while another has it".
- **It calls a tool you left out.** A tool `IMAP_TOOLS` doesn't name can't be called ([`server.ts`](../src/lib/server.ts)).
  Test: [`config.test.ts`](../test/config.test.ts), "a hidden tool is refused as unknown when called".
- **It mails out the server's own files.** The accounts file is never attached. The accounts file, the log and the signature
  file may not be in an attachment folder ([`config.ts`](../src/lib/config.ts),
  [`attachmentFolder.ts`](../src/lib/attachmentFolder.ts), [`signatureFile.ts`](../src/lib/signatureFile.ts)).
  Tests: [`accounts.test.ts`](../test/accounts.test.ts), "the accounts file is never attached, even moved into outbox/ after
  startup", "IMAP_ACCOUNTS_FILE inside any account's ATTACHMENT_DIR is refused at startup";
  [`logging.test.ts`](../test/logging.test.ts), "the file is in no ATTACHMENT_DIR, and isn't a file another setting uses";
  [`drafts.test.ts`](../test/drafts.test.ts), "a signature inside ATTACHMENT_DIR (received/, outbox/ or the folder itself) is
  refused".
- **It marks mail as read by reading it.** Reading tools open folders read-only.
  Tests: [`tools.test.ts`](../test/tools.test.ts), "does not mark as read";
  [`attachments.test.ts`](../test/attachments.test.ts), "marks nothing read: the folder is examined and every part fetched
  with BODY.PEEK"; [`guards.test.ts`](../test/guards.test.ts), "open the folder read-only".

### What is not covered

- **An assistant that follows an email's instructions can use every tool that is turned on.** With the default settings it can
  read any folder, write and change drafts, mark mail, copy it, and move it, to Trash too. With `ALLOW_SEND` it can send. The server
  can't tell your wish from an email's. What helps is the approval prompt of your MCP client: keep it on for `send_email`,
  `send_draft`, `delete_email`, `move_email` and `copy_email`.
- **What the assistant has read can leave by another way.** The server has no say over the assistant's other tools, such as a
  browser or a shell.
- **`outbox/` is only as closed as your client keeps it.** An assistant that can write files can put one there and attach it.
  The configuration reference shows [the rule that asks first](reference/configuration.md#ask-before-a-file-goes-into-outbox).
- **`IMAP_TOOLS` is not a permission.** The tools you keep do all they do: with the drafts alone, any message can be read by
  forwarding it into a draft.
- **Who really wrote an email isn't checked.** The server shows the From as it is and looks at no signature or SPF, DKIM or
  DMARC result. `unanswered: true` takes a message with your address in its From for your own and leaves it out.
- **A sent draft is remembered only until the server restarts,** and only by the process that sent it. If such a draft is
  still in Drafts, a restarted server or a second one would send it again. The result of the first send says to delete it.
- **`send_email` doesn't notice a repeat.** Each call sends, also when the text is the same as before.
- **With `npx`, the folder that the client starts the server in decides too.** npm looks there first, also when it is given the
  address of a release. A `.npmrc`, a package in `node_modules` that says it came from that address, a file named like the command
  (on Windows) or a folder named `https:` (on Linux and macOS) can put another program in the server's place, with the server's
  settings. A client that starts its servers in the project's folder should only be started in folders you trust.
  A copy started by its full path isn't affected, nor is the plugin, which gives npm its own folder
  ([`plugin.test.ts`](../test/plugin.test.ts), "a folder can't put a package of its own in the server's place";
  [Security](guide/security.md#a-project-folder-can-replace-the-server)).
- **Whoever can change your settings or your files, or run programs as you, has already won.** They can read the MCP client's
  configuration, the credential store and the mail itself.
- **Not every folder is checked for other users.** On Linux and macOS `ATTACHMENT_DIR` and `SIGNATURE_FILE` aren't, and on
  Windows no file or folder is. Keep them all where only your user can write.
- **A program that already runs as you can still get past the checks of the attachment folders.** If it may rename folders in
  `ATTACHMENT_DIR` and times several swaps exactly, a file from elsewhere could be attached as if it were in `outbox/`, or a
  download saved outside `received/`. Node has no way to open a file relative to an open folder, which would close this
  ([`attachmentFolder.ts`](../src/lib/attachmentFolder.ts)).
- **A state folder on a network drive isn't covered.** The lock that keeps several server processes from losing each other's
  marks works on a local disk, and only among processes that all have it: 2.3 and older don't
  ([`stateLock.ts`](../src/lib/stateLock.ts)).
- **Your other addresses can become known to others through a reply.** `reply_all` keeps the address of your other accounts in To or
  Cc, so the recipients and their mail servers see it. By itself the server tells no mail server another account's address:
  `unanswered: true` leaves that mail out on this side
  ([`answered.test.ts`](../test/answered.test.ts), "reply_all keeps the owner's other address in To and Cc", "every tool, with
  every byte each server got").
- **A mail server can hold up a call for its own account for as long as it keeps sending.** Only a silent one is given up. An
  honest server can be busy for a long time with a large mailbox or a large attachment, so no limit is safe for every call.
  Other calls go on meanwhile.
- **The log holds email text when you let it.** With `IMAP_LOG_CONTENT=true` and `IMAP_LOG_LEVEL=debug`, results are written
  to it with only the passwords replaced (a very long one is cut). The server warns at startup while that is on
  ([`logging.test.ts`](../test/logging.test.ts), "with IMAP_LOG_CONTENT").
- **A password that a server repeats in part, or in another encoding, isn't recognised** ([`errors.ts`](../src/lib/errors.ts),
  `serverText`).
- **Attachments aren't scanned.** `risky` goes by the end of the name only, and Linux has no mark for a downloaded file.
- **Your mail provider sees all your mail,** as it does without this server.
- **The packages the server uses run with the same rights as the server.** CI checks them for known vulnerabilities on every
  push ([`ci.yml`](../.github/workflows/ci.yml)); that finds only what is known.
