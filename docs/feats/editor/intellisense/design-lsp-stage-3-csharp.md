# Design: LSP Stage 3 — C# through a Roslyn-based language server

[Philosophy](../../../philosophies/ide_editor/intellisense/philosophy-intellisense.md) · [Stage 1 design](design-lsp-stage-1-rust.md) · [Stage 2 design](design-lsp-stage-2-clangd.md) · [C# server comparison](note-lsp-csharp-server-comparison.md) · [Alpha plan](plan-alpha-intellisense-three-languages.md) · [Grouped decisions](decisions-lsp-alpha-grouped.md)

**Roadmap track:** Phase 3 language intelligence, Stage 3. See the [current roadmap](../../../roadmaps/Roadmap-v0.0.4A.md).

**Status:** **Draft for the architect.** It proposes; it decides nothing. **No code is written, and none starts until the architect has approved both this design and the V-S probe results** (1 December 2026 directive). The server is **not chosen**: the [comparison](note-lsp-csharp-server-comparison.md) is from web sources only and no C# server has been run. Stage 1 is not accepted, and under the [three-language directive](plan-alpha-intellisense-three-languages.md) Rust's open gates do not gate this stage.

**Applies to:** C# projects, through a language server from the user's own install.

**Governs:** What Stage 3 reuses from Stages 1 and 2, what has to change, how projects reach the server, what the user sees when `dotnet` or the server is unusable, and what must be measured. Priority features, in the architect's order: functional completion, diagnostics, hover, definition, signature help, project awareness.

## Where things stand

- Stage 1 (Rust) is implemented and not accepted. Stage 2 (C and C++) has an approved design and an implementation leg; its adapter added `ServerContext.args`, per-file language id, a build-directory input and signature help as a capability-checked provider.
- This host's `dotnet` was broken (official SDK 10.0.14 with an AUR 11.0.0 runtime) and **was fixed by the user on 1 December 2026**: `dotnet --version` prints `10.0.114` and a scratch console project builds and runs. Cause, fix, result and a second `~/.dotnet` install (SDK 9.0.100, and a `DOTNET_ROOT` in interactive shells that points at it) are in the [host note](note-lsp-csharp-server-comparison.md#host-note-the-dotnet-blocker-verified-1-december-2026). No C# server is installed yet. Every capability claim below is therefore **labelled by source** in the comparison, and **V-S probes must run before code is called done.**

## How sure each claim is

| Claim | Label |
|---|---|
| Microsoft publishes a prerelease Roslyn language server on NuGet; `--stdio` and `--autoLoadProjects` exist | Docs (package pages, source listing) |
| It expects `solution/open` or `project/open` notifications after `initialize` | Third-party plus Docs (loader source) |
| `csharp-ls` is standard LSP, MIT, takes `--solution`, needs the .NET 10 SDK on the newest page | Docs, with a conflicting older README |
| Either server's capability list, pull versus push diagnostics, restore behaviour | **Unchecked** |
| Behaviour on this host | Verified: no server installed, `dotnet --version` fails |

## What Stage 3 reuses as it is

The Stage 1 registry, per-window sessions, `LaunchGate` and deferred launch, pending tabs, both diagnostic routes merged at display, readiness gating, health and Restart, the message classes, hover and completion rules (atomic or rejected acceptance), and the ownership and identity rules. Two Linked Windows keep independent server and editor state, as before. **No new UI surface is required for the Alpha.**

## What has to change

| Area | Change | Size |
|---|---|---|
| Adapter | A `csharp` `LanguageAdapter`: `document_extensions` `cs` only for the Alpha; `resolve` finds the server; `workspace_layout` picks the root | New file, mirrors `rust_adapter.rs` and the Stage 2 clangd adapter |
| Toolchain catalog | Add a `language_server` role to `csharp` (today `sdk` = `dotnet` and `debugger` = `netcoredbg` only). Detect only, never install. The usable check runs `dotnet --version` for the SDK and treats a failure as **not usable** (the host's state) | Small |
| Launch | Binary plus `args`: for `csharp-ls`, `--solution <sln>` when one is chosen; for Roslyn, `--stdio` and either `--autoLoadProjects` or a post-`initialized` notification (below) | `args` already exists |
| Post-initialize hook | **Only if the Roslyn server is chosen:** an optional adapter hook that sends `solution/open` or `project/open` after `initialized`. Not needed for `csharp-ls` | Small, new, on a shared seam |
| Identity | `(implementation, resolved root, configuration)` as Stage 1. Configuration includes the server binary, version, and the chosen solution or project list | Reuse |
| Capabilities | Request completion, hover, definition and signature help; take pull diagnostics where the server advertises `diagnosticProvider`, else push only (as clangd) | Reuse, by capability check |

## Project awareness

The server needs to know which projects exist. The `.cln` already carries the project list (`ServerContext.projects`).

- **Root:** the directory of the `.sln` if the `.cln` names or implies one, else the common ancestor of the project files. Craidd reads, never writes: no `.sln`, `.csproj` or `global.json` is created or edited.
- **`csharp-ls`:** pass `--solution <sln>` when a solution is known. With only a bare project list the behaviour is **Unchecked** (V-S3), and the fallback is the server's own discovery from the root.
- **Roslyn:** send `project/open` with the project URIs (a direct fit for the `.cln` list), or `solution/open` with a `.sln`, or fall back to `--autoLoadProjects`, which sources describe as less reliable and slower.
- **Restore:** Craidd does not run `dotnet restore`. Whether a server restores itself is **Unchecked** (V-S4). If not, unresolved references appear as diagnostics, and the chip or Output names the likely cause (decision S3-5).

## When it is not usable

One rule, the same as Stage 1: the chip and Output say what is wrong and what the user can do, and nothing is installed. Cases, from this host and the sources:

- `dotnet` missing or failing (**this host**): the usable check fails, the chip says so, no server launches.
- Server not installed: the chip names the manifest's tool; the user installs it.
- SDK older than the server needs (`csharp-ls` needs .NET 10 on the newest page): surfaced from the server's own start-up error in Output, since Craidd cannot read the requirement. **A broken start must not leave a silent chip**; the stderr ring is the evidence, as Stage 2's V-C6 found for clangd.

## Testing

Fake-server tests reuse Stage 1's harness: launch args, the post-`initialized` hook (if built), root and project selection, the unusable `dotnet` case, and C# ownership and identity. A real-server smoke test is **opt-in** and needs a machine where `dotnet` works. Independent verification runs the V-S items.

## Verification (new V-S items; harness-observed, pending user review)

| # | Question | Informs |
|---|---|---|
| V-S1 | `initialize` reply of each server on a lab solution: advertised capabilities, `diagnosticProvider`, signature-help triggers | S3-1, S3-3 |
| V-S2 | Does the Roslyn server run standalone over stdio, and what must a generic client answer beyond `solution/open` and `project/open`? | S3-1 |
| V-S3 | `csharp-ls` with only a project list and no `.sln` | S3-2 |
| V-S4 | Does either server restore packages itself, and what appears if it does not? | S3-5 |
| V-S5 | Completion, hover, definition and signature help on the lab, with timings | Priority features |
| V-S6 | Two Linked Windows on one solution: independent servers and editor state | Directive priority 3 |
| V-S7 | Closing the window or killing the server leaves no `dotnet` or server child (as G6) | Release blockers |
| V-S8 | A `.cs` file outside any project; a symlinked path (as V-C11) | Identity |

## What the probes would download (needs the architect's permission; nothing downloaded)

V-S1 and V-S2 need both servers from NuGet. **Nothing has been downloaded.** For the architect's approval:

| Item | From | Rough size (Unchecked; from package pages, confirm before approving) | Installed to |
|---|---|---|---|
| `csharp-ls` (.NET tool, framework-dependent) | `https://api.nuget.org/v3/index.json`, package `csharp-ls` | Tens of MB with its dependencies (Roslyn assemblies) | `<scratch>/cs-tools/csharp-ls/` |
| `roslyn-language-server` (.NET tool, prerelease) and its `roslyn-language-server.linux-x64` platform package | same source | Likely 50 to 100 MB or more (it bundles the Roslyn host) | `<scratch>/cs-tools/roslyn/` |
| Any reference pack the restore asks for (for example `Microsoft.AspNetCore.App.Ref` for a lab project, seen on this host) | same source | Tens of MB | `<scratch>/nuget/` |

**Where and how.** A throwaway scratch folder only, **never** `~/.dotnet/tools` or the global tool path:
- `dotnet tool install --tool-path <scratch>/cs-tools/<name> <package> [--prerelease]`
- With `DOTNET_CLI_HOME=<scratch>/home` and `NUGET_PACKAGES=<scratch>/nuget`, so the user's `~/.dotnet`, `~/.nuget` and PATH are untouched, and no `dotnet workload` or `dotnet new` template install runs.
- Deleted when the probes end.

**Prerequisite, now met on this host:** `dotnet` runs (`10.0.114`). The probes must run with `DOTNET_ROOT=/usr/share/dotnet` set explicitly, so the interactive-shell `DOTNET_ROOT` (the old `~/.dotnet` 9.0 install) is not inherited. Tool install under that setting is **Unchecked**. A VM lane remains the alternative.

**Not downloaded or run:** NuGet package restore of a lab solution beyond the above, any VS Code extension, any `dotnet workload`.

## Not in Stage 3

Razor, `.csx`, Unity and Visual Studio-specific projects, source generators' output as editable files, decompiled-source navigation, solution-wide analyzers beyond the server's defaults, any NuGet or `dotnet` command run by Craidd, and the debugger (separate role). Per the directive, performance tuning and advanced features wait for consolidation.

## Decisions for the architect

Each carries the recommendation put to the architect. All are **proposed, none approved.** Non-blocking ones also appear in the [register](decisions-lsp-alpha-grouped.md).

1. **S3-1. Which server.** Microsoft's Roslyn server (vendor-published, prerelease, non-standard open handshake) or `csharp-ls` (community, standard LSP, .NET 10 SDK). Recommend **`csharp-ls` for the Alpha leg, Roslyn as the planned alternative**, because it needs no new adapter hook; **revisit after V-S1 and V-S2**.
2. **S3-2. Project selection.** Root from the `.sln`, else the common ancestor of the `.cln` projects. Recommend **solution first, then the project list**, with the fallback as server discovery.
3. **S3-3. Diagnostics routes.** Use pull if advertised, push otherwise, as Stage 2. Recommend **accept whatever the server advertises**, no C#-specific logic.
4. **S3-4. Post-initialize hook.** Build it only if Roslyn is chosen. Recommend **do not build it speculatively**.
5. **S3-5. Restore.** Craidd never runs it. Recommend **name it in the Alpha notes** and surface the cause when references fail to resolve.
6. **S3-6. Failing `dotnet`.** Treat a failing `dotnet --version` as "not usable" (as on this host). Recommend **yes**.
7. **S3-7. Per-language switch** (Stage 1 decision 61, unapproved). Conditional: a C# row only if 61 is approved. `CRAIDD_LSP=0` already covers all languages. Recommend **same default as Rust and C/C++**.
8. **S3-8. Philosophy A8.** Replace the wording with the proposed text in the comparison note. Recommend **yes, after S3-1**.
9. **S3-9. `DOTNET_ROOT` for the server.** Launch the server with a `DOTNET_ROOT` that matches the resolved `dotnet`, not the inherited value (on this host an interactive shell points it at a 9.0 install). Recommend **yes**, and record it in the configuration identity.

---

*Last updated: Phase 3 (Stage 3 C# design drafted for the architect, 1 December 2026). Author: ShinkuKira21*
*This document is a design.*
