# Last recheck of the two-window fix

**Result: PASS.** A paused window is no longer left behind, and no removed
breakpoint kept stopping. One separate stop on `SIGUSR1` is noted below.

- Commit `82f37f2` (contains master `fdd13f6`). Job `056d6abb`.
- App SHA-256 `7f024530…`, debug build.
- This Arch computer, Node 24.21.0, WebKitGTK 2.54.5, private headless display.

## 1. Two paused windows

In every counted round the other window was shown as paused, and one Continue
moved it.

| What happens to the viewed window | Rounds | Passed |
| --- | --- | --- |
| It reloads | 46 | 46 |
| It closes (33 with the other window stopped last) | 52 | 52 |
| It continues (12 each way) | 24 | 24 |

Three reload runs each ended early, and those last rounds are not in the 46. See
below. Logs: `two-reload-continue.log`,
`two-reload.log`, `two-reload-logged.log`, `two-close-1.log`,
`two-close-main-last.log`.

## 2. The unexplained failure

A window left paused for 15 s after Continue did not happen in my 52 close
rounds, or in the other 70.

## 3. Breakpoints changed quickly

54 rounds: the gutter clicked 1 to 6 times on several lines, with next to no
pause, while the window started, loaded or reloaded. What Craidd listed
afterwards was checked against where the window stopped.

| Check | Rounds with a fault |
| --- | --- |
| A breakpoint no longer listed still stops | 0 |
| A listed breakpoint is missed | 0 |
| The load-only line, on one more reload | 0 |

Two rounds (`churn-b` 4, `churn-c` 11) stopped on `tally.ts:6` while line 6 was
not listed. Both listed `tally.ts:5`, the loop's closing brace, after a click
landed a line off. Alone, that breakpoint stops on line 6, and removing it ends
the stops (`brace.log`). The load-only line was checked after the changes had
settled, not during them.

## 4. Short pass: passed

- F1: `lldb-dap` killed in each state of a Tauri session and under plain Rust and
  C++; an attached program left running.
- F2: no port for `--release` or a custom profile with debug assertions off; a
  port for a debug build and a release-based profile with them on.
- Rust, C++, all 17 Node cases.
- Rust plus window: flow, both paused in either order, two Craidd windows, ports,
  two app windows, Run and the switch, Stop at awkward moments.

The app restarted during this pass. The profile and Stop runs it cut off were run
again in full.

## Separate finding: Rust stops on `SIGUSR1`

In a session with many reloads, Rust stopped with reason `exception` on the main
thread, described by `lldb-dap` as `signal SIGUSR1` (`sigusr1-stops.log`).

- All three reload runs ended at the 16th or 17th reload of one session. The
  third logged the signal. The second recorded the same kind of stop, without the
  signal. The first recorded only that the window did not go on.
- `F5` went on to a second such stop. Both windows stayed shown as paused, and
  the app had not taken the reload.
- Craidd does not say which signal it was.
  [Picture](screenshots/final-viewed-stays-reload-16.png).
- I do not know what sends it, or whether an earlier build does the same. It may
  be worth telling `lldb-dap` to pass it on.

## Faults in my own checks

- My first churn script typed line numbers into the editor when a stop moved the
  focus. Craidd saved the broken page before Debug, so nothing stopped. It looked
  like a dead window debugger. Those results are removed; the script now clicks
  the gutter and checks that the sources are unchanged.
- It first read the breakpoint list from the page's text. It now reads the list's
  own entries.

## Not tested

C#, packaged builds, developer tools, large projects, linked Native windows, the
Rust and JavaScript unit suites, and Continue with a running window chosen while
Rust is paused. Other distributions' WebKitGTK versions: no VM was allowed.

---

*Last updated: Phase 3.y, 24 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
