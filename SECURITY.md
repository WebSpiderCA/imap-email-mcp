# Security

This server holds your email password, reads text written by strangers and can send mail as you. The
[threat model](docs/architecture.md#threat-model) says what it protects, from whom, which test shows it, and
[what is not covered](docs/architecture.md#what-is-not-covered). The
[guide's page on security](docs/guide/security.md) says how to set it up safely.

## Supported versions

Only the newest release gets security fixes. A fix is made in the next release, not added to an older one. There was one
exception: 2.3.2, 2.2.1, 2.1.2 and 2.0.2 have the fixes of 3.0.1 that apply to them. No more are planned for those lines.

| Version         | Security fixes                         |
| --------------- | -------------------------------------- |
| 3.1.x           | Yes, until a newer version is released |
| 3.0.x and older | No: update                             |

Since 3.0 the server needs Node.js 22.18 or later, and an MCP client's configuration that runs a clone must name the new entry point: see
[the changelog](CHANGELOG.md).

This project isn't on npm yet. The npm package `imap-email-mcp`, without a scope, is the original project, not this one. Report a problem in it to
[its author](https://github.com/jdickey1/imap-email-mcp), and here too if this server has it.

## Reporting a vulnerability

**Report it privately, not in a pull request:**
[open a private report](https://github.com/WebSpiderCA/imap-email-mcp/security/advisories/new), or choose "Report a
vulnerability" on this repository's Security tab. You need a GitHub account. Only you and the maintainers can read it.

Please say:

- the version or commit, the operating system, and the settings that matter;
- what an attacker needs, and what they gain;
- the steps to see it, best against a test mailbox or the mock servers in [`test/`](test).

**Leave out passwords, and other people's mail.** A made-up message that shows the problem is enough.

## What happens next

1. The report is checked against the code. You may be asked for more, in the same private thread.
2. If it is a vulnerability, it is fixed, with a test that fails without the fix.
3. The fix is released, and the [changelog](CHANGELOG.md) says what was wrong and which versions had it. You are named if
   you wish.
4. If it isn't, you are told why.

There is no bounty and no promised time. Please keep the problem private until the fix is released.

## What counts

Anything that breaks what the [threat model](docs/architecture.md#threat-model) says is protected, with the safety settings as
they are by default or as documented. For example:

- an email, an attachment or a mail server's answer makes the server itself read or write a file outside the folders set up for
  it, run a program, or send a message;
- a tool call sends or deletes for good while the setting for it is off, or changes messages other than those it named;
- a password reaches a tool's result, an error, the log, or a mail server it isn't for;
- the password or a message is sent before the connection is encrypted and the certificate checked;
- one account's call uses another account's mailbox, password or folder.

## What doesn't

- **A safety setting that was turned off, or on:** plain text with `IMAP_REQUIRE_TLS=false`, an unchecked certificate with
  `IMAP_TLS_REJECT_UNAUTHORIZED=false`, a message sent by a tool that `ALLOW_SEND` allows, email text in a log with
  `IMAP_LOG_CONTENT=true`.
- **An assistant that follows an email's instructions with tools you turned on.** The server can't tell your wish from an
  email's. A way to do it that gets past one of the server's own refusals does count.
- **Someone who can already change your settings or files, or run programs as you.**
- **A known vulnerability in a dependency that this server doesn't reach.** A pull request that updates it is welcome.
- What the threat model lists as [not covered](docs/architecture.md#what-is-not-covered). A way to cover it is welcome too.

Not sure? Report it privately.
