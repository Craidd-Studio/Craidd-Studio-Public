# Linked Debug: the Tauri client closes after 30–45 seconds

**Roadmap track:** Phase 3.x debugger and linked-window reliability.
**Status:** Cause confirmed with the debug adapter. Fix proposed, not applied.
**Finding:** Fedora F10 (E11). **Baseline:** `18af390`.

This affects any native (`lldb-dap`) session that never stops, not only
Linked Debug. C# sessions become ready in a different way.

## Cause

The lead is right, with one more detail: **`lldb-dap` 23.1.5 answered
`threads` successfully only once while the program ran.**

1. When launch is accepted, Craidd asks for `threads` and gets a success.
   In every timed run, the program was still held by LLDB at that moment
   (`/proc` state `t`), so the readiness check correctly said no.
2. Every later reply is a failure, `notStopped`. Craidd handles failed
   replies first (`debug.rs:1909`) and then moves on, so it never reaches
   the readiness check in the success branch (`debug.rs:2004–2036`).
3. Nothing else marks a program that never stops as ready. The watchdog
   ends the session 30 s after the debugger initialises
   (`debug.rs:2150–2177`). Build time before that explains the 30–45 s.

## How it was confirmed

Run on this host (Arch, `lldb-dap` 23.1.5, the same version as the Fedora
VM), without Craidd. The probe sends requests in Craidd's order.

| Program | First `threads` reply | Later replies | `/proc` state during them |
| --- | --- | --- | --- |
| [Small C++ program](evidence/linked-debug/never-stops.cpp), 5 of 5 runs | success, state `t` | all `notStopped` | `S`, running |
| Build Order Lab's real Tauri client, 40 s offscreen | success, state `t` | all `notStopped` | `S` or `R`, running |
| **Control: a program that never starts**, 6 of 6 runs | success, state `t` | all `notStopped` | **`t`, held** |

States are as seen when a reply arrived. A few samples at the very start
and at shutdown also show `t`. In the control, LLDB was made to wait on a
local symbol server that never answers. This is the failure the watchdog
was added for
([design](../../feats/configurations/design-debug-startup-and-shutdown.md)).

**A stuck program and a running one get the same replies.** Treating
`notStopped` as "running" would silently disable the watchdog. Only the
process state tells them apart.

**A single look at the process state isn't enough either.** The client's
state was sampled about every 2 ms after launch was accepted, in two runs
([script](evidence/linked-debug/startup-state-samples.py)). It switched
between running and held for about 0.3 s and then kept running. The first
running gap (14 and 17 ms) came **before its libraries loaded**, which is
where the control program gets stuck. The longest gap was 23 ms.

Scripts: [probe](evidence/linked-debug/dap-threads-probe.py),
[control](evidence/linked-debug/held-symbols-control.py) and
[the control's probe](evidence/linked-debug/dap-threads-probe-symbols.py).

## Proposed fix

1. **Sustained execution.** While waiting, the watchdog already wakes
   every 100 ms. After launch is accepted, it also checks the process
   state each time. The program counts as running only after **at least
   500 ms with no held sample**. One held sample resets the time.
2. **Check on every `threads` reply.** Success or failure, each reply
   runs the same readiness check. Besides today's conditions (launch
   accepted, session not stopping, program executing now), it requires
   the sustained result. The rule doesn't depend on the text `notStopped`.
3. **Keep the watchdog** at 15 s and 30 s, with the same message. A
   program that stays held still times out.

The check stays on the thread that reads debugger messages. If the
watchdog announced "running" itself, that message could arrive after a
"paused" one and leave the UI showing the wrong state.

**Effects:**
- "Running" appears at least half a second after launch is accepted, or
  later if the program is still loading. Today it can be sooner if the
  adapter answers while the program runs.
- A program held several times a second for the whole 30 s would still
  time out.
- As now, ready means the program is running, not that its window or
  service works.

**Rejected:** treating `notStopped` as running, a single state check, a
longer timeout, and removing the watchdog.

## After approval

- **Unit tests:** always held is never ready; a short run and then held is
  never ready; 500 ms without a held sample is ready; a held sample
  resets the time; the state reader rejects `t`, `T`, `Z` and a missing
  process.
- **Adapter check:** repeat the normal and control runs against the new
  rule. The control must still time out.
- **Design:** add the sustained rule to the startup design.
- **By eye:** Linked Debug on Build Order Lab with no breakpoint. The
  client must change from "starting" to "running" and stay open for over
  60 s. Then check Pause, Continue and Stop, and a session with a
  breakpoint.

## Not tested

- Craidd's own Linked Debug on this host. The adapter behaviour is
  confirmed; the 30–45 s close in the app comes from the Fedora record
  and from reading the code.
- `lldb-dap` versions other than 23.1.5. Debian uses 19 and Mint uses 18,
  and they may answer differently. The proposed rule doesn't depend on
  which reply they give, but each lane must check it.
- The native attach route.

---

*Last updated: Phase 3.x, 29 November 2026. Author(s): ShinkuKira21.*
*This document is a record.*
