# B75: folder counts

**Size:** S. **Decision:** D45. In 3.1. **Base:** `backlog-v3.1` with B103 and B104.

`list_folders` takes `counts` (true or false, default false). With `counts: true` each folder that can be opened has:

- `messages`, how many are in it, and `unseen`, the unread ones; or
- `counts_error`, why there are none. Such a folder never has a 0 in place of the number.

## How

- **`src/lib/folderList.ts`** has the folder list, taken out of `tools/read.ts`. B109 builds on it.
- **In one answer where that is possible.** The plan had one `STATUS` for each folder. A server with `LIST-STATUS` (Gmail and Dovecot) gives all of them with the
  one `LIST`, which `imapflow` can ask for, so that is used. For a folder that it leaves out, and on other servers, there is one `STATUS` each, one after another.
- **What STATUS says is taken as it is.** An answer without one of the two numbers is no count.
- **A server that asks to wait** isn't asked again in this call: the folders left say so.
- **A lost connection fails the call,** as in every other reading tool. `imapflow` gives it as a plain `false`, like a refusal, so the connection is looked at.
- **Without `counts` nothing changes:** the same one `LIST`, the same result.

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
