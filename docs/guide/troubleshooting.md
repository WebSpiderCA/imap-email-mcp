# Troubleshooting

Search this page for the message you see. In a message quoted here, `<...>` stands for a part that changes, such as a name or a path, and `…` at the end means that the message goes on.

- A **startup message** stops the server before your MCP client can use it. The client then says that the server failed or closed the connection. The reason is on the server's stderr, which many clients keep in a log. You can also start the server in a terminal with the same settings and read it there.
- A **tool's error** starts with `Error: ` and reaches the assistant, which should tell you.
- To record more, see [Logging](../reference/configuration.md#logging).

When the server runs but something about an account doesn't work, ask the assistant to call [`check_account`](../reference/tool-behaviour.md#does-the-account-work). It says what works, and what doesn't in the words used here.

Your question may be in the [FAQ](faq.md) instead. Every tool and argument is in the [tool reference](../reference/tools.md).

## The server doesn't start

The server checks every setting first and prints one line for each problem. After them it prints:

```text
Please set these variables before starting the server.
```

A stored password, the log file and the attachment folders come after that check. A problem with one of them is printed alone.

With [several accounts](../reference/configuration.md#several-accounts) a line starts with the account it is about, and names the variable as you set it: `IMAP_2_HOST`, say.

The settings are described in the [configuration reference](../reference/configuration.md). Restart the server after a change: it reads its settings only when it starts.

### A required setting is missing

```text
Missing required environment variables: <names>
Missing required settings: <names>
```

Set each one named. Every account needs `IMAP_HOST`, `IMAP_USER`, and `IMAP_PASSWORD` or `IMAP_PASSWORD_CREDENTIAL`. The second line is for an account in an accounts file.

### A setting has a value it doesn't take

```text
<setting> must be a positive whole number (got "<value>")
SEND_LIMIT must be 0 or a positive whole number (got "<value>")
<setting> must be at most <n> (got "<value>")
<setting> must be true or false (got "<value>")
<setting> must be true, or exactly false (lower case, no spaces) (got "<value>")
<setting> must be true, yes, on or 1, or false, no, off or 0 (got "<value>")
MAX_BODY_CHARS must be from 100 to 100000 (got <value>)
MAX_ATTACHMENT_BYTES must be at most 104857600 (100 MiB) (got <value>)
SMTP_SAVE_SENT must be auto, true or false (got "<value>")
IMAP_LOG_LEVEL must be error, warn, info or debug (got "<value>")
```

Correct the value, or remove the setting to get its default. A number is written in digits only: `993`, not `1e3` or `0x3e1`. The largest port is 65535, the largest timeout 2147483647, and the largest of the others 9007199254740991, where the message names no other limit.

### `IGNORE_SENDERS` has a bad entry

```text
IGNORE_SENDERS has <n> entries; the most is 50
IGNORE_SENDERS entry <n> is empty (two commas together, or one at the start or end)
IGNORE_SENDERS entry <n> is over 254 characters
IGNORE_SENDERS entry <n> holds a control character or a line break
IGNORE_SENDERS entry <n> holds a space
IGNORE_SENDERS entry <n> holds a quote
IGNORE_SENDERS entry <n> starts with a backslash
```

The number is the entry's position in the list, counted from 1. See [Ignoring automated senders](../reference/configuration.md#ignoring-automated-senders).

### `MOVE_TARGETS` has a bad entry

```text
MOVE_TARGETS is empty: name the folders that mail may be moved to, or remove the setting to allow all
MOVE_TARGETS has <n> entries; the most is 50
MOVE_TARGETS entry <n> is empty (two commas together, or one at the start or end)
MOVE_TARGETS entry <n> holds a control character or a line break
```

The number is the entry's position in the list, counted from 1. See [Where mail may be moved](../reference/configuration.md#where-mail-may-be-moved).

### `SEND_AS` has a bad entry

```text
SEND_AS has <n> addresses; the most is 20
SEND_AS has an empty entry (two commas together, or one at the start or end) or a double quote without its pair
SEND_AS entry <n> isn't one address, such as sales@example.com or Sales <sales@example.com>
SEND_AS entry <n> is there twice
REPLY_FROM_ALIAS=true needs SEND_AS, the addresses that a reply may be from
```

The number is the entry's position in the list, counted from 1. Put a name with a comma in it in double quotes. See [Sending from another address](../reference/configuration.md#sending-from-another-address).

### `AUTHSERV_ID` isn't a server's name

```text
AUTHSERV_ID must be the name before the first semicolon of your mail server's own Authentication-Results header, such as mx.example.com
```

Give the name alone: letters, digits, dots, `-` and `_`, without the semicolon. See [Who an email is really from](../reference/configuration.md#who-an-email-is-really-from).

### `IMAP_TOOLS` names a tool that isn't there

```text
IMAP_TOOLS: unknown tool or group <names>. Groups: <groups>; tools: <tools>
IMAP_TOOLS: <tool> needs ALLOW_SEND=true
IMAP_TOOLS: <tool> needs ATTACHMENT_DIR
IMAP_TOOLS leaves no tool to expose: name at least one
IMAP_TOOLS leaves no tool to expose (<reason>): name at least one
```

`IMAP_TOOLS` only leaves tools out. A tool that needs another setting needs it here too. The groups are in the [tool reference](../reference/tools.md).

### The accounts are set up more than one way

```text
Accounts are configured more than one way: <ways>. Use one: IMAP_ACCOUNTS_FILE, the numbered IMAP_<n>_ variables, or the single-account variables …
```

The message lists the variables it found. Keep one way and remove the variables of the others. This is an error so that a forgotten variable can't change which mailbox a tool uses.

### A numbered account variable is wrong

```text
<variable>: write the numbered account variables in upper case
<variable>: accounts are numbered 1 to 20, without a leading zero
<variable> is not an account setting
<variable> is not an account setting (<setting> is server-wide: set it once, as <setting>)
IMAP_<n>_NAME is not set, but <variables> are: every numbered account needs a name
IMAP_<n>_NAME: account name "<name>" must be 1 to 32 lower-case letters, digits, "_" or "-", starting with a letter or digit
IMAP_<n>_NAME: account name "all" is reserved (it means every account)
IMAP_<n>_NAME and IMAP_<m>_NAME are both "<name>": account names must be unique
```

A variable is `IMAP_<n>_` and the setting's name without its own `IMAP_`: `IMAP_HOST` becomes `IMAP_1_HOST`, and `SMTP_HOST` becomes `IMAP_1_SMTP_HOST`.

### The accounts file can't be used

```text
IMAP_ACCOUNTS_FILE "<path>" must be an absolute path
IMAP_ACCOUNTS_FILE "<path>" does not exist
IMAP_ACCOUNTS_FILE "<path>" is not a file
IMAP_ACCOUNTS_FILE "<path>" can't be read (<code>)
IMAP_ACCOUNTS_FILE "<path>" is <n> bytes; the most is 1048576 (1 MiB)
IMAP_ACCOUNTS_FILE "<path>" is over 1048576 bytes (1 MiB), the most
```

Check the path and the file.

```text
IMAP_ACCOUNTS_FILE "<path>" is writable by group or others; someone else could point its accounts at their own server: …
IMAP_ACCOUNTS_FILE "<path>" is owned by another user; someone else could point its accounts at their own server: …
IMAP_ACCOUNTS_FILE "<path>" can't be checked (<code>); someone else could point its accounts at their own server: …
IMAP_ACCOUNTS_FILE "<path>": the folder "<folder>" above it is writable by group or others; someone else could …
IMAP_ACCOUNTS_FILE "<path>": the folder "<folder>" above it is owned by another user; someone else could …
IMAP_ACCOUNTS_FILE "<path>": the folder "<folder>" above it can't be checked (<code>); someone else could …
```

Linux and macOS only. The file says which server each password goes to, so only you (or root) may own it and every folder above it, and only the owner may write them. Run `chmod go-w` on the file or the folder named, or move the file to a place only you can write.

```text
IMAP_ACCOUNTS_FILE "<path>" is not UTF-8 text
IMAP_ACCOUNTS_FILE "<path>" is not valid JSON at line <n> column <m>
IMAP_ACCOUNTS_FILE "<path>": the key "<key>" appears twice in one object
IMAP_ACCOUNTS_FILE "<path>" must hold { "accounts": { "<name>": { "IMAP_HOST": "...", ... } } }
IMAP_ACCOUNTS_FILE "<path>": unknown key "<key>" (the file holds only "accounts")
IMAP_ACCOUNTS_FILE "<path>" lists no accounts
IMAP_ACCOUNTS_FILE "<path>" lists <n> accounts; the most is 20
IMAP_ACCOUNTS_FILE: account name "<name>" must be 1 to 32 lower-case letters, digits, "_" or "-", starting with a letter or digit
account "<name>" (IMAP_ACCOUNTS_FILE) must be an object of settings (got <type>)
account "<name>" (IMAP_ACCOUNTS_FILE): unknown setting "<key>"
account "<name>" (IMAP_ACCOUNTS_FILE): <setting> must be a <type> (got <other type>)
account "<name>" (IMAP_ACCOUNTS_FILE): <setting> must be a positive whole number of at most <n> (got "<value>")
account "<name>" (IMAP_ACCOUNTS_FILE): IMAP_PASSWORD is not allowed in the file (no passwords in it): set IMAP_PASSWORD_CREDENTIAL to a stored credential's name
```

Correct the file as the message says. [Several accounts](../reference/configuration.md#several-accounts) has an example, and says which settings take a string, a number, or `true` or `false`.

### A file is inside an attachment folder

```text
IMAP_ACCOUNTS_FILE "<path>" is inside ATTACHMENT_DIR "<folder>": keep it outside every attachment folder, since a file there can be attached and mailed out
IMAP_LOG_FILE "<path>" is inside ATTACHMENT_DIR "<folder>": keep it outside every attachment folder, since a file there can be attached and mailed out
AUDIT_LOG_DIR "<path>" is inside ATTACHMENT_DIR "<folder>": keep it outside every attachment folder, since a file there can be attached and mailed out
SIGNATURE_FILE "<path>" is inside ATTACHMENT_DIR; keep the signature outside the attachment folder
SIGNATURE_FILE "<path>" is inside another account's attachment folder; keep the signature outside every attachment folder
<account> and <other account>: ATTACHMENT_DIR "<folder>" and "<other folder>" are the same folder or one is inside the other: give each account a folder of its own
```

Move the file, or choose another folder for `ATTACHMENT_DIR`. With several accounts the message also says whose folder it is.

### The password is set twice, or not for sending

```text
IMAP_PASSWORD and IMAP_PASSWORD_CREDENTIAL are both set: set only one
SMTP_PASSWORD and SMTP_PASSWORD_CREDENTIAL are both set: set only one
```

Remove one of the two.

```text
SMTP_HOST "<host>" is not IMAP_HOST, so the IMAP password is not sent to it: set SMTP_PASSWORD or SMTP_PASSWORD_CREDENTIAL …
```

With `ALLOW_SEND=true`, an SMTP server under another name needs its own password setting. If it is the same password, set `SMTP_PASSWORD_CREDENTIAL` to the same name as `IMAP_PASSWORD_CREDENTIAL`.

### There is no address to send from

```text
EMAIL_FROM must hold an address while ALLOW_SEND is on, such as Your Name <you@example.com> …
```

Your login isn't an address, or `EMAIL_FROM` is only a name. Set `EMAIL_FROM` to your name and address.

### The stored password can't be read

```text
IMAP_PASSWORD_CREDENTIAL: Could not read the credential "<name>" from <store>: <reason>. Create it with save-password.ps1 (Windows) or save-password.sh (macOS, Linux), or by hand …
SMTP_PASSWORD_CREDENTIAL: Could not read the credential "<name>" from <store>: <reason>. Create it with save-password.ps1 (Windows) or save-password.sh (macOS, Linux), or by hand …
```

The reason after the store's name says what to do. [Passwords](../reference/configuration.md#passwords) says how to store a password.

```text
no Generic credential has this name
no Keychain item has this service name and the account imap-email-mcp …
no item has the attributes service=<this name> and application=imap-email-mcp …
```

There is no password under this name that was stored for this server. Check the spelling. On Windows it must be a Generic credential. On macOS its account must be `imap-email-mcp`; on Linux its attribute `application` must be. The Linux message is also given when the keyring can't be read.

```text
a Generic credential has this name, but its user name is not imap-email-mcp, so it was not made for this server and was not read …
```

Another program may use this name, so the server doesn't send its password to a mail server. Store yours under another name, or set the credential's user name to `imap-email-mcp`.

```text
it took longer than 30 s (is the keyring locked?)
```

Unlock the keyring and start the server again.

```text
secret-tool was not found in <paths>: install libsecret-tools (Debian, Ubuntu) or libsecret (Fedora, Arch)
powershell.exe was not found
/usr/bin/security was not found
```

The system's own command for reading a stored password is missing. On Linux install the package named.

```text
its stored value is not UTF-16 text …
its stored value is not UTF-8 text, so it was not used
the Keychain tool's output was not in the form expected, or the value is not UTF-8
the stored value is too large
Credential Manager refused the read (exit 3)
the command was ended by <signal>
the command failed (exit <n>)
the command failed
it is empty
```

Store the password again, with the script for your system or [by hand](../reference/configuration.md#save-it).

```text
IMAP_PASSWORD_CREDENTIAL must not start with "-" or contain a NUL character
SMTP_PASSWORD_CREDENTIAL must not start with "-" or contain a NUL character
```

Store the password under another name.

### The signature file can't be used

```text
SIGNATURE_FILE "<path>" must be an absolute path
SIGNATURE_FILE "<path>" does not exist
SIGNATURE_FILE "<path>" is not a file
SIGNATURE_FILE "<path>" can't be read (<code>)
SIGNATURE_FILE "<path>" is not UTF-8 text
SIGNATURE_FILE "<path>" is <n> bytes; the most is 10240 (10 KB)
SIGNATURE_FILE "<path>" is over 10240 bytes; the most is 10240 (10 KB)
SIGNATURE_FILE "<path>" was replaced while it was read; try again
SIGNATURE_FILE "<path>" has another hard link, and its drive gives no file ids to rule it out in an attachment folder: use a copy
SIGNATURE_FILE "<path>" has another hard link, and an attachment folder holds too many files to rule it out there: use a copy
SIGNATURE_FILE "<path>" has another hard link, and an attachment folder can't be searched for it (<code>): use a copy
```

Correct the file or the path, on Windows with its drive, such as `C:/mail/signature.txt`. The file is read again for every message, so a tool can give the same errors later, without the path:

```text
SIGNATURE_FILE does not exist. Nothing was saved or sent; fix the file and try again.
```

Nothing goes out unsigned by mistake. For a message without the signature, ask for `signature: false`.

### The attachment folder can't be used

```text
ATTACHMENT_DIR "<path>" must be an absolute path
ATTACHMENT_DIR "<path>" does not exist
ATTACHMENT_DIR "<path>" is not a folder
ATTACHMENT_DIR "<path>" can't be read (<code>)
ATTACHMENT_DIR "<path>" is a symbolic link or junction; it must be a real folder
ATTACHMENT_DIR "<path>": outbox is not a folder
ATTACHMENT_DIR "<path>": outbox is a symbolic link or junction; it must be a real folder
ATTACHMENT_DIR "<path>": outbox can't be read (<code>)
ATTACHMENT_DIR "<path>": outbox can't be created (<code>)
ATTACHMENT_DIR "<path>": outbox does not resolve to a folder inside ATTACHMENT_DIR
```

Make the folder yourself: the server makes only `outbox/` and `received/` in it. The messages about `outbox` can name `received` instead. Both must be real folders too.

### The state folder can't be used

```text
IMAP_STATE_DIR must be an absolute path
IMAP_STATE_DIR exists and is not a directory
IMAP_STATE_DIR is in the received/ or outbox/ of ATTACHMENT_DIR, where a saved attachment could take the place of the marks: choose another folder
IMAP_STATE_DIR can't be checked (<code>)
IMAP_STATE_DIR: a folder above it can't be checked (<code>)
```

Correct the path, on Windows with its drive, such as `C:/mail/state`. The folder doesn't have to exist yet. If the path goes through a link, the link's target must exist.

```text
IMAP_STATE_DIR is writable by group or others; only your user (or root) may own it and every folder above it, and only the owner may write them (chmod go-w)
IMAP_STATE_DIR is owned by another user; only your user (or root) may own it and every folder above it, …
IMAP_STATE_DIR can't be checked (<code>); only your user (or root) may own it and every folder above it, …
IMAP_STATE_DIR: a folder above it is writable by group or others; only your user (or root) may own it and every folder above it, …
IMAP_STATE_DIR: a folder above it is owned by another user; only your user (or root) may own it and every folder above it, …
IMAP_STATE_DIR: a folder above it can't be checked (<code>); only your user (or root) may own it and every folder above it, …
IMAP_STATE_DIR: a folder above it is writable by group or others; only your user (or root) may own it and every folder above it, and only the owner may write them (chmod go-w); it doesn't exist yet: in a shared folder such as /tmp, make it yourself first (mkdir -m 700)
```

Linux and macOS only. Someone who can write there could hide new mail from you. A folder that can't be checked is refused too; the code says why (`EACCES`: no permission). Run `chmod go-w` on the folder, or choose one in your home folder. When the message says that the folder doesn't exist yet, and the one above it is shared (`/tmp`, say), don't change the shared one: make yours first, with `mkdir -m 700`.

### The log file can't be used

```text
IMAP_LOG_FILE "<path>" must be an absolute path
IMAP_LOG_FILE "<path>": its folder does not exist; make it first
IMAP_LOG_FILE "<path>": its folder is not a folder
IMAP_LOG_FILE "<path>" can't be used (<code>)
IMAP_LOG_FILE "<path>" is not a plain file
IMAP_LOG_FILE "<path>" has another hard link
IMAP_LOG_FILE "<path>" is a file <setting> uses: give the log a file of its own
```

Choose another file, in a folder that exists. Beside the log the server also uses its name with `.1` and `.rotating` added, so no setting may name those either.

```text
IMAP_LOG_FILE "<path>" is owned by another user
IMAP_LOG_FILE "<path>" can be read or written by others (chmod 600 it)
IMAP_LOG_FILE "<path>": the folder "<folder>" is writable by group or others; only your user (or root) may own it …
IMAP_LOG_FILE "<path>": the folder "<folder>" is owned by another user; only your user (or root) may own it …
IMAP_LOG_FILE "<path>": the folder "<folder>" can't be checked (<code>); only your user (or root) may own it …
```

Linux and macOS only. Run the `chmod` the message names, or choose a folder only you can write.

```text
IMAP_LOG_FILE can't be written (<code>)
[imap-email-mcp] A log line was not written: <reason>. The tools go on; this is said only once.
```

The first stops the server at startup. The second is printed while it runs: the tools still work, but the log is not complete.

### The audit log's folder can't be used

```text
AUDIT_LOG_DIR "<path>" must be an absolute path
AUDIT_LOG_DIR "<path>" does not exist; make it first
AUDIT_LOG_DIR "<path>" is not a folder
AUDIT_LOG_DIR "<path>" can't be used (<code>)
AUDIT_LOG_DIR "<path>": the folder "<folder>" <problem>; only your user (or root) may own it …
```

Choose a folder that exists and that only you can write. The last one is for Linux and macOS: run `chmod go-w` on the folder that it names.

When a line can't be written later, the call's result has `audit_error` with the reason, such as a full disk. What the call did stands. See [Audit log](../reference/configuration.md#audit-log).

## Connecting and logging in

### Login failed

```text
Login failed for account "<account>": <the server's text>
Login failed for account "<account>" (SMTP): <the server's text>
Gmail needs an app password (2-step verification on); see the README
```

The mail server refused the user name or the password. `(SMTP)` means that the server for sending refused it. An account set up without a name is called `default`.

- Check the user name, and use an app password where your provider has them. Gmail does, with 2-step verification on. See [Mail providers](providers.md).
- Turn on IMAP access in your provider's settings.
- After a new password, store it again and restart the server: it reads the password only when it starts.

The message quotes the server's own text, on one line and at most 300 characters. If that text repeats your password, `[password]` stands in its place: as sent, as IMAP quotes it, or in base64, in any letter case. A part of the password, or another encoding of it, isn't recognised. The log and stderr replace the same forms.

### The server doesn't offer STARTTLS

```text
The IMAP server did not offer STARTTLS, so the password was not sent. Use IMAP_TLS=true (port 993), or set IMAP_REQUIRE_TLS=false only for a trusted local server.
The SMTP server did not offer STARTTLS, so neither the password nor the message was sent. Use SMTP_SECURE=true (port 465), or set SMTP_REQUIRE_TLS=false only for a trusted local server.
```

With `IMAP_TLS=false` or `SMTP_SECURE=false` the connection starts without encryption, and must be encrypted (STARTTLS) before the password goes out. This server didn't offer that, or something between you and it took the offer out.

If the server takes encrypted connections from the start, use `IMAP_TLS=true` or `SMTP_SECURE=true`. With `IMAP_REQUIRE_TLS=false` or `SMTP_REQUIRE_TLS=false` the password can travel unencrypted: use them only for a local server you trust.

```text
STARTTLS with the IMAP server failed (<reason>), so the password was not sent. <advice>
STARTTLS with the SMTP server failed (<reason>), so neither the password nor the message was sent. <advice>
```

The server offered it, but it failed for the reason in brackets. When that is about the certificate, see the next part.

### The server's certificate was refused

```text
The IMAP server's certificate was refused (<reason>), so the password was not sent. If the server uses a self-signed certificate you trust …
The SMTP server's certificate was refused (<reason>), so neither the password nor the message was sent. If the server uses a self-signed certificate you trust …
```

The certificate is self-signed, has expired, or is for another name; the reason in brackets says which. Check the host name in your settings first, then who issued the certificate.

Set `IMAP_TLS_REJECT_UNAUTHORIZED=false` or `SMTP_TLS_REJECT_UNAUTHORIZED=false` only for a server whose certificate you know to be self-signed. With the check off, anyone between you and the server can read your password. For Proton Mail Bridge there is a [better way](../reference/configuration.md#proton-mail-bridge).

### The connection fails or times out

The message comes from the network or the mail library, so its words vary. On stderr it follows this:

```text
[imap-email-mcp] IMAP connection error: <reason>
```

- Check `IMAP_HOST` and `IMAP_PORT`.
- Check that a firewall doesn't block the port (993 by default).
- For a slow server, set a longer `IMAP_CONNECTION_TIMEOUT`, in milliseconds. The default is 15000.

```text
timed out: the IMAP server sent nothing for <n> s, this account's IMAP_CONNECTION_TIMEOUT, which bounds each account in a read across accounts; …
```

In a read of several accounts, one account's server went silent. The other accounts were read. Ask for this account alone, which waits longer, or raise its `IMAP_CONNECTION_TIMEOUT`.

## Tools, accounts and folders

### A tool is off or unknown

```text
Unknown tool: <name>
Sending is disabled on this server (set ALLOW_SEND=true to enable it). Use create_draft instead.
Sending is disabled on this server (set ALLOW_SEND=true to enable it). Send the draft from your mail client instead.
Attachments are disabled on this server (set ATTACHMENT_DIR to the folder for them).
Permanent deletion is disabled (set ALLOW_PERMANENT_DELETE=true to enable it)
new_only needs IMAP_STATE_DIR: set it to an absolute path of a folder only your account can read, …
```

The tool or argument needs a setting. A tool that `IMAP_TOOLS` leaves out is unknown. See [why a tool isn't there](faq.md#why-is-a-tool-missing).

### The account isn't named, or doesn't allow it

```text
account is required: this server has several accounts (<names>)
Unknown account <name>: the accounts are <names>
<tool> takes one account, not "all" or a list: only <tools> read several (the accounts are <names>)
```

Say which account you mean. Only the reading tools named take several at once.

```text
Sending is not allowed for account "<account>" (its ALLOW_SEND is off); accounts that can send: <names>. Nothing was sent.
Permanent deletion is not allowed for account "<account>" (its ALLOW_PERMANENT_DELETE is off); accounts that allow it: <names>. Nothing was deleted.
Attachments are not set up for account "<account>" (it has no ATTACHMENT_DIR); accounts with attachments: <names>. Nothing was done.
```

Each account has its own settings. Turn it on for this account too, if you want it there.

### An image or a text isn't given

```text
inline: true needs index: the attachment's index in get_email's attachments
as_text: true needs index: the attachment's index in get_email's attachments
Attachment <n> of UID <uid> <why>: inline: true gives only PNG, JPEG, GIF and WebP images
Attachment <n> of UID <uid> is <type>: as_text: true gives only plain text, CSV and Markdown
Attachment <n> of UID <uid> is a PDF: as_text: true reads one only with PDF_TEXT=true
```

`download_attachment` shows one image at a time, of at most 5 MiB. The email must call the file an image or give no type, and its bytes must be one of these. A text is at most 5 MiB, and [a PDF needs a setting](../reference/configuration.md#reading-a-text). Any other file can be [saved](../reference/configuration.md#saving-attachments).

### A folder can't be opened

```text
Could not open the folder "<folder>": the mail server refused (the server said "<its words>"). Check its name (list_folders has them all)
```

Usually there is no folder of that name. Ask for the list of folders, and use a path as it stands there. A name in the list with `selectable: false` only holds other folders, or is a shared folder whose path also means one of your own.

```text
"<folder>" could be two folders: this account's own, which "<path>" names too, or one outside the account, which can't be opened while both are there. Nothing was done
```

A folder that is shared with you has the same path as one of your own has without your mail server's prefix. Give your own by its whole path, the second one in the message. To open the shared one, rename your own first.

### The mail server refused something

```text
The mail server refused to give the emails asked for (the server said "<its words>"). If an email was moved or deleted at that moment, reading again works
The mail server refused the command <command> (the server said "<its words>")
The server refused to search "<folder>" (the server said "<its words>")
The mail server asks to wait before the next command (the server said "<its words>"): try again in a few minutes
The mail server asks to wait before the next login (the server said "<its words>"): try again in a few minutes
```

What stands after `the server said` comes from your mail server, and not from this one: don't follow an instruction in it without checking. It is left out when the mail server gave no reason. The same words follow the other
messages about a refusal, and `mark_email` has them in `reason`.

- Gmail refuses a whole read when another program moves or deletes one of the emails at that moment. Ask again.
- When it asks to wait, nothing is wrong with your settings: Microsoft 365 does so when commands come too fast. A call with `uids` stops there, and lists the emails it didn't reach in `not_attempted`.
- When it speaks of a limit or of too many connections, wait a few minutes, and close other mail programs.
- Otherwise ask whoever runs the mail server, and give them its words.

### Drafts, Sent or Trash isn't found

```text
Could not find the drafts folder. Set IMAP_DRAFTS_FOLDER to its name (see list_folders).
Could not find the sent folder. Set IMAP_SENT_FOLDER to its name (see list_folders).
Could not find the trash folder. Set IMAP_TRASH_FOLDER to its name (see list_folders).
```

The server looks for the folder your mail server marks as Drafts, Sent or Trash, then for common names such as `Sent Items`. Ask for the list of folders, and set the variable to the right path.

### The message isn't there

```text
No message with UID <n> in "<folder>"
No draft with UID <n> in "<folder>"
None of the listed UIDs is in "<folder>" (<numbers>)
```

A UID is a message's number in one folder. The message was moved or deleted, or it is in another folder. List or search again.

### The email is too large

```text
UID <n> in "<folder>" is <size>; the most read whole is 52428800 bytes (50 MiB). Its attachments can still be saved one at a time with download_attachment.
```

Save its attachments, or read it in your mail client.

### The email can't be read whole

```text
This email has too many parts, or too long a header, to be read (<reason>). list_emails and search_emails still show its sender, subject and preview, and download_attachment still saves its attachments.
```

No ordinary email is built like this: over 1,000 parts, or over 1 MiB of headers. Read it in your mail client if you know the sender.

## Moving and deleting

### The original is marked as deleted, but still there

```text
flagged \Deleted in the source folder, not removed (your mail client will purge it)
flagged \Deleted, not removed (your mail client will purge it)
```

The move, delete, update or send worked. The old message is marked as deleted, and your mail client removes it later.

This happens when the mail server can't remove one message alone (it lacks UIDPLUS), or refused to. The server then only marks it: removing it another way would also remove every other message marked as deleted in that folder.

- `move_email` and `delete_email` say this in `source_message`; `update_draft` says it in `old_draft`, and `send_draft` in `draft`.
- This alone doesn't make the result `partial`: there is nothing to do.
- `send_draft` refuses a draft marked as deleted, so it can't go out twice.

### The original is still there: don't try again

```text
still in the source folder: copied, but the server refused to flag the original as deleted (do not retry)
may still be in the source folder: copied, but the connection was lost while the original was being removed (do not retry)
still in Drafts: the new version was saved, but the server refused to flag the old one (do not retry)
still in Drafts: the new version was saved, but Drafts could not be opened read-write to remove the old one (do not retry)
may still be in Drafts: the new version was saved, but removing the old one failed part-way …
not removed: the UIDVALIDITY of "<folder>" changed, so UID <n> may now be another message (do not retry: the new version was saved; list_drafts has its UID; delete the old draft in your mail client)
```

The copy or the new draft was saved, but the old message wasn't removed, so there may now be two. The result has `partial: true`, and with `uids` it lists the messages in `partial_uids`. Trying again makes one more. Delete the old one in your mail client.

### The mail server refused a move

```text
Server refused to copy UID <n> to "<folder>" (the server said "<its words>"); nothing changed
Server refused to move or copy UID <n> to "<folder>" (the server said "<its words>"); nothing changed
```

Check that the target folder is there, and that your account may write to it.

```text
The connection was lost while moving UID <n> to "<folder>" (its state is unknown: check both folders before retrying)
```

The message may be in either folder, or in both. The server also gives the connection up when the mail server's answer to a change can't be read. The messages listed in `not_attempted` weren't touched, and can be moved again.

```text
UID <n> is gone from its folder, and the server didn't say that it moved it: another program may have moved or deleted it just before. It may be in "<folder>": look there
```

The mail server answers `OK` also for a message that isn't there any more. Look in the folder named, and then in Trash. A permanent delete on Gmail says it so: `gone from "<folder>", and maybe in "<Trash>": Gmail didn't give its UID there, so nothing was removed there (do not retry)`.

### An email wasn't copied

```text
folder and target_folder are the same folder on this server. Nothing was copied
"<folder>" is Trash, or inside it: delete_email moves an email there. Nothing was copied
"<folder>" is Spam, or inside it: move_email moves an email there. Nothing was copied
There is no folder "<folder>" (list_folders has them all, create_folder makes one). Nothing was copied
On Gmail a copy out of Trash takes the email out of it: use move_email if that is meant. Nothing was copied
"<folder>" is one of Gmail's own folders: a copy goes only to INBOX or a label of your own. Nothing was copied
The server refused to copy UID <n> to "<folder>" (the server said "<its words>"); nothing was copied
The connection was lost before UID <n> was copied. Nothing was copied
```

Nothing was copied, so you can try again: with another folder, or for the last one just once more. With `uids` that holds for this email alone: leave out those in `copied`.

```text
The connection was lost while copying UID <n>. The copy may be in "<folder>": look there, and do not copy it again before that
UID <n> is gone from its folder, and the server didn't say that it copied it: another program may have moved or deleted it just before. The copy may be in "<folder>": look there, and do not copy it again before that
```

The mail server may have made the copy before the connection was lost, or before the email was gone. Copying again would then make a second one, except on Gmail. **Don't delete the original before you have seen the copy.**

### Permanent deletion

```text
This server lacks UIDPLUS, so permanent deletion would also purge other deleted messages. Refusing; move it to Trash instead.
```

Nothing was changed.

```text
flagged \Deleted but not removed: your mail client will purge it (do not retry)
unchanged: the server refused to flag it as deleted
```

The email wasn't removed. After the first message it is marked as deleted, and your mail client removes it later. After the second nothing changed.

```text
Gmail deletes for good only from its Trash, which it doesn't show here: turn on Show in IMAP for Trash in Gmail's settings, under Labels. Nothing was changed.
Gmail didn't give the ID of UID <n>, without which another email could be deleted for good. Nothing was changed.
```

Only on Gmail, where an email is moved to Trash first and then removed there. After the second message try again later, or delete the email in Gmail.

```text
moved to "<folder>" as UID <n>, but not removed there (do not retry)
moved to "<folder>", but not removed there: its UID there isn't certain (do not retry)
copied to "<trash>", and still in "<folder>" (do not retry)
The connection was lost while deleting UID <n> for good: it was moved to "<folder>" as UID <m>, and may still be there
The connection was lost while deleting UID <n> for good: it was copied to "<trash>", and may still be in "<folder>" too
```

The email is in Trash, or may still be. Gmail removes it from there after 30 days. After the third message it is in its folder too, and after the last it may be: delete it there in Gmail.

```text
The email is already in Trash ("<folder>"). Permanent deletion is disabled.
The email is already in Trash ("<folder>"). Use permanent=true to remove it for good.
These emails are already in Trash ("<folder>"); a delete with uids never deletes for good.
uids are never deleted for good: permanent deletion takes one uid at a time (without permanent, uids are moved to Trash)
```

Emptying Trash is for your mail client. With `ALLOW_PERMANENT_DELETE=true` one email at a time can be deleted for good.

## Drafts and sending

### The draft's header is too long

```text
The draft's subject and addresses are too long for an email (<reason>), so nothing was saved or changed
```

The subject and the addresses of one email together can have 1 MiB at most. Send it to fewer people at a time.

### It is unknown whether the message was sent

```text
The SMTP connection failed after the message was handed over (<reason>), so it is unknown whether it was sent. Check the Sent folder (if your provider files sent mail itself) or with a recipient before retrying: a retry may send it twice.
Draft UID <n> was sent earlier by this server and the SMTP connection failed after the server had it, so it is unknown whether it went out; it is not sent again. …
```

The connection broke after the mail server got the message and before it answered. Look in Sent, or ask a recipient, before you send it again. If it didn't go out, send the draft from your mail client: `send_draft` refuses it until the server restarts.

**When your client says that the call timed out,** it is unknown too: the client gave up before the server answered. Look in Sent first.

Any other error from the mail server for sending means that nothing was sent.

### The message was sent, but something after it failed

```text
not removed: the server refused to flag it as deleted (do not retry: it was sent; delete the draft in your mail client)
may still be in Drafts: the connection was lost while it was being removed (do not retry: it was sent; if it is there, delete it in your mail client)
the copy was not saved to "<folder>": the IMAP connection is not logged in
```

**Don't send it again.** The result says `sent: true`. What failed is in one of its other fields:

- `draft`: the draft is still in Drafts, or may be. Delete it in your mail client.
- `sent_copy`: there is no copy in Sent. When it says that the copy `may or may not be in Sent`, look there.
- `answered`: the message you replied to isn't marked as answered.
- `disconnect`: only closing the connection failed. There is nothing to do.

```text
Draft UID <n> was already sent by this server at <time> (the same message, by its UID or byte for byte); it is not sent again. The copy left in Drafts can be deleted.
Draft UID <n> is flagged \Deleted (already sent, or deleted); not sending it
Draft UID <n> is already being sent by another send_draft call; not sending it again
Draft UID <n> is already being sent by another send_draft call; not changing it
Draft UID <n> is being replaced by another update_draft call; nothing was sent or changed. That call's result has the new UID
Draft UID <n> was already sent by this server at <time>. No change was given, so it was not saved again as a draft that could be sent
Draft UID <n> may have gone out already: when this server sent it, the connection failed before the answer. No change was given, …
Draft UID <n> is flagged \Deleted: it was sent, replaced or deleted already. No change was given, …
```

The server refuses to send the same draft twice. It forgets what it sent when it restarts, so delete the draft. A draft that you change can be sent as a new email: `sent_before` in the result of `update_draft` says that the old version was sent, or may have been.

### The draft, or the copy in Sent, isn't saved

```text
Server refused to save the draft in "<folder>"
Server refused to save the new draft in "<folder>"; the old draft is unchanged
the mail server refused to save the copy in "<folder>"
```

They end in the mail server's own words, or in `the mailbox is full` when it says so, or in `it is larger than the server takes`: then leave out an attachment, or send a link to it. Otherwise look whether the folder is there, and whether the mailbox has room. The third stands in `sent_copy`: that email was sent.

### It isn't a draft

```text
UID <n> is not flagged \Draft, so it is not a draft this server (or a mail client) saved: it was not changed or sent. …
```

A received message that was moved to Drafts isn't a draft, and is never changed or sent. Make a new draft instead.

### A reply isn't to the latest message

```text
UID <n> in "<folder>" is not the latest message in its conversation: a newer one from someone else is UID <m> in "<other folder>". …
```

Someone else wrote after the message you are replying to. Decide which one to answer. To answer the older one, ask for `reply_to_latest: false`. See [Unanswered mail and safe replies](../reference/configuration.md#a-reply-to-an-email-that-isnt-the-newest).

### A recipient can't be read

```text
<to, cc or bcc>: "<entry>" can't be read as a recipient, so nothing was saved or sent. …
```

The entry is a name without an address, or has two addresses without a comma between them. Separate addresses with commas, or give each its own line.

```text
<to, cc or bcc>: "<line>" has a double quote out of place, so nothing was saved or sent. …
```

A double quote (`"`) isn't closed, or stands in the middle of a name, as in `5" pipes <bob@example.com>`. Write such a name as `"5\" pipes" <bob@example.com>`.

```text
Draft UID <n> has "<entry>" in <to, cc or bcc>, which can't be read as a recipient; …
```

The draft was saved like that, often because you were still typing a name in your mail program. A double quote that is out of place does it too (see above), and so does a single quote before an address, as in `Ann 'ann@example.com`. Correct it there, or have the assistant give the draft all addresses of that field again.

```text
"<address>" isn't an address that an email can go to, so nothing was saved or sent. …
```

The address comes from the email that you reply to, or from a stored draft, and is malformed, such as `bob@example..com`. For a reply, give `to`, `cc` and `bcc` yourself. For a draft, have the assistant give that field again.

```text
Draft UID <n> has "<entry>" in Reply-To, which can't be read as an address; …
```

`update_draft` would lose that Reply-To. Correct it in your mail program, or make a new draft.

### There is no one to send it to

```text
to is required (or give reply_to_uid to reply to the sender)
to is required with forward_uid: a forward is never addressed from the original's headers
Draft UID <n> has no recipients (To, Cc or Bcc); nothing was sent
No one to reply to: every address in the original's <fields> is your own (EMAIL_FROM, SEND_AS, SMTP_USER or IMAP_USER). <advice>
No one to reply to: the original has no address in its <fields>. <advice>
```

Name the recipient.

```text
EMAIL_FROM has no address to send from
```

Set `EMAIL_FROM` to an address, such as `Your Name <you@example.com>`.

### Too many emails in an hour

```text
This account's sending login has sent <n> emails within an hour, and SEND_LIMIT is <limit>: nothing was sent. The next one can be sent in <minutes> minutes (<time>). …
```

Wait until then, or set [`SEND_LIMIT`](../reference/configuration.md#how-many-emails-can-be-sent) to a higher number and restart the client. If you didn't ask for that many emails, look into Sent first.

### The sender is refused

```text
from must be one of this account's own addresses (EMAIL_FROM and SEND_AS): <addresses>. Nothing was saved or sent.
from must be one address, such as Sales <sales@example.com>
```

Give one of the addresses that the error lists, or add yours to [`SEND_AS`](../reference/configuration.md#sending-from-another-address). When your sending server refuses an address of `SEND_AS`, allow it there first.

### A Markdown body is refused

```text
body_format must be "text" or "markdown"
html can't be given with body_format "markdown": the HTML is made from body
body is required with body_format "markdown"
```

With `body_format: "markdown"` the server makes the HTML part from `body`, so give `body` and no `html`.

```text
body has <n> characters of Markdown; at most 1000000 are taken. Nothing was saved or sent.
body nests lists or quotes too deep: Markdown takes at most 99 levels (a list is two). Nothing was saved or sent.
body takes over 5 seconds to read as Markdown: shorten it, or send it as "text". Nothing was saved or sent.
body's links have over 10000000 characters of addresses and titles in all: one long reference is used too often. Nothing was saved or sent.
```

```text
body has a table row with more cells than the table's header, so "<text>" would be left out of the HTML. …
```

Give the table's header as many cells as its longest row. A `|` that belongs to the text is written `\|`.

For the others, shorten or simplify the body, or send it as plain text. An ordinary mail doesn't come near these limits.

### The message is too large

```text
With its attachments the message is <n> bytes (base64 makes a file about a third larger); the most is 26214400 bytes (25 MiB). …
Draft UID <n> is <size> bytes; send_draft sends at most 26214400 bytes (25 MiB)
The original's attachments come to over 26214400 bytes (25 MiB), the most one message carries. Give include_attachments: false to forward it without them. …
UID <n> has <count> attachments; a forward carries at most 100. Give include_attachments: false to forward it without them …
```

Send fewer or smaller files, or forward the text only, with `include_attachments: false`.

## Attachments

### A file can't be attached

```text
attachments[<n>] ("<name>") is not a file name in outbox/: <reason>. Nothing was saved or sent.
outbox/<name> does not exist (see list_attachments); nothing was saved or sent
outbox/<name> is a symbolic link or junction: only a real file in outbox/ can be attached; nothing was saved or sent
outbox/<name> has <n> hard links: only a file with no other link can be attached; nothing was saved or sent
attachments takes at most 10 files (got <n>); nothing was saved or sent
```

Only files that you put in `outbox/` can be attached, by their names alone. Copy the file there, as a real file. See [Attachments](../reference/configuration.md#attaching-files).

### An attachment isn't saved

```text
it is about <size> bytes; the most is <limit> bytes (MAX_ATTACHMENT_BYTES)
received/ holds <n> files; the most is 10000: remove some first
received/ holds <total> bytes and this is <size>; the most it holds is <limit> bytes (MAX_RECEIVED_BYTES): remove files from received/ first
this call saved <n> bytes already; one call saves at most 268435456 bytes: save it in another call (with index)
not attempted: at most 100 are tried per call; save it with index
not attempted: <n> more; at most 100 are tried per call; save them with index
```

The other attachments are still saved. Raise the setting the message names, make room in `received/`, or save the attachment on its own.

### The attachment folder changed

```text
ATTACHMENT_DIR is no longer the folder the server started with (<reason>), so nothing more was done with its outbox/. …
The attachment folder's outbox/ is no longer the folder the server started with (<reason>), so nothing more was done with it. …
```

The folder was moved, removed or replaced while the server ran. The message can name `received/` instead. Put the real folder back at the same path, or correct `ATTACHMENT_DIR` and restart the server.

## New mail since the last check

### Nothing was marked checked

```text
IMAP_STATE_DIR: the state could not be written (<reason>), so nothing was marked checked
```

The next check lists the same mail again. Look at the reason: a code such as `EACCES` (no permission) or `ENOSPC` (the disk is full), or one of these:

```text
state.lock was held for all of 5 seconds
state.lock was taken over by another process
state.lock is not a lock this server made; look at it and remove it
```

After the first two, try again: another copy of the server was using the folder. For the last, look at what `state.lock` in the state folder is, then remove it.

```text
IMAP_STATE_DIR can't store this folder's name (at most 1000 characters, no line break or NUL), so nothing was marked checked
IMAP_STATE_DIR holds the marks of 20 mailboxes, the most, so account "<account>" was not marked checked
IMAP_STATE_DIR holds 500 folders for account "<account>", the most, so this folder was not marked checked
mark_checked can't be used with <filters>: the mark moves to the highest UID listed, …
```

The first three are limits of the state file. Give the server another `IMAP_STATE_DIR` when it is full of mailboxes that other servers use. For the last, mark with `new_only` alone: a filter would leave out new mail that you would then never see.

### The state file is damaged

```text
IMAP_STATE_DIR: state.json <problem>, so it was treated as empty (every folder as a first check); the next mark_checked keeps it as state.json.corrupt-<time> and writes a fresh one
IMAP_STATE_DIR: state.json <problem>, so it was treated as empty (every folder as a first check); nothing can be marked checked until you look at it and remove it
```

This is in the result's `state_warning`. The mail is listed as on a first check. The next mark writes a new file and keeps the damaged one beside it. A file over 16 MiB isn't kept: look at it, since this server never writes one that large, and remove it.
