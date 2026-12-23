# Note: C# language server comparison

[Philosophy](../../../philosophies/ide_editor/intellisense/philosophy-intellisense.md) · [Stage 1 design, amendment A8](design-lsp-stage-1-rust.md) · [Stage 2 design (clangd)](design-lsp-stage-2-clangd.md) · [Grouped decisions](decisions-lsp-alpha-grouped.md) · [Alpha plan](plan-alpha-intellisense-three-languages.md)

**Status:** **Compared from web sources; no server was run.** C# is not designed here (see the [Stage 3 design](design-lsp-stage-3-csharp.md)). Web search was allowed on a second pass (30 November 2026) and returned package pages, a README index and Roslyn source listings, as **search results only: no page was opened in full**. No C# server is installed and `dotnet` on this host is broken (below), so **no `initialize` probe ran and no capability was measured.** Nothing was installed or repaired.

**Labels.** **Verified** = run or read on this host. **Docs** = a source page or source file seen in search results (package pages, the Roslyn source listing, README text); stronger than a snippet from a third party, weaker than a read. **Third-party** = a plugin or wrapper project describing the server. **Unchecked** = not looked at.

## Host note: the `dotnet` blocker (Verified, 1 December 2026; fixed by the user the same day)

Diagnosed read-only. Nothing was installed or changed; every test used a scratch folder with `DOTNET_CLI_HOME`, `NUGET_PACKAGES` and an empty NuGet source pointed there.

**What fails.** `dotnet --version` prints "You must install or update .NET to run this application", naming the framework `Microsoft.NETCore.App` **10.0.14** and finding only **11.0.0**. `dotnet --list-sdks` and `--list-runtimes` still work (`10.0.114`; runtimes 11.0.0).

**Exact cause.** The SDK and the runtime come from **different pacman packages with different major versions**:

| Package | Version | Origin | Installed |
|---|---|---|---|
| `dotnet-sdk` | 10.0.14.sdk114-2 | official `extra` | 12 Nov 2026 |
| `dotnet-targeting-pack` | 10.0.14.sdk114-2 | official `extra` | 12 Nov 2026 |
| `dotnet-host-bin` | 11.0.0.sdk100-1 | AUR `dotnet-core-bin`, built by `yay` | 13 Nov 2026 |
| `dotnet-runtime-bin` | 11.0.0.sdk100-1 | same | 13 Nov 2026 |
| `aspnet-runtime-bin` | 11.0.0.sdk100-1 | same | 13 Nov 2026 |

How it arose (from `/var/log/pacman.log`): the user had the **10.0.14 AUR `-bin` runtime and host** next to the official 10.0.14 SDK (that matched). On 13 November a `yay` update installed the AUR `dotnet-core-bin` **11.0.0** host, runtime and ASP.NET runtime. `dotnet-sdk` requires only `dotnet-runtime` without a version, and the `-bin` package provides `dotnet-runtime=11.0.0`, so pacman accepted the upgrade. The SDK 10 host (`dotnet.dll`) wants runtime 10.0.14 exactly and does not roll forward by default. This is an AUR-versus-official version skew, not a corrupt install. No `dotnet-sdk-11` package is installed.

**Does roll-forward work around it? Partly.**
- `DOTNET_ROLL_FORWARD=Major dotnet --version` prints `10.0.114` (so does `LatestMajor`). Verified. The CLI starts.
- `dotnet new console --no-restore` works (the template is local).
- **A build does not complete offline.** `dotnet restore` fails with `NU1101: Unable to find package Microsoft.AspNetCore.App.Ref`. The `packs` folder holds only `Microsoft.NETCore.App.Ref` and the apphost; the official `aspnet-targeting-pack` is not installed. A fresh restore would therefore download the missing reference pack from NuGet, which I did not do (a download needs the architect's permission). So "roll-forward gets `dotnet` running" is verified; "builds a console project" is **not** verified.
- A tool run from NuGet (`dotnet tool install`) uses restore too, so whether the C# servers can be installed under roll-forward is **Unchecked**.

**Fix the user could run (not run by this lane; it changes the system).** Replace the AUR 11.0.0 runtime packages with the official 10.0.14 ones, so every .NET package is the same version. **A single `pacman -S` does not work:** it was tried on 1 December 2026 and failed with "removing dotnet-host-bin breaks dependency 'dotnet-host>=11.0.0' required by dotnet-runtime-bin". The three AUR packages depend on each other, and the official `dotnet-runtime` and `aspnet-runtime` declare no conflict with them (the AUR ones only conflict with the 11.0.0 versions), so pacman can only remove the host. They have to go in one transaction, ignoring dependency checks, and the official ones installed right after:

```bash
sudo pacman -Rdd dotnet-runtime-bin aspnet-runtime-bin dotnet-host-bin
```

```bash
sudo pacman -S --needed dotnet-host dotnet-runtime aspnet-runtime aspnet-targeting-pack
```

Run them back to back; between them `dotnet-sdk` has no runtime. Whether anything else on this machine needs the 11.0.0 runtime is **Unchecked**; Craidd's own toolchain does not. If the user wants .NET 11 instead, the other route is an AUR 11.0.0 SDK, which this lane did not look for.

**Result after the user ran both commands (1 December 2026, re-checked read-only).**
- `pacman -Q` now shows the official `10.0.14.sdk114-2` for `dotnet-sdk`, `dotnet-targeting-pack`, `dotnet-host`, `dotnet-runtime`, `aspnet-runtime` and `aspnet-targeting-pack`. No `-bin` package remains.
- `/usr/bin/dotnet --version` prints `10.0.114`. Runtimes: `Microsoft.NETCore.App 10.0.14` and `Microsoft.AspNetCore.App 10.0.14`. **Verified.**
- A scratch `dotnet new console`, `dotnet restore` (against an empty source, so no download) and `dotnet build` succeed (0 warnings, 0 errors), and the built `lab.dll` prints "Hello, World!". **Verified**, in the scratch folder, no roll-forward variable set. The earlier `NU1101` is gone because `aspnet-targeting-pack` now provides the reference pack.
- So the blocker is **resolved on this host**. Whether `dotnet tool install` works here is still untested, because it downloads (see the design's download list).

**A second `dotnet` on this machine: `~/.dotnet` (not changed by this lane).** A separate Microsoft-script install sits in `~/.dotnet`: SDK `9.0.100`, runtime `9.0.0`. `~/.bashrc` (lines 11 to 14, duplicated) sets `DOTNET_ROOT=$HOME/.dotnet` and appends `~/.dotnet` and `~/.dotnet/tools` to the **end** of `PATH`. Which one wins:

| Context | `dotnet` found | `DOTNET_ROOT` | Result |
|---|---|---|---|
| Login shell (`bash -lc`) | `/usr/bin/dotnet`, then `/usr/share/dotnet/dotnet`, then `~/.dotnet/dotnet` | `/usr/share/dotnet` | `10.0.114` |
| Interactive shell (`bash -ic`, reads `.bashrc`) | same order on `PATH` | **`/home/skira24/.dotnet`** | `/usr/bin/dotnet` still wins the lookup |
| Craidd (`find_executable`, `toolchain.rs`) | first match on the process `PATH`, plus `~/.cargo/bin`; the desktop's `PATH` seen here has `/usr/share/dotnet` before any `~/.dotnet` | whatever the process inherited | `/usr/bin/dotnet` first, so `10.0.114` |

The earlier `9.0.100` came from a command line where `/usr/share/dotnet` had no runtime and the search reached the `~/.dotnet` copy. **Two risks remain, both Unchecked:**
1. **`DOTNET_ROOT` in an interactive shell points at the old 9.0 install.** A C# server installed as a .NET tool starts through an apphost that reads `DOTNET_ROOT`, so from a terminal it would look for runtime 10 in `~/.dotnet` (only 9.0.0 there). `csharp-ls` needs the .NET 10 SDK on the newest page. If a probe or a Craidd-launched server inherits that variable, it can fail with the same "install or update .NET" message. Craidd should pass the server a `DOTNET_ROOT` that matches the resolved `dotnet`, or not inherit one (a Stage 3 design question, S3-9).
2. **Craidd's discovery is a first-match-on-`PATH` rule,** so which copy it finds depends on how the app was launched. The toolchain role should show the resolved path and version, which it does, and the usable check should run that exact binary.

**Alternative: run the probes in a VM lane.** The Ubuntu, Mint, Debian and Fedora lanes have their own `dotnet`, so V-S1 and V-S2 can run there without touching this host. They still need a download (below), and the lane's own `dotnet` version is **Unchecked**.

**For Craidd's usable check.** On this host `dotnet` exists, fails, and `dotnet --list-sdks` still succeeds. The check must run `dotnet --version`, not just look for the binary, or it will offer a toolchain that cannot run (register S-3).

## A8 re-check

The philosophy's "The C# case, specifically" says "Roslyn does not ship a first-class LSP server" and that the community uses `csharp-ls` as a wrapper. A8 flags it.

- **Docs:** Microsoft publishes `roslyn-language-server` on NuGet as a .NET tool, with `linux-x64` and `linux-arm64` packages (version `5.12.0-1.26426.8` in the listing seen), and the Roslyn repository holds the server source (`Microsoft.CodeAnalysis.LanguageServer`). **"Does not ship" is out of date.**
- **Docs / Third-party:** Microsoft ships **prereleases only** (`dotnet tool install --global roslyn-language-server --prerelease`).
- **Third-party:** the server uses a **non-standard initialisation** (custom `solution/open` and `project/open` notifications), which is why Neovim needed a dedicated plugin. So "needs a bootstrap or wrapper" is still partly true.
- **Unchecked:** Microsoft's stated support for use outside its own editors.
- **Proposed replacement wording (not applied):** "Microsoft publishes a Roslyn-based language server as a prerelease .NET tool; it expects the client to send its own `solution/open` or `project/open` notifications. The community maintains `csharp-ls`, a standard-LSP server. Craidd's C# stage names one in the toolchain manifest and the user installs it; the choice is recorded in the Stage 3 design."

## Comparison

| Question | Roslyn language server (Microsoft) | `csharp-ls` (community) |
|---|---|---|
| Distribution | NuGet .NET tool plus platform packages. **Docs** | NuGet, `dotnet tool install --global csharp-ls`. **Docs** |
| Craidd installs it? | No; detect only | No; detect only |
| Launch | `roslyn-language-server --stdio` (exactly one of `--stdio` or `--pipe`). **Docs** (source). `--autoLoadProjects [n]` discovers projects from workspace folders; default off; optional cap, 500 if no value. **Docs** (source), default **Third-party** | `csharp-ls`, with `--solution <sln>` or the `csharp.solution` setting; `--diagnose`. **Docs** |
| Minimum dotnet SDK | **Unchecked** | .NET 10 SDK or later on the newest page seen; the README text seen still says .NET 8. Treat .NET 10 as current. **Docs**, conflicting |
| Licence | MIT. **Unchecked** against the package page | MIT. **Docs** |
| Runs outside VS Code | Yes, in practice: Neovim, via a plugin. Official support statement **Unchecked** | Built for generic editors. **Docs** |
| Needs from the client | **Non-standard:** after `initialize`, a `solution/open` notification (solution URI) or `project/open` (a list of project file URIs). Without them it relies on `--autoLoadProjects`, reported as less reliable and slower. **Third-party** and **Docs** (loader source). Other custom requests **Unchecked** | Standard LSP. Optional settings such as `csharp.solution` and `csharp.analyzersEnabled` (analyzers off by default). **Docs** |
| Project list from the `.cln` | **Fits:** `ServerContext.projects` maps to `project/open` | Via `--solution` only (one solution); a bare project list is **Unchecked** |
| Push or pull diagnostics | **Unchecked** | Push is evident (a fix for a client without `publishDiagnostics`); pull **Unchecked** |
| Completion, hover, definition, signature help | **Unchecked**, likely all four | Signature help since 0.5.0; definition, references, symbols, rename and refactorings listed. **Docs**. Completion and hover **Unchecked** |
| Stability | Prerelease only | Frequent releases (0.27.0 seen); one maintainer |

## What the Stage 1 adapter needs from either server

From the adapter trait (`language`, `document_extensions`, `resolve`, `configuration_section`, `workspace_layout`) and Stage 2's `ServerContext.args`:
- A resolved binary and launch arguments (`args` exists since Stage 2).
- A server root. For C# that is a `.sln` or `.csproj` directory; `ServerContext.projects` already carries the project list from the `.cln`.
- Either server will probably want a restore first (`dotnet restore`). Craidd does not run it. **Unchecked** whether a server does it itself.
- Which custom requests, if any, a generic client must answer. **Unchecked, and the one most likely to change the choice.**

## Fit with the three-layer rule

`.craidd` declares the language, the manifest names the tool, and preferences name the binary. Either server fits if it is a single executable on `PATH` or at a configured path. The Roslyn server may need a different install shape (a platform-specific package) than a global tool; **Unchecked**. The toolchain catalog currently has `csharp` as `sdk` (`dotnet`) and `debugger` (`netcoredbg`) only; a `language_server` role would be added, as clangd's was.

## Recommendation (provisional)

**`csharp-ls` for the Alpha leg; the Roslyn server as the planned alternative.**

- The Alpha directive prioritises functional completion and reuse of Stage 1. `csharp-ls` speaks standard LSP, so the adapter needs only `args` (`--solution`), which Stage 2 already added. The Roslyn server adds a **new adapter capability**: a notification sent after `initialized`, carrying the solution or project list. That is small, but it is new code on a shared seam, for the language the architect wants last.
- Against it: `csharp-ls` is a one-maintainer community project and needs the .NET 10 SDK, and Roslyn is the vendor's own server. That is a support-risk argument, not a functional one, and it belongs in the [register](decisions-lsp-alpha-grouped.md) (S-1).
- The Roslyn server's `project/open` fits the `.cln` project list better than `csharp-ls`'s single solution. If `.cln` projects do not match a `.sln`, that favours Roslyn.

This is a lean from package pages and third-party descriptions. **Do not treat it as a finding until** an `initialize` probe of each server has run on a machine where `dotnet` works, and the Roslyn support statement and its other custom requests are checked.

## To complete the comparison

A machine with a working `dotnet` (the host's SDK and runtime do not match), the user's installing the servers (Craidd installs nothing), the same read-only `initialize` and one-`didOpen` probe used for clangd, and the official Microsoft and project pages. Then fill the Unchecked rows, settle the A8 wording, and confirm or change the lean.

---

*Last updated: Phase 3 (comparison from web sources, 1 December 2026; no server run). Author: ShinkuKira21*
*This document is a note.*
