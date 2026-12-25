# Shipping policy: GitHub Releases

**Roadmap track:** Wider Linux IDE release gate.
**Status:** Draft. The operator confirmed its open shipping choices on 25
December 2026 ([section 10](#10-decisions-and-gaps)). It approves no release.

How Craidd Studio IDE builds are distributed through GitHub Releases. Each
section separates **Works today** (with the file or command that shows it)
from **Required before the first release** (not built yet).

## 1. Current position

- No GitHub Release and no release tag exists on either repository
  (`gh release list` and the tags API on `Craidd-Studio-Public`, and
  `gh release list` on `Craidd-Studio-Staging`, returned nothing on
  23 December 2026).
- No binary release has been signed off. Earlier packages are debug or
  internal-test artifacts, including the lane packages below. None may be
  uploaded to a release.
- There is no `.github/` folder: no workflow, no release automation, no
  issue or release templates. There is no changelog.
- [Public-release quality gates](../uiux/public-release-quality-gates.md)
  PR-01 to PR-12 decide whether a candidate may ship. This policy only
  covers how a candidate that has passed them is shipped.

Remotes: `origin` is the staging repository
(`Craidd-Studio/Craidd-Studio-Staging`), `public` is the public one
(`Craidd-Studio/Craidd-Studio-Public`). Releases are published on `public`
only. **The operator alone approves and performs pushes, tags and
publication.** No agent or workflow does.

## 2. Distribution formats

| Format | Built today | Installed and tested | In the first release |
| --- | --- | --- | --- |
| `.deb` | Yes (built at `48c56fc`, not installed) | Ubuntu 26.04, Linux Mint 22.3 and Debian 13, from `409c7fa`. Not from the current candidate | Yes |
| `.rpm` | Yes (built at `48c56fc`, not installed) | Fedora Workstation 45, from `409c7fa` and `a7839d6`. Not from the current candidate | Yes |
| AppImage | Configured (`bundle.targets: "all"`), not built or checked for this policy | Never | No |
| Portable `.zip` or `.tar.gz` of the program | **No.** Nothing in the repository makes one, and Tauri's Linux bundler has no such target | Never | No |
| Source archives (`.zip`, `.tar.gz`) | GitHub attaches them to every release from the tag | Not tested as a build input | Present automatically |
| Run from source | `npm install` then `npm run tauri dev` ([README](../../README.md#getting-started)) | Yes, in development and the VM lanes | Documented, not a release asset |

The operator decided on 25 December 2026 that releases carry `.deb` and `.rpm`
only. Flatpak, Snap, AUR and package repositories (apt, dnf) are not configured.

A GitHub source archive is not a program download. Release notes must not
call it the `.zip` of Craidd Studio.

**Required before a format is added to a release:** it is built by the
release procedure, passes the checks in [section 8](#8-install-upgrade-and-uninstall-testing)
and is listed in this table. A portable archive also needs a script that
makes it, with the binary, desktop file, icons, `LICENSE` and notices.

### Package contents and metadata today

Source: [`tauri.conf.json`](../../src-tauri/tauri.conf.json); checked on
25 December 2026 by listing a `.deb` and an `.rpm` built from
`claude/release-packaging`. They have not been installed.

- Package name `craidd-studio`; runtime dependencies WebKitGTK 4.1 and GTK 3.
  External tools (compilers, language servers, debuggers, `perf`) are not
  bundled, by design ([AGENT.md](../../AGENT.md)).
- Both packages install the visible `craidd-studio.desktop` launcher, a
  hidden template launcher and an AppStream file
  (`appstreamcli validate-tree --no-net` passes on the `.deb` contents).
- Both declare Apache-2.0 or install its text (the `.rpm` header names the
  licence; the `.deb` installs `copyright`) and have a long description.
- Both install third-party notices and the Rust standard library's copyright
  file, under `/usr/share/doc/craidd-studio/` (`.deb`) or
  `/usr/share/licenses/craidd-studio/` (`.rpm`).
- Nothing is signed. The operator decided on 25 December 2026 that the first
  pre-release is published unsigned and says so.

`npm run notices` writes the notices
([`scripts/third-party-notices.mjs`](../../scripts/third-party-notices.mjs));
bundling runs it. It uses only what is on the build machine and fails on a
licence it does not accept, or on a component with no licence text that
[`scripts/notices-open.json`](../../scripts/notices-open.json) does not list.

### Licences and artwork

- **Licence texts.** Sixteen components ship none. Each text was downloaded
  from the project's own repository at the matching version and is kept, with
  its source, in [`scripts/licences/`](../../scripts/licences/record.json).
  The notices script fails when a recorded version no longer matches.
- **Codicon font** (inside `monaco-editor`): CC-BY-4.0, attributed to
  Microsoft Corporation in the notices.
- **Language icons** under `public/language-icons/`: unmodified from Devicon at
  a recorded commit, MIT ([record](../../public/language-icons/README.md)).
  The logos remain their owners' trademarks.
- **Craidd's own artwork** (the application icon, `app-craidd-icon.svg`,
  `CHeart.svg`): made by the operator in Photopea, with inspiration from AI.
- **Starter-project logos** are gone. `vite.svg` was unused. Tauri licenses
  its logo as CC-BY-NC-ND, so Tauri templates now show a plain window icon.

- **Contact.** Decided on 25 December 2026: the project's
  [GitHub issues page](https://github.com/Craidd-Studio/Craidd-Studio-Public/issues).
  No email address is given until the project has its own email server; one
  can be added in a later release. Both package descriptions and
  [the AppStream file](../../src-tauri/linux/com.skira21.craidd-studio.metainfo.xml)
  give the link. Issues are public, so they are no place for a security
  problem that is not fixed yet.

## 3. Platforms and architectures

Craidd Studio is Linux-only by design. There are no Windows or macOS builds.
The `.icns` and `.ico` icons in the bundle configuration do not imply any.

| Item | Policy |
| --- | --- |
| Architecture | `x86_64` (`amd64`) only. `aarch64` has never been built or tested |
| Supported distributions | Only those whose install tests passed on the release's own files. Candidates: Ubuntu 26.04, Linux Mint 22.3, Debian 13, Fedora Workstation 45 |
| Other distributions and versions | Untested. Say so in the release notes; do not list them as supported |
| C library floor | The release builds tested by the lanes need at most `GLIBC_2.39`, including builds on an Arch host with 2.44 (again at `48c56fc`). This was observed, not enforced |
| Arch Linux | Development host, running from source. No Arch package is produced |
| ChromeOS Linux environment | Earlier user reports only; not requalified |

**Required before the first release:** check the highest `GLIBC_` symbol
of each release binary (`objdump -T`) against the oldest supported
distribution.

## 4. Versioning and naming

### Where the version is stored today

All five read `0.1.0`.

| File | What uses it |
| --- | --- |
| [`src-tauri/tauri.conf.json`](../../src-tauri/tauri.conf.json) | Package version and file names; the About dialog (`getVersion()` in `AboutDialog.tsx`) |
| [`src-tauri/Cargo.toml`](../../src-tauri/Cargo.toml) | The version sent to language servers (`env!("CARGO_PKG_VERSION")` in `lsp/session.rs`) |
| [`package.json`](../../package.json) | npm metadata |
| `src-tauri/Cargo.lock` | Lock entry for `craidd-studio` |
| `package-lock.json` | Lock entry for the root package |

**Works today:** [`scripts/release-version.mjs`](../../scripts/release-version.mjs)
sets all five and fails, naming each place, when they differ from each other
or from a tag:

```bash
npm run version:set -- X.Y.Z
```

```bash
npm run version:check -- vX.Y.Z
```

Without a tag, the check only compares the files. It accepts no pre-release
suffix. No hook or workflow runs it, so the release procedure must.

### Rules

- Versions are `MAJOR.MINOR.PATCH`. While `MAJOR` is 0, a `MINOR` release may
  change project files or settings, and the release notes say so.
- **Every published build has its own number.** A published version is never
  rebuilt, replaced or reused, including a pre-release.
- **No `-alpha` or `-rc` suffix in the package version.** Debian version
  ordering ([Debian Policy, Version](https://www.debian.org/doc/debian-policy/ch-controlfields.html#version))
  treats `0.1.0-alpha.1` as newer than `0.1.0`, so the final release would
  look like a downgrade. Pre-release status is carried by
  GitHub's flag and the release title.
- Roadmap phase names and track labels (3.x, 3.5) are not versions.
- The tag is `vX.Y.Z`, annotated, on the exact commit that was built. A
  pushed tag is never moved.
- Title: `Craidd Studio X.Y.Z`, with ` (pre-release)` added where it applies.
- The bundle identifier `com.skira21.craidd-studio` names the user data
  folder. ShinkuKira21 chose it on 25 December 2026. Do not change it after
  the first release. Builds before that day used `com.skira24.craidd-studio`,
  so their window preferences are not carried over.

### Asset names

Tauri writes `Craidd Studio_0.1.0_amd64.deb` and
`Craidd Studio-0.1.0-1.x86_64.rpm`. GitHub rewrites spaces in asset names,
which would no longer match a checksum file. Rename before hashing and
testing:

| Asset | Name |
| --- | --- |
| Debian package | `craidd-studio_X.Y.Z_amd64.deb` |
| RPM package | `craidd-studio-X.Y.Z-1.x86_64.rpm` |
| Checksums | `SHA256SUMS` |
| Provenance | `craidd-studio-X.Y.Z-provenance.txt` |

Renaming the file does not change the package's own name or version.

## 5. Latest release and pre-release

| Designation | Meaning |
| --- | --- |
| Draft | Assets uploaded for checking. Not visible to the public |
| Pre-release | For testers. Gates may be open, and each open one is named in the notes. Never marked Latest |
| Latest | The newest release that the operator has approved for ordinary users |

A release is marked **Latest** only when all of these hold:

1. The quality gates PR-01 to PR-12 pass, or the operator has written down a
   narrower public scope and the gates for that scope pass.
2. Every asset passed [section 8](#8-install-upgrade-and-uninstall-testing)
   on the exact file being published, identified by SHA-256.
3. Version files, tag, About dialog and file names agree.
4. Checksums and the provenance record are attached.
5. Release notes state supported distributions, required external tools,
   experimental features and known limitations.

The [23 October assessment](public-release-readiness-2026-10-23.md) found the
project not ready for the public-release gate. Until a later assessment says
otherwise, anything published is a pre-release. The operator decided on 25
December 2026 that the first public binary is version `0.1.0`, a pre-release
and not Latest. `gh release create` marks a
release Latest by default, so pre-releases need `--prerelease --latest=false`.

## 6. Builds and provenance

### Works today

```bash
npm ci
```

```bash
npm run tauri build -- --bundles deb,rpm
```

The release profile in [`Cargo.toml`](../../src-tauri/Cargo.toml) uses LTO,
one codegen unit and stripped symbols. `npm ci` installs the versions in
`package-lock.json`. Output is under `src-tauri/target/release/bundle/`
unless `CARGO_TARGET_DIR` is set.

`npm run test:ui:build` and `--debug` builds are test artifacts and are
never released.

### Reproducibility

**Release packages are not reproducible. The program in them was, in the one
comparison made.** On 25 December 2026 the assembly script was run from two
clean local clones in different folders, one with spaces in its path, on the
Arch development host (same tools as each other, 6 Cargo jobs).

| Compared | Result |
| --- | --- |
| Program (`craidd-studio` as packaged) | Identical: SHA-256 `38bde270…7560`, 19,638,064 bytes |
| Every file inside the two `.deb` and the two `.rpm` packages, control data and the `.rpm` payload | Identical |
| The `.deb` files | **Different.** The archive and file times inside are the build times |
| The `.rpm` files | **Different** in three header fields: build time, file times and the header's SHA-256 |

A build on another machine, as another user, or with other tool versions has
not been compared. Release notes must not call the builds reproducible. The
hashes identify the files that were tested and published, which cannot be
recreated by rebuilding.

### Assembling the release files

[`scripts/assemble-release.mjs`](../../scripts/assemble-release.mjs) runs on a
checkout of the release commit:

```bash
CARGO_BUILD_JOBS=6 npm run release:assemble -- --tag vX.Y.Z
```

It refuses a tree with any change or untracked file, version files that differ
from each other or from a tag, and a tag that is on another commit. It runs
`npm ci` and a `--locked` build into a new, empty target folder, and writes to
`release-out/X.Y.Z/` the renamed packages, `SHA256SUMS` and the provenance
record. It maps the home, Cargo, rustup and checkout folders to neutral names
(`--remap-path-prefix`, keeping any flags the caller set) and writes nothing if
one of those paths is left in the program or in either package
([`scripts/release-paths.mjs`](../../scripts/release-paths.mjs)). A build made
any other way, including plain `tauri build`, still contains the builder's home
folder. It only reads from git: it does not push, tag or upload. `--offline`
builds from the npm and cargo caches. The formats are one list, `FORMATS`, at
the top of the script; `.deb` and `.rpm` are the formats the operator chose.

It was run on 25 December 2026 from clean local clones on the Arch
development host, without a tag. With the mapping turned off in a throwaway
clone, the check refused both packages. Those files are test builds. They were
not installed.

The provenance record holds the commit, tag, clean-tree check, distribution
and kernel, tool versions, lock file hashes, highest glibc symbol, the number
of open notice items, the commands, and each asset's size and SHA-256. It has
no host or user name, and no real build folder.

### Build environment

The operator chose a clean Linux Mint 22.3 VM on 25 December 2026.
[Building the release packages](build-release.md) gives the steps. The release's
Rust, Node and npm versions are pinned in
[`scripts/release-tools.json`](../../scripts/release-tools.json), and the
assembly script refuses other versions when given a tag. The record states the
versions used.

**Required before the first release:**

- Compare two clean builds of the same version in that VM, and make the
  tagged build there. The steps have run there as trial builds only, on 25
  December 2026 (two different version numbers, so not a comparison).
- Build the release from the tag, not from an agent worktree, a shared folder
  or an untagged commit. The script cannot tell where it runs.

A hand-written or script-written record states how a file was built. It is not
proof. GitHub artifact attestations would add verifiable provenance but need a
workflow, which does not exist and needs the operator's approval.

## 7. Checksums and integrity

**Works today:** the release assembly script writes `SHA256SUMS` from the
renamed packages and checks it. Nothing is signed.

**Required for every release:**

- Any change to a package after assembly means assembling again.
- After uploading to the draft, download every asset into an empty folder,
  run the check below, and compare with the digests GitHub shows. Publish
  only if both match.

```bash
sha256sum -c SHA256SUMS
```

- Release notes tell users to run that command before installing.

A checksum served beside the download detects damaged or swapped files only
by someone who cannot also replace the checksum. It is not a signature. The
release notes must call the packages unsigned while they are.

## 8. Install, upgrade and uninstall testing

The shared checklist (P1–P9) is
`docs/public-testing/linux-distros/checklist.md`. It and the results below
are on unmerged branches; read them with `git show <branch>:<path>`.

| Distribution | Evidence | Source built | Result |
| --- | --- | --- | --- |
| Ubuntu 26.04 | `claude/lane-ubuntu-worktree-setup-34898c:docs/releases/evidence/2026-11-18/ubuntu-26.04/package.md` | `409c7fa` | P1–P4, P7–P9 pass. P5, P6 not run |
| Linux Mint 22.3 | `claude/linux-mint-vm-setup-ed91d8:docs/releases/evidence/2026-11-19/linux-mint-22.3/package.md` | `409c7fa` | P1–P5, P7–P9 pass. P6 partial |
| Debian 13 | `claude/debian-13-vm-setup-18dd37:docs/releases/evidence/2026-11-18/debian-13.md` | `409c7fa` | P1–P4, P6–P9 pass; P5 recorded. The installed editor failed the separate edge case E1 (no styling) |
| Fedora Workstation 45 | `claude/lane-setup-fedora-vbox-5c44e4:docs/releases/evidence/2026-11-19/fedora-workstation.md` | `409c7fa` | P1–P4, P6, P8, P9 pass; P5 recorded; P7 same version only. E1 failed as on Debian |

These results do **not** carry over to a release. The candidate has changed
since, including the Content Security Policy that caused E1. "Upgrade" in
P7 means reinstalling the same version, or a build of it from another
machine. **An upgrade from one version to a newer one has never been
tested**, and neither has a downgrade.

### Required for every release, on each supported distribution

Start from a clean snapshot with no developer tools. Use the exact files to
be published and record their SHA-256.

| Step | Debian, Ubuntu, Mint | Fedora | Pass when |
| --- | --- | --- | --- |
| Install | `apt install ./craidd-studio_X.Y.Z_amd64.deb` | `dnf install ./craidd-studio-X.Y.Z-1.x86_64.rpm` | Only runtime dependencies are pulled in |
| Launch | Desktop launcher | Desktop launcher | One launcher, right icon; editor styled; terminal works |
| Upgrade | Install the previous release, use it, install the new one | Same with `dnf` | New version shown in About; settings and recent projects kept |
| Downgrade | `apt install --allow-downgrades ./<previous>.deb` | `dnf downgrade ./<previous>.rpm` | Previous version runs with the newer version's settings |
| Uninstall | `apt remove craidd-studio` | `dnf remove craidd-studio` | No program files or processes left |

The first release has no previous version: record upgrade and downgrade as
not applicable, and test an upgrade from a pre-release build if one was
published.

Uninstalling leaves `~/.craidd-studio/` and
`~/.local/share/com.skira21.craidd-studio/`. That is intended; the release
notes say so. A change to a settings or project file format needs its own
upgrade test.

Results go in `docs/releases/evidence/<date>/`. A step that was not run is
recorded as NOT RUN.

## 9. Approval, publication and rollback

### Publication

1. Freeze one commit. `npm run version:check -- vX.Y.Z` passes; the tree is
   clean.
2. Pass the quality gates on that commit.
3. Build in the release environment, rename, hash, write provenance.
4. Run section 8 on those files. Any rebuild restarts this step.
5. The operator reviews the evidence and approves in writing, naming the
   commit, the version, the asset hashes and Latest or pre-release.
6. The operator pushes the commit and tag to `public`.
7. The operator creates a **draft** release, uploads the assets and verifies
   them as in section 7.
8. The operator publishes, then downloads once from the public page and
   checks the hashes again.

Example for steps 7 and 8, run by the operator:

```bash
gh release create vX.Y.Z --repo Craidd-Studio/Craidd-Studio-Public --draft --verify-tag --title "Craidd Studio X.Y.Z" --notes-file notes.md craidd-studio_X.Y.Z_amd64.deb craidd-studio-X.Y.Z-1.x86_64.rpm SHA256SUMS craidd-studio-X.Y.Z-provenance.txt
```

```bash
gh release edit vX.Y.Z --repo Craidd-Studio/Craidd-Studio-Public --draft=false --latest
```

For a pre-release, replace `--latest` with `--prerelease --latest=false`.

### Rollback

A published download cannot be recalled from machines that have it.

- **Stop offering it.** Mark the previous good release Latest, mark the bad
  one as a pre-release and state the fault at the top of its notes. If there
  is no previous release, return it to draft.
- **Dangerous fault** (data loss, security): delete its assets, and keep the
  release page and tag with the explanation.
- **Fix forward** with a higher version that passes the same steps. Never
  replace a file under the same version or move the tag.
- **Tell users how to go back** using the downgrade commands in section 8,
  once those have been tested.

```bash
gh release edit vPREVIOUS --repo Craidd-Studio/Craidd-Studio-Public --latest
```

```bash
gh release edit vBAD --repo Craidd-Studio/Craidd-Studio-Public --prerelease --latest=false
```

## 10. Decisions and gaps

Posted to the Clanker Job Board (CJB) on 23 December 2026.

| Gap | Work needed before the first release | CJB job |
| --- | --- | --- |
| G1 | Version command and check: built, see section 4 | `5f78f234-53f7-47d2-97b0-a961810973cb` |
| G2 | Release assembly script: built, see section 6 | `124c4c36-3c3c-4763-8a9d-45ae79444b8c` |
| G3 | Packaging details, licence texts and artwork: built, see section 2 | `6e419b4c-9344-4ba8-828a-0da02fbef766`, `919a77f0-6077-49d3-a2b2-1f5b5285332b` |
| G4 | Install, upgrade, downgrade and uninstall of the candidate's packages (after G2, G3) | `9569c896-d4ae-40de-9498-1c4bd86a256a` |
| G5 | Tools pinned and build machine chosen (section 6); build and comparison in that VM open | `697ce4d7-bad4-43cc-a5e1-3d9ce9a0d4ea` |
| G6 | README claim about published builds: reworded | `c3ad3a81-fd25-4f7b-90ea-14f874b3a7bf` |

### Operator decisions, 25 December 2026

| Question | Decision |
| --- | --- |
| Formats | `.deb` and `.rpm` only |
| First public binary | A pre-release, not Latest |
| First version number | `0.1.0` |
| Signing | The first pre-release is unsigned and says so. A signing key, and who holds it, is decided before the first Latest |
| Build environment | A clean Linux Mint 22.3 VM |
| Application ID | `com.skira21.craidd-studio` |
| Contact | The GitHub issues page; no email address for now |

---

*Last updated: 25 December 2026. Author(s): ShinkuKira21.*
*This document is a design.*
