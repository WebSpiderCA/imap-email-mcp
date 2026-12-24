# B91: the SBOM's missing packages, and what `npm audit` shows an installer

**Size:** S. **Decision:** D60 (the owner, 2026-12-24: "Make it a 3.0.1 release so 3.1 is just features not dependants"), which replaces
D57. In 3.0, before the close.

It began as "ship `mailparser` inside the package, with the fixed `domutils`" (D57). That was built and tried, and dropped: the results
are below, so that nobody has to try it again. `mailparser` is dealt with in 3.0.1 (B96, [`PLAN-3.0.1.md`](../PLAN-3.0.1.md)).

## What this PR holds

1. **The SBOM.** `npm sbom --omit=dev` leaves out every package that a development dependency needs as well (npm 10, 11 and 12): 11 of
   3.0's production packages, `nodemailer` among them. `release.yml` now reads a copy of `package.json` and the lock file without the development
   dependencies, and `scripts/check-sbom.js` stops the release when the SBOM's list isn't the lock file's.
2. **README and CHANGELOG:** what `npm audit` shows for 3.0.0, and how a project takes the fixed `domutils` itself.
3. **The plan:** D57, D59, D60, and `PLAN-3.0.1.md`.

The `overrides` stay: they give a clone, and our CI, the fixed `domutils`.

**A project's own `overrides`** (`{ "htmlparser2": { "domutils": "^4.1.2" } }`), from a stand-in registry on 127.0.0.1 with npm 10.9.8, 11.21.3 and
12.2.3: `npm audit` goes from 5 high to 0, in a new project and in one that had the package already (after `npm install`). `npm ci`, `ls --all`, `sbom`,
`update` and `update --dry-run` exit 0, and the server starts and reads an HTML message.

## Why the bundle was dropped

It made `npm audit` show 0, and broke other npm commands in a project that has the package. Each repair led to the next one:

| What broke | On npm | Why | Repair |
|---|---|---|---|
| `npm ci`: "Missing: domutils@3.2.2 from lock file"; `npm ls --all` and `npm sbom`: "invalid" | 10, 11, 12 | The packed `htmlparser2` still asks for `domutils` `^3.2.2` | Change that range in the packed file while packing. Worked, with a packing script of 100 lines and a refusal of plain `npm pack` |
| `npm update`: `EALLOWREMOTE`, "Refusing to fetch nodemailer-10.6.11.tgz". npm 10 and 11 installed an unused second `nodemailer` | 12 | We ask for `nodemailer` ourselves and it was packed through `mailparser` only, so npm saw an update for it | Name it in `bundleDependencies` too. Worked, also with an invented newer version of each of the 32 packed packages |
| `npm update --dry-run` and `npm update --package-lock-only`: `EALLOWREMOTE` for our own tarball | 12 | npm 12 opens a bundling package's tarball by its address, which its new default `allow-remote=none` forbids. It does the same with `npm@^11` from npm's registry | None on our side |

Of 29 commands in a project, nothing else differed from the package without a bundle, except that `npm audit` and `npm audit fix` exit 0. Global installs (`-g`), pnpm and yarn weren't tried.
The bundle would also have cost us a release for each fix to one of 32 packages, for code that no test email reached.

One trap for whoever packs in a test: on Windows, npm's tar can store a hard-linked file as a link to another file, because it compares
inode numbers that JavaScript rounds. Pack a real copy.

## The experiment (dropped)

As it was written and tried on 2026-12-23, before the table above. Nothing in this section is in the code.

### Why it was tried

`domutils` up to 4.0.2 has six advisories (GHSA-42h4-gpjh-8xhf and GHSA-67qx-9g9r-35qr high, four moderate): deeply nested HTML
costs quadratic time or overflows the stack. `mailparser` brings it in through `html-to-text` and `htmlparser2` 10.1.0. This
repository's `overrides` give it 4.1.2, but npm ignores a dependency's `overrides`, so whoever installs our package gets the
affected version and 5 high findings. `mailparser`'s newest version (3.15.9) still pins `htmlparser2` 10.1.0.
B71's review tried the ways out (its spec, "Would an npm-shrinkwrap.json ..."): only `bundleDependencies` works on npm 10, 11 and 12.

### What was to change

1. `package.json`: `"bundleDependencies": ["mailparser"]`; the lock file by npm, not by hand. The `overrides` stay: they
   choose the version that is bundled.
2. A test that the packed tarball holds `mailparser` and a `domutils` of at least 4.1.2, and no other `domutils`, and nothing
   that isn't in mailparser's tree (no development package). Take the list from the pack's own output, not a typed copy.
3. The release workflow's and CI's check of the installed tarball (B71): where the installed package loads `domutils` from,
   its version must be the fixed one. It must not fail a release because of a *new* advisory about something else; say in the
   spec what would tell us of one (the audit job, Dependabot).
4. Docs: CHANGELOG 3.0.0 (Security); the README where it says what is installed or how to check a release; SECURITY.md or
   `docs/architecture.md` only if B72 is already in your base, else in your handoff: who updates the 27 packages, and when to
   take the bundle out (`mailparser` on an `htmlparser2` that takes `domutils` 4.0.3 or later: drop both lines).
   `docs/backlog/PLAN-3.0.md`: this item's row and D57.

### Settle by trying, and write down

- Is the parser right with `domutils` 4 under an `htmlparser2` that asks for `^3.2.2`? It is a new major version. The override has been
  in the tree since the dependency audit (PR #67), so the suite runs on it, but list 4.0.0's breaking changes and what
  `html-to-text` and `htmlparser2` 10 call, and compare text and HTML output of varied messages under 3.2.2 and 4.1.2.
- Can a hostile email reach the affected code at all? Time the server's own parse of deeply nested HTML with 3.2.2 and with 4.1.2.
  The CHANGELOG may only claim what this shows.
- The bundled packages' licences: each one's licence file is in the tarball, and all allow this in an MIT package.
- `npm pack` twice, and on two commits with the same files, gives the same bytes (the release compares hashes). Also after
  `npm ci` in a second folder.
- Install the tarball from a stand-in registry on this machine with npm 10, 11 and 12, and with `npx`: `npm audit` has 0 findings, the
  server starts and reads an HTML message from the mock server. `npm ls` exits 1 with "invalid" for `domutils`: say so in the
  README's troubleshooting only if a user would meet it.
- Packages of mailparser's tree that we also use ourselves (`nodemailer`, `libmime`): which copy each side loads, before and after. The
  server's own `nodemailer` must stay the version package.json asks for.
- Size and start time before and after; the first `npx` start too.

### Must not change

What the tools answer. The Node minimum. `dist/`. No other dependency's version. Nothing is published: a stand-in registry only.

### Tests

The tarball test fails when: `bundleDependencies` is taken out; the `overrides` are taken out; a development package is added to
the bundle.

### Step 0

Checked against f183acd on 2026-12-23, with npm 10.9.11, 11.21.3 and 12.2.3 and Node 22.22.3 on Windows. The design holds. One thing the
spec didn't know changes the release workflow: `npm sbom` (below).

**The advisories.** All six affect `domutils` up to 4.0.2 and are fixed in 4.1.0, the version after it: there is no 4.0.3.
The bundle must hold 4.1.2 or later (`FIXED_DOMUTILS` in `scripts/check-bundle.js`), as `overrides` asks, since 4.1.2 also asks for a fixed `dom-serializer`.

**`domutils` 4 under `htmlparser2` 10.** 4.0.0's changes are "ESM only" and "removed deprecated fns"; 4.1.0 to 4.1.2 change
`getFeed`, the tree-changing functions, `innerText` and how `dom-serializer` writes entities. `htmlparser2`'s CommonJS build
loads it with `require`, which Node allows for ES modules from 22.12 (`engines` asks for 22.18). `htmlparser2` calls it only in
`parseFeed` and exports it again as `getFeed` and `DomUtils`. Neither `mailparser` nor `html-to-text` uses any of the three.

**Can an email reach the affected code? No.** Two installs that differ only in `domutils` (3.2.2, 4.1.2) parsed 35 messages with
`simpleParser`: lists, tables, broken markup, a feed, mixed parts, the trimming corpus, and hostile HTML. Text, HTML and errors were
the same. V8's call counts showed no function of `domutils` running in either; a call of `parseFeed` added as a control did show.
`mailparser` 3.15.5 itself converts no HTML nested deeper than 1000 elements.

| Message | 3.2.2 | 4.1.2 |
|---|---|---|
| 1,000 nested `<div>` | 17 ms | 18 ms |
| 50,000 nested `<div>` (refused by `mailparser`) | 22 ms | 23 ms |
| 200,000 nested `<div>` (refused by `mailparser`) | 74 ms | 75 ms |
| 300,000 `<b></b>` side by side | 2488 ms | 2538 ms |

So the CHANGELOG claims the audit finding, not a hole closed.

**Installed from a stand-in registry on 127.0.0.1** (it serves the packed file and hands everything else on to npm's):

| | npm 10 | npm 11 | npm 12 |
|---|---|---|---|
| before: `npm audit`, `domutils` | 5 high, 3.2.2 | the same | the same |
| after: `npm audit`, `domutils` | 0, 4.1.2 | the same | the same |
| after, `npx` with an empty cache | 0, 4.1.2 | the same | the same |
| after: the server starts and reads an HTML message from the mock server | yes, `npx` too | the same | the same |
| after: `npm ls --all`, `npm sbom` in the user's project | exit 1, `domutils` invalid | the same | the same |

A control, the same bundle with 3.2.2 in it, gives 5 high: `npm audit` does look inside a bundle. An MCP user doesn't meet
`npm ls`; someone who checks a release may, so the README says it under "Verify a release", not under Troubleshooting.

**`npm sbom` broke, in this repository too.** npm 10 and 11 don't apply an override to a package the root bundles, call `domutils`
invalid, and write no SBOM (`ESBOMPROBLEMS`); npm 12 does. The release runs npm 11, so `check` would have failed on every tag. It now makes the SBOM
from a copy of `package.json` without `bundleDependencies`. The result is the base's, byte for byte but for the time and the
namespace, on all three. `npm ci`, `npm install` (with and without a lock file), `npm update` and a bump of `mailparser` keep 4.1.2 on all three.

**Which copy each side loads,** in a fresh install:

| | Before | After |
|---|---|---|
| the server's `nodemailer` | 10.6.11 | 10.6.7, bundled (the lock file's, and within `^10.6.7`) |
| `mailparser`, its `nodemailer` | 3.15.9, 11.1.0 | 3.15.5, 10.6.7: the server's copy |
| `mailparser`'s `libmime` | 5.6.5, shared with `imapflow` | 5.6.5, bundled; `imapflow` has its own |
| `imapflow`, `markdown-it` | newest in range | the same: not bundled |

The server therefore runs with the `mailparser` and `nodemailer` the tests ran with, and gets a newer one only by a release.

**Size and time.** The tarball grows from 0.46 to 2.06 MB (150 to 947 files). An install stays at 44 MB. A start takes 0.52 to 0.61 s before
and 0.56 to 0.63 s after. The first `npx` start with an empty cache took 14 to 20 s before and 7 to 9 s after; one run each, so no claim.

**The same bytes.** Four packs with npm 11, two here and two in a second clone after its own `npm ci` and an empty commit, have one SHA-256.

**Licences.** 32 packages (27 names): MIT, MIT-0, BSD-2-Clause, BSD-3-Clause, and `(MIT OR EUPL-1.1+)` for `@zone-eu/mailsplit`.
Each has its licence file in the tarball, which the test checks. None has an install script.

**What tells us of a new advisory.** `npm audit --omit=dev`, in CI on every push and pull request and in the release's `build` job,
which fails on one, as before B91; the check of the installed tarball doesn't look. Nothing runs while nobody pushes: **Dependabot
alerts are off** in this repository (GitHub's API answers 404 for them), and Dependabot's monthly pull requests only update.
Since users now wait for our release, the owner should turn the alerts on.

**Known and left.** `dom-serializer` 2.0.0, which `html-to-text` brings, has two medium advisories in its own repository
(GHSA-w993-rw2g-cjqj, GHSA-q2fm-67v7-6h8w: up to 3.1.1) that npm's audit doesn't list yet. When it does, installs show findings again.
`html-to-text` calls it only for the formats `inlineHtml` and `blockHtml`, which nothing here chooses. Changing it would change another dependency's
version, which this item must not.

**Taking the bundle out.** When `mailparser` uses an `htmlparser2` that asks for `domutils` 4.1.2 or later: drop `bundleDependencies`,
`overrides`, `check-bundle.js`, its test and its two workflow steps, and the SBOM's copy.

#### Tests

- `test/bundle.test.js` reads npm's own list of the tarball. It packs a hard-linked copy of the checkout without `scripts`, since
  npm 10 runs `prepare` (the build, which empties `dist/`) in `npm pack` even with `--ignore-scripts`.
- It failed, as it should, with `bundleDependencies` taken out; `overrides` taken out; `prettier` added to the bundle, as a
  development package and moved to `dependencies`; and `bundleDependencies: true`. npm leaves a package that is only in
  `devDependencies` out of the tarball without a word, so the test also compares the list in `package.json`.
- `test/release.test.js` runs the workflow's SBOM commands. With the old command it fails (tried with npm 10.9.8).
- CI's `dist` job and the release's `build` job install the tarball in an empty folder and run `check-bundle.js` on it; CI also starts it.

## Review

### B91 review (PR #92), step 1: omp on 4c6374a, and Claude's own reading

| Finding | Outcome |
|---|---|
| `npm ci` fails in a project that has the package (Claude) | Repaired, then the bundle was dropped (above) |
| The SBOM lacks 11 production packages; the base has the same fault, from B71 (Claude) | Fixed, with a check in the release and two tests |
| `check-bundle.js` passes for a folder that doesn't exist; `release.yml`'s `paths` lacks it (Claude) | Gone with the bundle |
| omp: `isFixed` takes a prerelease; the bundle test doesn't see `overrides` taken out of `package.json` alone; CONTRIBUTING's list is short | Gone with the bundle |

omp's run: 5 minutes, 1.25 million tokens (1.17 million cached), $0.02.

### B91 review (PR #92), step 1 again, on what is left (93cb4c2)

| Finding | Outcome |
|---|---|
| omp 1: `check-sbom.js` should leave out `devOptional` packages as well | Wrong: such a package is also an optional dependency of a production one, so an install can bring it. Tried with `jsonfile`, whose optional `graceful-fs` was a development dependency too: `npm sbom` lists it, and the check passes as it is |
| omp 2: "CONTRIBUTING.md says so" isn't true any more | Taken out |
| omp 3: no test of a package missing from the SBOM | Fixed: the second test has one package missing and one too many |
| omp 4: the test reads the user's own `.npmrc`, and cuts the step's script without checking that the place is there | Fixed, both |
| The README says an install may pick newer versions than the SBOM names; of `domutils` it picks an older one (Claude) | Fixed |

omp's run: 9 minutes, 4.37 million tokens (4.23 million cached), $0.04.

### B91 review (PR #92), step 3: fix check 1 of 0af9343

Confirmed: the four findings are settled, and nothing new. 2 minutes, 0.51 million tokens (0.47 million cached), $0.01.

#### Leftover nits (fix check 1)

- `test/release.test.ts`, `writeSbom`: npm still gets the `npm_config_*` variables of whoever runs the test; only the `.npmrc` is left out.
