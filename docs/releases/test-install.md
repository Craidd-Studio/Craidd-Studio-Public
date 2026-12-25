# Testing the release packages on a clean machine

**Roadmap track:** Wider Linux IDE release gate.

[`scripts/qualify-package.sh`](../../scripts/qualify-package.sh) runs the
install, upgrade, downgrade and uninstall steps of the
[shipping policy](policy-shipping.md), section 8, and writes one result per
check. It uses no Craidd Studio source: copy the script and the two release
folders to the machine.

## Before the run

- A clean machine: no developer tools, no Craidd Studio, a desktop session and
  `sudo` that asks for no password.
- `new/`: the release folder from
  [`release:assemble`](build-release.md), unchanged.
- `old/`: a release folder with a **lower** version. Until there is a published
  release, this is a throwaway build of the same source as `0.0.9`, made only
  for this test. Never put it in a release folder or publish it.

The script refuses a package that does not match its `SHA256SUMS`, and records
the SHA-256 of what it installed.

## The run

```bash
./qualify-package.sh --new new --old old --out results clean install launch
```

Go through the checks it lists as `look`. Then the upgrade, which first
replaces the new version with the old one:

```bash
./qualify-package.sh --new new --old old --out results upgrade
```

In the old version, change a preference and open a project. Then:

```bash
./qualify-package.sh --new new --old old --out results upgrade
```

```bash
./qualify-package.sh --new new --old old --out results downgrade
```

```bash
./qualify-package.sh --new new --old old --out results remove
```

On Ubuntu, Debian and Mint, whose debugger is named `lldb-dap-N`, install the
package again and run this last, because it installs developer packages:

```bash
./qualify-package.sh --new new --old old --out results versioned-lldb
```

## Checks that need a person

The script writes these as `NOT RUN` with what to look at. Record each one:

```bash
./qualify-package.sh --out results record launch.editor PASS "colours and line numbers right"
```

`report` prints the results as a table for the evidence record, with the last
result of each check:

```bash
./qualify-package.sh --out results report
```

`results/` also holds the package lists before and after, the installed files,
the library list and the package manager's output.

---

*Last updated: 25 December 2026. Author(s): ShinkuKira21.*
*This document is a plan.*
