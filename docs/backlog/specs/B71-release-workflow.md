# B71: the release workflow

**Size:** M. **Decisions:** D29, D43, D47, D48; a GitHub Release for every tag (the owner, 2026-12-17). Dry runs only until the
close.

## Goal

Pushing the tag `v3.0.0` publishes exactly what was tested, with proof of where it was built, and makes the GitHub Release.
No npm token is stored anywhere.

## What to build

1. `.github/workflows/release.yml`, on a tag `v*`, and by hand (`workflow_dispatch`) as a dry run. Jobs:
   - **check:** the tag equals `package.json`'s version; its commit is on `main`; the CHANGELOG has that version with a date.
   - **build:** `npm ci`, the whole gate, then `npm pack`; the tarball and its SHA-256 are the only thing passed on. Then
     install that tarball in an empty folder and start it, to see that the package works.
   - **publish** (tags only; the GitHub environment `npm`, which the owner can make ask for approval): the same tarball, checked
     against its SHA-256.
   - **release** (tags only): an SPDX SBOM (`npm sbom`), `actions/attest` for the tarball and the SBOM, then the GitHub Release
     with that version's CHANGELOG section as its text and both files attached.
2. `scripts/changelog-section`: prints one version's section, with tests.
3. README "Verify a release": `gh attestation verify` and `npm audit signatures`.

## Rules

Each job has only the permissions it needs (`id-token: write` in publish and release; `contents: write` in release alone).
Actions pinned by SHA. The tag's name reaches the shell only through an environment variable, never inside `run:` text. No cache
in the publish job.

## Facts checked on 2026-12-22 (docs.npmjs.com/trusted-publishers); check again in Step 0

- It needs npm 11.5.1 or later and Node 22.14 or later, on a GitHub-hosted runner.
- The workflow's file name registered at npm must match exactly.
- Provenance is added by itself for a public package from a public repository; no `--provenance` is needed.
- A new publisher setup expires unless a first publish succeeds within **2 days**.
- Setups made after 2026-09-03 allow only `npm stage publish` unless direct `npm publish` is turned on under "Allowed actions".
- A scoped package is private unless published with public access (B69 sets it in `publishConfig`).
- **Not stated:** whether a package that doesn't exist yet can have a trusted publisher (it is set in the package's own
  settings, which suggests not), and whether publishing a `.tgz` is supported this way.

## Traps

- If the first publish can't use trusted publishing, the owner publishes 3.0.0 once by hand from the tarball the workflow built
  and checked, and the workflow takes over from 3.0.1. Decide this before the close, not during it.
- A run that fails after publishing can't publish again: each step first checks whether its result already exists, so the run
  can be started again.
- `package.json`'s `overrides` (the `domutils` one of December 2026) don't apply to people who install the package: before the
  close, check whether `mailparser` has moved on, and say in the notes what `npm audit` will show them.
- `prepack` builds again at pack time: pack once, after the gate, and never again.

## Proof

A dry run on the branch, green: its tarball, SBOM and release text attached to the run. Tests for the version check and the
CHANGELOG script (a missing version, the last one, one with links).

## The owner's part, before the close

Create the npm organization `webspiderca`; the trusted publisher (within 2 days of the release); the GitHub environment `npm`.

## Open questions

- Should publishing wait for the owner's approval in the `npm` environment? Default: yes.
- `npm publish` or npm's staged publishing, which adds an approval at npm itself? Default: direct, since GitHub already asks.

## Step 0

Checked against `b60-error-hierarchy` at 8e12258 on 2026-12-23. Nothing was published, tagged or released, and no
repository setting was changed.

### The facts, checked again on 2026-12-23

| Fact | Source |
|---|---|
| Trusted publishing needs npm 11.5.1, Node 22.14 and a GitHub-hosted runner. The workflow's file name must match. `package.json`'s `repository.url` must match the repository exactly. A new setup expires after 2 days without a successful publish. One made after 2026-09-03 allows only `npm stage publish` until direct `npm publish` is turned on. Provenance is added by itself for a public package from a public repository | https://docs.npmjs.com/trusted-publishers |
| **The package must already exist** before a trusted publisher can be set with `npm trust` ("The package you're configuring must already exist on the npm registry") | https://docs.npmjs.com/cli/v11/commands/npm-trust |
| `npm stage publish` can stage a package that doesn't exist yet; npm then shows a public placeholder, `0.0.0-stage`. Approval needs 2FA | https://docs.npmjs.com/staged-publishing |
| `npm publish` takes a tarball, with an explicit `./`. A published version can never be published again | https://docs.npmjs.com/cli/v11/commands/npm-publish |
| `npm sbom --package-lock-only` reads only the lock file | https://docs.npmjs.com/cli/v11/commands/npm-sbom |
| `actions/attest` needs `id-token: write` and `attestations: write` (`artifact-metadata` only for a container registry). SPDX's predicate type is `https://spdx.dev/Document/v2.3` | https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations |
| A job naming an environment that doesn't exist makes GitHub create it, with no rules | https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments |
| Required reviewers and tag rules are available to public repositories on the free plan | https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments |
| `workflow_dispatch` works only once the file is on the default branch. More than three tags pushed at once start nothing | https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows |
| `paths` isn't applied to a pushed tag. Permissions not named are `none` | https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax |

**The docs are silent** on whether a `.tgz` can go through trusted publishing, whether the website (not `npm trust`) lets a
missing package have a publisher, whether a `0.0.0-stage` placeholder can have one, and whether a skipped job creates its
environment. npm's source (`lib/commands/publish.js`, v11.21.3, which Node 24.24 has) does the OIDC exchange whatever is
published, a tarball included. That is a reading, not a test.

### For the close: the first publish (a decision to take)

3.0.0 can't be published by the workflow while the package doesn't exist, as far as the docs say. **Recommended: the
spec's fallback.** Push the tag. While the `publish` job waits for approval, download the run's `tarball` artifact, check
it against the SHA-256 in the `build` job's log, and publish it by hand (`npm publish ./<file> --access public`). Then
approve. The job finds that npm already has this exact tarball, publishes nothing, and the release follows with both
attestations. 3.0.0 then has no npm provenance, but GitHub's attestation covers the same file. Set up the trusted
publisher shortly before 3.0.1, because of the 2 days.

The other way: stage 3.0.0 by hand, which creates the package, set the publisher up, then let the workflow publish. It would
give 3.0.0 provenance, but rests on two things the docs don't say, and the placeholder is public.

Step by step, with 3.0.0's names (walked through against the workflow in the review; nothing was published):

1. Before the tag: the npm organization and the `npm` environment exist (below), the release is merged into `main` with its
   version and its dated CHANGELOG section, and `npm login` is done on the owner's machine.
2. `git tag -a v3.0.0 -m "Version 3.0.0" <main's commit>`, `git push origin v3.0.0`. In the Release run, `check` and `build` go
   green, `publish` shows **Waiting**, and GitHub mails the reviewer. Don't approve yet.
3. In a new, empty folder: `gh run download <run id> -R WebSpiderCA/imap-email-mcp -n tarball`. It holds one file,
   `webspiderca-imap-email-mcp-3.0.0.tgz`.
4. `sha256sum webspiderca-imap-email-mcp-3.0.0.tgz` (PowerShell: `Get-FileHash`) must be the `sha256=` line of the `build`
   job's step "pack, once".
5. `npm publish ./webspiderca-imap-email-mcp-3.0.0.tgz --access public`, with the `./`. npm lists the files, asks for the second
   factor, and ends with `+ @webspiderca/imap-email-mcp@3.0.0`. It sends the file's bytes as they are.
6. `npm view @webspiderca/imap-email-mcp@3.0.0 dist.integrity` prints a hash (a new package can take some minutes to show).
7. In the run: **Review deployments**, tick `npm`, **Approve and deploy**. `publish` prints `npm already has this tarball as
   3.0.0.`, and `release` attests both and makes the GitHub Release.

If it is approved before npm shows the package, `publish` tries to publish, fails because there is no trusted publisher
(`ENEEDAUTH`), and changes nothing: **Re-run failed jobs**, and approve again. The same button is right after any failure.
**Re-run all jobs** builds again, which stops at `publish` if the runner's Node or npm has changed since and packs other bytes.
A run waits for approval for 30 days, and its artifacts are kept as long.

### What differs from the text above, and why

- **A dry run starts from a push** to any branch that changes `release.yml` or its two scripts, not from a pull request.
  Only someone who can write to the repository can start it, so a fork never does; it needs no open PR; and it tests the
  commit itself, not GitHub's merge of it. Its jobs, `check` and `build`, may only read, and get no OIDC token.
- **The guard** is each job's `if` (a push, of a tag, starting with `v`) and again the first lines of the step that
  publishes, and of the release job's first step: the event is a push and the ref is exactly `refs/tags/v<version>`. A run
  started by hand on a tag is a dry run too.
- **`check` installs nothing** and writes the SBOM and the release's text, so no dependency's code runs before they are
  settled. They go on as an artifact of their own. Every SHA-256 goes on as a job output, not beside its file, so an
  artifact replaced between jobs is refused.
- **`check` refuses a tag** unless: it is `v` and `package.json`'s version; the commit is on `main`; the CHANGELOG has the
  version once, with a date; the name is `@` and the repository's name in lower case; `publishConfig.access` is `public`;
  `repository.url` is this repository; and the `npm` environment has a required reviewer (without that check, a missing
  environment would be created without rules and publish at once). A dry run prints the same reasons and goes on. Only
  `1.2.3` versions are released, no `-rc.1`.
- **`build` runs `npm ci --ignore-scripts`:** no dependency has an install script today, and a later one wouldn't run.
- **The release's text** is byte for byte that of the releases published by hand for 2.0.1 to 2.3.0. For 2.0.0 the script
  leaves out the list of pull requests, since there is no version before it. The list comes from git's merge commits, so it
  needs no API and no extra permission; a squashed or rebased pull request would not be in it. Without the tag of the
  version before, the list is left out and stderr says so.
- **`publish` looks at the tag again** after the approval, since npm can't take a version back: it must still be on the commit
  that was built. `git ls-remote` reads it without a token. It also refuses an artifact that holds anything but the tarball.
- **Starting a run again.** npm has the version: the job goes on if it is this tarball, else stops. The release is a draft:
  it is finished. It is published with this tarball: left alone. Two whole runs of one commit gave the same tarball, so a new
  run gets past a finished publish too. A run stopped between attesting and releasing attests twice, which
  is harmless.

### Attacks

| Attack | What stops it |
|---|---|
| A tag on a commit not on `main` | `check` refuses it. But GitHub runs the workflow file **of the tagged commit**, so someone who can push could change the check itself. Only settings stop that: the `npm` environment's reviewer, which npm must also name in the trusted publisher |
| A tag's name with shell characters | It reaches the shell only as a variable, and must equal `v` and the version |
| Workflow syntax or HTML in the CHANGELOG | The text goes only through files, never the log or an expression. GitHub cleans HTML in a release's text |
| A dependency's code in a job that can publish | `publish` and `release` have no checkout and install nothing |
| An artifact replaced between jobs | Its SHA-256 comes from the job's output. `publish` refuses a second file, such as an `.npmrc`, which npm would read |
| A tag moved or deleted while the run waits for approval | `publish` and `release` each compare it with the commit that was built. **Not stopped:** a move in the seconds between that check and the release being made, which only the ruleset below prevents |
| Two runs at once | One at a time per tag, never stopped half-way; the second finds the first's results |
| A bad development dependency | **Not stopped:** it runs in `build`, which makes the tarball. `npm ci` takes only what the lock file names |

### Open questions

Unanswered by the owner on 2026-12-23, so the defaults are built: publishing waits for approval in the `npm` environment, and
`npm publish` is direct.

### For the notes of 3.0.0: what `npm audit` shows someone who installs the package

Installed from the tarball on 2026-12-23: 5 high, all one chain (`domutils` through `htmlparser2`, `html-to-text` and
`mailparser`), "No fix available". `mailparser` 3.15.9, the latest, still pins `htmlparser2` 10.1.0. The SBOM lists the
versions of the lock file, so `domutils` 4.1.2, not the one such an install gets. The `build` job's summary shows this
audit again in every run.

### For B69 (the rename)

- `package.json` and `package-lock.json`: the name, and `"publishConfig": { "access": "public" }`. `check` names both as
  reasons until then. No file of the workflow holds the name.
- README, "Verify a release" already has the new name and the tarball's (`webspiderca-imap-email-mcp-3.0.0.tgz`): check them.
- The `bin` stays `imap-email-mcp`; `build` reads it from `package.json`.

### The owner's part, before the close

1. The npm organization `webspiderca`.
2. The GitHub environment `npm`: a required reviewer (themself, with "Prevent self-review" off), and deployment only from
   tags `v*`. `check` refuses a tag without the reviewer.
3. The trusted publisher, when the package exists: owner `WebSpiderCA`, repository `imap-email-mcp`, workflow `release.yml`,
   environment `npm`, with `npm publish` allowed.
4. Recommended: a ruleset that lets only the owner create or move tags `v*`.

### Proof

- **Dry run** 51507275235, from a push to this branch (7109a4c): `check` and `build` green, `publish` and `release` skipped.
  Attached: the tarball, the SBOM (SPDX 2.3, 129 packages, no development ones) and the release's text. The log shows the
  two jobs' tokens could only read, and `check` naming its five reasons to refuse. Afterwards the repository still had no
  environment, no deployment and the same releases and tags.
- **The same run started again as a whole:** green, the artifacts replaced, and the same tarball byte for byte (SHA-256
  af5ada46…).
- **The trial of the tarball:** installed in an empty folder, its command started, and `test/entry.test.js` passed against it.
- **`test/release.test.js`:** 33 tests (38 since the review) of the scripts, the workflow's guards, permissions and pins, and
  the steps that publish and release. 27 changes to the workflow and the scripts, each in a copy, all made a test fail.
- **The release's text** compared with `gh release view` for 2.0.1, 2.1.0, 2.1.1, 2.2.0 and 2.3.0: no difference.

**Unproved until the first real tag:** that npm accepts this workflow's OIDC token, and a tarball that way; the approval; the
two attestations and the README's commands on them; that the workflow's token can make the release. Their shell steps are
tested with stand-ins for `npm`, `curl` and `gh` only.

## Review

### B71 review (PR #86), step 1

omp (DeepSeek V4.1 Flash) on 66acb6d, 2026-12-23, 21:27 to 21:38: 47,791 tokens in, 89,145 out, 2,339,712 from its cache, $0.04. No
defect; five low or minor findings and seven notes. The reviewer read the whole diff too and tried the parts that can be tried
without a tag: R1 to R4 are theirs.

| Finding | Outcome |
|---|---|
| **R1, defect.** `publish` compared nothing with the tag after the approval. A tag moved or deleted while the run waits was still published, for good; only the later `release` job refused | Fixed: `publish` reads the tag first |
| **R2, defect.** The SHA-256 covers the tarball only, and npm reads an `.npmrc` in the folder it runs in: an artifact with that second file could send the publish to another registry | Fixed: `publish` refuses an artifact that holds anything but the tarball |
| **R3.** `release` read the tag as `commits/v3.0.0`, a name a branch can have too | Fixed: `git ls-remote` with `refs/tags/…`, in both jobs |
| **R4.** An `npm` environment whose approval rule names no reviewer passed `check` | Fixed: `release-check.js` reads GitHub's answer and wants at least one reviewer |
| F1. README and CHANGELOG say Actions publishes each release; 3.0.0 is to be published by hand | Fixed: Actions builds, tests and packs it, and npm gets that tarball |
| F2. "No release yet" rests on the wording of gh's error | Fixed: the release is looked up in the list of releases |
| F3. The tag can move between the last check and the release | By design: seconds, and only for someone who can push tags. In the Attacks table; the ruleset prevents it |
| F4. The release's text: a rule or an underlined heading is joined to the line above; one fence closes another | Fixed |
| F5. A relative link with a title stays relative | Fixed. A target in angle brackets still isn't found: said in the code |
| Note 1. The stand-in `curl` ignores the address | Fixed: it answers only the version's own |
| Note 2. 33 tests, not 38 | Corrected under Proof |
| Note 3. README: which file to name when checking the SBOM | Fixed |
| Notes 4 to 7. More than 100 environments (refuses, so safe), the SBOM's source, the first publish, `bash.js` | Nothing to do |

Checked besides: the five actions' commits are those of the named releases (`gh api`), signed. npm 10.9.11 and 11.21.3 give a
tarball the same integrity as its file has. The registry answers 200 and 404 for a scoped version as the step expects, and `curl
--retry` prints one status only. The README's `gh attestation verify` line, with `--signer-workflow` and `--source-ref`, passes on
a release of `cli/cli` and fails with another ref.

### B71 review (PR #86), fix check 1

omp on f0d00ab, 21:47 to 21:53: 40,122 tokens in, 37,089 out, 937,856 from its cache, $0.02. **Confirmed:** every finding is
addressed, and the fixes bring no new defect. The dry run 51511977400 on that commit is green, and its artifacts could be
downloaded while it still ran, as the first publish needs.

#### Leftover nits (fix check 1)

- `scripts/changelog-section.js`, `RULE`: a heading underlined with a single `-`, or with `=` and spaces after it, is still joined.
- `scripts/changelog-section.js`, `RELATIVE_LINK`: a title in single quotes or parentheses leaves its link relative.
- `CHANGELOG.md`, "both are attested": the SBOM is a statement about the tarball, as the README says, not a subject of its own.

### Would an `npm-shrinkwrap.json` in the package fix the 5 high findings? (an experiment; the owner decides)

Tried on 2026-12-23 with this branch's tarball, installed in an empty folder and run with `npx`, from a stand-in registry on this
machine that hands everything else on to npm's.

| In the package | npm 10.9.11 and 11.21.3 | npm 12.2.3 |
|---|---|---|
| nothing (today) | 5 high, `domutils` 3.2.2 | the same |
| a shrinkwrap, development packages removed | **0**, `domutils` 4.1.2; `npx` too | **ignored: 5 high** |
| `package-lock.json` as it is, renamed | brings the development packages in: 271 packages, 110 MB instead of 42, 3 moderate | ignored: 5 high |
| `bundleDependencies: ["mailparser"]` | **0**, `domutils` 4.1.2; `npx` too | **0**, the same |

npm 12.0.0 (2026-07-08) removed shrinkwraps: "no longer loaded or honored … from inside dependency tarballs; use
`bundleDependencies`" (https://github.com/npm/cli/releases/tag/v12.0.0). npm 10 and 11 also ignore one in a tarball that is
installed from a file. With either fix `npm ls` calls `domutils` invalid and exits 1, since `htmlparser2` asks for `^3.2.2`.

**Recommendation:** no shrinkwrap. If 3.0.0 should show no findings, bundle `mailparser` (an item of its own): 27 packages in the
tarball, which grows from 0.45 to 2.06 MB, and users get fixes to those 27 only with our releases. Otherwise say it in the notes and
wait for `mailparser`.
