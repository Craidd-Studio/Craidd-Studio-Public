# Plan: Rust IntelliSense, Public Release Alpha readiness

[Results](results-lsp-stage-1.md) · [Human checklist](human-checklist.md) · [Phase 3 checkpoint](checkpoint-phase-3-stage-1-2026-11-17.md) · [Design](design-lsp-stage-1-rust.md) · [Ratification pack](ratification-lsp-stage-1.md)

**Roadmap track:** Phase 3 language intelligence, Stage 1. See the [current roadmap](../../../roadmaps/Roadmap-v0.0.4A.md).

**Status:** Draft for the architect's review. It proposes exit conditions; it decides nothing, and it accepts no gate. **Stage 1 is not accepted.** "Alpha" here means a public build that ships Rust IntelliSense with known rough edges that are named, and never with unnamed risk to the user's files.

**Update, 30 November 2026:** the architect's directive for the Alpha MVP is recorded in the [three-language plan](plan-alpha-intellisense-three-languages.md). Rust's gates below are **no longer a prerequisite for C/C++ or C#**. Nothing in this plan is accepted or removed by that: deferral is not acceptance.

**Assessment at `44c235d` (23 November 2026), from the written record only. No new test was run for this plan.** Rust IntelliSense is not yet good enough for a public Alpha as a default-on feature. As an opt-in, labelled experimental feature it is close. The conditions below say what separates the two.

---

## What the record supports

- The architecture is bounded and supervised. Independent verification found and fixed real defects at each stage (the start-up gate, the first-attach crash, `lsp_open` keys, the toolchain identity check, Restart on error and on a watcher failure, `didChange` flushing, read-only tab rebinding, close-solution markers).
- Hover never executes server text. Completion acceptance is atomic or rejected, never primary-only (decisions 13 and 56).
- Closing the window or killing the server left no `rust-analyzer`, `cargo`, `rustc` or proc-macro process within 0.5 s in 4 of 4 harness scenarios.
- Automated suites: `node --test` and `cargo test --lib` reproduce, with one known environmental failure (`ldi_pair_requires_selected_managed_debug_and_library_build_slots`, no installed debugger on this host).

## What stands in the way

| # | Condition | Why it matters for a public build | Evidence now |
|---|---|---|---|
| 1 | The buffer-identity repair is re-checked **by a human** | The 16 November human test found a critical bug: a change in one document replaced another document's buffer, and read-only sources could be edited and saved. That is damage to user files. It is fixed in `e6927b4`; the automated re-check was clean in 6 runs. | Checkpoint: "automated observations pending user review, not human sign-off". The References Enter-navigation variant was inconclusive. |
| 2 | The human checklist is complete on the repaired build | A gate that needs the user's eyes cannot be Pass without them. | Scoped passes only for 5.2, 5.3, 6.1 and C.2. Items 1.1–1.4, 2.x, 5.1, 6.2, 7.x, C.1, C.3–C.7 and V.x are open. |
| 3 | G1 is re-measured | G1 is **Fail** on record. Its two defects are fixed, but the gate measurements were not rerun. | Results, gate table. The reworded U1 harness runs held, but the parked-window hide and restore (steps 4 and 6) cannot be driven by the harness. |
| 4 | G2, G3, G5, G6 and G7 each reach Pass, or a reviewed reason | Stage 1 is accepted only when every required gate is Pass. | All five are Unmeasured on the record, with harness-observed evidence pending review. G3 needs the cold first-check measurement the architect asked for. G4 is Pass (architect, 14 November). |
| 5 | V7 is verified against a **real rustup shim** | Many public Rust users have `rust-analyzer` as a rustup proxy that exits non-zero when the component is missing. Only the pacman binary has been tested. | Results V7: partly verified; the shim case is a recorded release qualification. |
| 6 | The user can turn Rust IntelliSense off | At `44c235d` it is **on by default** and the only off switch is the `CRAIDD_LSP=0` environment variable, a developer baseline. Preferences has no toggle. | `src-tauri/src/lsp/commands.rs:40`. |
| 7 | Closing the last solution leaves a Getting Started window | Found in the human checklist as a UX flaw: File → Exit → This Solution closed all linked windows with no entry point. | Recorded requirement in the [public release sweep](../../../uiux/design-public-release-sweep.md#public-release-alpha-closing-the-last-solution); **not implemented**. |
| 8 | The untested lifecycle cases are checked or named as known limits | They are where users lose work or trust. | Dirty buffers during Run, external-change reload and diagnostic freshness, save-time recount and cross-window totals, linked-window launch, park and restore, completion and read-only lifecycle: all untested or partial in the checkpoint. |

## Accepted limits to name in Alpha notes

These are not blockers. They are known, and the Alpha notes should say so.

- **Member project under a broken workspace root** does not recover by itself; ↻ Restart is the recovery ([decision 38](../../../future/future-lsp-member-root-recovery.md)).
- **Stage 1 is Rust only.** It is not a multi-language qualification (C++, C, C# and others are later stages).
- **Server, platform and host range.** Evidence is from one Arch machine and one `rust-analyzer` build (`1 (9074e9b4c6 2026-09-06)`). Say which versions and distributions have been tried.
- **No automatic restart** of a crashed server (A6); the user presses ↻ Restart.
- **Library-source customisation** is a future proposal, not built.

## Decisions for the architect

1. **Default state for Alpha:** on, or off with an opt-in? Recommendation: off by default, with a visible switch and an "experimental" label, until conditions 1 and 2 are done. This needs a design entry before any code, because today only the environment variable exists.
2. **Condition 4 for Alpha:** must every gate be Pass, or may Alpha ship with some gates "harness-observed, reviewed" and named in the notes? The results record currently requires every gate Pass for Stage 1 acceptance, so a lower bar for Alpha is a decision, not a default.
3. **Scope of the Alpha claim:** the notes should say "Rust, rust-analyzer from the user's own install" and nothing wider.
4. **Ratification pack:** DA-4, DA-8, DA-11 and DA-14 are still stand-ins awaiting ratification.

## Proposed order of work

Each step follows the working protocol. Nothing here starts without approval, and no step marks a gate Pass without its evidence.

1. **Human re-check** of the repaired build: C.3, then the navigation, references, edit, undo and save sequence, then C.4 onward. Owner: the architect. Record what was seen, verbatim, in the checklist's Saw lines.
2. **G1 re-measurement** with the harness for what it can reach, and the architect for the parked-window steps. Owner: Verification, then the architect.
3. **V7 on a real rustup install,** in a throw-away environment. Craidd installs nothing; the user or Verification prepares the machine.
4. **The remaining human checklist items** (G2, G5, G6, G7) and the cold G3 first-check measurement.
5. **Off-by-default switch and label,** if decision 1 is accepted: design entry first, then Implementation, then independent verification.
6. **Last-solution UX,** if it is in the Alpha scope (condition 7).
7. **Alpha notes:** the accepted limits above, the tested versions, and how to turn it off.

## Not covered by this plan

- Stage 1 acceptance, which stays with the architect.
- Any other language, and any change to the design decisions already made.

---

*Last updated: Phase 3 (Stage 1, 23 November 2026). Author: ShinkuKira21*
*This document is a plan.*
