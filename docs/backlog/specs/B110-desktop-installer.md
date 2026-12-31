# B110: installer for Claude Desktop

**Size:** M. **Decisions:** D94. In 3.1. **Base:** B88.

## What it does

Each release has `imap-email-mcp-<version>.mcpb`. Claude Desktop opens it, shows a form, and runs the server in it. The server itself is unchanged.

## Step 0: what was found (2026-12-30)

- **The format** is a zip with a `manifest.json`, version 0.3 ([its documentation](https://github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md)). The form is in it. Files are installed by hand: Claude's own list takes no more of them, and there are no automatic updates outside it.
- **Node.js:** Claude Desktop 20.10192.1 on Windows brings 24.24.0. This server needs 22.18. It runs the server in a host process of its own, which refuses to start `process.execPath` again; it takes a `node.exe` in `PATH` for that if there is one.
- **Passwords:** a field marked `sensitive` is kept encrypted by the system's secure storage, by Claude's help (Keychain on macOS, Credential Manager on Windows).
- **How the form's values get to the server:** a field without a value and without a default is given as the text `${user_config.name}`. The values are filled in with JavaScript's `replace`, which takes `$$` and `$&` in a password for signs of its own. The server can't see that, so the guide says it.

## How

- **`installer/manifest.json`** is the form. Each field has a default, and the version is put in by the build.
- **`installer/start.js`** takes out fields that weren't filled in, and with an accounts file also the switches that nobody touched: each would count as a second way to give an account.
- **`scripts/build-installer.js`** puts the packed server and the packages of `package-lock.json` in a zip, from the `node_modules` that `npm ci` made. No new package: Node.js has all that a zip needs. The same input gives the same bytes. Types and source maps are left out, which leaves 25 MB, 6 MB packed.
- **`release.yml`** builds it from the tarball, uploads it before it is tried, unpacks it and runs the startup tests on it, then attests it, with the SBOM, and attaches it. The `release` job compares its checksum.

## Tried

- The format's own program (`mcpb validate`, 2.1.2) accepts the manifest, and Windows' own `tar` unpacks the file.
- The form's values as the format's own function gives them: an empty form, one account, sending with and without another SMTP server, an accounts file alone and beside an account.
- On Gmail and a cPanel web host, 2026-12-31: the unpacked server with a form filled in, both by itself and inside the host program of Claude Desktop 20.10192.1 (under Node.js, not Electron). The account's check, a listing, a draft made and moved to Trash, and sending refused: all passed on both.
- **Not yet:** installing it in Claude Desktop itself. That is done by hand before the release.

## Tests

`test/installer.test.ts` has the file, the form and the start; `test/release.test.ts` the checksums and what is released. The workflow's own steps that build, unpack and try the installer are tried by its dry run, on each push that changes them.

## Review

**Full review** (556b06e): approved, with six nits. All are fixed: three sentences that weren't exact (one account, what the list of dependencies is signed for, and what Claude Desktop's Node.js refuses); the dry run also starts when only the form or the start file changes; the test of the installer's files compares every file of each package, where it was content with one; and this file says which tests cover the workflow.

The dry run of the workflow built the installer on GitHub.

**Check 1** (5d4cd65): approved, nothing new. The live test was run again with the installer that GitHub built, and passed on both mail servers.
