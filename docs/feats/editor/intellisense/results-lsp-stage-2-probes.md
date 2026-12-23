# Stage 2 probes: clangd V-C items, 30 November 2026

[Stage 2 design](design-lsp-stage-2-clangd.md) · [Stage 1 results](results-lsp-stage-1.md)

**Scope.** These are the clangd-only probes from the approved Stage 2 design's Verification table, run against `clangd` directly over stdio. No Craidd code is involved, and they don't depend on the Implementation lane's `feat/lsp-stage-2-clangd`. They answer V-C1, V-C2, V-C3, V-C5 and V-C7, which were asked for. They also give partial evidence for V-C4, V-C6 and V-C8 and a first look at V-C12, all observed along the way, plus the architect's priority features: completion, hover, definition and signature help.

Every result is **harness-observed, pending user review**. Nothing was installed, and no product branch was changed. Stage 1's open gates and requirements are untouched by this record.

**Host and tools.**
- One Arch host: `clangd version 23.1.5`, GCC 16.2.1, CMake 4.5.1, Ninja.
- Scripts (branch `verify/lsp-lifecycle-tools`, `verification/lsp-1b/scripts/`): `cl_make_lab.py` (the lab), `cl_lab.py` (a stdio client: transcript, `/proc` CPU and memory for clangd and its children, file-tree snapshots) and `cl_probes.py` (the probes).
- Evidence: `verification/lsp-1b/runs/cl-out/` in the worktree `adoring-jemison-a50315` (git-ignored). Each probe has a `<probe>.json`, and each clangd run has `transcript.jsonl` and `stderr.log`.
- Each probe builds a fresh lab in its own folder.
- clangd runs with an isolated `HOME`, `XDG_CACHE_HOME` and `XDG_CONFIG_HOME`, so the user's own `~/.cache` and `~/.config/clangd` are neither read nor written. `~/.cache/clangd` did not exist before and does not exist after.
- No `strace` or `inotifywait` is installed, so file writes are measured by snapshotting the trees (path, size, modification time) before and after each run.

**The lab** (`cl_make_lab.py`; the lab path contains spaces, so every database command quotes its paths):
- `proj-gcc`:
  - `include/shared.h`, used by `src/a.cpp` and `src/b.cpp`.
  - Probe files: a header error inside an inline function body (`bad.h`) and one at namespace scope (`bad_decl.h`), a file that needs a define only a `.clangd` gives, and a file that needs a define only a reconfigured database gives.
  - A project `.clangd` with `CompileFlags: Add: [-DFROM_DOT_CLANGD=7]`.
  - Configured with `/usr/bin/g++`, Ninja and `CMAKE_EXPORT_COMPILE_COMMANDS=ON` into `build/`.
- `proj-nodb`: the same sources, no database.
- `superproj`: `libs/core` (a library) and `apps/tool` (uses it), configured at the top.
- `proj-wrapped`: the database names `bin/lab-c++`, a script that runs `/usr/bin/g++`.
- `proj-systool`: the database names `bin/lab-sys-c++`, which adds its own system include directory (`sysinc/`), as a cross or vendor toolchain does. CMake records only the compiler path, so that directory is known only by running the compiler.

Unless a line says otherwise, clangd is launched as the design plans: `--compile-commands-dir=<build dir>`, `--query-driver=<exact compiler path>`, and the default background index. `--log=info` replaces `--log=error` where a log line is the evidence.

---

## Summary

| Item | Finding | Informs |
|---|---|---|
| **V-C1** | Background indexing is **on by default**. With `--compile-commands-dir`, the index goes to `<build dir>/.cache/clangd/index`: 229 files, 0.9 MB for this 5-file lab (it indexes every standard header the sources include), with a `.gitignore` inside. **Nothing in the source tree, nothing under `HOME`.** With the database in the source root (a common symlink) and no `--compile-commands-dir`, the index goes **into the source tree** (`<project>/.cache/clangd/index`). Cold first index: 1.1 s CPU, 21 threads, 286 MB peak; warm start reuses it (0.66 s CPU, one 42-byte write). Indexing off: 0.69 s CPU, 4 threads, 233 MB | S2-4 (deferred), A1 "Craidd never writes", the Alpha notes |
| **V-C2** | For a toolchain with its own system include directory, **false errors appear without `--query-driver`** (`'labsys.h' file not found`), are **removed by the exact compiler path**, and are **not** removed by a different path. For plain `/usr/bin/g++` (and a wrapper around it) there are no false errors with or without it on this host: clangd finds the system GCC by itself | S2-5 (confirms the exact-paths form) |
| **V-C3** | A rewritten `compile_commands.json` (a real CMake reconfigure) is **not** picked up on its own (30 s, nothing sent). It **is** picked up without a restart **when that file is next edited**: on the `didChange`, clangd logs "Reloaded compilation database", and the stale `#error` cleared in 0.06 s. An edit in **another** open file does **not** refresh an unedited one | S2-7 (deferred) |
| **V-C5** | A header that is not open gets **no publish of its own**. An error at namespace scope in an included header is reported **in the including file at the `#include` line** ("In included file: …", with related information pointing at the header line). An error **inside an inline function body** in an included header is **not reported at all** until the header is opened | S2-15, header attribution tests |
| **V-C7** | A project `.clangd` **applies by default** (the probe's define was set; hover shows `FROM_DOT_CLANGD` = 7). `--enable-config=false` turns it off. It changes compile flags that Craidd's configuration identity cannot see. clangd also **publishes diagnostics for the `.clangd` file itself** (an empty set here), a URI Craidd never opened | S2-8 (confirms "accept and name it") |
| V-C8 (partial) | Two clangd processes on one project at once: each about 1.15 s CPU, 288 MB, 20 threads (the cost doubles); both indexed every entry; **no error or corruption**. The shared index afterwards had the same 231 files as one instance, and a third instance loaded it without re-indexing | S2-4, S2-14 |
| V-C6 (partial) | No `experimental` capability. clangd sends `$/progress` (title "indexing") and, when asked (`clangdFileStatus`), `textDocument/clangd.fileStatus` ("parsing includes, running Update" … "idle"). A broken database gives **no message to the user**: only stderr `Failed to load compilation database`, and the file falls back to guessed flags (false "file not found" errors) | Server-health rule |
| V-C4 (partial) | At `--log=info`, clangd logs "… with command inferred from `src/hdr_probe.cpp`" for a header. At the design's `--log=error` that line is not emitted | The chip note |
| Features | Completion, hover, definition and signature help **all answer** on the lab, in 1–17 ms (details below). Header insertion arrives as `additionalTextEdits` | The architect's priorities; V-C12 |

---

## V-C1: background index: location, disk and CPU

**Method.** `vc1` in `cl_probes.py`: open `proj-gcc/src/a.cpp`; sample CPU, memory and threads every 0.5 s until the `$/progress` token "indexing" ends; snapshot the lab and the isolated home before and after. Three runs in order on the same lab: cold (default), warm (default, index present), and indexing off (`--background-index=false`, index removed first). `vc1b`: the database symlinked into the source root and clangd started without `--compile-commands-dir`.

| Run | First diagnostics | CPU (clangd and children) | Peak RSS | Threads | Writes |
|---|---|---|---|---|---|
| Cold, default | 0.39 s | 1.10 s | 286 MB | 21 | 229 files, 905 928 bytes, all in `proj-gcc/build/.cache/clangd/index` |
| Warm, default | 0.13 s | 0.66 s | 243 MB | 20 | 1 file, 42 bytes (same directory) |
| Indexing off | 0.16 s | 0.69 s | 233 MB | 4 | none |
| Database in the source root, no `--compile-commands-dir` (`vc1b`) | — | — | — | — | `proj-gcc/.cache/clangd/index` (**inside the source tree**) |

- **Default:** on. stderr: "Enqueueing 5 commands for indexing". It indexes the database's commands, not only the open file.
- **Location:** a `.cache/clangd/index` directory **next to the compilation database it loaded**. The design's launch passes `--compile-commands-dir=<build dir>`, so the index lands in the build directory, which Craidd and CMake already write to. It also writes `.gitignore` into that directory.
- **Nothing outside it:** no write in the source tree, none under the isolated `HOME`, and the user's `~/.cache` unchanged.
- **Size and cost** are for a tiny lab and scale with the project. They include the standard headers, so even 5 sources gave 229 index files. Idle CPU after indexing: 0.0 s over 5 s.
- **For the Alpha notes:** if a user's database lives in the source root, or is symlinked there, and Craidd's search finds it there, clangd writes `.cache/clangd/` into the source tree, which is outside "Craidd never writes". clangd adds a `.gitignore` there, so git ignores it.

## V-C2: system headers and `--query-driver`

**Method.** `vc2`: open the main file with `--background-index=false` and record the error diagnostics.

| Project and compiler in the database | No `--query-driver` | `--query-driver=<exact path>` | `--query-driver=/usr/bin/g++` (another path) |
|---|---|---|---|
| `proj-gcc`, `/usr/bin/g++` | 0 errors | 0 errors (stderr: "System includes extractor: successfully executed /usr/bin/g++") | — |
| `proj-wrapped`, `bin/lab-c++` (runs `g++`) | 0 errors | 0 errors (extractor ran the wrapper) | 0 errors |
| `proj-systool`, `bin/lab-sys-c++` (adds its own system include directory) | **2 errors:** `'labsys.h' file not found`; `Use of undeclared identifier 'labsys_value'` | **0 errors** | **2 errors** (as without) |

- **The false errors are real**, but only when the compiler carries include directories that the database does not record. That is exactly what cross toolchains, vendor SDKs and some distribution layouts do. For the host's own GCC, clangd's built-in detection is enough, so there is nothing to fix there and no harm in passing the option.
- **Only the exact compiler path helps;** a non-matching path does nothing. This supports S2-5's narrow, exact-paths form.
- **Not covered:** a real cross toolchain, which would have to be installed. The simulation reproduces the mechanism, not a particular toolchain.

## V-C3: a rewritten `compile_commands.json`

**Method.** `vc3` and `vc3b`.
- Open `src/dbflag_probe.cpp`, which `#error`s unless `LAB_FLAG` is defined, and confirm the error.
- Add `target_compile_definitions(lab_probes PRIVATE LAB_FLAG=5)` to `CMakeLists.txt` and re-run `cmake -S … -B build`. The database was rewritten and now carries `-DLAB_FLAG=5`.
- Then try one step at a time.

| Step | Picked up? |
|---|---|
| Wait 30 s, nothing sent | **No** (the error stays) |
| A `didChange` to that file (a text edit) | **Yes**, 0.06 s later. stderr: "Reloaded compilation database from …" |
| (`vc3b`) A `didChange` to **another** open file only | **No**: the unedited file keeps the stale error |
| Control: a fresh clangd on the rewritten database | Yes (0 errors) |

**Mechanism, as observed:** no watcher and no notification. clangd re-reads the database when it next rebuilds a file, which an edit to that file triggers. The steps after the first success (`didSave`, `workspace/didChangeWatchedFiles`, close and reopen) were therefore not needed in this run and were not measured.

**For S2-7:** no restart is needed for the file being edited. Every other open file keeps diagnostics from the old command until it is edited or reopened, and nothing tells the user. Either a manual ↻ Restart named in the Alpha notes, or a Craidd watcher that nudges open files, would cover that. The evidence does not choose between them.

## V-C5: diagnostics for headers

**Method.** `vc5`: open only the including `.cpp` and record every `publishDiagnostics` URI; then open the header.

| Case | While the header is closed | After the header is opened |
|---|---|---|
| `bad.h`: error inside an inline function body, included by `hdr_probe.cpp` | **No diagnostic anywhere.** `hdr_probe.cpp` got an empty set; the background indexer noted "Failed to compile … index may be incomplete" in stderr only | `bad.h:3` Cannot initialize a variable of type 'int' … |
| `bad_decl.h`: error at namespace scope, included by `hdr_decl_probe.cpp` | In the **including** file at the `#include` line: "In included file: unknown type name 'undeclared_type_in_header'", with related information "`bad_decl.h:2` Error occurred here". No publish for `bad_decl.h` | (not opened) |

- clangd never published for an unopened header.
- The one URI it published for that was never opened is the project's `.clangd` (see V-C7).
- The function-body case comes from clangd skipping function bodies of included headers when it builds the preamble. An error there is invisible until the header is opened.
- For S2-15 ("rely on clangd"), the Alpha notes or the attribution tests should name this.

## V-C7: project `.clangd`

**Method.** `vc7`: `src/dotclangd_probe.cpp` `#error`s unless `FROM_DOT_CLANGD` is defined, which only the project `.clangd` does.

| Launch | Result |
|---|---|
| Default (no `--enable-config` given) | **0 errors**; hover on the macro: "macro `FROM_DOT_CLANGD` … Value = `7`" |
| `--enable-config=false` | 2 errors: the `#error` and the undeclared identifier |

The project `.clangd` applies by default and adds compile flags that Craidd's configuration identity does not include. This is what S2-8 accepts and asks to be named. The `-DFROM_DOT_CLANGD=7` also appears in the command clangd logs (`--log=info`), so the Output ring could show it at that level.

## V-C8 (partial): two instances on one project

**Method.** `vc8`: two clangd processes, each opening `a.cpp` on the same `proj-gcc` at the same moment (as two linked windows would), then a third afterwards.
- Each: about 1.15 s CPU, 288 MB, 20 threads; index finished at 0.8 s and 1.1 s. Both indexed all 7 entries, so the work was done twice.
- stderr held no error lines in either instance (only the informational "Indexed c++17 standard library (incomplete due to errors)", which also appears with one instance).
- The shared index directory afterwards: 231 files, 1.6 MB, the same as one instance, with no leftover temporary files.
- A third instance loaded it (0.62 s CPU, index progress for 15 ms).

**Not covered:** a large project, and contention under load; the lab is too small to stress it. The full V-C8 also needs two real linked windows in Craidd, which waits for the adapter.

## V-C6 and V-C4 (partial, observed along the way)

- `initialize` carries no `experimental` capability.
- With `initializationOptions.clangdFileStatus: true`, clangd sends `textDocument/clangd.fileStatus` ("parsing includes, running Update", then "idle"). It also sends `$/progress` with the title "indexing".
- **A broken database** (`compile_commands.json` replaced by invalid JSON):
  - No `window/showMessage` or `logMessage` reached the client.
  - stderr has `E[…] Failed to load compilation database from …`.
  - The file is parsed with guessed flags, so the user sees false `'shared.h' file not found` errors and nothing that names the cause. The stderr ring in Output is the only place the cause appears.
- **V-C4:** at `--log=info`, clangd logs "ASTWorker building file …/bad.h … with command inferred from …/hdr_probe.cpp". That is an informational line, so at the planned `--log=error` it is not emitted.

## Priority features (completion, hover, definition, signature help)

**Method.** `features`, on `proj-gcc/src/a.cpp` after indexing, the superproject, and `proj-nodb`.

| Request | Result | Time |
|---|---|---|
| Capabilities | completion, hover, definition, signature help, references and document symbols advertised; completion `resolveProvider` false; signature-help triggers `( ) { } < > ,`; **no `diagnosticProvider`** (push only) | — |
| Completion after `board.` | 3 items: `name`, `scores`, `total` | 17 ms |
| Hover on `add_two` | "function `add_two` · provided by `"shared.h"` · → `int` · Parameters: `int left`, `int right` · Sum two values; documented for hover." | 1 ms |
| Hover on `std::optional` | "class `optional<int>` · provided by `<optional>` …" | — |
| Definition of `make_board` | `src/b.cpp:5` | 1 ms |
| Definition of `std::cout` | `/usr/include/c++/16/iostream` (a system header: Stage 1's read-only external-source path applies) | — |
| Signature help inside `add_two(1, ` | `add_two(int left, int right) -> int`, active parameter 1 | 9 ms |
| Completion `std::ma` (no `<map>` included) | `map<…>` with `additionalTextEdits`: `#include <map>` (header insertion; V-C12's atomic-acceptance rule applies) | — |
| Superproject `apps/tool/main.cpp` (root at the top, database in its `build/`) | 0 errors; definition of `greet` → `libs/core/include/core/core.h`; hover "function `greet` · provided by `"core/core.h"` …" | — |
| No database (`proj-nodb/src/a.cpp`) | 6 errors: `'shared.h' file not found`, then undeclared `lab` … (guessed flags; the design's banner case) | — |

References were not part of the request. One references query in `vc8` returned 0 results, most likely because of a probe position error, and is **not** recorded as a finding.

## Not covered here

- V-C9 (other distributions' clangd), V-C10 (the gates in Craidd), V-C11 (symlinks) and V-C12 in full. These need the adapter or the distro lanes.
- A real cross toolchain (V-C2 is simulated).
- A large project (V-C1 and V-C8 sizes are lab-scale).
- Only one clangd version (23.1.5) on one Arch host.

---

*Last updated: Phase 3 (Stage 2 clangd V-C probes, 30 November 2026). Author: ShinkuKira21.*
*This document is a record.*
