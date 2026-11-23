# Lifecycle probes: Rust IntelliSense, 23 November 2026

[Phase 3 checkpoint](checkpoint-phase-3-stage-1-2026-11-17.md) · [Human checklist](human-checklist.md) · [Human findings](human-findings-2026-11-16.md) · [Alpha readiness plan](plan-alpha-readiness-lsp-rust.md)

**Scope.** These are the five lifecycle cases that the Phase 3 checkpoint lists as untested. This is a record only: nothing was fixed, and no human checklist item was ticked. Every result is **harness-observed, pending user review**.

**Build.** `feat/intellisense-ws` at `751e1bf`, which includes the buffer-identity repair `e6927b4`. Dev build, frontend served by Vite on port 1440 (1420 belongs to another project on this machine), under Xvfb `:96`, with an isolated `HOME` and the server `/usr/bin/rust-analyzer 1 (9074e9b4c6 2026-09-06)`.

**Tooling.** Branch `verify/lsp-lifecycle-tools`: `verification/lsp-1b/scripts/lc_lib.py` and `lc_case1.py`, built on the Verification lane's `jobb_lib.py` and `harness.py`. Each variant runs on a fresh copy of `fx-small` inside its own output folder, so no tracked fixture or user file was edited. Evidence (per variant: `result.json`, screenshots `1-before-run.png` and `2-after-run.png`) is in `verification/lsp-1b/runs/lc-out/case1/` of the worktree `elated-sutherland-0e437d`. It is git-ignored.

**Status: stopped after case 1.** Case 1 found a defect that loses a file's contents on disk. Under the brief, the probes stop and report. Cases 2–5 were not run.

| Case | Verdict |
|---|---|
| 1. Dirty buffers during Run | **Failed** (variants f and g: an external change is overwritten without warning) |
| 2. External-change reload and diagnostic freshness | Not run (stopped) |
| 3. Save-time recount and cross-window totals | Not run (stopped) |
| 4. Linked-window launch, park and restore | Not run (stopped) |
| 5. Completion and read-only tab lifecycle | Not run (stopped) |

---

## Case 1: dirty buffers during Run

**Method.** `fx-small`'s `util.rs` returns `1` on disk. The probe opens `main.rs` (and waits for the chip to read ready, when the language server is on), opens `util.rs`, and edits the buffer through Monaco's API to return `2 // BUFFER`. Where the variant says so, another program then writes `3 // DISK` to the file. After 2.5 s the probe clicks the toolbar's `▶` (`Run — fx_small: cargo run`). `main` prints `ok()` twice, so the Run output shows which source was built: `22` for the buffer, `33` for the disk. Before and after Run, the probe compares the Monaco model, the store's tab (content, `dirty`, `diskState`) and the file on disk.

**Design intent, as read.** `buildStore.ts:368` ("The launched program must match the source currently visible in the editor. A conflict blocks launch instead of overwriting another view."): before Run, every dirty tab is saved through `saveFile`. A `conflict` blocks the launch and opens the save-conflict dialog. Clean tabs whose disk copy is newer are then reloaded from disk.

| Variant | LSP | Run | Printed | Editor buffer after | Disk after | Dialog |
|---|---|---|---|---|---|---|
| a. Dirty, disk unchanged | on | success | `22` | `2 // BUFFER`, saved (not dirty) | `2 // BUFFER` | none |
| b. Dirty, disk changed | on | blocked: `Disk conflict: util.rs. Resolve it before run.` | — | `2 // BUFFER`, still dirty | `3 // DISK` | "Newer version exists on disk … Cancel / Review Change" |
| c. Dirty in a background tab (`main.rs` active), disk changed | on | blocked, as b | — | `2 // BUFFER`, still dirty | `3 // DISK` | as b |
| d. Clean, disk changed | on | success | `33` | reloaded to `3 // DISK` | `3 // DISK` | none |
| e. Dirty, disk changed | **off** (`CRAIDD_LSP=0`) | blocked, as b | — | `2 // BUFFER`, still dirty | `3 // DISK` | as b |
| **f. Dirty, disk changed, modification time kept** | on | **success** | `22` | `2 // BUFFER`, saved | **`2 // BUFFER`: the external `3 // DISK` is gone** | **none** |
| **g. As f** | **off** | **success** | `22` | as f | **as f** | **none** |

**The user's report of 16 November is not reproduced** ([human findings §2](human-findings-2026-11-16.md#2-run-reportedly-replaces-an-unsaved-editor-buffer-silently): Run replaced a dirty buffer with the disk version). In b, c and e, Run kept the dirty buffer, kept its dirty state, did not touch the disk, and blocked with a conflict. That is evidence that this repaired build handles the plain case. It doesn't show the reported sequence can never happen, so that report stays **Unverified**.

Variant d replaces a clean buffer with the disk version, with no notice. That is the designed behaviour and loses nothing, because the buffer equalled the last save.

### Defect: Run (and Save) overwrites an external change the conflict check cannot see

- **What happens (f, g).**
  - A dirty buffer is open.
  - Another program changes the file but leaves its modification time as it was, as `cp -p`, `rsync -t`, `touch -r` and archive extraction do.
  - Run saves the buffer over the file with no dialog and no notice. The other program's content is lost from disk.
  - The IDE never showed that the disk had changed: `diskState` read `inSync` before Run.
- **Cause.** `saveFile` (`src/store/solutionStore.ts:1626`) detects a conflict only by modification time: `cur.mtimeMs > tab.mtimeAtLastSync + 1`. It doesn't compare size or content. An external write that keeps or lowers the modification time therefore looks like no change, and `overwrite_file` writes the buffer.
- **Not LSP-related.** It happens identically with `CRAIDD_LSP=0` (g).
- **Wider reach, read from the code, not run.**
  - Ctrl+S goes through the same `saveFile`, so it is expected to behave the same way.
  - The same check could miss a genuine external write on a filesystem with coarse timestamps (FAT or exFAT at 2 s, some network filesystems at 1 s), if the write lands within that resolution of the last sync. Not tested.
- **Severity.** Loss of a file's contents on disk, without warning. It needs an external writer that doesn't advance the modification time, which is uncommon but ordinary (copy and sync tools, extraction, coarse timestamps).
- **Fix direction, for the Implementation lane, not applied.** Make the conflict check independent of the modification time alone. For example, keep the size, and a hash of the bytes last read or saved, and compare them at save time (or re-read and compare when the stat looks unchanged). Add a test where an external write keeps the modification time.

### Side observation for case 2 (not a verdict)

In every variant with an external write, `diskState` still read `inSync` 2.5 s after the write. The open tab's disk state is refreshed on demand (Run's `refreshDiskStates`, the save path), not by a watcher. Case 2 would measure when, and whether, the editor and diagnostics notice an external change.

---

*Last updated: Phase 3 (Stage 1 lifecycle probes, case 1; stopped on a defect). Author: ShinkuKira21.*
*This document is a record.*
