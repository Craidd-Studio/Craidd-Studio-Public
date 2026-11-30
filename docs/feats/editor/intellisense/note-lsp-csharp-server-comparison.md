# Note: C# language server comparison (partial)

[Philosophy](../../../philosophies/ide_editor/intellisense/philosophy-intellisense.md) · [Stage 1 design, amendment A8](design-lsp-stage-1-rust.md) · [Stage 2 design (clangd)](design-lsp-stage-2-clangd.md) · [Grouped decisions](decisions-lsp-alpha-grouped.md) · [Alpha plan](plan-alpha-intellisense-three-languages.md)

**Status:** **Partial. Most claims are Unchecked, and the recommendation is provisional.** C# is not designed here. The comparison was meant to use official documentation and a lab run. In this pass the web search tool was **denied permission** after the first search round, no C# server is installed on this host, and `dotnet` on this host is broken (below). Nothing was installed or repaired. What follows separates what was seen from what was only read in a search snippet or not checked at all. It should be completed, not trusted as it stands.

**Labels.** **Verified** = run or read on this host. **Docs** = read in a source page by this lane (none in this pass). **Search** = seen in a search result snippet only, not a source page. **Unchecked** = not looked at.

## Host note (Verified)

- `dotnet` is at `/usr/bin/dotnet`. The SDK is 10.0.114, and the only runtime installed is 11.0.0, so `dotnet --version` fails (the SDK wants runtime 10.0.14). No repair was made.
- Neither `roslyn-language-server` nor `csharp-ls` is installed, so no `initialize` probe was possible. **Nothing in the capability rows below was measured.**
- For Craidd this is itself a finding: a `dotnet` that exists but fails is a likely real-world state, and the usable check (Stage 1, decision on the toolchain role) should treat a failing `dotnet --version` as "not usable". See S-3 in the [register](decisions-lsp-alpha-grouped.md).

## A8 re-check

The philosophy's "The C# case, specifically" says "Roslyn does not ship a first-class LSP server" and that the community uses `csharp-ls` as a wrapper. A8 flags it.

- **Search:** Microsoft publishes a Roslyn language server on NuGet (a `roslyn-language-server` .NET tool and platform packages, prerelease at the time), launched with something like `roslyn-language-server --stdio --autoLoadProjects`. If so, "does not ship" is out of date, and the accurate statement is narrower.
- **Unchecked:** whether it is supported for use outside Microsoft's own editors, its version policy, and whether prerelease is the only channel.
- **Proposed replacement wording (not applied, for the architect):** "Microsoft publishes a Roslyn-based language server as a prerelease .NET tool, and the community maintains `csharp-ls`. Craidd's C# stage names one of them in the toolchain manifest and the user installs it. Which one, and at what support level, is recorded in the C# comparison note." This removes the factual claim that may be wrong and keeps the design's position. Confirm the first sentence against Microsoft's page before it is applied.

## Comparison

| Question | Roslyn language server (Microsoft) | `csharp-ls` (community) |
|---|---|---|
| Distribution | NuGet, as a .NET tool and platform packages. **Search**; **Unchecked** against the package page | NuGet, `dotnet tool install --global csharp-ls`. **Search** |
| Installed by Craidd? | No. Craidd detects only, in every case | No |
| Launch command | `roslyn-language-server --stdio` plus project-loading options such as `--autoLoadProjects`. **Search**; options **Unchecked** | `csharp-ls`, with `--solution` to name a solution and `--diagnose` for diagnostics. **Search** |
| Minimum dotnet SDK | **Unchecked** | Recent releases need the .NET 10 SDK; an earlier release needed .NET 8. **Search**; **Unchecked** |
| Licence | MIT. **Search** | **Unchecked** |
| Runs outside VS Code | One third-party page says it is designed to work with an editor extension and is not intended to run standalone. Secondhand. **Unchecked** | Community server built for generic editors. **Search** |
| Needs from the client (init options, custom requests, restore) | **Unchecked** | **Unchecked** |
| Project and solution loading | `.sln` or project files; how a project list from the `.cln` is passed is **Unchecked** | `.sln`, via `--solution`. Project list from the `.cln`: **Unchecked** |
| Push or pull diagnostics | **Unchecked** (Stage 1's design handles both routes, so either works; only the idle route differs) | **Unchecked** |
| Completion, hover, definition, signature help | **Unchecked**; both are Roslyn-based, so all four are likely | **Unchecked** |
| Stability, cadence | Prerelease. **Search** | **Unchecked** |

## What the Stage 1 adapter needs from either server

From the adapter trait (`language`, `document_extensions`, `resolve`, `configuration_section`, `workspace_layout`) and Stage 2's `ServerContext.args`:
- A resolved binary and launch arguments (`args` exists since Stage 2).
- A server root. For C# that is a `.sln` or `.csproj` directory; `ServerContext.projects` already carries the project list from the `.cln`.
- Either server will probably want a restore first (`dotnet restore`). Craidd does not run it. **Unchecked** whether a server does it itself.
- Which custom requests, if any, a generic client must answer. **Unchecked, and the one most likely to change the choice.**

## Fit with the three-layer rule

`.craidd` declares the language, the manifest names the tool, and preferences name the binary. Either server fits if it is a single executable on `PATH` or at a configured path. The Roslyn server may need a different install shape (a platform-specific package) than a global tool; **Unchecked**. The toolchain catalog currently has `csharp` as `sdk` (`dotnet`) and `debugger` (`netcoredbg`) only; a `language_server` role would be added, as clangd's was.

## Recommendation (provisional)

**Lean: Microsoft's Roslyn language server**, if Microsoft's page confirms it runs standalone over stdio on Linux and supports use outside its own editors, because a vendor-published server is the lower long-term risk for a public Alpha, and the licence appears permissive. **Fall back to `csharp-ls`** if it does not, or if the Roslyn server needs custom client requests that Craidd would have to implement, since `csharp-ls` was built for generic editors.

This is a lean from snippets, **not a finding**. It is wrong to design around it until these three are checked:
1. Standalone use and support policy for the Roslyn server.
2. Custom client messages either server needs.
3. An `initialize` probe of each, on a machine where `dotnet` works.

## To complete the comparison

A machine with a working `dotnet` (the host's SDK and runtime do not match), the user's installing the servers (Craidd installs nothing), the same read-only `initialize` and one-`didOpen` probe used for clangd, and the official Microsoft and project pages. Then fill the Unchecked rows, settle the A8 wording, and confirm or change the lean.

---

*Last updated: Phase 3 (partial comparison, 30 November 2026). Author: ShinkuKira21*
*This document is a note.*
