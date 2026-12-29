# B104: the development packages

**Size:** M. **Decision:** D71. In 3.1. **Base:** B103's branch.

| Package | From | To |
|---|---|---|
| `eslint` | 9.39.5 | 10.17.0 |
| `@eslint/js` | 9.39.5 | 10.0.1 |
| `eslint-plugin-jsdoc` | 63.3.3 | 65.11.0 |
| `typescript-eslint` | 8.76.0 | 8.79.0 |
| `globals` | 17.15.0 | 17.15.1 |
| `lint-staged` | 17.7.0 | 17.7.1 |
| `typescript` | 6.0.3 | stays, see below |
| `@types/node` | 22.20.8 | stays: 22 is the lowest Node.js that the server supports |

The indirect packages in `package-lock.json` are at the latest version that their users allow, the server's too.

## TypeScript 7 has to wait

- `typescript-eslint` 8.79 takes TypeScript below 6.1, and `typedoc` 0.28.20 up to 6.0.
- `typescript` 7 has no JavaScript interface under its own name any more. Four files use it: `scripts/fix-dts-imports.js`, `test/docs.test.ts`,
  `test/tls.test.ts` and `test/support/messages.ts`. With 7.1.2 installed, the tests' type check gives 112 errors, all in the last three.

The server's own code is ready for it: 7.1.2 checks and builds `src/` without a change. The JavaScript is the same byte for byte, and the declarations differ only in
the order of some properties, in three files (`drafts`, `read` and `send` in `dist/lib/tools/`). When both tools take it, those four files have to move to its new
interface.

## Checked

- **What is published is the same:** `dist/` has the same bytes as before, all 180 files.
- **The rules still work:** a file with a planted error for each of nine rules is reported for each, and for ESLint 10's new `no-useless-assignment` as well. The code itself has no finding.
- **`npm audit`:** nothing in what the server runs with. In the development packages the same five as before: `typedoc`'s `minimatch`, and the mock IMAP server's old `nodemailer`.
  Neither has a release with a fix yet. They read only our own files and the tests' mail.

## The review

`omp` read it once and found no fault in the code. Its two findings are corrected here: this file said that the tests pass TypeScript 7's check too, and named three
of the four files; and `AGENTS.md` named an ESLint setting that the project doesn't use (`parserOptions.project`, where it is `projectService`).
