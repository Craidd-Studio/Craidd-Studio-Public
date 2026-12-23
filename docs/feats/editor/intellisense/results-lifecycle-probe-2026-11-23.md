# Lifecycle probes: Rust IntelliSense, 23 November 2026

[Phase 3 checkpoint](checkpoint-phase-3-stage-1-2026-11-17.md) · [Human checklist](human-checklist.md) · [Human findings](human-findings-2026-11-16.md) · [Alpha readiness plan](plan-alpha-readiness-lsp-rust.md)

**Scope.** These are the five lifecycle cases that the Phase 3 checkpoint lists as untested. This is a record only: nothing was fixed, and no human checklist item was ticked. Every result is **harness-observed, pending user review**.

**Build.** `feat/intellisense-ws` at `751e1bf`, which includes the buffer-identity repair `e6927b4`. Dev build, frontend served by Vite on port 1440 (1420 belongs to another project on this machine), under Xvfb `:96`, with an isolated `HOME` and the server `/usr/bin/rust-analyzer 1 (9074e9b4c6 2026-09-06)`.

**Tooling.** Branch `verify/lsp-lifecycle-tools`: `verification/lsp-1b/scripts/lc_lib.py` and `lc_case1.py`, built on the Verification lane's `jobb_lib.py` and `harness.py`. Each variant runs on a fresh copy of `fx-small` inside its own output folder, so no tracked fixture or user file was edited. Evidence (per variant: `result.json`, screenshots `1-before-run.png` and `2-after-run.png`) is in `verification/lsp-1b/runs/lc-out/case1/` of the worktree `elated-sutherland-0e437d`. It is git-ignored.

**Status: all five cases run.** Case 1 stopped the first pass on a disk-overwrite defect. The Implementation lane is fixing that defect on `fix/save-conflict-identity`. Cases 2–5 were then run on the same build, as instructed. None of them hit the save-overwrite defect, and none found a new defect that touches user files.

| Case | Verdict |
|---|---|
| 1. Dirty buffers during Run | **Failed** (variants f and g: an external change is overwritten without warning). The user's reported silent replacement is not reproduced and stays Unverified |
| 2. External-change reload and diagnostic freshness | **Failed** for open tabs (the editor never reloads a clean tab, so diagnostics follow the stale buffer while the disk differs). **Verified** for a closed file (errors appear and clear within 0.3 s, no focus needed) |
| 3. Save-time recount and cross-window totals | **Failed** (live push counts fall short of cargo's 2400 in every window and differ between windows; the build count is silently capped at 500; one window's status bar and Problems header disagree). Cause found for each part (see below); none is in Craidd's diagnostic store |
| 4. Linked-window launch, park and restore | Park and restore **Verified** (tabs, active tab and contents restored; no second server). **Failed** on cleanup: a parked window's server keeps running after its solution is closed, until the app quits. The G1 "no server during restore" condition is never exercised in-session (the parked window keeps its server); the cold case stays Unverified |
| 5. Completion and read-only tab lifecycle | **Verified** (C.5, C.6 and C.7 behave as the checklist expects; the read-only standard-library file was never written) |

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

In every variant with an external write, `diskState` still read `inSync` 2.5 s after the write. The open tab's disk state is refreshed on demand (Run's `refreshDiskStates`, the save path), not by a watcher. Case 2 measures when, and whether, the editor and diagnostics notice an external change.

---

## Case 2: external-change reload and diagnostic freshness

**Method.** `lc_case2.py`, evidence in `runs/lc-out/case2/` (variant c in `case2-c-retry/`; its first run lost the harness connection, a known harness fault, while the app stayed alive).
- `main.rs` is open, with no errors. Another program changes `util.rs` on disk to `ok(x: u32)`, which gives `main.rs` two E0061 errors.
- The probe samples every 250 ms for up to 30 s: the `util.rs` tab's `diskState` and dirty flag, whether its editor model equals the disk, and the errors on `main.rs`.
- Then it fires the window's `focus` event (what returning to the window does), switches to the `util.rs` tab and back, and samples again.
- Then the other program restores `util.rs` (G7.2), and the probe waits up to 30 s with no focus change, then fires `focus`.

**Design, as read.**
- An open tab's disk state is checked only on window focus (`AppShell.tsx:236`), on tab activation (`setActiveFile` → `refreshDiskStateFor`, `solutionStore.ts:1594`) and before Run.
- A changed tab gets the yellow "Changed on disk" dot (`EditorTabs.tsx:10`). Nothing reloads a clean tab except Run (`buildStore.ts:382`), a linked-window refresh (`linkedWindowsStore.ts:320`) and the conflict dialog's Load Latest.
- rust-analyzer watches the disk itself for files that are not open. Craidd advertises no `didChangeWatchedFiles`.

| Variant | After the break, no focus (30 s) | After focus and tab switches | After the restore (30 s) |
|---|---|---|---|
| a. `util.rs` closed | `main.rs` shows 2 errors after **0.26 s** | unchanged | errors clear after **0.26 s** |
| b. `util.rs` open, clean, background | `diskState` `inSync`; editor shows the **old** text; `main.rs` 0 errors | `diskState` `newer` (yellow dot); editor **still old**; `main.rs` **still 0 errors** | editor equals disk again; dot stays `newer` |
| c. As b, `util.rs` the active tab | as b | as b | as b |
| d. `util.rs` open with unsaved edits | `inSync`; buffer kept | `newer`; buffer kept (yellow dot hides the white "unsaved" dot) | buffer kept; dot stays `newer` |
| e. As b with `CRAIDD_LSP=0` | as b (no diagnostics) | as b | as b |

**Findings.**
1. **A file changed on disk under an open, clean tab is never reloaded.** The editor keeps the old text, and the language server analyses that old text, so the Problems panel and the status bar say `✕ 0` while the code on disk does not compile (b, c). A build or Run would use the disk; Run reloads the tab first (case 1, variant d). The only signal is the yellow dot, which appears only after the window regains focus or the tab is activated. G7.3 expects "the tab shows the **new** text, and errors match it": **not met**. This is the same with `CRAIDD_LSP=0` (e), so it is the editor's disk handling, not the language server. No user file is changed by it.
2. **G7.1 and G7.2 for a closed file work** (a). This differs from the 16 November human run, where `util.rs` was open: that sequence is variant b or d.
3. **The "Changed on disk" dot can be stale.** After the disk was restored to exactly the editor's text, `diskState` stayed `newer`. The check compares modification times only (`solutionStore.ts:1735`), as in case 1.
4. **The yellow dot takes precedence over the white "unsaved" dot** (`EditorTabs.tsx:7–11`). A tab with unsaved changes that also changed on disk shows only yellow. This very likely explains the 16 November finding of "a yellow dirty dot … origin not established".

## Case 3: save-time recount and cross-window totals

**Method.** `lc_case3.py`, evidence in `runs/lc-out/case3-on/` and `case3-on-2/`.
- A fresh `fx-many` (120 modules × 20 E0061 from cargo check) is opened as a linked solution in two windows. Window A opens `m000.rs`, window B opens `m001.rs`.
- Both windows are sampled about once a second: the status-bar counts, the Problems header, and the store's counts by route.
- The sequence: the initial load, an edit and a real Ctrl+S in A, a second Ctrl+S in A with no change, then an edit and Ctrl+S in B.
- Ground truth: `cargo check --message-format=json` on the same copy.
- `lc_case3_tap.py` (`case3-tap/`) repeats one window through the LSP tap, to compare the store with what the server sent.
- `lc_case3_build.py` (`case3-off/`) runs a Build with `CRAIDD_LSP=0`.

**Observed.**
- **Ground truth:** 2400 errors, exactly 20 in every file.
- **Totals in the IDE:**
  - Run 1: window A's push errors 2384 → 2376 → 2369 across the two saves; window B 2379 → 2373.
  - Run 2: A 2377 → 2379 → 2381; B 2360 → 2391.
  - Neither window ever reaches 2400, and they never agree. This is the same kind of difference the user saw on 16 November (2440 against 2435).
- **Per file:** all 120 files are present in each window, but 5–12 random files are short by 1–10 errors. The short files differ between windows and change with every recount.
- **Recount on every save:** the window that saved drops to roughly 900–1150 errors and climbs back to its total within about 2 s. The other window does not move until it saves itself.
- **Each window has its own server.** Two linked windows started two `rust-analyzer` processes for the same Cargo workspace (sessions 1 and 2; `case3-sessions/`). This is the design: "No server is shared across windows" (`design-lsp-stage-1-rust.md:225`), with aggregation across linked windows deferred (`:1060`).

**Cause of the shortfall: the server, not Craidd.** Through the tap, the store's per-file push errors equal the error count of the last `publishDiagnostics` the server sent for each file, for every file, after the initial load (2393) and after a save (2378). The server's own publish sequence for a short file is non-monotonic: it publishes the full 20 and then a smaller set last (for example 20 → 13, 20 → 17; for `m049.rs`: 20, 0, 3, 20, 17). Craidd mirrors what rust-analyzer last sent. That this differs from `cargo check` is rust-analyzer's behaviour (one version, `9074e9b4c6`), not a store defect. Why the server's last set is short was not investigated further.

**Findings.**
1. **Live counts are not the cargo count, and differ per window.** By design, each linked window has its own server and counts only its own diagnostics. With this server, each window's count is also a little short and changes on every recount.
2. **Build problems are silently capped at 500.** `buildDiagnostics.ts:90` keeps the last 500 (`slice(-500)`). With `CRAIDD_LSP=0`, a Build of `fx-many` shows "Build (last build): 500 errors" in both windows, with no "showing 500 of N" and no "at least", while cargo reports 2400. Not LSP-related.
3. **In a linked window, the status bar and the Problems header disagree.** After that Build in A, window B's Problems header showed the group's 500 build errors (`BottomPanel.tsx:54`, `linked.problems`), while its own status bar showed `✕ 0` (it counts only its own build problems, `StatusBar.tsx`). Not LSP-related.
4. **Two servers mean two cargo checks on one target directory** for the same workspace. Recorded for the architect; not measured.

## Case 4: linked-window launch, park and restore

**Method.** `lc_case4.py` and `lc_case4_exit.py`, evidence in `runs/lc-out/case4/`.
- `fx-small` is opened as a linked solution in two windows. Window B opens `main.rs` and `util.rs` (and the `.cln` in variant b), with the variant's tab active.
- Window A, with no Rust file open and so no server of its own, parks B through the app's own `setLinkedWindowVisible(label, false)`, then shows it again with `true`.
- A process sampler runs at 100 ms throughout.
- Variant d closes the solution (File → Exit → This Solution, through the same `craidd:exit-scope` event the menu item and Ctrl+Shift+Q dispatch, then the dialog's Close) while B is parked.
- Variant d2 keeps a second solution (`fx-ws`) open in a third window, so the app stays alive.

| Variant | Before park | Park | Show (restore) | Launches |
|---|---|---|---|---|
| a. `main.rs` active | 1 server (B's) | server **keeps running** | `main.rs` and `util.rs` restored, `main.rs` active, contents equal disk; chip `rust-analyzer` at once | none (re-attached) |
| b. `.cln` active | 1 server | keeps running | 3 tabs restored, `.cln` active, no chip; clicking `main.rs` attaches in 1.5 s | none |
| c. `main.rs` active, switch away and back within 1.6 s of the restore | 1 server | keeps running | restored; chip ready | none |
| d. Close the solution while B is parked (only solution) | 1 server | keeps running | — | app quits within 1 s; nothing left |
| **d2. As d, another solution open** | 1 server | keeps running | — | **B's server still running 20 s after its solution closed**; gone only when the app quit |

**Findings.**
1. **Park and restore work.** Tabs, the active tab and their contents come back. No second server starts in any variant, and switching quickly during the restore causes no extra launch.
2. **A parked window keeps its language server.** Parking destroys the webview (`linked_windows.rs`, `set_linked_window_visible` → `destroy()`), which raises no `CloseRequested`. So the LSP close hook (`lib.rs:88` → `lsp::commands::close_window`) does not run. This is consistent with the philosophy that a hidden window's diagnostics "keep flowing". As a result, the design's G1 case "no server during parked-window restore" is never exercised in-session: the restore re-attaches to a live server. A cold restore (no live session) was not reproduced and stays **Unverified**.
3. **Defect (resource, not user files): a parked window's server outlives its solution.** When the solution is closed while a window is parked and the app stays alive (d2), that window's `rust-analyzer` keeps running. Cause, read from the code:
   - The LSP sessions are stopped per window, by the close hook or `lsp_close_solution`. A parked window has no webview, so neither runs.
   - `stop_solution_sessions` (`linked_windows.rs`) cancels build, run and debug for every label in the solution, parked ones included, but not the LSP.

   A fix direction: stop the LSP sessions for every label in the solution there, or when a parked entry is dropped. G6 relevance: "closing the solution ends its servers" holds only when the app also quits.

## Case 5: completion and read-only tab lifecycle

**Method.** `lc_case5.py`, evidence in `runs/lc-out/case5/`. A fresh `fx-1c`, real `rust-analyzer`. Editor commands go through Monaco's own actions (`triggerSuggest`, `selectNextSuggestion`, `acceptSelectedSuggestion`, `undo`, `revealDefinition`) and the `type` command, which is where the user's keys end up.

| Check | Observed |
|---|---|
| **C.5** In `a.rs` (no import), type `HashM`, accept `HashMap` | Offered `HashMap (use std::collections::HashMap)`. Accepting added `HashMap` and `use std::collections::HashMap;`. **One undo removed both**, back to the typed `HashM` |
| **C.6** Two cursors, `HashM` at each, open completion | No completion rows were shown; the document did not change; Output said once: `[lsp] completion that needs the language server to finish it is not offered while several cursors are active` |
| **C.3** F12 on `HashMap` in `main.rs` | Opened `/usr/lib/rustlib/src/rust/library/std/src/collections/hash/map.rs` as a read-only tab (bound to session 1). An `executeEdits` and a typed edit were both rejected: model, store and file unchanged |
| **C.7** Kill the server with the read-only tab open | The tab stayed. Its chip read `language server: not connected; navigate from a live session to reconnect`. `main.rs` read `rust-analyzer: crashed` with `↻ Restart` |
| ↻ Restart | Ready again in 3.3 s. The read-only tab still read "not connected" (its document stays `ended`) |
| F12 on `HashMap` again | Same tab focused, no second tab. The note cleared (bound to session 2). A typed edit was rejected again |
| Close the read-only tab, F12 again | Exactly one `map.rs` tab |
| The read-only file on disk | Hash `d42be00266bf2c20` before and after every step: **never written** |

**Notes.**
- With `map.rs` active, the status bar counted `⚠ 1 ✕ 1`. That appears to come from the server's diagnostics on the standard-library file itself, so library files can add to the error total. Not investigated.
- The probe's clean-up undos did not fully return `a.rs` to its original text in the editor. That is a probe artifact. `a.rs` was never saved, and its disk copy is unchanged.

---

## Verification of the save-conflict fix: `fix/save-conflict-identity` at `e374af9` (harness-observed, pending user review)

**What changed, as read.**
- Commits: `02da26b` (the fix) and `e374af9` (the tests), cut from `751e1bf`. The backend is unchanged.
- Each editable tab keeps a `diskIdentity` (`src/lib/diskIdentity.ts`): the stat's modification time and size, and a SHA-256 of the text, taken from what was actually read or written.
- A save is a conflict when the time differs in either direction or the size differs. When both look unchanged, the file is re-read and the hashes are compared. A missing identity on an editable tab is treated as a conflict, the safe default.
- `refreshDiskStates` uses the same comparison. With `verifyContent` (before Run, `buildStore.ts:381`, and before a linked-window save, `linkedWindowsStore.ts:320`) it confirms by content. On focus and tab switch it stays stat-only.
- Read-only navigation tabs have no identity and are skipped.
- A refresh ignores a tab that was saved or reloaded while it ran.
- Every place that builds an editable tab sets the identity (open, reload, save, Save As).
- `tests/fixtures/markdown-docs/main.tsx` changed only because `EditorTab`'s `mtimeAtLastSync` field became `diskIdentity`, and that test fixture builds a tab literal. It now carries `diskIdentity: null`, which affects only that markdown-docs test page.

**Suites at `e374af9`** (run checkout `runs/lc-e374af9`):

| Suite | Result |
|---|---|
| `node --test tests/*.test.mjs` | 197 passed (186 at `751e1bf` + 11 in `saveConflictIdentity`) |
| `tsc --noEmit`, `vite build` | Exit 0 |
| `cargo test --lib` | 258 passed, **1 failed**, 10 ignored. The failure is the known environmental `ldi_pair_requires_selected_managed_debug_and_library_build_slots`: "host needs a supported Debug Power slot and installed debugger" |
| DAP (`commands::debug`) | 26 passed |
| `cargo test --test process_cleanup` | 7 passed, 1 ignored |

**In the IDE.**
- Script: `lc_savefix.py`, evidence in `runs/lc-out/savefix/`.
- Same method and fixture as case 1, with the 1440 dev binary (backend unchanged) and the `e374af9` frontend from Vite.
- New in this run: before acting, every variant fires the window's `focus` event and switches tabs, recording the dot (`diskState`).
- Save As is driven through the store's `saveFileAs`, which the native Save As dialog calls, because the native dialog cannot be driven.
- The linked-window save calls the app's own `prepareLinkedWindow(B, "save")` from window A.

| Variant | LSP | Dot after focus and switch | Result | Disk after |
|---|---|---|---|---|
| a. Dirty, disk unchanged, Run | on | `inSync` | Saved, ran the buffer (`22`) | buffer |
| b. Dirty, disk changed, Run | on | `newer` | **Blocked**, conflict dialog, buffer kept dirty | external |
| c. As b, background tab | on | `newer` | **Blocked**, as b | external |
| d. Clean, disk changed, Run | on | `newer` | Reloaded, ran the disk (`33`) | external |
| e. As b | off | `newer` | **Blocked**, as b | external |
| **f. Dirty, disk changed, time kept, Run** | on | `newer` (size differs) | **Blocked**, conflict dialog, buffer kept (was: overwritten) | **external kept** |
| **g. As f** | off | `newer` | **Blocked**, as f | **external kept** |
| h. As f, **Ctrl+S** | on | `newer` | Conflict dialog, buffer kept | external kept |
| h2. As h | off | `newer` | As h | external kept |
| i. Dirty, disk changed, **time lowered 10 s**, Run | on | `newer` | **Blocked**, conflict dialog | external kept |
| i2. As i, Ctrl+S | on | `newer` | Conflict dialog | external kept |
| j. As f, **Save As** `util_copy.rs` | on | `newer` | New file holds the buffer; the tab moves to `util_copy.rs` (clean) | `util.rs` keeps the external text |
| **k. Clean tab, same size, time kept, Run** | on | **`inSync`** on focus and on tab switch (stat-only, by design) | **Reloaded before Run**, ran the disk (`77`); editor shows `7` | external |
| k2. As k | off | `inSync` | As k | external |
| l. Linked save of a dirty tab in B, time kept | on | — | Refused: `Disk conflict: util.rs` (returned to the requesting window); B's buffer kept dirty | external kept |
| l2. As l | off | — | As l | external kept |

**Verdict: the save-overwrite defect is fixed in this build**, harness-observed and pending user review.
- f and g now block with the existing conflict dialog and leave the external content on disk. a–e behave as before.
- Ctrl+S, a lowered modification time, Save As and a linked-window save all keep the external content.
- No new defect touching user files was found.

**Notes for review.**
- **The dot doesn't flag a same-time, same-size change** (k). On focus and tab switch, such a change still shows `inSync`, with no dot, until Run or a save re-reads the file. That is the stat-only design. The tab is reloaded before Run, and a save of a dirty tab still detects it by content.
- **In this run, a linked-window save that hits a conflict shows no dialog in the window that holds the file** (l). The error went back to the requesting window as `Disk conflict: util.rs`. What the requesting window shows the user was not observed, because the request was made by calling the function directly.
- **The dialog's Overwrite path (`force`)** was not exercised in the IDE. It is covered by the node test "Force still overwrites after the conflict".

## Verification of `fix/editor-external-reload` and `fix/lsp-parked-solution-close`, 29 November 2026 (harness-observed, pending user review)

**Status: stopped on a defect that loses typed text** (the Implementation lane's reported open issue, reproduced; see the last subsection). Everything else asked for was completed first.

**Builds.**
- `fix/editor-external-reload` at `ae878e8`: the fix `50f5003`, cut from `e374af9`. Frontend only.
- `fix/lsp-parked-solution-close` at `f93ebf5`: the fix `1c873fa`, cut from `e374af9`. Backend only.
- The combination: a local verification-only merge, `verify/lsp-lifecycle-combined` at `b9375ef`. It merged without conflicts.
- Each checkout has its own 1440 dev binary, served by Vite on port 1440, under Xvfb `:96`.
- The earlier run worktree (`elated-sutherland-0e437d`) no longer exists. Its two stale worktree records were pruned; its branches and commits are unaffected.

**What changed, as read.**
- **Reload:**
  - A clean tab is confirmed by content on focus, on tab activation and before Run; a dirty tab is never reloaded.
  - `applyDiskCheck` re-checks the dirty flag when it applies a result, so text typed during the check is never replaced.
  - A file restored to the last synced text adopts its new time and size, so the dot clears.
  - `followStore` (`editorModelSync.ts`) applies a stored reload to the Monaco model as one undoable full replacement (`pushEditOperations`), background models included, so the server gets an ordinary `didChange`.
- **Parked close:**
  - `stop_solution_sessions` now stops the language servers of every label in the solution, parked windows included (`stop_window_sessions`).
  - `close_linked_window_inner` stops them on both of its paths: dropping a parked entry, and destroying a visible window without `CloseRequested`.

**Suites** (each checkout run separately; the cargo failure is the known environmental `ldi_pair_requires_selected_managed_debug_and_library_build_slots`):

| Checkout | node | `tsc`, `vite build` | `cargo test --lib` | DAP | `process_cleanup` |
|---|---|---|---|---|---|
| `ae878e8` (reload) | 204 passed | Exit 0 | 258 passed, 1 failed, 10 ignored | 26 | 7 passed, 1 ignored |
| `f93ebf5` (parked) | 197 passed | Exit 0 | 261 passed, 1 failed, 10 ignored | 26 | 7 passed, 1 ignored |
| `b9375ef` (merged) | 204 passed | Exit 0 | 261 passed, 1 failed, 10 ignored | 26 | 7 passed, 1 ignored |

These match the Implementation lane's counts.

### Case 2 on `ae878e8`: **Verified**

Script `lc_case2.py` (wait conditions changed to "editor equals disk and `main.rs` has the errors"; new variant f: one undo after a reload) and `lc_case2_bg.py`. Evidence in `runs/lc-out/reload-case2/` and `reload-case2-bg/`.

| Variant | After the external break, focus | After the restore, focus | Was (`751e1bf`) |
|---|---|---|---|
| a. `util.rs` closed | errors after 0.25 s, no focus needed | clear after 0.26 s | same |
| b. Open, clean, background | **editor reloaded**; `main.rs` 2 errors after 0.51 s; dot `inSync` | reloaded; errors clear after 0.27 s; dot `inSync` | never reloaded, no errors, stale `newer` dot |
| c. Open, clean, active | **editor reloaded**; background `main.rs` shows the errors 0.26 s after it is activated | reloaded; dot `inSync` | never reloaded |
| d. Open, dirty | **not reloaded**, buffer kept; dot `newer` | buffer kept; **dot clears** (`inSync`, disk back to the last synced text) | dot stayed `newer` |
| e. As b, `CRAIDD_LSP=0` | editor reloaded | reloaded | never reloaded |
| f. As c, then one undo after the reload | undo restored the pre-reload text as an unsaved edit (dirty, `inSync`); the disk untouched | — | — |

- **Diagnostics now follow the disk** for the visible document. In c, the background `main.rs` is not refreshed until it is activated; the same is true for an ordinary edit typed into `util.rs` (both took 0.25–0.26 s from activation). That is the existing visible-document pull, not a reload issue.
- **Undo after a reload is sensible.** The reload is one undo step, so the old text comes back as an unsaved edit, and saving it would then be an ordinary save.
- **Note (UX, not data loss):** in f, when the disk was later restored to exactly that undone text, the tab showed dirty plus `newer` although the buffer equals the disk. A save from there would raise the conflict dialog with two identical sides.

### Case 4 on `f93ebf5`: **Verified**

Script `lc_case4_fix.py`, evidence in `runs/lc-out/parked-case4/`. Toolchain processes tied to the probe folder (by working directory or command line, orphans included) and any `rust-analyzer` were sampled every 0.5 s for 20 s after each step.

| Variant | Result |
|---|---|
| d2. Park B, then Exit → This Solution, with `fx-ws` keeping the app alive | B's `rust-analyzer` and both proc-macro servers stopped within 0.5 s; app alive (was: still running after 20 s) |
| e. Exit → This Window on visible B, A keeps the solution | B closed without a prompt; no toolchain process left at the first sample, about 3 s later. **Against the pre-fix backend, the same step left B's `rust-analyzer` and proc-macro servers running for the whole 20 s**, confirming the Implementation lane's report |
| f. B parked 30 s while the solution stays open | B's server kept running throughout (by design); showing B re-attached to the same server, chip `rust-analyzer`, no second launch |
| g. Park B, then close the parked window itself (`close_linked_window`, as the window manager does) | B's servers stopped within 0.5 s; A stayed open |

After every variant: no `rust-analyzer`, `cargo`, `rustc` or proc-macro process remained.

### Combined build (`b9375ef`): case 1 f and g **still pass**

Script `lc_savefix.py`, evidence in `runs/lc-out/combined-case1/` (d in `combined-case1-d/`: its first run lost the harness connection after the focus reload, a known harness fault).

| Variant | Dot after focus | Result |
|---|---|---|
| f. Dirty, external change keeping the time, Run | `newer` | **Blocked**, conflict dialog; external text kept on disk |
| g. As f, `CRAIDD_LSP=0` | `newer` | **Blocked**; external kept |
| b. Dirty, plain external change, Run | `newer` | Blocked; external kept |
| d. Clean, external change, Run | `inSync` (already reloaded on focus) | Ran the disk (`33`) |
| k. Clean, same size and time, Run | `inSync` (**reloaded on focus**, now by content) | Ran the disk (`77`) |

### Reported open issue: text typed during a save is marked saved but not written. **Reproduced: stopped**

Script `lc_savetype.py`, evidence in `runs/lc-out/savetype/` (screenshot `loss-tick-0.png`, `result.json`), combined build.

- **Reproduced (the "tick" way):**
  - With `util.rs` dirty, the store's `saveFile` was started and an edit landed in the same tick, while the save's first IPC call was still in flight. That is what a keystroke during a save does.
  - Afterwards the typed text was in the editor and the store, the tab read **clean** (`dirty: false`, `inSync`), and the text was **not on disk**.
  - Closing the tab then asked nothing, and the typed text was gone. Reproduced on the first attempt; stopped there as instructed.
- **Cause, read from the code:**
  - `saveFile` writes the `tab.content` captured when the save started (`solutionStore.ts:1634`).
  - When the write and stat return, it sets `originalContent: t.content, dirty: false` from the tab as it is **then** (`:1645`). Any text typed in between is recorded as saved, while the disk holds the older text.
  - The disk identity is computed from the captured text, so the disk state also reads in sync.
  - Save As has the same pattern (`:1667` writes the captured content, `:1679` records the current content).
  - Not LSP-related.
- **Keystroke way: inconclusive.** A real Ctrl+S followed at once by typed characters, as one WebDriver key sequence, did not put the characters into the editor at all, so it neither reproduced nor ruled out the window. The window is the length of the save's IPC round trips (stat, optional read and hash, write, stat), so it is larger on slow or network filesystems.
- **Fix direction, for the Implementation lane, not applied:**
  - Record as saved only the text that was written: set `originalContent` to the captured content and `dirty` to `t.content !== captured`.
  - Make Save As follow the same rule.
  - Add a test with an edit between the write and its completion.

## Verification of `fix/save-typed-during-write`, 29 November 2026 (harness-observed, pending user review)

**Build.**
- The fix is `182cf5f`, with tests in `08ac1aa`, cut from `fix/save-conflict-identity` (`e374af9`). Frontend only.
- The checkout `runs/lc-typed` reuses the 1440 dev binary of the same backend.
- The local verification-only merge `verify/lsp-lifecycle-combined2` (`a34e966`) is `08ac1aa` + `fix/editor-external-reload` (`ae878e8`) + `fix/lsp-parked-solution-close` (`f93ebf5`). **No conflicts**; `solutionStore.ts` merged automatically, and the result keeps both the `written` rule and `applyDiskCheck`.

**What changed, as read.**
- `saveFile` and `saveFileAs` keep the text they wrote (`written`, the content captured when the save started).
- When the write completes they set `originalContent: written` and `dirty: t.content !== written`, and the disk identity is computed from `written`.
- Any edit made after the save started therefore stays unsaved, and the tab stays dirty.

**Suites** (the only failure in each is the known environmental `ldi_pair_requires_selected_managed_debug_and_library_build_slots`):

| Checkout | node | `tsc`, `vite build` | `cargo test --lib` |
|---|---|---|---|
| `08ac1aa` | 201 passed (197 + 4 in `saveTypedDuringWrite`) | Exit 0 | 258 passed, 1 failed, 10 ignored |
| `a34e966` (merge) | 208 passed | Exit 0 | 261 passed, 1 failed, 10 ignored |

**In the IDE.**
- Script: `lc_savetype2.py`, evidence in `runs/lc-out/typed-fix/` (fix) and `typed-prefix/` and `typed-prefix-keys/` (the same steps on `b9375ef`, before this fix).
- Every close below uses the tab's own close button, the path a user takes; the earlier probe closed tabs through the store's `closeTab`, which never asks.
- The save is timed inside the page, from the Ctrl+S keydown (seen on `window`, since the app's shortcut handler stops it there) to the store's disk-identity update. Every change of the editor model is logged on the same clock. The IPC entry point cannot be wrapped: `window.__TAURI_INTERNALS__.invoke` is non-writable.

| Check | Before the fix (`b9375ef`) | With the fix (`08ac1aa`) |
|---|---|---|
| A. Save, an edit in the same tick | Typed text in the editor, tab **clean**, not on disk. The close button **closed the tab without asking**: the text is gone | Tab **dirty**, text in the editor, not on disk. Close button: "Save changes to util.rs before closing?" → Cancel keeps the tab; Ctrl+S then wrote the text (0.2 s) |
| B. Save As, an edit in the same tick | The tab closed **without asking**; the typed text was neither in the editor nor in the new file | The tab moved to `util_copy.rs` and stayed **dirty**. Close button asked; Cancel; Ctrl+S wrote the text. The original `util.rs` untouched |
| C. Real keys: Ctrl+S then two typed characters, W3C Actions API, 20 attempts | Keys landed **inside the save in 20 of 20** (first key 5–10 ms after Ctrl+S; save 63–345 ms). **Lost in 20 of 20**: in the editor, tab clean, not on disk | Keys landed inside the save in 20 of 20 (first key 4–8 ms after Ctrl+S; save 63–884 ms). **Lost in 0 of 20**: every tab stayed dirty with the text intact |

- **The timing window is now tested with real key events.** Earlier the keystroke route failed because the probe's typed text ended with Enter while Monaco's word suggestions were open, so Enter accepted a suggestion and replaced the marker. With key events through the Actions API, every keystroke reached the editor.
- The window is the save's own duration, which was always longer than the gap to the next keystroke here (at least 56 ms against 4–10 ms). So ordinary fast typing after Ctrl+S hit it every time before the fix.

**The merge** (`a34e966`, script `lc_savefix.py` and `lc_case2.py`, evidence in `runs/lc-out/combined2-case1/` and `combined2-case2/`):

| Check | Result |
|---|---|
| Case 1 f: dirty, external change keeping the time, Run | Blocked, conflict dialog; external text kept on disk |
| Case 1 g: as f with `CRAIDD_LSP=0` | Blocked; external kept |
| Case 1 d: clean, external change, Run | Already reloaded on focus; ran the disk (`33`) |
| Case 2 b: clean background tab, external break, focus | Editor reloaded; `main.rs` errors after 0.51 s. After the restore and focus, they clear in 0.27 s; dot `inSync` |

**Verdict:** the typed-during-save loss is **fixed** for Save and Save As, harness-observed and pending user review. No conflict with the reload and parked-close fixes, and those still behave as verified. No new defect touching user files was found. No `rust-analyzer`, IDE or harness process was left after any run.

## For the user's review (not ticked here)

These results are harness-observed. The checklist items that need your eyes stay with you: chip and note appearance (V.1, V.2), the yellow and white dots, the restore as you see it, and completion feel. Nothing in the [human checklist](human-checklist.md) was ticked.

*Last updated: Phase 3 (Stage 1 lifecycle probes; save-conflict, reload, parked-close and typed-during-save fixes verified). Author: ShinkuKira21.*
*This document is a record.*
