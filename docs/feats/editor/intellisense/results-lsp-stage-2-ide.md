# Stage 2 in the IDE: clangd on `feat/lsp-stage-2-clangd`, 30 November 2026

[Stage 2 design](design-lsp-stage-2-clangd.md) · [Stage 1 results](results-lsp-stage-1.md)

**Scope.** This record verifies Implementation's Stage 2 branch `feat/lsp-stage-2-clangd` at `197bb62` (commits `c8b52a8`, `3276980`, `710d854`, `197bb62`, cut from `2828670`) in the real IDE. The checks are the ones the IntelliSense strategy lane asked for:
- the suites;
- the priority features;
- the status chip and Output;
- linked windows and clangd shutdown;
- the release blockers on C++ tabs;
- the Rust regression;
- whether Craidd writes into the source tree.

Every result is **harness-observed, pending user review**. Nothing was installed, nothing was pushed, and no product branch was changed. No human checklist item is ticked here, and Stage 1's open gates and requirements are untouched.

**Result in one line.** No release blocker reproduced. Every check passed. There are three non-blocking findings, listed at the end for the grouped register.

**The branch already contains the four lifecycle fixes**: save-conflict identity, external reload, parked-window close and typed-during-save. They came in through `feat/intellisense-ws`: `02da26b`, `50f5003`, `1c873fa` and `182cf5f` are ancestors of `197bb62`. So the release-blocker checks below test the branch as it is, with no local merge.

**Host and method.**
- One Arch host: `clangd version 23.1.5`, GCC 16.2.1, CMake 4.5.1, Ninja, rust-analyzer `9074e9b4c6`.
- The 1440 dev binary was built from the branch with `TAURI_CONFIG` `devUrl http://localhost:1440`. Vite served the same checkout on port 1440. Both ran under Xvfb `:96`, driven by WebDriver (`tauri-driver`, `WebKitWebDriver`).
- The app ran with an isolated `HOME`, so the user's `~/.craidd-studio`, `~/.cache` and `~/.config` were not read or written.
- Keys were real key events (W3C Actions API) where the check is about typing: the `.` and `(` that trigger completion and signature help, Ctrl+S, and the keys typed during a save. Cursor placement and set-up edits were made by script.
- clangd is the user's `/usr/bin/clangd`, found on `PATH`; no C++ preference was written. The one exception is the release-blocker run, which used the transparent LSP tap so that document open and close could be logged.
- Scripts (branch `verify/lsp-lifecycle-tools`, `verification/lsp-1b/scripts/`): `cl_ide_lab.py` (the lab solutions) and `cl_ide.py` (the scenarios).
- Evidence: `verification/lsp-1b/runs/s2-out/<scenario>/` in the worktree `adoring-jemison-a50315` (git-ignored). Each scenario has a `result.json` and screenshots in `out/`.

**The lab** (`cl_ide_lab.py`). Every scenario builds a fresh copy:
- A `.cln` solution with one C/C++ project, `app/app.craidd`.
- A CMake Build configuration (`App · Build`, method `cmake`, so the slot is `cmake --build build` in `app/`).
- `CMakeLists.txt` with `project(… C CXX)`.
- Sources:
  - `include/shared.h`: `lab::Board`, and `lab::add_two` with a doc comment.
  - `include/util.h`: `struct point`.
  - `src/a.cpp` and `src/b.cpp`.
  - `src/util.c`: C.
  - `src/edit.cpp`: the file the save checks edit.
- Configured with `/usr/bin/g++`, `/usr/bin/gcc`, Ninja and `CMAKE_EXPORT_COMPILE_COMMANDS=ON` into `app/build/`.

---

## 1. Suites on the branch

| Suite | Result |
|---|---|
| `node --test tests/*.test.mjs` | 215 tests, 215 pass |
| `tsc --noEmit` | clean |
| `vite build` | clean |
| `cargo test --lib` | 276 passed, **1 failed**, 11 ignored. The failure is `linked_windows::tests::ldi_pair_requires_selected_managed_debug_and_library_build_slots`: "host needs a supported Debug Power slot and installed debugger". This file is not touched by Stage 2, the test predates `2828670`, and the failure depends on the host |
| `cargo test --test '*'` (`process_cleanup`) | 7 passed, 1 ignored |
| Opt-in `cargo test --lib real_clangd -- --ignored` | `real_clangd_smoke` passed (1.9 s), with an isolated `HOME` |

This matches Implementation's report.

## 2. Priority features in Monaco (`feat`)

The `s2-a` solution has a database. `a.cpp` was opened, and the chip went `clangd: indexing` → `clangd` in 1.0 s.

| Check | How | Result | Evidence |
|---|---|---|---|
| Completion in a `.cpp` | `edit.cpp`: a new line `    board`, then a real `.` key | Suggest list in 0.2 s: `total() const`, `name`, `scores` | `feat-4-completion-cpp.png` |
| Completion in a `.c` | `util.c` (Monaco language `c`): `    copy`, then `.` | `x`, `y` in 0.2 s | `feat-6-completion-c.png` |
| Hover | `add_two` in `a.cpp`, *Show Hover* | 0.2 s: "function add_two · provided by "shared.h" · → int · Parameters: int left, int right · Sum two values; documented for hover. · inline int add_two(int left, int right)" | `feat-1-hover.png` |
| Definition into a project header | *Go to Definition* on `add_two` | `include/shared.h` opens at line 15, column 12 (the definition), **editable** (`readOnly: false`): a project file | `feat-2-def-project.png` |
| Definition into a system header | *Go to Definition* on `string` in `std::string label` | `/usr/include/c++/16/bits/stringfwd.h` opens **read-only**: the tab has `readOnly: true` and a lock icon, and Monaco's `readOnly` option is on. Typing `ZZ` into it changed nothing, and the tab stayed clean | `feat-3-def-system.png` |
| Signature help | `    lab::add_two`, then a real `(` key, then `1,` | After `(`: "add_two(int left, int right) -> int", active **`int left`**, with the doc comment. After `,`: active **`int right`** | `feat-5-signature.png` |
| Push diagnostics, cleared on fix and save | `board.total()` → `board.totl()`; then back, then Ctrl+S | The error "No member named 'totl' in 'lab::Board'" (line 5, owner `lsp:1:push`) appeared in 0.2 s. After the fix and Ctrl+S, it was gone at the first check, and the status bar shows ⚠ 0 ✕ 0. The tab is clean, and the disk equals the lab's original | `feat-7-diagnostic.png` |

**clangd as launched** (`/proc`):
- Command: `/usr/bin/clangd --log=error --compile-commands-dir=<sol>/app/build --query-driver=/usr/bin/g++,/usr/bin/gcc`.
- Working directory and root: `<sol>/app`, the project folder. `CMAKE_HOME_DIRECTORY` from `CMakeCache.txt` gives the same folder here.
- The process is named `clangd.main` in `/proc/<pid>/comm`, so a tool that looks for `comm == clangd` misses it. This is a note for anyone writing process checks.

## 3. Status chip and Output

| Case | How | Chip | Output (Language Server source) | Evidence |
|---|---|---|---|---|
| Database via the build slot | `feat`, selected configuration `App · Build` | `clangd`. Tooltip: "/usr/bin/clangd (clangd version 23.1.5) · Root: …/app · File watching: server-side" | "[clangd] compilation database: …/app/build/compile_commands.json" and "**[clangd] may run these compilers to learn their system include paths: /usr/bin/g++, /usr/bin/gcc**". The ready line: "sync Incremental, save Plain, completion on (resolve off, 7 trigger characters), hover on, definition on, references on, symbols on, **signature help on**, pull diagnostics off", then "capability note: server offers no pull diagnostics; push only" | `feat/result.json`, `feat-8-output.png` |
| No `[[config]]` (inferred CMake slot) | `inferred`: configured, the `.cln` has no configurations | `clangd` | The same database and `--query-driver` lines. clangd got `--compile-commands-dir`, so the inferred CMake Build configuration supplies the slot | `inferred/result.json` |
| No database | `nodb`: never configured | `clangd`, grey, no ⚠. The **tooltip** carries the notes: "Using the project folder as the clangd root (No such file or directory (os error 2))" and "No compilation database found in …/app/build; clangd uses a generic fallback command. **For CMake, configure with -DCMAKE_EXPORT_COMPILE_COMMANDS=ON to produce compile_commands.json**" | "[clangd] no compilation database found; For CMake, configure with -DCMAKE_EXPORT_COMPILE_COMMANDS=ON …". clangd ran with only `--log=error`. `a.cpp` shows the expected 6 false errors, starting with `'shared.h' file not found`. The status bar shows ✕ 6 | `nodb-1.png`, `nodb-2-output.png` |
| clangd missing from `PATH` | `missing`: the app's `PATH` is a folder of links to every `/usr/bin` entry except `clangd*`, plus `~/.cargo/bin` (which has no clangd; it holds `tauri-driver`). Nothing was uninstalled. The app's environment was confirmed from `/proc/<pid>/environ` | **`language server unavailable`** (amber). Tooltip: "No language_server tool found for cpp. Install it or choose a path in Preferences." No clangd process | No Language Server lines | `missing-1.png` |

The no-database case matches the design's step 3: "The chip gets the note and Output gets a line". The hint is visible only in the tooltip and in Output; see finding N1.

## 4. Linked windows and clangd shutdown

Two solutions, `s2-a` and `s2-b`, each opened a C++ file in its own window. Processes were sampled from `/proc` every 0.5 s: clangd tied to each solution's folder, with all descendants.

The app labels the extra windows `workspace-N`, not `win-b` or `win-c`. The scripts identify each window by the `.cln` it shows. The first linked3 run used fixed labels and parked the wrong window. It is discarded, and the re-run is the result.

| Case | Before | Action | After | Left after the IDE closed |
|---|---|---|---|---|
| **linked1**: Exit → This Window | one `clangd.main` per solution, in `<sol>/app` | Exit → This Window in the `s2-b` window | `s2-b`: none at the first sample, and none for 15 s. `s2-a`: the same pid kept running for 30 s | none |
| **linked2**: closing a solution | one each | Exit → This Solution in the `s2-a` window (Close in the confirmation) | `s2-a`: none at the first sample, and none for 15 s. `s2-b`: the same pid kept running | none |
| **linked3**: closing a parked window | `s2-a` linked in two windows, with clangd in the linked one; `s2-b` in a third | Park the linked window (`setLinkedWindowVisible(false)`), then close the parked window (`close_linked_window`) | While parked, the same clangd pid kept running. After the close: none, and none for 15 s. `s2-b` kept its clangd | none |

No orphaned clangd and no child process was left in any case. In every scenario, after the harness closed the IDE, neither this build's binary nor any server tied to the probe folders was left running.

## 5. Release blockers on C++ tabs (`blockers`)

These ran on `edit.cpp`, with clangd behind the LSP tap. The tap forwards every message both ways unchanged and logs it to `blockers/tap.jsonl`.

| Check | How | Result |
|---|---|---|
| Save | Script edit, then a real Ctrl+S | Clean tab; the disk has the edit; the model equals the disk; `diskState: inSync` |
| Typing during save | 10 times: real keys Ctrl+S, then `/k<n>` straight after, all in one Actions sequence | **30 keystrokes landed inside a save** (after the Ctrl+S keydown, before the store recorded the write). **None lost.** The final tab is clean, and the model equals the disk |
| External change, clean tab | Another program rewrites `edit.cpp`; then a focus event and tab activation | The editor follows the disk; the tab stays clean; `inSync` |
| External change, dirty tab | Buffer edit, then an external write | The buffer is kept and the disk is kept: nothing is overwritten. The tab is dirty with `diskState: newer`. Ctrl+S raises "Newer version exists on disk … Cancel / Review Changes / Load Latest (discard mine) / Overwrite", and the disk is still the external text. *Load Latest* then makes the model equal the disk, with a clean tab |
| Document identity after Save As | The store's `saveFileAs(edit.cpp, edit_copy.cpp)` (what the native dialog calls) on a dirty tab | The copy has the edit; **the original is unchanged on disk**. One tab is left, `edit_copy.cpp`, clean and `inSync`, and its model equals its disk. Tap: **`didClose edit.cpp`, then `didOpen edit_copy.cpp` (version 1)**, and the edits that follow go to the copy. clangd sent an empty publish for `edit.cpp` right after the close. A new error typed into the copy appeared on the copy. Problems and the status bar list only `edit_copy.cpp` |

Nothing reproduced: no data loss, no crash, no wrong identity, and no session-isolation failure.

## 6. Rust regression (`rust`)

`fx-small` with `/usr/bin/rust-analyzer`:
- rust-analyzer still attaches: the chip read `rust-analyzer` after 3.0 s.
- Its Output ready line now includes **"signature help on"**, next to "pull diagnostics on (inter-file on)".
- **Signature help on Rust:** on a line `let _ = std::cmp::max`, a real `(` showed "const fn max<T: Ord + Destruct>(v1: T, v2: T) -> T" with **`v1: T`** active and the doc text. After `1,` it showed `v1: i32, v2: i32` with **`v2: i32`** active.
- The first rust run placed the cursor one column short (inside `max`), so its empty result was the script's error, not the app's. It is discarded, and the re-run is the result.

## 7. Writes into the source tree

`feat` and `nodb` snapshot the solution folder before launch and after the IDE closed. The snapshots exclude `app/build/`, where clangd's own index lives.
- **Nothing was added or removed.** The only changed files are `edit.cpp` and `util.c`, which the probe saved with Ctrl+S. Their content equals the lab's originals.
- `nodb`: no change at all.
- clangd's background index is under `app/build/.cache/clangd/index`: 227 files. This is expected (the design leaves indexing at clangd's default, S2-4 deferred). No `compile_commands.json`, `compile_flags.txt`, `.clangd` or link was created by Craidd.

---

## Non-blocking findings for the grouped register

| # | Finding | Where | Note |
|---|---|---|---|
| N1 | Without a database, the chip stays **grey `clangd` with no ⚠**. The `-DCMAKE_EXPORT_COMPILE_COMMANDS=ON` hint is only in the chip's tooltip and in Output → Language Server, while the editor shows 6 false errors. This meets the design's wording ("the chip gets the note and Output gets a line"). But a user who doesn't hover the chip sees errors with no explanation, and the design notes that a default configure writes no database, so this is the common case | `StatusBar.tsx`, `clangd_adapter.rs` | UX; a ⚠ or amber colour when a note is present would surface it |
| N2 | The no-database note includes "Using the project folder as the clangd root (No such file or directory (os error 2))", a raw OS error that doesn't name the file (`CMakeCache.txt` in the missing build directory) | `clangd_adapter.rs` `cmake_home` | Wording |
| N3 | After Save As, the old file's Monaco model (`edit.cpp`) stays alive with its last push marker ("Expected unqualified-id"), although clangd cleared it after `didClose`. **Problems and the status bar are correct**, listing only the copy. The marker sits on a model that no tab shows | `bridge.ts` / the solution store's Save As | Not checked whether Rust tabs behave the same; likely shared Stage 1 behaviour. Low impact |

**Not covered here:**
- V-C2 with a real cross toolchain.
- Large projects.
- Other clangd versions and other distros.
- V-C9 to V-C12 (V-C12 header insertion through acceptance was not driven in the IDE).
- `.clangd` and `compile_flags.txt` cases in the IDE (V-C7 is in the probes record).
- Restart after a database change (S2-7 is deferred; the probes record has V-C3).

---

*Last updated: Phase 3 (Stage 2 clangd branch `197bb62` verified in the IDE, 30 November 2026). Author: ShinkuKira21.*
*This document is a record.*
