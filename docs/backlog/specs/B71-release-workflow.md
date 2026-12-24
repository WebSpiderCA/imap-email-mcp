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

(Filled in by the build stage: the spec checked against the code as it is then, what changed in the design and why, and
each open question's answer.)

## Review

(Filled in by the review stage.)
