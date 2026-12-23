# Note: C# language server comparison (to do)

[Philosophy](../../../philosophies/ide_editor/intellisense/philosophy-intellisense.md) · [Stage 1 design, amendment A8](design-lsp-stage-1-rust.md) · [Stage 2 design (clangd)](design-lsp-stage-2-clangd.md)

**Status:** To do. **C# is not designed here.** This note records a statement that must be re-checked before the C# stage is designed, and what the re-check has to answer.

## What needs re-checking

The philosophy's "The C# case, specifically" says "Roslyn does not ship a first-class LSP server" and that the community uses `csharp-ls` as a wrapper. Amendment A8 (Stage 1 design, "Philosophy amendments required") flags it: the statement may no longer hold, and it should be compared against Microsoft's current Roslyn language server and `csharp-ls`, on Linux.

## What a first search suggests (not verified, not a conclusion)

From a single web search on 29 November 2026, with package pages only and no head-to-head comparison:

- Microsoft appears to publish the Roslyn language server on NuGet as platform-specific packages (for example a `roslyn-language-server.linux-x64` package), at a prerelease version when the search ran. If so, "does not ship" may be out of date, while "needs a bootstrap or a wrapper" may still be true.
- One third-party project says the Microsoft server is designed to work with an editor extension and is not intended to run standalone. That claim is secondhand and unchecked.
- `csharp-ls` is a community project, not affiliated with Microsoft, installed as a .NET tool. Its required .NET SDK version has changed between releases (the pages seen mention .NET 8 for one release and a newer SDK for a later one).

Treat every line above as a lead to check, not a finding.

## What the comparison must answer

1. Does Microsoft's server run standalone over stdio on Linux, and with what launch command, arguments and prerequisites? Is it supported for use outside Microsoft's own editors, and what is the stated support and version policy (prerelease only?)
2. What does it need from the client: initialization options, custom requests, solution or project loading (`.sln`, `.csproj`), restore, and any custom messages that a generic client must answer?
3. The same for `csharp-ls`: required SDK, how it finds the solution, stability and release cadence.
4. Pull and push diagnostics and the other capabilities from the Stage 1 list, on each, from an `initialize` reply on a lab workspace, not from documentation.
5. The installation story for a user with `dotnet` only, and what "Craidd detects and never installs" looks like for each.
6. Which fits the three-layer rule (`.craidd` declares the language, the manifest names the tool, preferences name the binary), given that `ServerContext.projects` already carries the project list from the `.cln`.

## How to do it

Run both servers against a lab C# workspace with the same read-only probing used for clangd in the Stage 2 draft: an `initialize` over stdio, the capability list, and one `didOpen`. Record versions and commands. Use official Microsoft and project documentation as sources and mark anything not checked. Do the comparison before any C# design, and then amend A8 or withdraw it.

---

*Last updated: Phase 3 (note, 29 November 2026). Author: ShinkuKira21*
*This document is a note.*
