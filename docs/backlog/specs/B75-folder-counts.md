# B75: folder counts

**Size:** S. **Decision:** D45. In 3.1. **Base:** `backlog-v3.1` with B103 and B104.

`list_folders` takes `counts` (true or false, default false). With `counts: true` each folder that can be opened has:

- `messages`, how many are in it, and `unseen`, the unread ones; or
- `counts_error`, why there are none. Such a folder never has a 0 in place of the number.

## How

- **`src/lib/folderList.ts`** has the folder list, taken out of `tools/read.ts`. B109 builds on it.
- **In one answer where that is possible.** The plan had one `STATUS` for each folder. A server with `LIST-STATUS` (Gmail and Dovecot) gives all of them in the
  answer to one more `LIST`. For a folder that it leaves out, and on other servers, there is one `STATUS` each, one after another.
- **That second `LIST` is sent by this server itself** (`statusOfAll`), and the list of folders is always the plain one. `imapflow` can ask for both at once, but when
  the server refuses, it asks for each folder without looking at what the server says, and a `NO` fails the whole list. A refusal here means one `STATUS` each.
- **What STATUS says is taken as it is.** An answer without one of the two numbers is no count.
- **A server that asks to wait** isn't asked again in this call: the folders left say so.
- **A lost connection fails the call,** as in every other reading tool. `imapflow` gives it as a plain `false`, like a refusal, so the connection is looked at.
- **Without `counts` nothing changes:** the same listing, the same result. That is one `LIST` on most servers; where the account's folders have a prefix there is another for `INBOX`, and one for each
  namespace of others' folders.
- **Since 3.1.1 each `STATUS` is sent by this server itself too** ([B120](B115-B120-shared-folders.md)).

## Measured

The mock server with 100 folders, on this computer:

| | No delay | 30 ms for each command |
|---|---|---|
| Without `counts` | 0.08 s | 0.09 s |
| `LIST-STATUS` | 0.02 s | 0.07 s |
| One `STATUS` for each folder | 0.8 s | 3.3 s |

## Tests

`test/foldercounts.test.ts`, one test across accounts in `test/multiread.test.ts`, and one on the two real Dovecots in `test/integration/read.test.ts`.

## The review

`omp` read it once at e0d2f9c: three defects and a nit, all real and fixed. All three defects came from leaving `LIST-STATUS` to `imapflow`:

1. When the server refused it with `BAD`, or gave no counts, `imapflow` asked for each folder, also after the server had asked to wait; and a refused folder was asked for twice.
2. When the server refused it with `NO`, the whole call failed.
3. An answer without one of the numbers was thrown away and the folder asked for again.

The nit: some documents left out the folders that can't be opened or counted.

## Tried on the owner's mail servers

Read-only, on Gmail and on a cPanel web host, 2026-12-30.

- Every folder is listed, and its counts are those that the server gives when asked for each: 11 of 11 in 1.4 s, and 8 of 8 in 0.2 s.
