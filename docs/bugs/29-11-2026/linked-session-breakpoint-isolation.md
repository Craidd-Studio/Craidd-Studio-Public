# Linked session breakpoint isolation failure

- Status: Fixed on `claude/linked-session-isolation-6f0213`; root cause confirmed. Automated evidence uses real `lldb-dap` sessions and real Rust CLI processes. Manual multi-window UI verification on Fedora is still pending, so this is not yet marked resolved.
- Observed: 29 November 2026, approximately 03:27 Europe/London.
- Environment: Fedora Workstation guest in Oracle VirtualBox; Rust CLI application (RustApp), two linked IDE sessions CS1 and CS2. Tested build revision not supplied.
- Fix commits: `a06c862` (isolation), `9041773` (condition precedence). Related profiling work: [profiling isolation](linked-session-profiling-isolation.md).

## Reproduction (reported)

1. Open two linked IDE windows for the same Rust CLI application.
2. Hide CS2, leaving CS1 visible and selected.
3. Set a normal red breakpoint in CS1 at `src/main.rs:2` only; do not set a breakpoint for CS2.
4. Debug both linked sessions and observe the linked-window tray and debug ownership panel.

## Expected

CS1 pauses at its breakpoint. CS2 continues or exits normally unless it has its own breakpoint or another legitimate stop reason. Hiding a window must not change breakpoint ownership. Shared source text does not imply shared breakpoint activation. Two views of the same session may share its markers; different sessions must remain independent.

## Actual

Both CS1 and hidden CS2 were reported as paused (breakpoint). The visible editor is viewing CS1 and shows a red breakpoint at line 2 and a paused call stack at `app::main main.rs:2`. Both entries in Solution Windows · Debug Ownership show paused.

## Evidence (reported)

| File | What it shows |
| --- | --- |
| [img/cs1-breakpoint.png](img/cs1-breakpoint.png) | 03:27. CS1 viewing itself, CS2 hidden. The tray lists both sessions as paused (breakpoint); the debug ownership panel shows both paused; CS1's call stack is at `app::main main.rs:2`. |
| [img/cs2-breakpoint.png](img/cs2-breakpoint.png) | 03:31. CS1's window viewing hidden CS2. The remote preview shows the red marker at `main.rs:2` under the label "Shared breakpoints"; CS2's output says it attached to process 20340. The Profiler shows `app · 20340`, which is CS2's process; see the profiling report. |

Each screenshot records what the UI showed, not the debugger's actual stop. The runtime tests below supply that evidence.

## Root cause (confirmed)

Commit `0b29cca` ("fixed linked debugging", 26 September 2026) made every red breakpoint solution-wide:

- `normalize_breakpoints` in `src-tauri/src/commands/breakpoints.rs` rewrote every `scope` to `"all"` and deduplicated by file and line, on both load and save.
- `src/store/breakpointStore.ts` did the same in the frontend and always created `scope: "all"`.
- `send_breakpoints` in `src-tauri/src/commands/debug.rs` sent every definition to every debugger of the solution, with no instance filter.

So a breakpoint set while viewing CS1 was stored as `all` and armed in CS2's `lldb-dap`. CS2 really did stop: this was activation leakage, not wrong UI state. Hide is not involved; a visible CS2 stops the same way. This contradicts [linked solution windows](../../feats/linked-windows/design-linked-solution-windows.md#breakpoint-ownership-and-persistence) ("activation belongs to each debugger instance") and [linked session UX](../../feats/linked-windows/design-linked-session-ux.md#breakpoint-menu), which both still described per-instance activation.

The compact tray reading `1 paused` while the expanded tray shows two is intentional. `pausedCount` in `src/components/layout/WindowManager.tsx` excludes the viewed session and counts sessions needing attention (its tooltip says so). It is not a separate defect.

## Ownership boundaries applied

| Concept | Owner | Notes |
| --- | --- | --- |
| Physical IDE window | Its webview label | White controls address it. |
| Linked session instance | Stable `instanceId` in the linked registry | Survives Hide, Show and restart (`parked_entry` and workspace entries carry it). |
| Viewed session | `viewedWindowLabel` of a physical window | Gutter, menu, F9 and remote preview act on the viewed session's instance. |
| Debugger process | One `lldb-dap` session per window label | Resolves its own instance at launch. |
| Red definition | Solution (`~/.craidd-studio/breakpoints.json`) | Identity is file, line and `scope` (an `instanceId` or `all`). |
| Red activation | Each debugger | Arms `all` plus its own instance only. |

## Changes and rationale

1. **Store keeps scope.** `normalize_breakpoints` keeps `scope` (blank becomes `all`) and deduplicates by file, line and scope. CS1 and CS2 can therefore own independent definitions, with their own conditions, on the same line. `active_for` and `active_points` define activation once.
2. **Debugger activation.** `start_prepared` resolves the session's instance with `linked_windows::instance_for_label`, falling back to the label as `update_linked_window` does. `breakpoint_requests` arms private LDI entries, this session's definitions and `all`. A file whose markers all belong to other sessions is cleared explicitly. Live updates go through the same path, so adding a CS2 breakpoint never arms in a running CS1. A session's own condition takes precedence over an `all` definition on the same line, because DAP carries one condition per line.
3. **LDI kept consistent.** A C# LDI native partner (B) is its own session and arms `all` plus B. A Rust live-native Native view is a view of the Rust origin's single LLDB session. That origin therefore also arms reds set from its Native view, which is "multiple views of one session share markers". `native_points` (C#) and `matching_reds`/auto-entry checks (Rust) use the same filters. Without this, a red that the session would not arm could select `landing: "red"` and suppress the automatic entry stop.
4. **Frontend targets the viewed session.** `viewedBreakpointTarget()` supplies the viewed instance to gutter clicks, the context menu, F9 and the hidden-session preview. Definitions that the viewed session does not arm are not drawn in the gutter or the hidden-session preview. Outlined markers were tried first and removed after host testing, because they read as a second breakpoint. Their lines still follow edits through invisible decorations, and clicking there adds the viewed session's own definition. Removing an `all` definition from one session converts it to definitions for the other open sessions, as the session UX design specifies. The Breakpoints list shows every definition with an owner selector (All instances, CS*n*, or a closed instance). The remote preview header now reads "This session's breakpoints" instead of "Shared breakpoints".
5. **Lone window.** With no linked sibling open, a click creates `all`. A fresh reopen from Recent mints a new instance identity, and a lone window's breakpoints would otherwise go dormant. This is a decision for review (below).

## Regression tests and results

Automated, 29 November 2026, Arch Linux host, `lldb-dap` from `/usr/bin`:

| Test | Kind | Result |
| --- | --- | --- |
| `cargo test --lib linked_isolation_dap -- --ignored` (6 tests) | Real Rust CLI built by cargo, two concurrent `lldb-dap` sessions (CS1, CS2), one shared definition list through production `breakpoint_requests` | 6/6 pass |
| `cs1_only_breakpoint_never_pauses_cs2_and_processes_are_distinct` | The reported case: CS1-only red at `main.rs:2` | CS1 stops at 2; CS2 exits 0 while CS1 is still paused; distinct PIDs (adapter `process` event matches the program's own printed PID) |
| `different_breakpoints_in_one_file_stay_with_their_sessions` | CS1 at 3, CS2 at 7 | CS1 `[3]`, CS2 `[7]` |
| `independent_definitions_on_one_line_keep_their_own_conditions` | Both own line 5; CS2 conditioned `value == 2` | CS1 `[5, 5, 5]`, CS2 `[5]` |
| `all_instances_breakpoint_pauses_both_alongside_private_ones` | `all` at 3, CS1 at 7 | CS1 `[3, 7]`, CS2 `[3]` |
| `step_and_continue_address_only_their_session` | Both paused at 2; CS1 steps | CS1 stops at 3 (`step`); CS2 still at 2; each continues to exit independently |
| `live_update_for_cs2_does_not_arm_in_running_cs1` | CS2 adds line 7 while both are paused | CS1 exits without stopping; CS2 `[7]` |
| `session_requests_arm_only_its_instance_and_prefer_its_own_condition`, breakpoint store unit tests | Rust unit | Pass |
| `node --test tests/breakpointScope.test.mjs` (7 tests) | Real store logic: viewed hidden session, same-line definitions, All instances conversion, lone window, conditions, normalisation | 7/7 pass |
| `cargo test --lib` | Full Rust suite | 344 pass, 1 fail: `ldi_pair_requires_selected_managed_debug_and_library_build_slots` needs `netcoredbg`, which this host lacks. That path is unaffected by this change. |
| All `tests/*.test.mjs`, `tsc --noEmit` | Frontend suite | All pass (`nativeDebug.test.mjs` stubs extended for the new exports) |

**Before/after.** Restoring the pre-fix activation (every definition armed everywhere) in the same real-process suite fails 5 of 6 tests. The reported case fails with CS2 stopping at line 2 (`left: [2]`, expected `[]`). The other failures show CS2 armed CS1's lines (`[3, 7]` instead of `[3]`, and so on). With the fix, 6/6 pass.

## Remaining limitations and unverified behaviour

- **Manual UI not verified.** No live multi-window Tauri session was run: not the Fedora VM, not the UI harness. Unverified by hand: gutter outline rendering, the Breakpoints owner selector, F9 and the context menu while viewing a hidden sibling, and Hide, Show and Restart. These paths rely on the registry keeping `instance_id` for parked windows (`parked_entry`, workspace restore). That was confirmed by reading the code, not at runtime.
- **Existing saved breakpoints stay All instances.** Everything saved since `0b29cca` has `scope: "all"`, including the CS1 breakpoint in this report. It still arms in every session after upgrading until it is re-scoped in the Breakpoints list or re-set from the gutter. The original owner cannot be recovered, so no automatic migration was attempted.
- **Decisions for review.** (a) A lone window creates All instances, so opening a second window later arms those breakpoints in both. (b) Rust live-native: an origin arms reds from its Native view. (c) Within one session, its own condition wins over an `all` condition on the same line.
- **Stale philosophy line.** [LDI philosophy](../../philosophies/debugging/ldi-debugging/philosophy-ldi-debugging.md) still says `scope` "is currently flattened to all" and proposes reusing it as a breakpoint-kind discriminant. It was left unedited for the author. Reusing `scope` for kind would now conflict with instance ownership.
- **Output after a debug run (host testing, fixed).** After Continue ran a session to exit, the Output panel showed only `cargo debug session starting…`, which hid the debug transcript and the program's stdout. The cause predates this leg (`BottomPanel.tsx`, `1b1bddf`): once the session was `terminated`, the panel preferred build output, and starting Debug writes that one line to build output. After a debug run, the panel and the hidden-session snapshot now keep the debug transcript until another action replaces it. **DECISION (merge with the package-test fixes, 29 November 2026):** this branch's `build.action === "debug"` rule was replaced by the shared `currentOutput` rule, which keeps the same behaviour; the starting line is no longer written to build output. See [Debug Output retention](debug-output-retention.md#merged-with-the-linked-session-fixes-29-november-2026).
- C# (`netcoredbg`) and C++ sessions use the same `breakpoint_requests` path but were not exercised against real adapters here.

---

*Last updated: 29 November 2026. Author(s): ShinkuKira21.*
*This document is a record.*
