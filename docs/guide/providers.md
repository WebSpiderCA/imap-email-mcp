# Mail providers

The settings for each provider, for step 2 of [Getting started](getting-started.md#2-get-your-mail-settings). Each part links the provider's own pages, all read on 2026-12-23. Providers change these things, so if a part doesn't match what you see, believe the provider's page.

| Provider                                                       | Does it work?                            |
| -------------------------------------------------------------- | ---------------------------------------- |
| [Outlook.com and Microsoft 365](#outlookcom-and-microsoft-365) | **No**                                   |
| [Gmail](#gmail)                                                | Yes, with an app password                |
| [Fastmail](#fastmail)                                          | Yes, with an app password; not on Basic  |
| [iCloud Mail](#icloud-mail)                                    | Yes, with an app-specific password       |
| [Yahoo Mail](#yahoo-mail)                                      | Yes, if Yahoo offers you an app password |
| [Proton Mail](#proton-mail)                                    | With Proton Mail Bridge, on a paid plan  |
| [Another provider](#another-provider)                          | If it takes IMAP with a password         |

"Yes" rests on what the providers' pages say. No real mailbox was logged in to for this page.

## How to read the settings

Every part has two lists.

**Reading** is all you need to start. Put these settings in your client, beside `IMAP_PASSWORD_CREDENTIAL` from [step 3](getting-started.md#3-save-the-password). A setting that isn't listed keeps its default: port 993, encrypted from the start.

**Sending** is only for when you want the assistant to send email. Add these settings to the first ones. `ALLOW_SEND=true` lets the assistant send email in your name to anyone, and the server doesn't ask you first. Let your client ask you every time.

In the sending lists, `SMTP_PASSWORD_CREDENTIAL` names the same saved password again. That is on purpose: the server never sends your password to a second host unless you say so.

If every email you send then shows up twice in Sent, see [the FAQ](faq.md#why-is-every-sent-message-in-sent-twice).

The lists are written as `NAME=value`. In Claude Code's command, put `-e` before each. In a JSON file, write `"NAME": "value"` with a comma between them, and keep the quotes around numbers, `true` and `false` too.

## Outlook.com and Microsoft 365

**These accounts don't work with this server, and no setting changes that.** Microsoft no longer lets a program log in to IMAP with a password. It wants a sign-in called OAuth 2.0 or "Modern Auth", which this server doesn't have. An app password doesn't help.

- **Microsoft 365** (work or school): this kind of login is off for everyone, and neither your administrator nor Microsoft can turn it on again. Microsoft says that this also stops app passwords in programs like this one. ([Deprecation of Basic authentication in Exchange Online](https://learn.microsoft.com/en-us/exchange/clients-and-mobile-in-exchange-online/deprecation-of-basic-authentication-exchange-online))
- **Outlook.com** (also Hotmail addresses): Microsoft ended it on 16 September 2024, and its settings page says that Outlook.com requires Modern Auth. ([Modern authentication now needed](https://support.microsoft.com/en-us/support/known-issues/modern-authentication-methods-now-needed-to-continue-syncing-outlook-email-in-non-microsoft-email-ap), [POP, IMAP and SMTP settings](https://support.microsoft.com/en-us/office/pop-imap-and-smtp-settings-for-outlook-com-d088b986-291d-42b8-9564-9c414e2aa040)) That settings page still mentions app passwords for some devices. It doesn't say that they work for IMAP.

If you try it anyway, the server starts, and the first tool gives an error such as:

```text
Login failed for account "default": Login is disabled
```

## Gmail

**Before you start:** turn on 2-Step Verification for your Google Account. Then make an app password at [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords). Your normal Google password doesn't work.

**Reading:**

```text
IMAP_HOST=imap.gmail.com
IMAP_USER=you@gmail.com
```

**Sending:**

```text
ALLOW_SEND=true
SMTP_HOST=smtp.gmail.com
SMTP_PASSWORD_CREDENTIAL=imap-email-mcp
```

**Good to know:**

- You may not be offered app passwords when your 2-Step Verification uses only security keys, when you have Advanced Protection, or when the account belongs to a work, school or other organization. For the last, ask your administrator.
- When you change your Google password, Google cancels your app passwords. Make a new one and save it again.
- In a personal account IMAP is always on, so there is nothing to switch.
- Google recommends "Sign in with Google" instead of app passwords. This server can't do that.
- Gmail's labels show up as folders. An email with two labels is in two folders, and also in All Mail.
- Gmail puts sent email in Sent itself, so the server doesn't add a copy.
- `hide_automated` works, but in a large mailbox it checks only as many emails as it needs, the newest first. The result then says how many it checked, not how many there are. See [Ignoring automated senders](../reference/configuration.md#ignoring-automated-senders).

Google's pages: [app passwords](https://support.google.com/accounts/answer/185833), [IMAP in Gmail](https://support.google.com/mail/answer/7126229), [servers and ports](https://developers.google.com/workspace/gmail/imap/imap-smtp), [Workspace accounts](https://knowledge.workspace.google.com/admin/sync/transition-from-less-secure-apps-to-oauth).

## Fastmail

**Before you start:** check your plan. Basic plans have no IMAP and can't make app passwords. On a plan with IMAP, open **Settings**, then **Privacy & Security**. Under **Connected apps & API tokens**, choose **Manage app passwords and access**, then **New app password**. You can limit it to email. Your normal Fastmail password doesn't work.

**Reading:**

```text
IMAP_HOST=imap.fastmail.com
IMAP_USER=you@fastmail.com
```

**Sending:**

```text
ALLOW_SEND=true
SMTP_HOST=smtp.fastmail.com
SMTP_PASSWORD_CREDENTIAL=imap-email-mcp
```

**Good to know:** the user name is the full address you signed up with, including the part after the `@`.

Fastmail's pages: [server names and ports](https://www.fastmail.com/help/articles/1500000278342), [app passwords](https://www.fastmail.com/help/articles/360058752854).

## iCloud Mail

**Before you start:** your Apple Account needs two-factor authentication. Sign in at [account.apple.com](https://account.apple.com/), open **Sign-In and Security**, then **App-Specific Passwords**, and make one.

**Reading:** the user name is the part of your address **before** the `@`. `SMTP_USER` has the whole address, so that your drafts carry the right sender.

```text
IMAP_HOST=imap.mail.me.com
IMAP_USER=you
SMTP_USER=you@icloud.com
```

**Sending:** iCloud uses port 587. `SMTP_SECURE=false` doesn't mean unencrypted: the connection starts plain and is encrypted before the password goes out, and the server stops if that isn't possible.

```text
ALLOW_SEND=true
SMTP_HOST=smtp.mail.me.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_PASSWORD_CREDENTIAL=imap-email-mcp
```

**Good to know:**

- If the login fails with the short user name, Apple says to try the whole address in `IMAP_USER`.
- When you change your Apple Account password, Apple cancels all your app-specific passwords. Make a new one and save it again.

Apple's pages: [iCloud Mail server settings](https://support.apple.com/en-us/102525), [app-specific passwords](https://support.apple.com/en-us/102654).

## Yahoo Mail

**Before you start:** sign in to Yahoo and open your **Account Security** page. Under **External connections**, choose **Create app password**. If the page doesn't offer it, your account can't have one, and Yahoo says that its customer care can't change that. This server then can't read that mailbox. Yahoo advises to use a browser you have signed in with for several days, and not a private window.

**Reading:**

```text
IMAP_HOST=imap.mail.yahoo.com
IMAP_USER=you@yahoo.com
```

**Sending:**

```text
ALLOW_SEND=true
SMTP_HOST=smtp.mail.yahoo.com
SMTP_PASSWORD_CREDENTIAL=imap-email-mcp
```

**Good to know:** an app password keeps working after you change your Yahoo password. To stop it, delete it on the same page.

Yahoo's pages: [IMAP settings](https://help.yahoo.com/kb/SLN4075.html), [app passwords](https://help.yahoo.com/kb/SLN15241.html).

## Proton Mail

Proton lets other programs read your mail only through **Proton Mail Bridge**, its own program that runs on your computer. It needs a paid Proton Mail plan.

**Before you start:**

1. Install [Proton Mail Bridge](https://proton.me/mail/bridge), start it, and sign in to your Proton account there.
2. Choose your account in Bridge and find **Mailbox details**. It shows a user name, a password, two ports and the kind of security. Save **that** password in [step 3](getting-started.md#3-save-the-password), not your Proton password.
3. Bridge makes its own certificate, which your computer doesn't know. In Bridge's advanced settings, use **Export TLS certificates**. You get a certificate and its private key. This server needs only the certificate. Don't give the key to anyone.

**Reading:**

```text
IMAP_HOST=127.0.0.1
IMAP_PORT=1143
IMAP_TLS=false
IMAP_USER=you@proton.me
NODE_EXTRA_CA_CERTS=<the full path of the exported certificate>
```

**Sending:**

```text
ALLOW_SEND=true
SMTP_PORT=1025
SMTP_SECURE=false
```

**Good to know:**

- Compare the ports with what Bridge shows, and use Bridge's if they differ. 1143 and 1025 are the defaults.
- These settings are for the security mode STARTTLS. `IMAP_TLS=false` then doesn't mean unencrypted: the connection is encrypted before the password goes out. If Bridge shows SSL, leave out `IMAP_TLS=false` and `SMTP_SECURE=false`.
- Bridge must be running and signed in whenever the assistant uses your mail.
- On Windows, write each `\` in the certificate's path twice in a JSON file: `C:\\Users\\you\\cert.pem`.
- Reading and sending use the same host here, so the password isn't named a second time.

The configuration reference has more on [Bridge's certificate](../reference/configuration.md#proton-mail-bridge) and [the copy in Sent](../reference/configuration.md#the-copy-in-sent).

Proton's pages: [installing Bridge](https://proton.me/support/protonmail-bridge-install), [what Bridge shows for an account](https://proton.me/support/lumo-code-mcp), [sending without Bridge](https://proton.me/support/smtp-submission), [Bridge needs a paid plan](https://proton.me/support/imap-smtp-and-pop3-setup), [the default ports](https://proton.me/support/port-already-occupied-error), [Bridge's settings](https://proton.me/support/comprehensive-guide-to-bridge-settings), [its certificate](https://proton.me/support/bridge-ssl-connection-issue).

## Another provider

Search your provider's help for "IMAP settings". You are looking for a server name, a port and a kind of security. Look also for the words "app password", and for a switch that turns IMAP on.

**Reading:**

| The provider's page says                        | Set                                       |
| ----------------------------------------------- | ----------------------------------------- |
| Port 993, or SSL/TLS                            | Only `IMAP_HOST` and `IMAP_USER`          |
| Port 143, or STARTTLS                           | Also `IMAP_PORT=143` and `IMAP_TLS=false` |
| Only "OAuth", "Modern Auth" or "Sign in with …" | Nothing: this server can't log in there   |

**Sending:** set `ALLOW_SEND=true`, and `SMTP_HOST` when the sending server has another name. In that case also set `SMTP_PASSWORD_CREDENTIAL=imap-email-mcp`.

| The provider's page says | Set                                          |
| ------------------------ | -------------------------------------------- |
| Port 465, or SSL/TLS     | Nothing more                                 |
| Port 587, or STARTTLS    | Also `SMTP_PORT=587` and `SMTP_SECURE=false` |

With `IMAP_TLS=false` or `SMTP_SECURE=false` the server still insists on encryption: it stops before it sends the password if the mail server doesn't offer STARTTLS.

The configuration reference has the settings for [163.com](../reference/configuration.md#provider-settings).
