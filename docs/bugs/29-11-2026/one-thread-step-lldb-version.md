# Debugging: one-thread Step is switched off by an exact LLDB version check

**Roadmap track:** Phase 3.x multi-thread debugging.
**Status:** Found in the Fedora lane retest. Confirmed in the code and in
the host's LLDB version. **Later, 25 December 2026:** 23.1.7 was tried and
added, and the rule was written down. See
[the fix](../25-12-2026/debugger-discovery-and-versions.md).
**Finding:** Fedora lane retest, note N1
(`docs/releases/evidence/2026-11-29/fedora-lane-retest.md` on
`claude/lane-setup-fedora-vbox-5c44e4`). **Baseline:** `4072c16` (master).

## What happens

In a Rust or C++ debug session with several threads, the experimental
one-thread Step (⇥) never appears. Step Over, Into and Out still go to the
selected thread, but LLDB lets every other thread run during the step, so
another worker's breakpoint often takes the focus. The thread list shows
the fallback text:

> This debugger can resume all threads, so another worker may hit a
> breakpoint first.

Nothing tells the user that one-thread Step exists, or why it's off.

![The thread list with the fallback text, Fedora](evidence/one-thread-step-fallback-text-fedora.png)

## Where it happens

| Place | LLDB | One-thread Step |
| --- | --- | --- |
| Arch host | `lldb 23.1.5-1` | off (from the code and the version; not opened in the app) |
| Fedora VM, `a7839d6` package | `lldb-dap` 23.1.5 | off (seen in the lane retest) |

The host's `/var/log/pacman.log` shows LLDB moving off 23.1.1 on
**17 October 2026** (`23.1.1-1 -> 23.1.3-2`), then to 23.1.3-3, 23.1.3-4,
23.1.4-1 and 23.1.5-1 (14 November). The feature was added on
9 October (`4c014b3`). So it has been off on the host since 17 October,
after eight days on.

## Cause

`single_thread_capabilities` in `src-tauri/src/commands/debug.rs`
(line 623 on master) turns the native one-thread Step on only when:

```rust
matches!(language, "rust" | "cpp") && multi_thread
    && (ldi_token.is_none() || language == "cpp")
    && body["$__lldb_version"] == "lldb version 23.1.1"
```

The last condition compares the version text in LLDB-DAP's `initialize`
reply with one exact string. Any other build, including patch releases of
the same LLDB 23.1 series, fails it. The unit test
(`paired_sessions_expose_only_their_own_qualified_thread_step`) only
checks 23.1.1, so nothing failed when distributions moved on.

The pin was **on purpose**. The experiment says the gate is "deliberately
limited to LLDB-DAP 23.1.1 with LLDB Python scripting enabled, on Linux"
(`experiments/lldb-native-thread-control/README.md`). Its direct probes
and the 9 October desktop acceptance were run on 23.1.1 only. The design
note says no adapter has been qualified for a product claim
(`docs/feats/mt-debugging/design-per-thread-execution-control.md`).

So the qualification rule isn't wrong in itself. The defect is what
happens around it:

1. **It goes off without saying so.** A patch update of the system LLDB
   removes the control, and the UI gives no reason. A user who had ⇥
   yesterday doesn't have it today.
2. **The version list was never kept up.** 23.1.3, 23.1.4 and 23.1.5 were
   never qualified or rejected. They just fail the check.
3. **One exact version can't be met on most systems.** Distributions ship
   whatever they ship. Fedora 45 and Arch both have 23.1.5 now, so in
   practice no one can use the feature.

## Options (nothing chosen)

1. **Requalify and widen the check.** Run the experiment's probes
   (`probe.py`, `blocked_probe.py`) on 23.1.5 and on Fedora. If they pass,
   accept a qualified list or a range (for example 23.1.x) rather than one
   string. Still gated, but survives patch updates.
2. **Say why it's off.** Keep the exact check, but when a Rust or C++
   multi-thread session doesn't qualify, show the LLDB version found and the
   version needed, in the thread list or the debugger panel.
3. **Let the user opt in.** A Preferences switch to try one-thread Step on
   an unqualified LLDB, labelled experimental. This needs a decision, as the
   design note keeps product claims to qualified adapters.
4. **Leave it.** Keep the strict gate and accept that the feature stays off
   until someone requalifies it.

Options 1 and 2 can be combined.

## Not tested

- The experiment's probes on 23.1.3, 23.1.4 or 23.1.5. Whether the
  approach still works on these versions is unknown.
- The host in the app. The host result comes from the code and
  `lldb --version`, not from opening a session.
- Whether LLDB Python scripting, the other requirement, is present in
  Fedora's LLDB.
- C projects, the experiment's third language.

---

*Last updated: Phase 3.x, 29 November 2026. Author(s): ShinkuKira21.*
*This document is a record.*
