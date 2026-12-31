# AGENTS.md — TypeScript coding standard

Follow this when creating a TypeScript project, adding to one, or converting JavaScript to TypeScript.
New code should be indistinguishable from existing code.

## Layout

```
src/
  index.ts        entry point: shebang, arg parsing, config, orchestration, main(). Free functions only.
  lib/            one class per file; file is camelCase, class is PascalCase (fooClient.ts → FooClient)
  types/index.ts  types shared by 2+ files. Single-file types stay at the top of that file.
```

- `index.ts` is the composition root: parse args → validate config → create logger → create clients →
  construct lib classes with their dependencies → run → clean up.
- **Client classes** wrap one external system and hold no business rules. **Processor classes** hold one
  workflow and depend on clients, never the reverse.
- Split files by responsibility, not length.

## Toolchain

- `"type": "module"`. Run in development with `tsx`; ship with an esbuild bundle. `tsc` never emits.
- Scripts: `dev`, `lint`, `lint:fix`, `format`, `build` (runs `lint` first, so lint errors fail the build).
- tsconfig: `strict: true`, `target`/`lib` `ES2022`, `module` `ESNext`, `moduleResolution` `node`,
  `esModuleInterop`, `resolveJsonModule`, `skipLibCheck`.
- esbuild and tsx strip types without checking them, so also run `npx tsc --noEmit`.

## Linting and formatting

- **Prettier** formats: `{ "useTabs": true, "printWidth": 120, "endOfLine": "auto" }`. Double quotes, semicolons,
  trailing commas. Never hand-format against it.
- **ESLint 10** flat config for `*.ts`: `@typescript-eslint/parser` with `parserOptions.projectService`,
  `tsPlugin.configs.recommended.rules`, `eslint-config-prettier`, and `"prettier/prettier": "error"`. Plus:
  - `@typescript-eslint/no-explicit-any`: `warn`
  - `@typescript-eslint/no-unused-vars`: `error`, with `argsIgnorePattern: "^_"`
  - `@typescript-eslint/ban-ts-comment`: `ts-ignore` only `allow-with-description`
- Keep the ESLint ignores and `.prettierignore` in sync, and say so in a comment in each.
- **Husky** `pre-commit` runs `npx lint-staged`: `prettier --write` on `ts,js,json,md,css,html`, then `eslint --fix`
  on `ts,js`.
- VS Code: Prettier as the default formatter, format-on-save off, and `source.fixAll.eslint`,
  `source.organizeImports` as `"explicit"` code actions on save.
- Fix lint errors; never disable a rule inline to get past one. Every remaining `any` warning needs a reason.

## Naming

| Thing            | Convention                    | Examples                                         |
| ---------------- | ----------------------------- | ------------------------------------------------ |
| Classes, types   | PascalCase                    | `OrderProcessor`, `TaskCfg`, `ItemResult`        |
| Functions, vars  | camelCase, functions verb-first | `parseInput`, `runImportAction`, `currentPage` |
| Booleans         | `is…` / `has…`                | `isFileWritable`, `hasPendingWrite`              |
| Constants        | SCREAMING_SNAKE_CASE          | `MAX_PAGES`, `SECRET_KEY_PATTERN`                |
| Union values     | lowercase strings             | `"pass" \| "fail" \| "skip"`                     |
| Env vars         | SCREAMING_SNAKE, app prefix   | `MYAPP_USER`                                     |
| Unused params    | leading `_`                   | `_event`                                         |

Use the verbs consistently:
- `get…` derives or fetches a value. `find…` searches and returns `null` when nothing matches.
- `parse…` turns raw input into typed data. `validate…` checks without side effects.
- `run…` is a top-level workflow, `process…` handles items, `report…` prints status.
- `write…` changes output. `finalize…` writes, saves and summarizes.

## Imports

- ESM only: no `require`. Type-only imports use `import type`, on their own line.
- Relative imports have no file extension. Import shared types explicitly as `"../types/index"`.
- Group imports with a blank line between groups: third-party, then Node built-ins, then local modules.
- Node built-ins use the `node:` prefix (`node:fs`, `node:path`, `node:util`) and named imports only.
- Export only what other modules use.

## TypeScript

- Use `type` only: no `interface`, no `enum`. A fixed set of values is a string-literal union, extended by
  composition: `type Status = "pass" | "fail"; type ExtStatus = Status | "warn";`.
- No `any`. Use `unknown` and narrow it.
- Give every function and method an explicit return type, including `void` and `Promise<void>`.
- Derive types instead of retyping them: `Awaited<ReturnType<Client["run"]>>`, `Omit<Cfg, "mode"> & { mode: string }`.
- Results with variants are discriminated unions: `{ valid: true } | { valid: false; reason: string }`.
- Annotate locals whose initializer doesn't show the type: `const items: Item[] = []`, `let cur: Item | null = null`.
- Return `null` for "searched, not found" and `undefined` for "not set". Use `?` only for genuinely optional fields.
- Narrow external data explicitly: cast to `Record<string, unknown> | undefined`, then read with
  `String(x ?? "")` or `typeof` checks.
- Type-guard predicates in filters: `.filter((v): v is string => typeof v === "string")`.
- Use non-null `!` only right after a `has()`/`set()` that guarantees the value.
- Use `Map`/`Set` for lookups and membership, with composite keys as template strings: `` `${page}:${id}` ``.
- `const` by default, `??` for defaults, `?.` for optional chains, `for…of` for iteration.
- No magic numbers or strings. Name them as constants, with a comment saying where the value comes from.
  When mixing 0-based and 1-based indexes, say which in the name or JSDoc.

## Classes

- Declare every field at the top with its type, and assign it in the constructor. No parameter properties.
- Constructor parameters: dependencies first (client, logger), then data, then optional parameters with defaults.
  Constructors only assign fields; no I/O, nothing async, nothing that throws.
- Always write `private` and `public` explicitly. Expose state through getter methods, not public fields.
- Workflow shape: `runXAction()` validates all input first, then calls `processXItems()`, which calls one step
  method per item; finish with `finalizeX()`. Step methods return `boolean` (`false` = already logged, stop):
  `if (!(await this.stepOne(item))) return;`
- Extract a helper the second time the same 3+ lines appear. Use a lookup table instead of a long `if` chain.
- Pass result accumulators in as parameters (`results: ItemResult[]`); don't store them on `this`.

## Documentation

Every function, method and class gets JSDoc:

```ts
/**
 * Imperative summary starting with a verb. Further sentences explain behaviour, edge cases, and why.
 * @param name What it is for (no {type} braces; the signature has the type)
 * @return What true AND false mean, what null means, or "A promise that resolves when …"
 */
```

- Document every parameter, in signature order, with the declared name. Leave out `@return` for plain `void`.
- A small helper may use a one-line `/** … */`. A class's JSDoc gives its name, then its responsibility.
- Inline comments explain **why**, or record a fact about an outside system. Don't narrate obvious code.
- Comment every group of constants. Use `Defensive:` for checks that should never fire.
- No commented-out code. Keep JSDoc accurate when the code changes.

## Error handling

| Situation                                     | Do this                                                          |
| --------------------------------------------- | ---------------------------------------------------------------- |
| Fatal (bad config, missing file, bad args)    | `throw new Error("What's wrong. How to fix it.")`. Never throw strings. |
| Recoverable step failure                      | Log it with diagnostic state, then `return false` / `null`        |
| Per-item failure in a loop                    | Record `{ id, status, reason }` and continue with the next item   |

- Use guard clauses and early returns, so the normal path stays least indented.
- Validate all input before anything with side effects, so work is never partly done. Check that output targets
  are writable before doing irreversible work.
- If shared state is broken, fail the current item and every remaining item with "not attempted", then stop.
- In catch blocks, narrow the error: `const msg = err instanceof Error ? err.message : String(err);`.
  Add a hint for known error codes, such as `EBUSY`/`EACCES` meaning the file is locked.
  Write an empty `catch { /* reason */ }` only with a comment saying why.
- Cleanup goes in its own `try/catch` that logs its failure; then rethrow the original error.
- Set `process.exitCode = 1` instead of calling `process.exit()`, so async cleanup still runs.
  Call `process.exit(0)` only when the user cancels a prompt.
- At the top level, log the full `error.cause` chain:

```ts
main(process.argv.slice(2)).catch((error) => {
	logError("Fatal error", error); // prints name, message, stack, then each `cause`
	process.exitCode = 1;
});
```

- Give every loop driven by external state an upper bound (`MAX_PAGES`), and log an error when it's hit.
- Put irreversible operations behind a named, commented constant gate.

## Logging

- The log file gets everything. The console gets what the user needs to see. Debug output reaches the console
  only when `verbose` is on.
- A class with user-facing output has private `logInfo` / `logWarn` / `logErr` / `logDebug` wrappers that write
  to both the logger and the console.
- Prefix failures with `ERROR:` / `WARN:`. Give context as key=value, quoting strings: `` `id=${id} code='${code}'` ``.
  Show progress as `[i/total]`. Each item gets a status line; each workflow ends with a one-line summary.
- Never log secrets. Pass config through a redacting replacer:

```ts
const SECRET_KEY_PATTERN = /password|secret|token|key/i;

/** Returns a JSON string with values of sensitive keys replaced by "<SECRET>" */
function safeStringify(value: unknown): string {
	return JSON.stringify(value, (k, v) => (k && SECRET_KEY_PATTERN.test(k) && v ? "<SECRET>" : v));
}
```

## Config and CLI arguments

- Parse flags with `parseArgs` from `node:util`. Every option has a `type` and a `default`; repeatable options
  have `multiple: true`. Normalize the result field by field with `typeof` checks; never spread the raw values.
- Use three steps: `parseCmdArgs` (raw flags) → `getRunCfg` (defaults, required and mutually exclusive checks,
  narrowing strings to unions) → `getBaseConfig` (from the config file, environment and prompts).
- Precedence for credentials: environment variable > config file > prompt. For everything else:
  CLI flag > config file > default. Never accept secrets as CLI flags.
- A JSON config file is a type with all-optional fields. Resolve it into a fully required type, and validate
  the type of each value.

## Converting JavaScript

Convert without changing behaviour; refactor afterwards.

1. Add the toolchain and layout above. Rename `.js` to `.ts`. Change `require`/`module.exports` to `import`/`export`.
2. Turn stateful modules into classes with explicit fields and constructor-injected dependencies.
3. Move JSDoc `{types}` into the signatures and keep the descriptions. Add JSDoc where it's missing.
4. Define types for config, records and results. Replace enum-like objects with unions, and dictionaries with `Map`.
5. Replace magic values with constants, harden error handling, and route output through the logger.
6. Add return types, remove `any`, and fix all lint errors.

## Before finishing

- [ ] `npm run format` leaves no changes, and `npm run lint` shows no errors.
- [ ] `npx tsc --noEmit` passes, and `npm run build` succeeds.
- [ ] New and changed functions have accurate JSDoc. New constants are named and commented.
- [ ] No secrets in logs or flags. Loops driven by external state are bounded. Tested by hand against a real target.

## Working on this project

The owner's rules for how work is done here. They are kept in this file and not only in an assistant's own memory, which is lost
with a new installation. A new rule goes in here, or in the document it belongs to, on the day it is given.

- **Reviews:** [CONTRIBUTING.md](CONTRIBUTING.md#how-a-change-is-reviewed) has the rules: one full review, then only defects are
  fixed, at most five checks of the fixes, and the nits are fixed together at the end of the version. How to run the reviewers,
  with their instructions: [docs/backlog/REVIEWS.md](docs/backlog/REVIEWS.md). Every extra round costs the owner money.
- **Branches:** a task's branch is made from the one before only once that one is approved.
- **Merging, tags and releases** are the owner's: never without their word for that version.
- **A fault found in one version** is tried in every other version that is still kept up, by running it there and not only by
  reading, and fixed wherever it is, before the newest version is finished.
- **Backports:** a feature or fix that an older version could use gets a line in [docs/backlog/BACKPORTS.md](docs/backlog/BACKPORTS.md) on the
  day it is found or built, with the versions it was tried in. The owner decides what is backported.
- **Tests follow the version:** each version has tests for the tools, arguments and settings that it has.
- **Real mailboxes:** only test emails that the test itself made may be changed. Ask before each run that sends or deletes for
  good. The output of a test has pass, fail and counts, never an address, a subject or a text.
- **Each task is tried on the owner's mail servers** too, not only on the mock servers, before its review. Its spec says what was tried there.
- **Recipients:** a `to`, `cc` or `bcc` with a double quote out of place is refused as a whole. Don't add exceptions: each one that
  was tried lost a recipient or let a wrong one through.
- **Comments on a pull request:** one with the state of the review, edited as it goes on.
