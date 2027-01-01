# Real Tauri and Unity UI/UX harness

The shared W3C WebDriver client, launcher and four original scenarios were
imported deliberately from `uiux/ui-harness` at `280b1d8`. Current source and
binary come from `feat/unity/profiling-a-to-p`; unrelated branch changes were
not merged. `tauri-driver` and `WebKitWebDriver` are discovered installed tools.
This is Linux desktop testing; it needs a display, Node, Rust, CMake and an
installed Unity Editor matching `workspaces/unity/ProjectSettings/ProjectVersion.txt`.
Set `UNITY_EDITOR` if the executable is outside the usual Unity Hub directory.

```sh
npm run test:ui:build
npm run test:ui:profiling
npm run test:ui:profiling:long
```

The targeted suite has six tests:

- Profiler SVG icons, cold/no file and with Monaco open, in the real webview.
- Diagnostic overlay in a separate graphical Unity copy, with a Game capture.
- Batch-mode Unity at 60 fps: UI Attach, Play, native menu Allocate/Clear,
  immutable snapshots staying Live, 288/360/420 px layouts, keyboard focus,
  thread/batch inspection, Record again/late free, repeat Play and safe Stop.
- The same batch-mode native profiling flow uncapped, past 2,000 raw hits.
  The long command additionally runs through the real 2,400-sample window.
- Unified scope navigation with controlled nested Gold windows, Recording →
  Recorded selection stability, separate snapshot history, timeline/history
  focus, explicit selected-hit eviction, and 288/360/420 px across all tabs.
- Forced source disconnect, pinned late free, abrupt death of the verified
  harness-owned host, artifact cleanup, and reconnection to a replacement host
  without restarting the disposable Editor.

Unity cases are opt-in with `CRAIDD_TEST_UNITY=1`, supplied by the targeted
package scripts. `npm run test:ui` also runs the four original scenarios and
skips Unity cases unless opted in. Two general-UI baseline cases currently
fail (hover value and explorer edge placement); see the report. Do not report
that entire suite as green because the targeted profiling suite passes.

Every launch has scratch HOME/config/cache/data, an explicit profiling
namespace, and separate intermediary/native WebDriver ports. Unity projects
are copied from tracked fixture sources into `/tmp/cui-*`; no original
Library, plugin binary, user settings or untracked files are copied. A fresh
native plugin is built there. The user's live Editor is never selected,
attached, clicked, restarted or used for commands. The intentional SIGKILL
requires namespace, process birth, executable and driver-ancestry proof. Each
driver uses its own process group; the dead driver is retired before creating
a replacement, and group cleanup covers only that harness instance.

Evidence goes to ignored `test-results/ui/<timestamp>/<scenario>/`: screenshots,
record.json, native build output, source/plugin hashes, Unity logs and file
signals. The final state is captured on cleanup, including failures. Large
caches are removed only from the harness's exited disposable copy. Raw engine
logs may contain machine details; share selected redacted evidence, not a home
or credential export. Original workspace plugin builds are left to the user
when they choose to close/reload their Editor.

A development URL binary can be selected with `CRAIDD_UI_APP`; the default is
the embedded debug executable. CSP is never relaxed by this harness. The
[Monaco CSP proposal](../../docs/uiux/proposal-monaco-csp-styles.md) still needs
user approval.

The [scope contract](../../docs/feats/profiling/design-profiler-scopes.md) and
[scope report](../../docs/bugs/17-10-2026/profiler-scopes-report.md) cover the new
selection semantics. The human manual baseline is separately attributed there.

The [Unity checklist](../../docs/uiux/unity-profiling-harness-checklist.md)
records acceptance; the [repair report](../../docs/bugs/16-10-2026/unity-profiling-final-report.md)
records exact commands, results and remaining limits.

## Separate synthetic fixture

`npm run dev -- --host 127.0.0.1` exposes `/tests/ui/profiling.html`.
That browser-only fixture mounts production components with synthetic data and
mocked IPC. It is useful for presentation changes and cannot certify Unity
allocation, process ownership, lifecycle or embedded CSP behavior.

## Metric and CPU sampling suites

`test:ui:metrics`, `test:ui:metric-ux`, `test:ui:profiler-analysis` and
`test:ui:perf-symbols` need no Unity. The last builds its own fixture and, like
the sampling half of the third, needs `perf` allowed for ordinary users.
Without these two settings, part of a suite is reported as NOT TESTED:

- `CRAIDD_METRIC_MILLION`: a file from `workspaces/profiling-metrics/generate.py`.
- `CRAIDD_PERF_UI_BUILD`: a new folder made with
  `python3 workspaces/profiling-perf-qualification/large_symbol_scale.py build --output FOLDER`.

## Project wizard steps

`npm run test:ui:project-wizard` clicks through the real wizard, with a folder
open, in WebKitGTK's own MiniBrowser. It needs `WebKitWebDriver` and a display
but no native build; set `CRAIDD_MINIBROWSER` if MiniBrowser is somewhere
unusual. The preview is synthetic, so it checks the steps and nothing the
backend does. It guards against one click on Next also submitting Configure,
which `prerelease-wizard.test.mjs` cannot see because it starts with no folder
open.

## Private headless desktop

`tests/ui/headless-desktop.sh COMMAND` runs a test on its own headless Mutter
desktop with a separate D-Bus, clipboard and keyboard focus, so it does not
disturb the desktop you are using. `GDK_BACKEND=x11` runs the app under X11;
the default is Wayland. It needs `mutter`, `dbus-run-session` and, for
`terminal-clipboard.test.mjs`, Python with GTK 3 (`terminal-mouse.test.mjs` needs
only Python 3). It is not a full desktop session: input methods, portals and settings daemons are missing.

## Node debugging

`debugger-setup.test.mjs` checks what comes before debugging: finding an LLDB that
has only a versioned name, its version line, the missing-debugger notice, and
one-thread Step in Rust and C++. It needs `cargo`, `cmake`, `g++` and an `lldb-dap`
listed in `ONE_THREAD_STEP_LLDBS`; versions that are not installed are stand-ins.

`unsaved-close.test.mjs` closes windows with unsaved files as the title bar's X does. It
needs `GDK_BACKEND=x11` and Python.

`new-projects.test.mjs` creates projects as the wizard does and presses Build, Run and
Debug. Each template is skipped where its tools are not installed.

`messages.test.mjs` checks a refused attach (only where `ptrace_scope` is 1), the
order and the words of missing-tool messages, and the colour of Rust comments.

`debug-node.test.mjs` debugs disposable TypeScript and JavaScript programs in the
real IDE. It is opt-in: set `CRAIDD_TEST_NODE_DEBUG=1`. It needs Node 22.18 or
later and `ss`, and an X11 display for the same reason as the language servers
below. `node --test tests/nodeDebugAdapter.test.mjs` tests the adapter alone and
needs no display.

## Tauri debugging

`debug-tauri.test.mjs` debugs a Tauri app's Rust and its window together. It is
opt-in: set `CRAIDD_TEST_TAURI_APP` to a disposable copy of a wizard "Tauri +
React" project with its `node_modules`, whose `src/main.tsx` is replaced by
[the prototype's](../../docs/feats/debugging/evidence/2026-12-23-typescript/prototype/main.tsx)
and whose `greet` command is on line 2 of `lib.rs`. The tests edit and restore
both files. One test makes release builds, which takes a minute the first time.
`CRAIDD_TEST_TAURI_RELEASE` may name the app's release build, to check that it
opens nothing when started by itself. `CRAIDD_TEST_TAURI_ROUNDS` sets how often the
tests of two paused windows repeat (3 unless set). It needs `lldb-dap`, WebKitGTK,
CMake with a C++ compiler, `ss` and an X11 display.
`node --test tests/tauriDebugAdapter.test.mjs` tests the adapter with stand-ins
and needs none of them.

## Language servers

`lsp-typescript.test.mjs` opens disposable projects in the real IDE and reads
completion, hover, signature help, definitions, quick fixes and the status chip
as a user sees them, for TypeScript, Rust and C++. It is opt-in: set
`CRAIDD_TEST_TS7` to a folder holding a TypeScript 7 `tsc`. A folder named
`node_modules/.bin` is ignored by Craidd on purpose, so use another. Keys need an
X11 display: under a headless Wayland compositor, Enter and the arrow keys never
arrive, so run `Xwayland` inside it. Parallel runs need a display each.

`npm run test:ui:side-view` checks that errors of a file only in the side view are
counted. It needs rust-analyzer and clangd, and `CRAIDD_TEST_TS7` for TypeScript.

`npm run test:ui:rust-trust` puts a cargo and rustc inside the solution and checks that
opening a Rust file runs neither. It needs cargo, rustc and rust-analyzer outside it.

`lsp-cpp-projects.test.mjs` checks that ordinary GCC and Clang projects keep their code
help while `clangd` may start no other program and change no files but its own, also with
large headers and after a restart. Set `CRAIDD_TEST_CPP_PROJECTS=1`. It needs
clangd, CMake, Ninja, GCC and Clang.
