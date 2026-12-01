# Stage 2 bug hunt in the IDE (interim), 1 December 2026

[Stage 2 IDE results](results-lsp-stage-2-ide.md) · [Stage 2 design](design-lsp-stage-2-clangd.md)

**Scope.** An exploratory bug hunt on `feat/lsp-stage-2-clangd` at `197bb62`, run as the IntelliSense strategy lane relayed from the architect. This record is **interim**: the session reached its usage limit before part 2 finished (see "Not yet run"). Every result is **harness-observed, pending user review**. Nothing was installed, pushed or merged, and no product branch was changed.

**Method.**
- The 1440 dev binary, with Vite on port 1440.
- Isolated as asked: `env -u WAYLAND_DISPLAY GDK_BACKEND=x11 xvfb-run -a -s "-screen 0 1920x1080x24"`, with an isolated `HOME`.
- Scripts on `verify/lsp-lifecycle-tools`: `cl_hunt.py` (part 1), `cl_hunt2.py` (part 2), and `harness.py`, which can now use the display `xvfb-run` creates.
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
| N8 (lead, unconfirmed) | Stale doc entries after rename or Save As | Rename `b.cpp` → `b_renamed.cpp`, or Save As | The LSP store still lists the old paths as `bound` after rename and Save As. The tap showed `didClose` for Save As (earlier IDE record). **Rename has not been checked on the wire yet** (the `rename_tap` scenario is written but not run) | `bridge.ts` docs map; `renamePath` path not traced | Shared (seen for both `.cpp` and `.rs`) | Unknown until the tap check |

**Hypothesis not yet tested:** session identity includes clangd's argument list (`adapter.rs:111`), and a new identity launches a new server (`registry.rs:55-58`). Switching the build configuration with files open, or configuring after opening (no database → database), may therefore start a second clangd while the old one keeps the open files. `br_switch` tests this but was not reached.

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

## Not yet run (usage limit)

`br_switch` (configuration switch, configure after opening), `br_fake` (a clangd that crashes or hangs on initialize), `br_unicode` (a non-ASCII solution folder), `rename_tap` (the rename identity check on the wire for clangd and rust-analyzer), the `mx_identity` re-run with longer attach waits, and the `mx_linked` re-run with park and close cycles. The scripts are committed and ready: `cl_hunt2.py <out> br_switch br_fake br_unicode rename_tap mx_identity mx_linked`.

---

*Last updated: Phase 3 (Stage 2 bug hunt, interim, 1 December 2026). Author: ShinkuKira21.*
*This document is a record.*
