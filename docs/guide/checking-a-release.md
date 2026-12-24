# Checking a release

How to see that the release you run was built from this project's code, and what `npm audit` says about it. You don't need this page to use the server.

These checks say **where a release was built, not that its code is safe**. For that, [have the code reviewed](../../README.md#trust-but-verify).

## Verify a release

From 3.0.0 on, GitHub Actions builds, tests and packs each release once, from its tag ([`release.yml`](../../.github/workflows/release.yml)). The [GitHub Release](https://github.com/WebSpiderCA/imap-email-mcp/releases) holds that file, a tarball, and a list of its dependencies: an SBOM, in the SPDX format. The lines in this guide start the server from that same tarball. It isn't on npm yet.

GitHub signs a statement of which workflow built the tarball, and from which tag. To check it, use the [GitHub CLI](https://cli.github.com/):

```bash
gh release download v3.0.0 -R WebSpiderCA/imap-email-mcp
gh attestation verify webspiderca-imap-email-mcp-3.0.0.tgz -R WebSpiderCA/imap-email-mcp --signer-workflow WebSpiderCA/imap-email-mcp/.github/workflows/release.yml --source-ref refs/tags/v3.0.0
```

- **The list of dependencies** is signed as a statement about the tarball. The second command checks it when you add `--predicate-type https://spdx.dev/Document/v2.3`. It still names the `.tgz`. The list has the versions that the release was built and tested with. An install may pick newer ones, and an older `domutils` (below).
- **The packages it needs** come from npm. In a project that has the server installed, `npm audit signatures` checks npm's signature on each of them, and where it was built for those that say so. It leaves out the server itself, which the second command checks.

## What `npm audit` shows

In a project that has the tarball of 3.0.0 installed, `npm audit` shows 5 high findings (tried on 2026-12-24 with npm 10, 11 and 12). All five are one package, `domutils`, and the four that lead to it: `htmlparser2`, `html-to-text`, `mailparser` and this one.

**What it is.** HTML or a feed that is nested extremely deeply can make `domutils` very slow, run out of memory or fail. None of its advisories is about reading or leaking data. We parsed ordinary and hostile test emails, and none reached that code. That doesn't prove that none can.

**Who has it.** A copy (a clone) of this repository has the fixed version. An install of the release gets it once [mailparser](https://github.com/nodemailer/mailparser/issues/490) and [html-to-text](https://github.com/html-to-text/node-html-to-text/issues/332) move to it, or this server moves to another parser. That is planned for 3.0.1.

**To have the fixed version now,** install the server in a folder of your own, instead of starting it with `npx`:

1. Make a folder for it that only you can write in, and put a file `package.json` with this text in it:

   <!-- prettier-ignore -->
   ```json
   { "overrides": { "htmlparser2": { "domutils": "^4.1.2" } } }
   ```

2. Go on with the second and third step [below](#an-installed-copy-with-a-full-path), in that folder. `npm audit` then finds nothing. (Tried with npm 10, 11 and 12.)

## An installed copy with a full path

With `npx`, npm looks for the server in the folder that your client starts it in, and asks GitHub for the release each time. A copy that you installed yourself starts without GitHub, and [no project folder can replace it](security.md#a-project-folder-can-replace-the-server).

1. Make a folder for it that only you can write in, such as `imap-email` in your home folder, and open a terminal there.
2. Run this line there:

   ```bash
   npm install --prefix . --allow-remote=root https://github.com/WebSpiderCA/imap-email-mcp/releases/download/v3.0.0/webspiderca-imap-email-mcp-3.0.0.tgz
   ```

   `--prefix .` makes npm install into this folder: without it, npm can choose one above it. npm 11 and 12 may warn about an install script, `prepare`. You don't need it, because the release is already built.

3. In your client's settings, use `node` as the command, and one argument in place of those for `npx`: the full path of `node_modules/@webspiderca/imap-email-mcp/dist/index.js` in that folder.

To update it, run the second step again in the same folder, with the [new version's address](getting-started.md#what-to-do-next), and restart your client.
