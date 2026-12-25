# Building the release packages

**Roadmap track:** Wider Linux IDE release gate.

The release `.deb` and `.rpm` are built in a clean Linux Mint 22.3 VM
([shipping policy](policy-shipping.md), section 6). On 25 December
2026 the setup steps and two trial builds (without `--tag`) ran there; no
tagged or release build has.

## Tools

| Tool | Version | Pinned in |
| --- | --- | --- |
| Rust | 1.100.1 | [`scripts/release-tools.json`](../../scripts/release-tools.json) |
| Node.js | 24.21.0 | the same file, and `.nvmrc` for those who use nvm |
| npm | 11.19.0, the one that comes with that Node.js | the same file |
| Tauri CLI and npm packages | As locked | `package-lock.json` |
| Rust crates | As locked | `src-tauri/Cargo.lock` |

The pins apply to releases only; they do not change what contributors use.
System packages are not pinned. Record them by taking a VM snapshot after
these steps.

## Once per VM

System packages:

```bash
sudo apt-get update
```

```bash
sudo apt-get install -y git curl wget file xz-utils build-essential libarchive-tools libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
```

Rust, with [rustup](https://rustup.rs):

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain none
```

```bash
. "$HOME/.cargo/env" && rustup toolchain install 1.100.1 --profile minimal && rustup default 1.100.1
```

Node.js, from nodejs.org with its checksum:

```bash
curl -fsSLO https://nodejs.org/dist/v24.21.0/node-v24.21.0-linux-x64.tar.xz && curl -fsSLO https://nodejs.org/dist/v24.21.0/SHASUMS256.txt && grep ' node-v24.21.0-linux-x64.tar.xz$' SHASUMS256.txt | sha256sum -c -
```

```bash
mkdir -p "$HOME/node" && tar -xJf node-v24.21.0-linux-x64.tar.xz -C "$HOME/node" --strip-components=1 && export PATH="$HOME/node/bin:$PATH"
```

## Each build

Clone onto the VM's own disk, not a shared folder, and check out the release
tag. A test build may clone from a `git bundle` of the commit instead.

```bash
export PATH="$HOME/node/bin:$HOME/.cargo/bin:$PATH"
```

In the clone, for a release:

```bash
npm run release:assemble -- --tag vX.Y.Z
```

Leave out `--tag` for a test build. The files are written to
`release-out/X.Y.Z/`. With `--tag`, other tool versions are refused. Set
`CARGO_BUILD_JOBS` if the VM runs short of memory.

---

*Last updated: 25 December 2026. Author(s): ShinkuKira21.*
*This document is a plan.*
