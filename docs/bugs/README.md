# Bug reviews

**Roadmap track:** Phase 3.x debugger, linked-window and reliability work. See the [current roadmap](../roadmaps/Roadmap-v0.0.4A.md).

- [Backend core review, 7 October 2026](07-10-2026/claude-backend-core-review.md) records the original static findings.
- [Backend core fix status](07-10-2026/backend-core-fix-status.md) maps those findings to the bug-fix branch and its validation.

- [Unity profiling repair report, 17 October 2026](16-10-2026/unity-profiling-final-report.md) records the supplied independent review, native fixture fixes, real harness evidence and remaining gates.

- [Unified Profiler scopes, Phase 2](17-10-2026/profiler-scopes-report.md) records scope-aware charts/views, related manual snapshots, automated disposable Unity evidence and the separate human acceptance boundary.
- [Unity profiling acceptance review, 17 October 2026](17-10-2026/unity-profiling-acceptance-review.md) and its [repairs, 18 October 2026](18-10-2026/unity-profiling-review-repairs.md). R-04 and R-05 await design review; K01 and K03 need long or human runs.

- [Two-window IDE memory before metric import](20-10-2026-profiler-pre-import-memory-baseline.md) is an open investigation; no fix is authorized.

- [Linked session breakpoint isolation](29-11-2026/linked-session-breakpoint-isolation.md) and [linked session profiling isolation](29-11-2026/linked-session-profiling-isolation.md), 29 November 2026: fixed with real-process evidence. Gold Solo ownership awaits a decision.

- [Packaged editor styling, 29 November 2026](29-11-2026/packaged-editor-csp.md): cause confirmed; option A applied, not yet checked by eye.
- [Linked Debug readiness, 29 November 2026](29-11-2026/linked-debug-readiness.md): cause confirmed; fix applied and engine-tested, not yet checked in the app.
- [Debug Output log and repeats, 29 November 2026](29-11-2026/debug-output-retention.md): causes found; fixes applied, not yet checked by eye.
- [Desktop debugger discovery, 29 November 2026](29-11-2026/desktop-debugger-discovery.md): reproduced; a Preferences path already solves it; messages corrected.

- [Finding LLDB, its version, the debugger notice and one-thread Step, 25 December 2026](25-12-2026/debugger-discovery-and-versions.md): four faults from the VM checks, fixed.

- [Breakpoints never stopped in a CMake project with a profile, 25 December 2026](25-12-2026/cmake-profile-names.md): fixed.

- [Debug refused a Rust argument and silently ignored a profile, 25 December 2026](25-12-2026/debug-arguments-and-profiles.md): fixed.

- [Closing a window threw away unsaved files, 25 December 2026](25-12-2026/close-lost-edits.md): the title bar's X and Alt+F4 did not ask, fixed.

- [LLDB 18 and 19 ignored the environment of a debugged program, 25 December 2026](25-12-2026/lldb-18-environment.md): Tauri window breakpoints and variables on Mint 22.3 and Debian 13, fixed.

- [New projects that did not build or run, 25 December 2026](25-12-2026/new-projects.md): a C++ and a C# fault in the release candidate, fixed.

- [Small messages and the Rust comment colour, 25 December 2026](25-12-2026/small-messages-and-comment-colour.md): four faults from the VM checks, fixed.

Still open as decisions rather than code defects: CR-06 command authorization, CR-13 tuning, Profiler R-04/R-05 and Gold Solo ownership. The C# hover scenario needs a host with `netcoredbg`.

Keep findings separate from implementation evidence. A successful build or unit test does not confirm behavior in a running desktop app.

---

*Last updated: Phase 3.x / 3.5, 25 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
