# Stage 2 bug hunt in the IDE, and the fix branch, 1 December 2026

[Stage 2 IDE results](results-lsp-stage-2-ide.md) · [Stage 2 design](design-lsp-stage-2-clangd.md)

**Scope.** An exploratory bug hunt on `feat/lsp-stage-2-clangd` at `197bb62`, run as the IntelliSense strategy lane relayed from the architect. Part 2 (the architect's mixed-solution and assumption-breaking checks) and the verification of Implementation's `fix/lsp-stage-2-ide-issues` are added below. Every result is **harness-observed, pending user review**. Nothing was installed, pushed or merged, and no product branch was changed.

**Method.**
- The 1440 dev binary, with Vite on port 1440.
- Isolated as asked: `env -u WAYLAND_DISPLAY GDK_BACKEND=x11 xvfb-run -a -s "-screen 0 1920x1080x24"`, with an isolated `HOME`.
- Scripts on `verify/lsp-lifecycle-tools`: `cl_hunt.py` (part 1), `cl_hunt2.py` (part 2), `cl_fix.py` (the fix branch), and `harness.py`, which can now use the display `xvfb-run` creates.
- Evidence: `verification/lsp-1b/runs/hunt-out/<scenario>/` in worktree `adoring-jemison-a50315` (git-ignored). Each scenario has a `result.json` and screenshots.
- Each scenario installs a page-side error trap. The only page errors seen are Monaco's WebKit clipboard workaround (`NotAllowedError`, and a `cancel@` rejection on scripted clicks), which is unrelated to LSP and filtered out.
- The realistic project is a copy of the user's godot-cpp (`Game Engines/GoDot Benchmarks/gdextension/godot-cpp`), copied without `bin/` into `runs/hunt-src`. The original was not touched.

**No release blocker reproduced.** There was no data loss, crash, wrong document identity or session-isolation failure.

## Issues

| # | Issue | Steps | Expected / actual | Root cause (as traced) | Shared or clangd-only | Severity |
|---|---|---|---|---|---|---|
| N1 | No-database hint is easy to miss | Open a C++ file in a project that was never configured | Expected: the hint is visible. Actual: the chip is grey `clangd` with no ⚠, the editor shows 6 false errors, and the hint is only in the chip tooltip and in Output. Clicking the chip opens Output → Language Server; in **dev builds** the view follows the bottom, a stream of `[lsp:metrics]` JSON, so the hint is scrolled away (`nodb-5-after-chip-click.png`). The metrics lines are dev-only (`metrics.ts:146`, `import.meta.env.DEV`) | `StatusBar.tsx:35`: the colour ignores `view.notes` | Shared chip code; only clangd sets such notes today | Not a blocker; UX |
| N2 | Raw OS error in the note | The same, with no build folder | The note reads "Using the project folder as the clangd root (No such file or directory (os error 2))" and doesn't name `CMakeCache.txt` | `clangd_adapter.rs:56` (`read_capped` maps `File::open` errors with `to_string`), surfaced at `:200` | clangd-only | Not a blocker; wording |
| N3 | A stale marker after Save As | Put an error in a file, then Save As | Expected: the old marker is cleared. Actual: the old path's Monaco model keeps its last marker. Problems and the status bar are correct. **Reproduced with Rust** (`saveas_rs`) | `solutionStore.ts:1679-1685`: Save As renames the tab's `fileId` but leaves the old model alive. `bridge.ts:217-221`: `setMarkers` returns early when no tab maps to the URI, so the server's empty publish for the old URI is dropped | **Shared, Stage 1** | Not a blocker |
| N4 | No chip outside every project | Open a `.cpp` (or a `.rs`) outside every project | The file opens editable with no language features and **no chip** or explanation. **Reproduced with Rust** (`outside_rs`) | `StatusBar.tsx:17` returns nothing for `notRouted` | **Shared, Stage 1** | Not a blocker; UX |
| N5 | An escaping symlink defeats containment | `app/build` is a symlink to a folder outside the solution | Craidd refuses the slot ("must stay within its project"), but then clangd's **own search** finds `app/build/compile_commands.json` through the same symlink. clangd uses it and writes its **index outside the solution** (226 files in `elsewhere-build/.cache`). The chip notes contradict each other: "no CMake build directory is selected" next to "The selected build directory was not used" | `commands.rs:259-265` (a refused slot becomes `None`, so `place` says "not selected"); `clangd_adapter.rs` `own_search` (no containment) in the `(None, build)` branch | clangd-only | Not a blocker (Craidd writes nothing; clangd does); medium: the design's containment intent is bypassed |
| N6 | The cache can move the server root | `CMakeCache.txt` has `CMAKE_HOME_DIRECTORY` set to another existing folder (for example a stale copied build) | clangd's root and working directory become that **other folder, outside the solution**. Features still work, and nothing was written there | `clangd_adapter.rs` `cmake_home` (about lines 67-76, used at 197-201): no containment check, unlike the build folder | clangd-only | Low |
| N7 | Two projects sharing one build folder | Two C++ projects whose slots both name `app/build`, with the slot `cwd` at the solution root | One clangd serves both, rooted at `app`. Go-to-definition from `app2/src/a.cpp` opens **`app/include/shared.h`** (the other project's header), editable. Containment is checked against the slot's working directory, not the project | `clangd_adapter.rs` `contained_build_dir`: the root is the slot's `cwd` | clangd-only | Low; misconfiguration, but no note |
| N8 | Stale doc entries after rename or Save As | Rename `b.cpp` → `b_renamed.cpp` (or `util.rs` → `util_renamed.rs`), or Save As | **On the wire it is correct for both servers** (tap: `didClose` for the old URI, then `didOpen` for the new one, version 1, and the servers' empty publish for the old URI). Only the frontend's `useLsp` `docs` map keeps the old path as `bound`. Rename also left the old model's marker on `197bb62` (the N3 cause); the fix branch clears it | `bridge.ts` docs bookkeeping (no entry removed on rename or Save As) | **Shared, Stage 1** (C++ and Rust) | Not a blocker; bookkeeping only |
| N9 | One project split across two clangd processes | (a) Select a different CMake Build configuration with files open, then open another file. (b) Open files with no database, configure, then open another file (no Restart) | Already-open files stay on the old clangd; files opened later go to a **second** clangd with the new arguments. Closing every tab and reopening keeps the file on the old server, and both run until the solution closes. (a) `rel_probe.cpp` keeps the Debug flags' `#error` indefinitely. (b) `a.cpp` keeps 6 false errors while `b.cpp` is clean. Double cost, inconsistent diagnostics within one project, and no prompt to restart | `adapter.rs:111`: the identity includes `args`, so the database directory is part of it. `registry.rs:55-58`: a new identity launches a new session. Bindings of open documents are never revalidated against the new identity, and `retire` is only used for superseded toolchains | Mechanism **shared**; in practice **only clangd** triggers it (only its arguments follow the build slot) | **Not a blocker**, high: no data loss or cross-solution leak, but wrong flags for some files of the project |
| N10 | Own search silently substitutes another configuration's database | Switch to a Release configuration whose `build-rel` was never configured, then open a file | The new clangd gets no `--compile-commands-dir`, and its own search finds **the Debug database** in `app/build`. Not marked provisional (the flags are real), but they belong to the other configuration. Only a tooltip note says so; the chip stays plain | `clangd_adapter.rs` `(None, build)` branch with `own_search` | clangd-only | Not a blocker; low to medium |

**N9 confirmed** (it was a hypothesis in the interim record): see the table.

## Passed

- **Realistic project (godot-cpp).** Configured into the copy with 969 compile commands. Its generated bindings were produced with the project's own generator, without compiling, so all 969 sources exist.
  - The chip showed `indexing` for 28.7 s, then `clangd`. The index reached 2,278 shards; afterwards clangd was idle at 1.6 GB RSS.
  - Hover, definition (into `variant.hpp`) and completion all worked (completion in 42 ms).
  - Nothing was written into the source tree.
  - Before the bindings existed, clangd indexed only the 30 real sources, and the chip was right to say ready.
- **Mixed Rust + C++ solution.**
  - Both servers attach, each with its own root and chip.
  - Markers and Problems stay per file and per source: clangd pushes, rust-analyzer pulls, listed as `clang` and `rust-analyzer`. The status bar's error count is a deliberate total across languages.
  - Fix and save clears both.
  - Lifecycle: killing clangd shows `clangd: crashed`, drops only the C++ entries from Problems, and leaves rust-analyzer's hover and diagnostics working; ↻ Restart recovers clangd. The reverse also holds. One process of each is left at the end.
  - Linked: Duplicate Window runs its own clangd and rust-analyzer. An error in the duplicate's `util.rs` did not appear in main. An unsaved file **blocks** parking and closing the duplicate ("Save or discard unsaved files…"), which protects data. The park and close cycles themselves are to be re-run with the file saved.
- **Kill clangd from outside:** the chip shows `clangd: crashed` and ↻ Restart; Restart brings hover and diagnostics back, including after two quick kills in a row. No leftovers.
- **Rapid typing with completion open:** 20 rounds; the buffer equals exactly what was typed, and the save matches.
- **Tab switching:** 200 switches across 10 tabs; models equal disk, nothing dirty, hover works. After closing every tab, clangd stays and is reused on reopen. Exit → This Solution on the only window closes the app and stops clangd.
- **Large file:** 5,209 lines opened in 1.0 s; a diagnostic in 0.2 s; typing at both ends lands; hover on line ~4,600 in 0.2 s; clangd at 399 MB.
- **Odd files:**
  - A header opened first attaches.
  - A file made by New File gets completion through clangd's inferred command. Craidd has no unsaved "untitled" buffer; New File creates the file on disk.
  - A non-ASCII path (`ünïcødé_コード.cpp`) works for hover, diagnostics, save and definition.
- **Beyond the priority four:**
  - References found 3 locations.
  - Document symbols listed `lab::Board::total` and `main`.
  - Include insertion (V-C12): accepting `make_from_tuple` added `#include <tuple>` at the top, and **one Ctrl+Z reverted both edits**.
- **Config files:**
  - `compile_flags.txt` is used without a database, and the chip names it.
  - A project `.clangd` applies.
  - Both open as plain text, with no chip and no stray markers.
  - Editing and saving `compile_flags.txt` took effect on the next edit of `a.cpp`, without a restart.
- **Bad database:**
  - A malformed `compile_commands.json` gives "compiler paths not read (… is not JSON …)" in Output and no `--query-driver`. clangd shows false errors, and the **chip stays plain `clangd`** (the same visibility gap as N1).
  - A 65 MB database gets the "larger than" note; clangd still attaches and works.
- **Symlinked build folder inside the project:** accepted and resolved to the real folder (`app/out`).
- **Paths with spaces:** the whole lab path contains spaces, so every run covered them.

## Part 2: mixed solution and broken assumptions (on `197bb62`)

**Mixed Rust + C++ solution (passed):**
- **Document identity:**
  - The same names in both projects route by project: `rust/src/util.rs` → rust-analyzer, `app/src/util.c` → clangd.
  - Cross-placed files (a `.rs` in the C++ project, a `.c` in the Rust project) and files Saved As into the other project are `notRouted`, with no chip: the project's language decides (shared Stage 1 routing, as N4).
  - Rename is correct on the wire for both servers (N8).
- **Server lifecycle:**
  - Killing clangd keeps rust-analyzer's hover, diagnostics and chip working, and Problems drops only the C++ rows; ↻ Restart recovers clangd.
  - The reverse holds for rust-analyzer.
  - One process of each is left at the end.
- **Diagnostics:** no cross-talk.
  - Editor markers carry per-session owners (`lsp:1:push` for clangd, `lsp:2:pull` for rust-analyzer).
  - Problems sources are `clang` and `rust-analyzer`.
  - The status bar's error count is a deliberate total across languages.
- **Linked windows:**
  - A duplicate window runs its own clangd and rust-analyzer.
  - An error in the duplicate never reaches main's Problems or editor.
  - An unsaved file blocks park and close ("Save or discard unsaved files…").
  - Six park and unpark cycles kept 2 + 2 servers with no restarts, and hover worked afterwards in both languages.
  - Closing the duplicate stopped exactly its two servers; main's pids were unchanged from start to end.
  - Nothing was left after the IDE closed.

**Broken assumptions:**

| Attempt | Result |
|---|---|
| Build folder via a symlink inside the project | Accepted, resolved to the real folder. Pass |
| Build folder via a symlink escaping the solution | **N5** |
| `CMakeCache.txt` home pointing elsewhere | **N6** |
| Two projects sharing one build folder | **N7** |
| Malformed `compile_commands.json` | Output: "compiler paths not read (… is not JSON …)", no `--query-driver`, false errors. On `197bb62` the chip stays plain (the N1 gap) |
| `compile_commands.json` of 65 MB | The "larger than" note; clangd attaches and works. Pass |
| Build configuration switched with files open; configure after opening | **N9**, **N10** |
| clangd replaced on `PATH` by a script that crashes on initialize | `clangd: crashed`, with the exit code and stderr in the tooltip. Restart crashes again; the UI stays responsive; nothing left. Pass |
| … by a script that hangs on initialize | `starting` → `failed` after the 30 s initialize timeout, and the process is stopped. Restart retries; nothing left after quitting. Pass |
| Solution folder `Ünïcødé Sölutión 項目` (spaces and non-ASCII) | Database, hover, definition, diagnostics, save and index all work. Pass |

## Fix branch `fix/lsp-stage-2-ide-issues` (`d2a6491`, `684cb5b`, `4313447`, cut from `197bb62`)

**Suites:** node 220/220; tsc and vite build clean; `cargo test --lib` 276 passed with 1 failure (`ldi_pair`, host-dependent and unchanged); `process_cleanup` 7 passed. This matches Implementation's report. The IDE checks ran on the branch's own 1440 build (`cl_fix.py`, evidence in `runs/fix-out/`).

| Check | Result |
|---|---|
| **N3, C++:** an error in `edit.cpp`, then Save As to `edit_copy.cpp` | Old model: **no marker**. Problems: only `edit_copy.cpp`. Status bar ✕ 1. Original on disk unchanged. Pass |
| **N3, Rust:** an error in `util.rs`, then Save As | Old model: **no marker**. Problems: only the copy's hint. Status bar ✕ 0. Pass. The cause was shared (`bridge.ts`), and the fix (`modelForUri`) covers both languages |
| Close and reopen | Reopening the original (its old model reused) shows no marker and ✕ 0; reopening the copy shows only its current error. Pass, both languages |
| Save As onto a path open in another tab | Refused: "The destination is already open in another tab." Both tabs' content and dirty state are unchanged, and both files on disk are unchanged. Pass, both languages |
| Invalidation: non-ASCII Save As targets (`édit_コピー.cpp` and back) | No marker on either old model; Problems and the status bar follow the current file. Pass |
| Invalidation: Save As across the Rust and C++ projects, errors in both | Old models clean; Problems and the status bar empty. Pass (the store's `docs` keeps old paths: N8, unchanged) |
| Invalidation: rename (`renamePath`) in both languages | The old model is clean (it kept its marker on `197bb62`). Pass |
| **N1:** no database | Chip **amber `clangd · provisional ⚠`**. The tooltip's first line: "Diagnostics are provisional. Missing compile_commands.json in …/app/build … To fix: … set(CMAKE_EXPORT_COMPILE_COMMANDS ON) … then Build … and press ↻ Restart". Problems: an amber notice with **↻ Restart clangd**, "(11 provisional)" in the header, and an amber **"Live · clang · provisional"** badge on every row. Markers: source **`clang · provisional`**, severity unchanged (8). Pass |
| N1 recovery | Configure with the export, build, then ↻ Restart from the notice: the chip is plain `clangd`, with no notice and no badges. Both the active `a.cpp` and the background tab `b.cpp` have **no marks left**. One clangd. Pass |
| **N1 with Rust in the same solution** | rust-analyzer's chip is plain; its marker source is `rust-analyzer`; its Problems row is a normal "Live · rust-analyzer". **Never provisional.** Pass |
| **N2** | The note names **`…/app/build/CMakeCache.txt`** ("does not exist; the build directory has not been configured yet") and the project folder. No OS error text. Pass |
| Invalidation: configure, then open another file without Restart | Two clangd processes (**N9**): `a.cpp` stays marked provisional with its false errors, while `b.cpp`'s new session is not provisional. Every mark is **labelled honestly**, and the notice stays because one session really is provisional. The fix holds; the split is N9 |
| Invalidation: switch to an unconfigured Release | A second clangd (N9) that uses the Debug database through its own search (**N10**), not provisional. The fix behaves as designed; N10 is a separate gap |
| Invalidation: linked windows, one solution with a database and one without | Per window: the database window has no notice and plain badges; the provisional window has its notice and badges; nothing leaks. After configure and Restart in main, main is clean while a **duplicate of the same solution stays provisional** (its own clangd). That is accurate, and its own notice offers Restart |

**Fix verdict (harness-observed, pending user review):** N1, N2 and N3 are fixed as specified, for C++ and Rust, and none of the invalidation attempts broke them. N4 to N10 are untouched by this branch and remain open for the register.

---

*Last updated: Phase 3 (Stage 2 bug hunt, part 2 and the fix branch `4313447`, 1 December 2026). Author: ShinkuKira21.*
*This document is a record.*
