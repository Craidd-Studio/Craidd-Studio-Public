# Plan: IntelliSense for the Alpha MVP, Rust, C/C++ and C#

[Rust readiness plan](plan-alpha-readiness-lsp-rust.md) · [Stage 1 design](design-lsp-stage-1-rust.md) · [Stage 2 design](design-lsp-stage-2-clangd.md) · [C# comparison](note-lsp-csharp-server-comparison.md) · [Grouped decisions](decisions-lsp-alpha-grouped.md)

**Roadmap track:** Phase 3 language intelligence, Stages 1 to 3. See the [current roadmap](../../../roadmaps/Roadmap-v0.0.4A.md).

**Status:** The architect's directive of 30 November 2026, relayed by the IntelliSense strategy lane, recorded. It **replaces** the earlier "Rust production-grade first" sequencing. It decides no gate and accepts nothing.

## The directive

The architect's words, as relayed:

> The objective is to deliver IntelliSense support for Rust, C/C++ and C# for Craidd Studio's Alpha MVP, not to achieve production-grade IntelliSense for Rust before implementing the remaining languages. Continue the current clangd implementation leg and C# language server research.

## What it changes

- **Rust's outstanding acceptance gates are no longer a prerequisite for C/C++ or C#.** The [Rust readiness plan](plan-alpha-readiness-lsp-rust.md) still lists them, and they stay open. They stop gating the other two languages' work.
- **Deferral is not acceptance.** Every verification result, gate verdict and outstanding requirement keeps its status. G1 stays Fail on record, G4 stays Pass, the others stay Unmeasured, and results stay "harness-observed, pending user review" until a human reviews them. Stage 1 is not accepted.
- **A final consolidation leg** assesses IntelliSense readiness across all three languages before the Alpha release.

## Priorities, as relayed

1. Reuse the existing Stage 1 architecture wherever practical.
2. Prioritise functional completion, diagnostics, hover, definition navigation, signature help and project awareness.
3. Keep language-server and editor state independent across Linked Windows.
4. Fix genuine release blockers: data loss, crashes, incorrect document identity and session isolation failures.
5. Defer non-blocking performance work, advanced functionality and architectural refinements until all three languages are functional.
6. Group non-blocking architectural decisions for review, not one interruption at a time: see the [grouped register](decisions-lsp-alpha-grouped.md).

## Second directive, 1 December 2026

The architect's words, as relayed: "For C#, continue documentation and investigation, but do not begin implementation until I have reviewed and approved the proposed design and the language server probe results. Resolve or document the existing `dotnet` environment blocker. Do not expand the agreed Alpha feature scope. The priority is reliability, consistency and readiness across Rust, C/C++ and C#. … Keep implementation changes on their respective branches pending review. Do not consolidate or release prematurely."

- **No C# code** until the architect approves **both** the [Stage 3 design](design-lsp-stage-3-csharp.md) and the V-S probe results. The probes themselves wait for the architect's permission to download the servers (what, from where, how large and where it would be installed is written in the design).
- **The Alpha scope is frozen.** Nothing is added to the agreed features. New ideas go to the [register](decisions-lsp-alpha-grouped.md).
- **Fix branches stay separate until review.** Nothing is consolidated, merged or released ahead of the consolidation leg.
- **The `dotnet` blocker** is diagnosed and documented in the [host note](note-lsp-csharp-server-comparison.md#host-note-the-dotnet-blocker-verified-1-december-2026), with a fix the user can run. It is not fixed by this lane.

## How each leg ends

Implementation evidence, test results, known limitations, and any decision that genuinely needs the architect.

## Legs

| Leg | Scope | State at this record |
|---|---|---|
| Stage 1 | Rust, rust-analyzer | Implemented; not accepted; gates open ([Rust plan](plan-alpha-readiness-lsp-rust.md)) |
| Stage 2 | C and C++, clangd | Design approved (29 November 2026); implementation on `feat/lsp-stage-2-clangd`; probes recorded in [results-lsp-stage-2-probes.md](results-lsp-stage-2-probes.md) |
| Stage 3 | C#, server not chosen | Comparison from web sources, no server run ([note](note-lsp-csharp-server-comparison.md)); draft [design](design-lsp-stage-3-csharp.md), unapproved |
| Consolidation | All three | Not started |

## What this plan does not do

It does not change the Rust plan's conditions, mark any gate, or approve decision 61.

---

*Last updated: Phase 3 (three-language directive recorded, 1 December 2026). Author: ShinkuKira21*
*This document is a plan.*
