# Linked-session profiling isolation

- Status: Partly confirmed. One display defect is confirmed and fixed on `claude/linked-session-isolation-6f0213` (`810d7ef`). Collector and capture isolation are confirmed correct with real processes (`919adc3`). One design divergence in Gold marker ownership is confirmed and left open for a decision. Manual multi-window UI verification is pending.
- Reported: 29 November 2026.
- Environment: Fedora Workstation in VirtualBox, Rust CLI, linked CS1 and CS2 sessions, one hidden.
- Related: [red breakpoint isolation](linked-session-breakpoint-isolation.md). The two reports do not share a root cause.

## Observation

The user reported that profiling breakpoints and profiling generally do not appear individual between linked windows, while noting that isolation may already work. [img/cs2-breakpoint.png](img/cs2-breakpoint.png) incidentally shows CS1's window with a Profiler bound to `app · 20340`, which is CS2's process; CS1's own process was 20339 in [img/cs1-breakpoint.png](img/cs1-breakpoint.png). The Profiler footer reads "Process metrics only", because RustApp has no Gold source provider.

## Documented contract

- [Gold capture](../../feats/profiling/design-gold-capture.md#one-solo-all-other-ranges-paired): a capture context is one process incarnation and session generation. Linked views of that context share markers and captures. Independent linked processes may each have their own Solo; "a solution-wide singleton would wrongly prevent their separate recording".
- [Attached profiling](../../feats/profiling/design-attach-profiling.md#linked-aggregation): two views of one live process share one capture without doubling samples.
- [Profiler workspace modes](../../feats/profiling/design-profiler-workspace-modes.md): linked viewing (milestones B/C) is not implemented. Each window displays its local profile.

## Findings

### 1. Display leak: every window received every window's profile (confirmed, fixed)

`ProfileManager` publishes each owner's profile with `app.emit_to(label, "craidd:profile", …)`. `listenToProfiling` in `src/store/profilingStore.ts` subscribed with the global `listen()` from `@tauri-apps/api/event`. In `@tauri-apps/api` 2.11.1 its default target is `{ kind: 'Any' }`. In Tauri 2.12.4, `match_any_or_filter` in `event/listener.rs` delivers every `emit_to(label)` to an `Any` listener regardless of label. So each IDE window received both CS1's and CS2's profile payloads every 250 ms, and `receiveProfile` replaced its single profile slot with whichever arrived last. A change of profile ID also archives the old one as "Previous session", so alternation could create spurious archives.

Every other label-targeted stream (`craidd:build`, `debug-state`, `ldi-state`, `native-debug-context`, `linked-state`) already subscribes with `getCurrentWebviewWindow().listen`.

**Fix:** subscribe to `craidd:profile` on the current webview window. Collectors were never affected; only the display was.

**Test:** `tests/profiling.test.mjs`, "profile updates subscribe to this IDE window only". Against the pre-fix store it fails ("a global listener receives every linked window profile"); with the fix it passes (29/29). This proves the subscription choice. Tauri's delivery rule is confirmed from the library source, not from a live two-window run.

### 2. Collectors, captures and ownership: correct (evidence, no behaviour change)

- Profiles are keyed by window label and bound to the debuggee's `ProcessIdentity` (PID and start time), started by that window's own debug session.
- Gold source events are attributed by `SO_PEERCRED` on the connecting socket and delivered only to active profiles with that exact identity.
- CPU/RSS sampling reads the owner's own `/proc/<pid>`.
- A second owner of a live process is refused ("already profiled in another Craidd window"), so two views cannot double-collect.
- Stop, Record again and Get use the physical window's label; debug teardown stops that session's profile by ID.

To test the delivery and admission rules through production code without an `AppHandle`, I extracted them unchanged into `deliver`, `disconnect` and `admit`.

| Test | Kind | Result |
| --- | --- | --- |
| `linked_instances_of_one_program_keep_separate_gold_captures` | Two concurrent real instances of the instrumented C++ fixture (`tests/fixtures/attach-profiling/profile_target.cpp`), with identical markers, on one socket | Each owner records exactly its own Solo (1), recursive pairs (5) and memory cohort (64/64 B), with 0 rejected and 0 gaps. Peer PIDs match the children; a second view of CS1 is refused; CS1 re-admission reuses its ID. Pass, 9 consecutive runs. |
| Mutation check: delivery ignoring identity | Same test | Fails: CS1 receives 18 foreign events (`dropped 18`). The test detects mixing. |
| `linked_rust_processes_keep_separate_cpu_and_memory_histories` (`--ignored`) | Two real Rust CLI processes: 128 MiB plus CPU spin, against 1 MiB idle | Separate identities; CS1's RSS exceeds CS2's by more than 96 MiB and its CPU by more than 300 ms. Neither has a provider or captures. Pass. |

### 3. Gold marker ownership: solution-wide (confirmed divergence, not changed)

`gold.rs` stores markers per solution with no owner. `edit_gold("solo")` removes every other Solo in the solution. Markers therefore look identical in every linked window, and CS2 cannot have a Solo independent of CS1's. This contradicts the Gold capture design, and it is probably what "profiling breakpoints don't appear individual" describes.

I did not fix it in this leg. Gold markers are compiled source anchors (`CRAIDD_GOLD_SOLO();` and similar, prepared by `export_gold_instrumentation`). Two instances of one configuration usually share one build artifact, so an owned Solo needs a decision: either a runtime owner filter in the provider, or per-instance preparation. Both are architectural changes outside this bounded leg. Captures themselves stay per process (finding 2).

### 4. Unsupported instrumentation is reported, not mistaken for isolation

Rust has no Gold provider; the qualified provider is Linux C++ with explicit anchors, plus Unity. A Rust CLI profile has process gauges only, and the Profiler says "Process metrics only". Gold markers in Rust source cannot produce captures in either session.

## Remaining limitations and unverified behaviour

- **Manual UI not verified.** No live two-window Tauri run, on Fedora or the host. After the fix, a window viewing a hidden sibling shows its own local profile, as milestone A intends. The panel identifies it by process name and PID, not by CS label. Linked viewing remains milestones B/C.
- **Linked aggregation is not implemented.** There is no cross-process aggregate view. Only duplicate-view prevention exists.
- Hide/Show (rehydration via `get_profile`), Restart (new profile ID and archive), and Stop/Detach while viewing another session were checked by reading the code, not run.
- The Gold Solo ownership model (finding 3) needs the author's decision.

---

*Last updated: 29 November 2026. Author(s): ShinkuKira21.*
*This document is a record.*
