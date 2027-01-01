# Design: LSP Stage 2 — C and C++ through clangd

[Philosophy](../../../philosophies/ide_editor/intellisense/philosophy-intellisense.md) · [Stage 1 design](design-lsp-stage-1-rust.md) · [Stage 1 results](results-lsp-stage-1.md) · [Alpha readiness plan](plan-alpha-readiness-lsp-rust.md) · [C# server note](note-lsp-csharp-server-comparison.md)

**Roadmap track:** Phase 3 language intelligence, Stage 2. See the [current roadmap](../../../roadmaps/Roadmap-v0.0.4A.md).

**Status:** **Approved by the architect, 29 November 2026,** as recommended (decisions S2-1 to S2-16), with two decisions deferred and one conditional (see the decisions at the end). The architect's words, relayed by the IntelliSense strategy lane: "go ahead, start the leg for that". **No code is written yet.** Code may proceed on this design, but **nothing ships to users until Stage 1's Alpha conditions are settled** (S2-1). The numbering is local to this document so that it cannot collide with the Stage 1 decision numbers (61 is still proposed there).

**Applies to:** C and C++ projects, through `clangd` from the user's own install.

**Governs:** What Stage 2 reuses from Stage 1 unchanged, what has to change, where the compilation database comes from, how headers are owned, and what must be measured before Stage 2 is called done.

---

## Where Stage 1 stands (read this first)

Stage 2 builds on Stage 1, and Stage 1 is **not accepted**. The honest state, from the [results record](results-lsp-stage-1.md) and the [readiness plan](plan-alpha-readiness-lsp-rust.md):

- **Rust IntelliSense is experimental and opt-in.** The recommendation on the table (Stage 1 decision 61, **proposed, not approved**) is off by default for Alpha, with a visible switch and an "experimental" label. Until that is approved, the build is still on by default and the only off switch is the `CRAIDD_LSP=0` environment variable. Stage 2 must not be described as more finished than Stage 1.
- **Known limits that Stage 2 inherits** (they belong to the shared machinery, so they apply to clangd too until closed):
  - G1 is **Fail** on record; its two defects are fixed but the gate was not re-measured, and the parked-window steps cannot be driven by the harness.
  - G2, G3, G5, G6 and G7 are **Unmeasured**, with harness-observed evidence pending the user's review. Only G4 is Pass (architect, 14 November 2026).
  - The human checklist is mostly open, and the buffer-identity repair has had no human re-check.
  - There is no automatic restart of a crashed server (A6); the user presses ↻ Restart.
  - A member project under a broken workspace root does not recover by itself (Stage 1 decision 38). This is a Cargo-specific case; whether C++ has a counterpart is a Stage 2 question (see the compilation database section).
  - All evidence is from one Arch machine. For Stage 2 the host has `clangd 23.1.5`, `cmake 4.5.1` and `ninja`; nothing here has been tried on another distribution or another clangd version.
- **Not a multi-language qualification.** Stage 2 proves that the Stage 1 shape accepts a second adapter. It does not prove that the shape is right for every language.

---

## Sources and how sure each claim is

Claims are marked **Verified** (checked on this host during this draft, with the command), **Docs** (stated in the official clangd documentation, found through search, not re-run here), or **Unchecked** (could not be confirmed; a verification below covers it). Docs pages: [Getting started](https://clangd.llvm.org/installation), [Compile commands](https://clangd.llvm.org/design/compile-commands), [Configuration](https://clangd.llvm.org/config), [FAQ](https://clangd.llvm.org/faq), [Protocol extensions](https://clangd.llvm.org/extensions), [System headers](https://clangd.llvm.org/guides/system-headers), [The clangd index](https://clangd.llvm.org/design/indexing). Several of these pages are old and some of what the search returned is from earlier clangd releases; the version on the user's machine is what counts.

| Claim | Status | Source or check |
|---|---|---|
| Without a flag, clangd looks for `compile_commands.json` in the file's directory and its ancestors, and in `build/` subdirectories on the way up | Docs | Getting started |
| `--compile-commands-dir=<dir>` names the directory holding the database; if the path is invalid clangd falls back to the current directory and the file's parents | **Verified** | `clangd --help` on 23.1.5 (the sentence is in the flag's help text) |
| `compile_flags.txt` is a fallback for projects whose files share flags, is ignored when `compile_commands.json` is present, and does not support background indexing | Docs | Getting started |
| A header normally has no entry in the database; clangd infers its command from the entry whose file name most closely matches, and the guess can be wrong | **Verified** and Docs | `clangd --check=src/a.h --compile-commands-dir=<db dir>` logged `Compile command inferred from …/main.cpp`; with a build directory that has no database it logged `Generic fallback command`. The Compile commands page says the same |
| A CMake configure that does not set `CMAKE_EXPORT_COMPILE_COMMANDS` writes no `compile_commands.json` | **Verified** | `cmake -S src -B out/b -G Ninja` produced none; `-DCMAKE_EXPORT_COMPILE_COMMANDS=ON` produced one that lists `main.cpp` and no header |
| `CMakeCache.txt` in the build directory records the source directory as `CMAKE_HOME_DIRECTORY` | **Verified** | The same configure; the line is present. It is an `INTERNAL` entry, so it is an implementation detail of CMake, not a documented interface (Unchecked as a stable contract) |
| `clangd --version` begins with `clangd version` | **Verified** | `clangd version 23.1.5 linux x86_64-pc-linux-gnu` |
| clangd 23.1.5 advertises **no `diagnosticProvider`** when the client offers `textDocument.diagnostic`; it advertises incremental sync (`change: 2`), `openClose` and `save` | **Verified** | A minimal `initialize` over stdio. Its diagnostics therefore arrive only by `publishDiagnostics`. Older versions were not checked |
| clangd advertises `inactiveRegionsProvider`, and `textDocument/switchSourceHeader` exists | **Verified** (provider seen) and Docs | The `initialize` reply; Protocol extensions |
| When a compile command comes from a GCC-compatible driver, clangd runs the driver to learn its system include paths only for drivers matched by `--query-driver` | **Verified** and Docs | `clangd --help`; System headers guide. The recorded compiler in the verified database was `/usr/bin/c++` |
| clangd writes a background index to disk, and where | **Unchecked** | The docs describe a persisted index but I did not confirm the location or whether it can be moved. V-C1 |
| Whether a changed `compile_commands.json` is picked up without a restart, and by what mechanism | **Unchecked** | V-C3 |
| Whether clangd emits a workspace-load or health notification comparable to `rust-analyzer`'s `experimental/serverStatus` | **Unchecked** | Not seen in the `initialize` reply (`experimental` was absent). V-C6 |
| Package names for clangd on other distributions (versioned names such as `clangd-NN`) | **Unchecked** | Left to the distro test lanes |
| Whether `.clangd` project files are read by default | **Unchecked** | `--enable-config` exists in `--help`; its default was not confirmed. V-C7 |

---

## What Stage 2 reuses as it is

The Stage 1 design says "if this works, every other server is a table entry". The parts below are generic already, in the sense that they carry no Rust names. "Reuse" here means the Stage 1 design applies unchanged; it does not mean the code has been shown to work for clangd, and nothing in this table is verified against a real clangd run yet.

| Stage 1 part | Stage 2 position |
|---|---|
| Framing, session, state machine, graceful stop, containment, `process_supervisor` | Reused as is. A second server is a second adapter and binary, not a second client |
| Delivery classes (R, Q, T, S), the Channel per window, the pending table, flood control | Reused as is |
| Document synchronisation: incremental `didChange`, versioning, ordered queue, save without text, desync and resync | Reused. clangd advertises incremental sync, `openClose` and `save` (verified) |
| Server identity `(implementation, root, configuration)` and "project ownership is separate from server ownership" | Reused. The configuration part now includes the compilation-database directory (see below) |
| **Push diagnostics**, stored per `(session, uri, route)` and merged at display with build problems | Reused. This is clangd's only route (verified on 23.1.5) |
| **Pull diagnostics** | **Not used for clangd** on the version checked. The existing capability validation (`diagnosticProvider` row) leaves the pull path idle: no pull triggers, no pull set, no refresh answer. If a later clangd advertises it, the same code engages with no change |
| Readiness gating (decision 20) and the status-less fallback timeout (decision 31) | Not needed. They exist because an empty pull report before workspace load is not authoritative. A push publication is authoritative, so with no pull route nothing waits |
| Status chip (`rust-analyzer` states, ↻ Restart, "unavailable"), Output source `Language Server`, Problems source badge | Reused. The chip's name comes from the session's server, so it reads `clangd`. New notes only (below) |
| Server health from `experimental/serverStatus` (decision 17) | Rust-only. clangd has none that was seen (V-C6), so the chip shows the phase only and the bounded stderr and `logMessage` ring in Output is the fallback, as Stage 1 already specifies for a server with no status |
| `LaunchGate` and the deferred launch | Reused unchanged: the visible, active document of a project declaring this language, after startup and any parked-window restore, with the same bounded wait and revalidation. Background tabs stay Pending |
| Routing (`router.rs`, `owning_project`, `Facet`) | Reused. The language comes from the `.craidd` project declaration, never from the file extension |
| Provider requests, completion acceptance (atomic or rejected), hover rendering, read-only unowned files (decisions 40–56) | Reused. clangd's header insertion arrives as `additionalTextEdits`, so it exercises the atomic-acceptance rule (decisions 13 and 56) for real and is a test case below |
| Linked and parked windows | Reused. The registry is per window and nothing is shared across windows. A hidden window keeps its server, as the philosophy says. See the cost note below |
| `CRAIDD_LSP=0` | Reused unchanged. It is global, so it disables every adapter, and it stays the G1 baseline for Stage 2 too |
| The proposed per-language switch (Stage 1 decision 61, **unapproved**) | Stage 2 adds a second row only if decision 61 is approved. See S2-13. Nothing here depends on it being approved |

**Cost the reuse does not remove.** Two linked windows on the same solution each run their own `clangd`, and each can run a background index over the same project. clangd is heavier than a small Rust workspace for large C++ trees. Whether two instances may safely share one index directory is **Unchecked** (V-C1, V-C8). This is the same accepted cost as two `rust-analyzer` processes, but it should be measured before anyone relies on it.

## What has to change

| Area | Change | Why |
|---|---|---|
| **Tool catalog** (`toolchain.rs`) | Add `("language_server", "clangd")` to the `cpp` catalog, an identity prefix `clangd` for `--version`, and invert the Stage 1 test that asserts the `cpp` catalog has no `language_server`. Detect on `PATH` like every other tool; never install | Same discovery rule as every role. The version check (`clangd version …`) was verified |
| **New `ClangdAdapter`** | Implements `LanguageAdapter` for language `cpp` (which in `languages.ts` already owns `c`, `cc`, `cpp`, `cxx`, `h`, `hpp`, `hxx`). `document_extensions` is that list | A table entry plus an adapter; no client change |
| **Adapter trait: command arguments** | `ServerContext` today carries `implementation`, `root`, `projects`, `init_options` and the language id. clangd needs **command-line arguments** (`--compile-commands-dir=…`, possibly `--query-driver=…`), so the context gains `args` and the argument list becomes part of the configuration identity | The Stage 1 future-stage table already said "adapter returns init options and arguments"; the code returns only options |
| **Adapter trait: language id per document** | `didOpen` needs `c` or `cpp` by file, not one id per adapter. The adapter gains `language_id(path)` | A `.c` and a `.cpp` file in one project are both `cpp` projects. Whether clangd depends on the id is **Unchecked**; sending the correct one costs nothing |
| **Adapter input: the selected build directory** | `ProjectRef` is `(id, name, language, folder)`. The build directory lives in the project's selected configuration (a CMake `--build <dir>` slot, resolved against the slot's working directory). `lsp_attach` already receives the solution; it must also receive the selected configuration's build directory, or the adapter must be given it | The compilation database lives in the build tree, not the source tree |
| **Adapter-owned hooks** | `rust-analyzer/reloadWorkspace` (decision 21) and the `serverStatus` capability are Rust adapter extensions. The trait must treat them as optional so the clangd adapter declares none | They were designed as adapter-owned. They must stay that way |
| **Root resolution** | A different rule from `cargo metadata` and without a subprocess (next section) | There is no `cargo metadata` equivalent that Craidd should run |
| **Chip notes** | New hover lines for "no compilation database found", "using the fallback command for this file" and "compilation database is for a different configuration" | The one visible message the philosophy asks for when the database is missing |
| **Tests** | Fixtures with a CMake build tree, a header outside any project, a missing database, a `compile_flags.txt`, a `.clangd`, and a two-project superproject | See Testing |

---

## The compilation database

**Rule (from the architect's lean): Craidd reads and never writes.** It never generates `compile_commands.json`, never writes `compile_flags.txt` or `.clangd`, and never creates a symlink or copy in the source tree. clangd itself may write a cache (V-C1); that is clangd's behaviour and is stated plainly in the Alpha notes if confirmed.

### Where it comes from

The adapter looks, in this order, and stops at the first that exists:

1. **The selected configuration's CMake build directory.** Craidd already knows it: a CMake slot is `--build <dir>` with a working directory, and the debug pairing code (`build_directory` in `native_debug.rs`) already resolves and contains it within the project. If `<dir>/compile_commands.json` exists, the context carries `--compile-commands-dir=<absolute dir>`.
2. **Nothing passed.** If it does not exist, no flag is passed and clangd's own search runs (the file's ancestors and their `build/` directories). A `compile_flags.txt` that already exists is honoured simply because clangd reads it; Craidd does not look for it or create it.
3. **Not found anywhere Craidd can see.** The chip gets the note and Output gets a line that explains how to produce one: for CMake, `-DCMAKE_EXPORT_COMPILE_COMMANDS=ON` (the philosophy already specifies this banner). The file still opens, and clangd runs with its fallback command, which gives weak but non-zero results (verified: it logs `Generic fallback command`).

**Craidd's own configure does not create the database.** The CMake configure Craidd runs before a build (`prepare_cmake_build` in `runner.rs`) passes `-S`, `-B` and `-DCMAKE_BUILD_TYPE` only, and a default configure writes no database (verified). So for a typical project the database exists only if the user's `CMakeLists.txt` or preset turns the export on. Whether Craidd should add the export flag to its own configure is a **build** decision, not an LSP one, because it changes what Craidd writes into the user's build directory. It is raised as S2-6 with a recommendation not to.

### Server root

Stage 1's Rust adapter resolves a workspace root by running `cargo metadata`. clangd has no equivalent that Craidd needs to run, and a subprocess is avoidable here:

- **Preferred root: the CMake source directory,** read from `CMAKE_HOME_DIRECTORY` in `<build dir>/CMakeCache.txt` (verified to exist; Unchecked as a stable contract). It is a file read, with a size cap, no subprocess and no timeout.
- **Fallback root: the project folder,** with a `ResolveNote`, if there is no build directory, no cache file or no entry.
- This lets two Craidd projects that are sub-projects of one CMake superproject, sharing one build directory, resolve to **one** server identity. That keeps A1 intact: one server per identity, project ownership separate.

### Identity and configuration

`ServerIdentity = (clangd path and version, root, configuration)`. The configuration part hashes the init options **and the argument list**, including the compilation-database directory. Consequences, by the existing rules, with no new mechanism:

- Switching the selected configuration from a Debug build tree to a Release build tree changes the directory and therefore the identity. The old session stops when its last document closes or on solution close, and the new one starts on the next open. This is a restart, not a live mutation.
- Two projects that use different build directories get two servers even if they share a source root. This is correct (different flags) and costs memory.

### Staleness

A reconfigure rewrites `compile_commands.json`. Whether clangd picks that up by itself, or needs `workspace/didChangeWatchedFiles`, is **Unchecked** (V-C3). Stage 1 decision 1 chose server-side file watching, and `didChangeWatchedFiles` is not advertised. If clangd does not reload, the user presses ↻ Restart, and the chip's hover says the database changed. That is the C++ counterpart of Stage 1's accepted manual-restart limits, and it must be named in the Alpha notes, not hidden.

### System headers

A database whose commands use `/usr/bin/c++` or `g++` needs clangd to run that driver to learn its system include paths, and clangd does that only for drivers allowed with `--query-driver` (verified in `--help`). Without it, a GCC-built project can show false "file not found" errors on standard headers. Running the user's compiler is Craidd authorising an execution, so it is not defaulted silently. The proposal (S2-5) is to pass `--query-driver` with exactly the compiler paths found in that database's commands and in Craidd's own toolchain discovery, never a wildcard. A user who wants something else sets it in their own `.clangd`.

**Changed on 1 January 2027, approved by the owner.** Opening a file must not run a program that a project supplies, or change a file outside the project. Craidd does not try to foresee what `clangd` might do; Linux holds it to its own files:

- `--query-driver` is never passed, so `clangd` asks no compiler for its include paths.
- `clangd` may start no other program at all (`lsp/confine.rs`). Landlock allows only `clangd`'s own file and its ELF loader to be executed, and a seccomp filter lets it start threads but no process, so the loader cannot be used to start something else.
- `clangd` may make, change, rename and delete files in two places only:
  - a private folder that Craidd makes for each session in the temporary folder. Precompiled headers, the module cache and the index of files without a database go there (`TMPDIR`, `XDG_CACHE_HOME`, `CLANG_MODULE_CACHE_PATH`). It is removed when the server ends or Craidd exits; if Craidd is killed, the next start removes it.
  - its index, `.cache/clangd/index`, in the folder of the compilation database, or the folder above when that is called `build`. Craidd makes this folder if it is missing. If it cannot, the index stays in memory.
- The limits are set before `clangd` begins and cannot be lifted. If they cannot be set, `clangd` is not started and the message says why. This needs Linux 6.2 or later with Landlock turned on, and a `clangd` that is a program rather than a wrapper script.
- Linux 5.13 to 6.1 has a Landlock that does not cover truncating a file, so it is refused rather than used with a gap. No version covers a file's mode, owner and times.
- A `clangd` inside the solution, or inside the project it would serve, is refused as before.

**What is lost.** Headers that only a special compiler knows, such as a cross compiler's or a vendor SDK's, can show as missing until the project names their folder (`-isystem` in a `.clangd`, for example). With GCC and Clang from the system nothing changed in the comparison: `clangd` finds those headers itself (V-C2). CUDA and HIP files set to build for this computer's own GPU show an error; naming the GPU model avoids it. A project that chooses its own folder for Clang's module cache shows errors on its modules; with the default folder they work.

**Not caused by this.** When a CMake project asks for the C++ standard that is already GCC's default, CMake leaves `-std` out, and `clangd` then assumes an older one. Seen with GCC 16 and C++20, with and without `--query-driver`. `set(CMAKE_CXX_EXTENSIONS OFF)` makes CMake write the option.

---

## Header ownership

The architect's lean is adopted: **let clangd choose, with sticky binding for files that no project owns.** Craidd builds no header-ownership logic.

- **A header inside a project's folder** is owned by that project by the existing `owning_project` rule (explicit include, deepest folder, or the configured facet) and is attributed to it. clangd chooses which source file's command to use for it (verified: it infers from the closest-named source file).
- **A header outside any project's root** (a third-party or system header reached by go-to-definition) is not owned. It opens read-only, bound to the session that led to it, through the Stage 1c rules (decisions 49–51 and 52): no `didOpen` to a different session, an unowned read restricted to what the originating session may read.
- **A header shared between two projects** is attributed to the project that owns it by Craidd's rules. The server that analyses it is whichever server the originating session is. Diagnostics are attributed by project ownership, never by which server produced them (Stage 1 rule, unchanged).
- **Wrong guesses are clangd's.** The heuristic is by file name and can pick the wrong command (docs). Craidd does not second-guess it. The chip hover can say "using a command inferred from another file" when clangd's own log says so, if the Output ring exposes it (V-C4).
- **Diagnostics in headers.** Whether clangd publishes diagnostics for a header that is not itself open (as opposed to reporting them at the `#include` site of the file that is) is **Unchecked** (V-C5). The attribution rule above holds either way.

---

## Launch arguments (◇ initial proposals, tuned from measurement)

`clangd` with, at most: `--compile-commands-dir=<dir>` when found; no `--query-driver` (S2-5, changed on 1 January 2027); `--log=error` so stderr is not flooded (S2-9); a bound on indexing threads with `-j` (◇, from G3-equivalent measurement); and **no** `--clang-tidy`, `--header-insertion` change, `--offset-encoding` or `--pch-storage` unless measurement shows a need. `--background-index` is the open question: it is the feature that makes cross-file references useful, and it is also the one that writes to disk and uses cores (S2-4). All of these are part of the configuration identity.

---

## Testing

**Fake-server and unit tests** (no clangd needed):

- The adapter order: build directory with a database passes the flag; without one passes nothing and returns the note; a pre-existing `compile_flags.txt` is untouched and never created; **no file is ever written or linked in the source tree** (asserted by comparing the tree before and after).
- Containment of the build directory: a directory outside the project, a `..` path and a symlink that escapes are refused as in the debug pairing code.
- Root resolution: `CMAKE_HOME_DIRECTORY` present, absent, malformed or oversized; two projects sharing a build directory resolve to one identity; two build directories resolve to two.
- The configuration identity changes with the argument list and the directory, and not with unrelated state.
- `language_id` per extension; catalog and identity prefix (`clangd version`); the inverted Stage 1 catalog test.
- The pull path is idle when `diagnosticProvider` is absent: no pull request, no pull set, no refresh answer.
- Optional hooks: a server that declares no reload or status extension never receives one.

**Real clangd (opt-in tests, like the Stage 1 smoke tests), on fixtures:** a CMake + Ninja tree with the export on; the same without it; a tree with a `compile_flags.txt` only; a header outside any project; a superproject with two Craidd projects. Record `clangd --version` with every result.

## Verification (new V-C items; harness-observed results marked "pending user review")

| # | Question | Gate it feeds |
|---|---|---|
| V-C1 | Where does clangd write its background index, can two instances share it, and does it ever write inside the source tree? Watch the file system (read-only) with `inotify` or `strace` during a first open | A1 constraint "Craidd never writes"; G3; the Alpha notes |
| V-C2 | Does `--query-driver` with the exact compiler path remove false standard-header errors for a GCC-built database, and do they appear without it? | S2-5 |
| V-C3 | Is a rewritten `compile_commands.json` picked up without a restart? By what mechanism? | S2-7 |
| V-C4 | Does clangd log or report that a header's command was inferred, and is that reachable from `logMessage` or stderr? | The chip note |
| V-C5 | Are diagnostics published for headers that are not open? | Header attribution tests |
| V-C6 | Any workspace-load or health signal, and what does a broken database or an unloadable command look like to the user? | Server-health rule for clangd |
| V-C7 | Does a project `.clangd` apply by default, and can it change flags in a way Craidd's identity cannot see? | S2-8 |
| V-C8 | Two windows on one solution: memory, CPU, index contention | G2/G3 equivalents |
| V-C9 | The same pull check on the oldest clangd the distro lanes ship, and the binary names on those distributions | S2-10 |
| V-C10 | The existing gates on a clangd fixture: G1 (no server during startup or parked-window restore), G6 (close leaves no `clangd` or child), G7 (sync across the cases), G4 (bounded typing, file switching, stalled consumer), G5 (diagnostic flood) | Stage 2 acceptance |
| V-C11 | Symlinked build directories and source trees (the Stage 1 V16 question, again) | Identity rules |
| V-C12 | Header insertion as `additionalTextEdits` through the atomic acceptance rule, with read-only and multi-cursor cases | F1/F3 reuse |

Stage 2 is accepted on the same terms as Stage 1: every required gate Pass with evidence, or a recorded and reviewed reason. This document does not mark any gate.

---

## Not in Stage 2

- Installing, bundling or updating `clangd`, `cmake` or any compiler. Craidd detects and reports.
- Generating, editing or linking `compile_commands.json`, `compile_flags.txt` or `.clangd`.
- Rename, code actions, formatting, `switchSourceHeader`, inactive-region dimming, semantic tokens, inlay hints, call and type hierarchy. clangd supports several of these (verified in the `initialize` reply); they follow the same "later, additive" rule as Stage 1.
- Other build systems' databases (Make without a database, Meson, Bazel). Whatever file the user has on disk is read; nothing is produced.
- User-editable server settings, unchanged from the philosophy.
- Any other language. C# is a [separate note](note-lsp-csharp-server-comparison.md), not designed.

---

## Decisions for the architect

Each carries the recommendation that was put to the architect. **All sixteen are approved as recommended** (the architect, 29 November 2026, "go ahead, start the leg for that", a reply to the proposal to accept this document's recommendations (relayed by the IntelliSense strategy lane)), except where a line below says otherwise: S2-4 and S2-7 are approved as "defer until V-C evidence" and are **not decided**, and S2-13 stays **conditional on Stage 1 decision 61, which is still unapproved**.

1. **S2-1. Sequencing against Stage 1.** **Approved as recommended** (architect, 29 November 2026): code proceeds now, and nothing ships to users until Stage 1's Alpha conditions are settled. Does Stage 2 code wait for Stage 1 acceptance (G1 re-measurement, the human re-check, gates), or may it proceed on the same experimental footing? Recommend **proceed in parallel after this design is approved, but ship nothing to users until Stage 1's Alpha conditions are settled**, since the machinery is shared and a Stage 1 defect is a Stage 2 defect.
2. **S2-2. What "C and C++" means.** **Approved as recommended** (architect, 29 November 2026). Today both are the `cpp` project language (`.c` and `.h` are in its extension list). Does Stage 2 keep one language, or introduce a separate `c`? Recommend **keep one `cpp` language** and send the correct language id per file.
3. **S2-3. Compilation-database search.** **Approved as recommended** (architect, 29 November 2026). The order above: the selected configuration's build directory, then clangd's own search, then the banner. Recommend **adopt it**.
4. **S2-4. Background indexing.** **Approved as "defer until V-C evidence"** (architect, 29 November 2026); **not decided.** On (clangd's useful default for cross-file references, but it writes a cache and uses cores) or off (smaller footprint, weaker references)? Recommend **decide only after V-C1 and V-C8**; until then pass nothing and record what clangd does by default.
5. **S2-5. System headers.** **Approved as recommended** (architect, 29 November 2026). Pass `--query-driver` with the exact compiler paths from the database and Craidd's toolchain discovery, or pass nothing and tell the user? Recommend **the exact-paths form**, because it is the narrowest authorisation, and say so in Output. Never a wildcard. **Replaced on 1 January 2027:** nothing is passed, and `clangd` may start no other program. See System headers.
6. **S2-6. Should Craidd's own CMake configure add `-DCMAKE_EXPORT_COMPILE_COMMANDS=ON`?** **Approved as recommended** (architect, 29 November 2026). It writes a file into the build directory the user already uses. Recommend **no for Stage 2**: it is a build-behaviour change, the banner covers it, and it can be proposed on its own later.
7. **S2-7. Database changes.** **Approved as "defer until V-C evidence"** (architect, 29 November 2026); **not decided.** If clangd does not reload on its own (V-C3): a manual ↻ Restart named in the Alpha notes, or a Craidd file-watcher feeding `didChangeWatchedFiles` (the seam recorded in Stage 1)? Recommend **manual restart for Stage 2**, matching Stage 1's accepted limits, and revisit with evidence.
8. **S2-8. User `.clangd` files.** **Approved as recommended** (architect, 29 November 2026). Honoured by clangd and invisible to Craidd's identity. Recommend **accept and name it** as a known limit; Craidd does not read or write them.
9. **S2-9. Output volume.** **Approved as recommended** (architect, 29 November 2026). `--log=error` against clangd's default. Recommend **`--log=error`**, with the bounded stderr ring as the fallback already specified.
10. **S2-10. Version floor and tested range.** **Approved as recommended** (architect, 29 November 2026). Recommend **no minimum**: validate by capabilities as Stage 1 does, record the tested version (23.1.5 on one Arch host) and extend it from the distro lanes (V-C9), and say so in the notes.
11. **S2-11. Superproject root.** **Approved as recommended** (architect, 29 November 2026). Use `CMAKE_HOME_DIRECTORY` from `CMakeCache.txt` as the server root, falling back to the project folder? Recommend **yes**, noting it is an internal CMake entry and a failure falls back with a visible note.
12. **S2-12. Build directory input.** **Approved as recommended** (architect, 29 November 2026). Pass the selected configuration's build directory to the adapter from the frontend at attach, or have the backend read the solution's configuration? Recommend **the frontend passes it**, because the selected configuration is already frontend state, and the backend only validates containment.
13. **S2-13. The per-language switch (Stage 1 decision 61, unapproved).** **Approved as recommended, still conditional on Stage 1 decision 61** (architect, 29 November 2026); decision 61 is unapproved, so this is not in force. If decision 61 is approved, Stage 2 adds a C/C++ row with the same default. Recommend **default off in Alpha, labelled experimental, as Rust**, and **no Stage 2 code depends on 61 being approved**: `CRAIDD_LSP=0` already covers both.
14. **S2-14. Two linked windows, one clangd each.** **Approved as recommended** (architect, 29 November 2026). Accept the cost as for Rust, measured under V-C8, or share an index? Recommend **accept and measure**; sharing across windows would break the no-cross-solution rule's spirit and needs its own decision.
15. **S2-15. Header diagnostics.** **Approved as recommended** (architect, 29 November 2026). Rely on clangd's behaviour and Craidd's ownership attribution (the lean), or add Craidd logic after V-C5? Recommend **rely on clangd**.
16. **S2-16. Alpha claim for Stage 2.** **Approved as recommended** (architect, 29 November 2026). "C and C++ through `clangd` from the user's own install; experimental; requires a `compile_commands.json` in a CMake build directory; known limits as listed." Recommend **no wider claim**.

---

*Last updated: Phase 3 (Stage 2 design approved by the architect, 29 November 2026; S2-4 and S2-7 deferred, S2-13 conditional on Stage 1 decision 61). Author: ShinkuKira21*
*This document is a design.*
