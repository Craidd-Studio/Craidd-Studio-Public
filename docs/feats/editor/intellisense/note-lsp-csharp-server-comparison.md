# Note: C# language server comparison

[Philosophy](../../../philosophies/ide_editor/intellisense/philosophy-intellisense.md) · [Stage 1 design, amendment A8](design-lsp-stage-1-rust.md) · [Stage 2 design (clangd)](design-lsp-stage-2-clangd.md) · [Grouped decisions](decisions-lsp-alpha-grouped.md) · [Alpha plan](plan-alpha-intellisense-three-languages.md)

**Status:** **Compared from web sources; no server was run.** C# is not designed here (see the [Stage 3 design](design-lsp-stage-3-csharp.md)). Web search was allowed on a second pass (30 November 2026) and returned package pages, a README index and Roslyn source listings, as **search results only: no page was opened in full**. No C# server is installed and `dotnet` on this host is broken (below), so **no `initialize` probe ran and no capability was measured.** Nothing was installed or repaired.

**Labels.** **Verified** = run or read on this host. **Docs** = a source page or source file seen in search results (package pages, the Roslyn source listing, README text); stronger than a snippet from a third party, weaker than a read. **Third-party** = a plugin or wrapper project describing the server. **Unchecked** = not looked at.

## Host note (Verified)

- `dotnet` is at `/usr/bin/dotnet`. The SDK is 10.0.114, and the only runtime installed is 11.0.0, so `dotnet --version` fails (the SDK wants runtime 10.0.14). No repair was made.
- Neither `roslyn-language-server` nor `csharp-ls` is installed, so no `initialize` probe was possible. **Nothing in the capability rows below was measured.**
- For Craidd this is itself a finding: a `dotnet` that exists but fails is a likely real-world state, and the usable check (Stage 1, decision on the toolchain role) should treat a failing `dotnet --version` as "not usable". See S-3 in the [register](decisions-lsp-alpha-grouped.md).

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

*Last updated: Phase 3 (comparison from web sources, 30 November 2026; no server run). Author: ShinkuKira21*
*This document is a note.*
