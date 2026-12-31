# Saving tokens

An AI model reads and writes text in small pieces, called tokens. In English, a token is roughly three to four characters. A model can hold only so many of them in one conversation, and they are often what you pay for, or what uses up your plan. So the less your assistant reads from your mailbox, the more you can ask.

This page says what takes the most, how to make it less, and what you lose by it.

## The short version

| Do this                                                               | What you lose                                                             |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Ask for few emails: "the 10 newest", "unread ones since Monday"       | Nothing, if you ask for more when you need them                           |
| [Turn off the tools you don't use](#the-list-of-tools)                | The assistant can't do the rest until you change the setting              |
| [Ask for compact lists](#lists-of-emails) when there are many emails  | Half of each preview, and who else got the email                          |
| [Have long emails trimmed](#conversations-and-long-emails)            | Quoted text and signatures, and now and then a line that the sender wrote |
| Leave out newsletters and automatic mail, with `hide_automated: true` | Emails that you may have wanted. The result says how many were left out   |

You don't have to remember this for each question. [Texts for the AI](for-the-ai.md#reading-less) has a short text that tells the assistant to read little.

## The list of tools

Before the assistant can use a tool, your client gives it the tool's name and description. Many clients do that for every tool, with every request, also when you don't ask about email.

| Tools                                        | How many | Characters | Tokens, about |
| -------------------------------------------- | -------- | ---------- | ------------- |
| Reading only                                 | 7        | 34,875     | 8,720         |
| Drafts only                                  | 4        | 10,779     | 2,690         |
| Moving, marking and deleting only            | 5        | 9,040      | 2,260         |
| Attachments only                             | 3        | 5,451      | 1,360         |
| Sending only                                 | 2        | 8,677      | 2,170         |
| Reading, and writing new drafts              | 8        | 40,274     | 10,070        |
| The usual tools, with none of these settings | 17       | 56,555     | 14,140        |
| The usual tools and sending                  | 19       | 65,221     | 16,310        |
| Everything on                                | 21       | 75,840     | 18,960        |

**To make it less,** set `IMAP_TOOLS` in your client. For example, `read` leaves only the reading tools. `read,create_draft` also lets the assistant write a new draft. The configuration reference has [the names you can use](../reference/configuration.md#fewer-tools-fewer-tokens). Restart the client after the change.

**What you lose:** the assistant can't use the other tools. With `read`, it can't write a draft or move an email until you change the setting back.

`IMAP_TOOLS` is for saving, and also right for [a job that runs without you](security.md#jobs-that-run-without-you). But the tools that stay can do all they usually do. What `ALLOW_SEND` and the other switches open is on the [Security](security.md#what-each-setting-opens) page.

**In Claude Code you gain less.** It gives the model only the names of the tools at first, and the description of a tool when it is needed. That is how it starts out: you can turn it off, and a few setups don't have it. This follows [Claude Code's page on MCP](https://code.claude.com/docs/en/mcp#scale-with-mcp-tool-search) (read 2026-12-24). For another client, look in its help.

## Lists of emails

A list has 20 emails, unless you ask for another number. For each it gives the sender, the subject, the date, some marks, and a preview of up to 160 characters.

| A list of 20 emails | Characters | Tokens, about | Second copy, characters |
| ------------------- | ---------- | ------------- | ----------------------- |
| As it is            | 9,962      | 2,490         | 7,986                   |
| `previews: false`   | 6,377      | 1,590         | 4,561                   |
| `format: "compact"` | 3,804      | 950           | 3,647                   |
| Both                | 2,129      | 530           | 1,977                   |

[The second copy](#the-second-copy) is explained below.

**To make it less,** add it to your question: "Use the compact format", or "without previews". The assistant then sets `format: "compact"` or `previews: false`.

**What you lose:**

- With `format: "compact"`, each email is one line. The preview stops after 80 characters. The line doesn't say who the email was sent to.
- With `previews: false`, the assistant sees only who wrote, when, and the subject. That is enough to count or to clean up. To know what an email wants, it must open it, which can cost more than the preview did.

Fewer emails save more than a shorter form. The list grows with every email in it.

## Conversations and long emails

Most replies have the whole conversation quoted below them. In a conversation of ten emails, the first one can be there ten times.

| A conversation of 10 emails                   | Characters | Tokens, about | Second copy, characters |
| --------------------------------------------- | ---------- | ------------- | ----------------------- |
| The conversation, whole texts (`trim: false`) | 27,723     | 6,930         | 26,373                  |
| The conversation, trimmed                     | 9,731      | 2,430         | 7,973                   |
| Its newest email, whole                       | 4,544      | 1,140         | none                    |
| Its newest email, `trim: true`                | 642        | 160           | none                    |

The whole texts would be longer still. The texts in one answer may have 20,000 characters together (`MAX_BODY_CHARS`), and here that was reached: the two oldest emails came without their text, and the third was cut. Trimmed, all ten were there in full.

**To make it less:**

- For a conversation, say "read the whole conversation in one go". The assistant then uses `get_thread` with `include_text: true`, which trims the texts by itself.
- For several emails, such as all of today's, say "read them in one go". The assistant then uses `list_emails` or `search_emails` with `include_text: true`, which trims the texts too. With `previews: false` it doesn't get the start of each text twice.
- For one email, say "trimmed". The assistant then uses `get_email` with `trim: true`. Without that, it gets the whole text.

**What you lose:** the quoted text, the signature, and lines such as "Sent from my iPhone". The result says how many characters were cut. Sometimes that is something the sender wrote: a short line below "Thanks," goes with the signature. A sender can also make their own text look like a quote. So before you rely on the exact words, let the assistant read the email again without `trim`.

It knows only the English forms. In an email from a mail program in another language, "On … wrote:" looks different, and more of the text stays. The configuration reference has [all the rules](../reference/configuration.md#what-is-cut).

## The second copy

Four tools give their result twice in one answer: `list_emails`, `search_emails`, `list_drafts` and `get_thread`. One copy is text. The other has the same content in a form that programs can read more easily. The last column in the tables is the size of that second copy.

**What the model gets is up to your client.** If it passes on both copies, add the two numbers. If it passes on only one, count only that one. Your client's help may say which it does.

The server has no setting for this. The ways above make both copies smaller.

## How this was measured

The numbers come from a script in the server's code:

```bash
npm run docs:sizes
```

They are for version 3.1.0 of the server, measured on 2026-12-31. The mailbox was a made-up one on the same computer, with 20 ordinary emails of three short lines and a conversation of ten.

- **Characters** are counted. The list of tools is counted as the server sends it, and your client may pass on less than that.
- **Tokens are an estimate:** the characters divided by four. Each model counts in its own way, so the real number can differ a good deal.
- **Your own mail gives other numbers.** For example, trimming does little for an email that has no quoted text.

To run it yourself, you need a copy of the code: see [Contributing](../../CONTRIBUTING.md#setting-up).
