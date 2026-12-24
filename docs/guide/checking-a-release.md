# Checking a release

### Verify a release

From 3.0.0 on, GitHub Actions builds, tests and packs each release once ([`release.yml`](.github/workflows/release.yml)). npm gets that tarball, and the [GitHub Release](https://github.com/WebSpiderCA/imap-email-mcp/releases) holds it with a list of its dependencies (an SPDX SBOM). To check that a tarball was built by that workflow from the tag, and not by someone else, use the [GitHub CLI](https://cli.github.com/):

```bash
gh release download v3.0.0 -R WebSpiderCA/imap-email-mcp
gh attestation verify webspiderca-imap-email-mcp-3.0.0.tgz -R WebSpiderCA/imap-email-mcp --signer-workflow WebSpiderCA/imap-email-mcp/.github/workflows/release.yml --source-ref refs/tags/v3.0.0
```

The SBOM is attested as a statement about the tarball: the same command, with `--predicate-type https://spdx.dev/Document/v2.3` added and still naming the `.tgz`, checks it. It names the versions the release was built and tested with; an install may pick newer ones, and an older `domutils` (below). `npm pack @webspiderca/imap-email-mcp@3.0.0` downloads npm's copy, which passes the same check.

In a project that has the package installed, `npm audit signatures` checks npm's signature on every package, and the provenance of those that have one. These checks say where a release was built, not that its code is safe: still review it.

### What `npm audit` shows

In a project that has 3.0.0 installed, `npm audit` shows 5 high findings. All five are one package, `domutils`, and the four that lead to it: `htmlparser2`, `html-to-text`, `mailparser` and this one. HTML or a feed that is nested extremely deeply can make `domutils` very slow, run out of memory or fail; none of its advisories is about reading or leaking data. We parsed ordinary and hostile test emails, and none reached that code; that doesn't prove that none can. A clone of this repository has the fixed version. An install from npm gets it once [mailparser](https://github.com/nodemailer/mailparser/issues/490) and [html-to-text](https://github.com/html-to-text/node-html-to-text/issues/332) move to it, or this server moves to another parser: that is planned for 3.0.1.

To have the fixed version now, don't start the server with `npx`. Put this into the `package.json` of a project of your own, run `npm install @webspiderca/imap-email-mcp` there (tried with npm 10, 11 and 12), and have your MCP client start `node` with `node_modules/@webspiderca/imap-email-mcp/dist/index.js` in that folder:

```json
"overrides": { "htmlparser2": { "domutils": "^4.1.2" } }
```
