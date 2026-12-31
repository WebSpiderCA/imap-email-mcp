# Checking a release

How to see that the release you run was built from this project's code. You don't need this page to use the server.

These checks say **where a release was built, not that its code is safe**. For that, [have the code reviewed](../../README.md#trust-but-verify).

## Verify a release

From 3.0.0 on, GitHub Actions builds, tests and packs each release once, from its tag ([`release.yml`](../../.github/workflows/release.yml)). The [GitHub Release](https://github.com/WebSpiderCA/imap-email-mcp/releases) holds that file, a tarball, and a list of its dependencies: an SBOM, in the SPDX format. From 3.1.0 on it also has the installer for Claude Desktop, a `.mcpb` file, made in the same run from that tarball and the dependencies in the list. The lines in this guide start the server from that same tarball. It isn't on npm yet.

GitHub signs a statement of which workflow built the tarball, and from which tag. To check it, use the [GitHub CLI](https://cli.github.com/):

```bash
gh release download v3.1.0 -R WebSpiderCA/imap-email-mcp
gh attestation verify webspiderca-imap-email-mcp-3.1.0.tgz -R WebSpiderCA/imap-email-mcp --signer-workflow WebSpiderCA/imap-email-mcp/.github/workflows/release.yml --source-ref refs/tags/v3.1.0
```

- **The installer** is signed in the same way: give the second command the name of the `.mcpb` file. The file is a zip, so you can look into it with any program that opens those.
- **The list of dependencies** is signed as a statement about the tarball and, from 3.1.0 on, the installer too. The second command, with the name of either, checks it when you add `--predicate-type https://spdx.dev/Document/v2.3`. The list has the versions that the release was built and tested with. An install may pick newer ones; the installer has exactly these.
- **The packages it needs** come from npm. In a project that has the server installed, `npm audit signatures` checks npm's signature on each of them, and where it was built for those that say so. It leaves out the server itself, which the second command checks.

## An installed copy with a full path

With `npx`, npm looks for the server in the folder that your client starts it in, and asks GitHub for the release each time. A copy that you installed yourself starts without GitHub, and [no project folder can replace it](security.md#a-project-folder-can-replace-the-server).

1. Make a folder for it that only you can write in, such as `imap-email` in your home folder, and open a terminal there.
2. Run this line there:

   ```bash
   npm install --prefix . --allow-remote=root https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.1.0/webspiderca-imap-email-mcp-3.1.0.tgz
   ```

   `--prefix .` makes npm install into this folder: without it, npm can choose one above it. npm 11 and 12 may warn about an install script, `prepare`. You don't need it, because the release is already built.

3. In your client's settings, use `node` as the command, and one argument in place of those for `npx`: the full path of `node_modules/@webspiderca/imap-email-mcp/dist/index.js` in that folder.

To update it, run the second step again in the same folder, with the [new version's address](getting-started.md#what-to-do-next), and restart your client.
