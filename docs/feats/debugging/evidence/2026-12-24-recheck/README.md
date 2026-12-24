# Recheck of the TypeScript debugging fixes

**Result: FAIL.** Both blocking findings are fixed. The fix for a reload while
paused brings a new fault when two windows are paused.

- Commit `2fc5860` (contains master `fdd13f6`). Job `a0a53146`.
- App SHA-256 `492ea9ce…`, debug build. For comparison, `d54a549` rebuilt:
  `412762d3…`.
- This Arch computer, Node 24.21.0, WebKitGTK 2.54.5, private headless display.

## The new fault: a paused window is left behind

Two windows are paused and you are viewing one of them. That window reloads or
closes. The session then often shows **running**, while the other window is
still paused. Continue and Step do nothing to it.

| What happens to the viewed window | Left behind | Way out |
| --- | --- | --- |
| It reloads | 8 of 10 counted runs | The toolbar's Pause, or pausing the reloaded window from the Threads list. Then Continue twice (4 of 4, and once from the list) |
| It closes | 4 of 14 counted runs | None found but Stop. Continue, Step, choosing the thread and Pause did nothing |

- On `d54a549`, closing the viewed window never did this (6 runs that hit the
  viewed window). Its reload runs did not leave a paused window behind either,
  but that build did not notice a reload, so they are not like for like.
- A reload of the window you are **not** viewing was fine.
- A save that reloads the whole page is one everyday way to reload a window.
  Only reloads started by the app's Rust code were tried.
- The change on this path is that the adapter now sends `continued` when a paused
  window is resumed by a reload or close. I have not shown which step then loses
  the other window's pause.

Logs: `count.log`, `rescue.log`, `count-d54.log`, `stranded.log`,
`tauri-ports-windows.log`. Picture:
[closed window case](screenshots/recheck-stranded-side.png).

## 1. `lldb-dap` killed (F1): fixed

| Case | Result |
| --- | --- |
| While the app runs; with Craidd's adapter at the same moment | App and both ports gone |
| While the window is paused; right after a window step | Gone |
| While Rust is paused; right after a Rust step; after a window step that calls Rust | Gone |
| 0, 100 and 600 ms after the app appeared | Gone |
| Plain Rust and plain C++ program, each with a child of its own | Program and child gone |
| A program Craidd attached to: Stop, then `lldb-dap` killed twice | Still running and counting each time |

Each kill was said in the output. An ordinary Stop and the app's own exit were
not reported as a debugger that ended.

## 2. The port and release builds (F2): fixed

| Debug of | Port |
| --- | --- |
| `cargo build` | Opens |
| `--release`, `-r`, `--profile release`, `--profile=release`, release chosen in the toolbar | Closed, and the output says why |
| Custom profile inheriting `dev`, debug assertions off | Closed |
| Custom profile inheriting `release`, debug assertions on | Opens |
| Dev profile with assertions off by environment variable | Closed |
| Release with assertions on by environment variable or `--config` | Opens |
| `RUSTFLAGS="-C debug-assertions=off"` | **Opens** |

The last row is a gap at the edge. Cargo still reports `debug_assertions: true`,
while the program it built has them off (`rustflags-control.log`). Craidd goes
by Cargo's report, as its documents say. The line "In a build without debug
assertions only Rust is debugged" is not true for this case.

## 3. Smaller findings

| Finding | Result |
| --- | --- |
| Reload while paused, one window | Fixed, both when stopped at a breakpoint and after a step. Breakpoints work in the reloaded page |
| Variables while Rust is paused | Both reasons shown: window paused, and window running |
| Window names | `Tauri window: main` and `Tauri window: side` |
| Reload or close with two paused windows | New fault, above |

One small thing: with Rust paused and a running window chosen, Continue answers
"the window is not paused; choose a paused thread first". Choosing the Rust
thread and continuing works.

## 4. Regression pass: passed

- Rust and C++: breakpoints, steps, values, condition, Pause, Stop.
- Node: all 17 cases, after one correction to my script (below).
- Rust plus window: flow, both paused in either order, Stop at awkward moments,
  two Craidd windows, ports and origins, every other kind of end, Run, the
  switch, an old Node. Stop left no program or port behind.

## 5. The corrected guide and results

They match what I saw, with two exceptions: the reload row holds for one window
only, and the `RUSTFLAGS` case above. I did not rerun the Rust or JavaScript unit
suites.

## Faults in my own checks

- The compiled TypeScript case failed four times (`node-compiled-old-expectation.log`
  and reruns). The whole loop is one line, so Step Into already lands on line 11.
  My earlier run passed by timing. `node-trace.log` shows each step. The
  corrected case passes.
- My first list of enabled buttons missed the toolbar's Pause. `rescue.log`
  presses it.

## Not tested

C#, packaged builds, developer tools, large projects, linked Native windows.
Other distributions' WebKitGTK versions: no VM was allowed.

## Running it again

`scripts/vrun.sh <test file> <log name>`, with `ONLY` naming the tests, `TW` the
Tauri test project and `APP_BIN` the app. The scripts are copies; the paths in
`vrun.sh` are those of this run.

---

*Last updated: Phase 3.y, 24 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
