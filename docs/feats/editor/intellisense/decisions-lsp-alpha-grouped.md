# Register: grouped non-blocking decisions for the Alpha MVP (Rust, C/C++, C#)

[Alpha plan, three languages](plan-alpha-intellisense-three-languages.md) · [Stage 1 design](design-lsp-stage-1-rust.md) · [Stage 2 design](design-lsp-stage-2-clangd.md) · [Stage 2 probes](results-lsp-stage-2-probes.md) · [C# comparison](note-lsp-csharp-server-comparison.md) · [Stage 3 design](design-lsp-stage-3-csharp.md)

**Status:** Draft register, started 30 November 2026. It **decides nothing and accepts nothing.** It exists so the architect reviews non-blocking decisions together, not one at a time while implementation runs. "Defer" in this file means "not now"; it never means accepted, and every item keeps its status in its source document.

**How to read it.**
- **Blocks Alpha?** is *No* for everything here unless the row says otherwise. A genuine release blocker (data loss, crash, wrong document identity, session isolation) is not a register entry; it is fixed when found.
- **Owner** is who prepares the answer. The decision is the architect's in every case.
- Evidence labels are the sources' own: "harness-observed, pending user review" is not human sign-off.
- Items are added as they surface. Nothing is removed without a recorded answer.

---

## Stage 1 (Rust)

| # | Decision | Source | Owner | Blocks Alpha? | State |
|---|---|---|---|---|---|
| R-1 | **Decision 61, a per-language IntelliSense switch** in Preferences → Toolchain, with `CRAIDD_LSP=0` always winning | [Stage 1 design, decision 61](design-lsp-stage-1-rust.md) | Documentation, then Implementation | **Yes for the Rust "off by default" condition** in the [Rust readiness plan](plan-alpha-readiness-lsp-rust.md) (condition 6); no for C++ and C# code | Proposed, unapproved. S2-13 depends on it |
| R-2 | **Ratification pack:** DA-4, DA-8, DA-11 and DA-14 are stand-ins awaiting ratify or revise | [Ratification pack](ratification-lsp-stage-1.md) | Architect | No (Stage 1 acceptance needs it) | Open |
| R-3 | **Build-problems cap of 500 rows** and the Problems row cap: keep, make configurable, or paginate | Human checklist (showing 500 of N); results, retention bounds | Implementation | No | Initial proposal (◇); the record shows the cap engaged and stated in the header |
| R-4 | **Linked-window status mismatch:** counts differ across linked windows and recount on each save | [Human findings, 16 November](human-findings-2026-11-16.md) | Implementation | Open question: not shown to lose data; confirm with Verification | Open finding, separate from the cap |
| R-5 | **Craidd-native file watcher** feeding `didChangeWatchedFiles` (the seam recorded in Stage 1) | Results, "Deferred and not tracked as blockers"; Stage 2 S2-7 | Documentation | No | Deferred. Shared with S2-7 |
| R-6 | **Yellow dirty dot hiding the white dot** (unsaved state versus another indicator) | [Human findings](human-findings-2026-11-16.md) (disk, editor and diagnostics consistency) | Implementation | No, unless it hides a real unsaved-state mismatch | Open; the origin of that dirty state was not established |
| R-7 | **Getting Started window** after the last solution closes | [Public release sweep](../../../uiux/design-public-release-sweep.md#public-release-alpha-closing-the-last-solution); plan condition 7 | Implementation | Architect's call (Alpha scope) | Recorded requirement, not implemented |
| R-8 | **V7: the rustup shim** when the component is missing | [Results, V7](results-lsp-stage-1.md) | Verification (needs a real rustup machine) | Release qualification, not an LSP-code blocker | Unverified; installed binary accepted for the current environment |

## Stage 2 (C and C++, clangd)

Approved as recommended on 29 November 2026 except where marked. The first three are the Stage 2 design's own deferred or conditional entries.

| # | Decision | Source | Owner | Blocks Alpha? | State |
|---|---|---|---|---|---|
| C-1 | **S2-4 background indexing.** On by default in clangd; the index is written next to the loaded database. With `--compile-commands-dir` that is the build directory. If the database is in the source root, the index lands in the source tree, outside "Craidd never writes". | Stage 2 S2-4; probe V-C1 (229 files, 0.9 MB for a 5-file lab; ~1.1 s CPU; 286 MB peak) | Documentation, with Verification | No | Deferred ("defer until V-C evidence"); the evidence now exists. Not decided |
| C-2 | **S2-7 compilation-database changes.** A rewritten `compile_commands.json` is picked up only when that file is next edited; other open files stay stale; nothing tells the user. Manual ↻ Restart, or a watcher (see R-5)? | Stage 2 S2-7; probe V-C3 | Documentation | No | Deferred. Evidence does not choose between the two |
| C-3 | **S2-8 user `.clangd` files.** Applied by default and invisible to Craidd's configuration identity; `--enable-config=false` turns it off. Accept and name it, or switch it off? | Stage 2 S2-8 (approved: accept and name); probe V-C7 | Documentation | No | Approved as recommended; the probe confirms the facts |
| C-4 | **S2-13 the switch for C and C++**, conditional on R-1 | Stage 2 S2-13 | Documentation | No | Conditional; not in force |
| C-5 | **S2-15 header diagnostics.** Rely on clangd. An error inside a function body in an unopened header stays hidden until the header is opened. Name it in the Alpha notes? | Stage 2 S2-15 (approved: rely on clangd); probe V-C5 | Documentation | No | Approved as recommended; the probe shows the hidden-error case |
| C-6 | **A broken compilation database gives the user no message.** Only a line on stderr; the file falls back to guessed flags and shows false "file not found" errors. Surface it in the chip or Problems? | Probe V-C6 (partial); server-health rule | Implementation | No | New finding; no decision yet |
| C-7 | **The "inferred command" note** (the chip note for a header) appears only at `--log=info`. At the design's `--log=error` it is not emitted, so it needs Craidd's own logic or a log level. | Probe V-C4 (partial) | Implementation | No | New finding |
| C-14 | **Missing-compile-database UX, chip.** How the chip warning looks and what it says when no `compile_commands.json` is found (the design's banner case): wording, colour, whether it names the next step | Stage 2 design (compilation database); Implementation, this is theirs to make | Implementation | No | Implementation decision; for review |
| C-15 | **Missing-compile-database UX, provisional diagnostics.** How diagnostics produced with guessed flags are marked (answered by C-16, for review) (probe: 6 false "file not found" errors on a project with no database) so users do not trust them as real errors | Probe features run on `proj-nodb`; same | Implementation | No | Implementation decision; for review |
| C-16 | **Provisional diagnostics, as built:** labelled "clang · provisional" with an amber chip and a Problems notice; clangd's severity is **kept**, not lowered. Settles how C-15's marking looks. | Implementation, `fix/lsp-stage-2-ide-issues` (`684cb5b`, `4313447`) | Implementation | No | **Awaiting the architect's review.** Alternative not taken: lower severity |
| C-8 | **Build-slot fallback** when the selected Build configuration targets a different project | Implementation, `feat/lsp-stage-2-clangd` (`c8b52a8..197bb62`) | Implementation | No | Implementation decision; for review |
| C-9 | **Headers are sent as `cpp`**, even in C projects | Same | Implementation | No | Implementation decision; for review |
| C-10 | **One leading word before "clangd version" is accepted** by the usable check | Same | Implementation | No | Implementation decision; for review |
| C-11 | **The `--query-driver` list is skipped for a database over 64 MiB** | Same | Implementation | No | Implementation decision; for review. Related to probe V-C2. No longer applies: the option is never passed since 1 January 2027 |
| C-12 | **Signature help is now on for Rust too.** This is a Stage 1 behaviour change. | Same | Implementation | No, but it touches a Stage 1 surface still under review: record it against Stage 1 | Implementation decision; for review |
| C-13 | **Versioned binary names such as `clangd-18` are not looked for** (V-C9) | Same | Implementation | No (some distributions ship only a versioned name; see the distro lanes) | Implementation decision; for review |

## Stage 3 (C#)

| # | Decision | Source | Owner | Blocks Alpha? | State |
|---|---|---|---|---|---|
| S-1 | **Which server:** Microsoft's Roslyn language server or `csharp-ls` | [C# comparison](note-lsp-csharp-server-comparison.md) | Documentation | **Yes for C# work**: the server choice precedes the C# design | Open. The comparison is from web sources, no server run; provisional lean `csharp-ls`, Roslyn the alternative ([design S3-1](design-lsp-stage-3-csharp.md)) |
| S-2 | **Amend philosophy A8** ("Roslyn does not ship a first-class LSP server") | Comparison, "A8 re-check" | Documentation | No | Replacement wording proposed in the note, not applied |
| S-3 | **Minimum dotnet SDK, and a failing `dotnet`** (this host was official SDK 10.0.14 with AUR runtime 11.0.0, **fixed by the user 1 December 2026**; cause, fix and the `~/.dotnet` shadowing in the [host note](note-lsp-csharp-server-comparison.md#host-note-the-dotnet-blocker-verified-1-december-2026)). Whether Craidd's usable check should run `dotnet --version` and treat a failure as "not usable" (design S3-6 recommends yes). | Comparison, host note; toolchain catalog (`csharp` has `sdk` and `debugger` roles, no `language_server`) | Implementation | No | Open |
| S-4 | **Project loading:** `.sln` versus project list from the `.cln` (`ServerContext.projects`); restore on open | Comparison | Documentation | No | Open; depends on S-1 |
| S-6 | **Post-initialize hook** for Roslyn's `solution/open` and `project/open`, built only if Roslyn is chosen | [Stage 3 design S3-4](design-lsp-stage-3-csharp.md) | Implementation | No | Proposed; depends on S-1 |
| S-7 | **Restore:** Craidd never runs `dotnet restore`; name it in the Alpha notes | Stage 3 design S3-5 | Documentation | No | Proposed |
| S-8 | **`DOTNET_ROOT` handed to the server.** An interactive shell on this host sets it to an old `~/.dotnet` 9.0 install; pass one matching the resolved `dotnet` | [Stage 3 design S3-9](design-lsp-stage-3-csharp.md); host note | Implementation | No | Proposed |
| S-5 | **Per-language switch for C#**, conditional on R-1 | Decision 61 | Documentation | No | Conditional |

---

## Review order proposed

1. **S-1** (it unblocks the C# design), then **R-1** (it gates C-4 and S-5).
2. **C-1 and C-2**, since the probe evidence now exists.
3. The six Implementation decisions **C-8 to C-13**, in one pass.
4. The rest, which can wait for the final consolidation leg.

---

*Last updated: Phase 3 (register started, 1 December 2026). Author: ShinkuKira21*
*This document is a register.*
