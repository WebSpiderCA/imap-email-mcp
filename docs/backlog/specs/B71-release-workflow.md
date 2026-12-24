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
| An artifact replaced between jobs | Its SHA-256 comes from the job's output |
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
- **`test/release.test.js`:** 38 tests of the scripts, the workflow's guards, permissions and pins, and the steps that publish
  and release. 27 changes to the workflow and the scripts, each in a copy, all made a test fail.
- **The release's text** compared with `gh release view` for 2.0.1, 2.1.0, 2.1.1, 2.2.0 and 2.3.0: no difference.

**Unproved until the first real tag:** that npm accepts this workflow's OIDC token, and a tarball that way; the approval; the
two attestations and the README's commands on them; that the workflow's token can make the release. Their shell steps are
tested with stand-ins for `npm`, `curl` and `gh` only.

## Review

(Filled in by the review stage.)
