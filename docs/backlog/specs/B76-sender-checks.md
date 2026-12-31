# B76: who an email is really from

**Size:** S–M. **Decisions:** D45, D74 (the spam score). In 3.1. **Base:** B109.

`get_email` and each message of `get_thread` say what the receiving mail server found out about the sender:

- `authentication`: `{ server, spf, dkim, dmarc }`, each only when the server gives it; or a text that says why there are none.
- `reply_to_domain_differs` and `unsubscribe_domain_differs`: only when true. The same domain, or one above or below it, doesn't differ.
- `spam`: `{ is_spam, score, threshold, scl }`, only when there is something.

`src/lib/senderChecks.ts` reads the headers and nothing else: no DNS, no verdict of its own.

## Step 0: whose header is it?

A sender can write every one of these headers. Looked at on two real mailboxes, read-only, header names and places only:

| | Gmail | A web host with cPanel |
|---|---|---|
| `Authentication-Results` | On every email, below its own two `Received` lines | On none |
| `X-Spam-*` | None of its own | At the very end of the headers, on most emails, once each |

So the plan's rule, the topmost header, isn't enough: on the web host the topmost `Authentication-Results` can only be a sender's, and a forged `pass` would be shown as
the server's. Nothing in the headers tells the two apart. What is built:

- **Above the first `Received` line** a header is the receiving server's: it puts that line over all that came with the email. This needs no setting.
- **On Gmail** (known by its capability `X-GM-EXT-1`) the `ARC-Authentication-Results` between its two `Received` lines counts, when it names `mx.google.com`. It has the
  same results as Gmail's `Authentication-Results`, which is the last line above the sender's own: a sender's first line that begins with a blank would go on with it.
- **With `AUTHSERV_ID`** the headers with that name above the first `Received` count, or else the topmost one further down, and no other name's. When a higher one can't be
  read, no lower one is looked for. Further down, a sender's first line can go on with it: results that differ are left out, but one that the server didn't give can be
  added. The user's documents say so.
- **`SPAM_HEADERS=true`** (default false; not in the plan) lets the `X-Spam-*` and `SCL` headers count wherever they are. The web host needs it.
- **Anything else** isn't shown, and `authentication` says that it isn't known.

**Microsoft 365** gives no server name in its results, so they aren't shown. That could be added once somebody can try it there.

## Reading them

- A header of over 8,192 characters, or with a quote or comment that isn't closed, isn't read.
- Text in quotes and comments is left out first: a sender chooses the address in `smtp.mailfrom`, and could write `; dmarc=pass` into it.
- When SPF or DMARC is there twice with two results, it is left out. DKIM has one for each signature: `pass` when any passes, but below the first `Received` it is left out
  too.
- Only the results that RFC 8601 names are given, and `hardfail` and `bestguesspass`.
- cPanel's `X-Spam-Score` is ten times the score, so the number comes from `X-Spam-Status`, and from `X-Spam-Score` only without that one.
- A spam header that is there twice with two values isn't given, and with a second `X-Spam-Status`, or a flag that says otherwise, neither verdict nor score.

`get_thread` asks for the headers of the emails that it lists (at most 50), 20 at a time and at most 256 KiB of each, without marking anything read. When the server
refuses, also to open the folder, the conversation comes without them.

`get_draft` doesn't have the fields: a draft is the user's own.

## Tests

`test/senderchecks.test.ts`: most are about whose header is believed.

Tried on the two real mailboxes, read-only, with only counts in the output: on Gmail all 161 emails had results, and on the web host all 110 were `not reported by the
server`, with a spam score on 24 of them once `SPAM_HEADERS` was on. 100 emails took 0.7 seconds on Gmail. No flag changed.

## The review

**Full review by omp** (334b874): six defects and three nits, all real and fixed.

1. An unreadable header of the server's was passed over, and a sender's below it believed.
2. A sender's first line that begins with a blank goes on with Gmail's `Authentication-Results`. Now its ARC copy is read.
3. Thousands of addresses in From and Reply-To took seconds.
4. Quoted addresses, IP addresses and `;` in `mailto:` gave wrong domains.
5. A server that gives all of a very long header made `get_thread` fail.
6. So did a folder that couldn't be opened a second time.

The nits: `previews: false` of `get_thread` still reads headers and now says so; words in the documents; two `X-Spam-Status` headers let cPanel's ten times higher score through.

**First check of the fixes** (898386b): all nine fixed. One new defect of the fixes: an email without a domain in From was said to differ. Fixed, with a test.

**Second check** (7b54f3a): approved.
