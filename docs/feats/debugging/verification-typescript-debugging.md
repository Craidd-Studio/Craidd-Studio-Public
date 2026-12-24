# Independent check: Node and Tauri window debugging

**Result: FAIL**, on the local port only. Debugging itself worked in every main
case. The WebKit port stays open in two cases where the documents say it does
not.

CJB job `ed57b715-8f75-4cec-9ca5-c89347eb43e6`. Commit `d54a549` (local branch
`candidate/tauri-debug`). Design: [TypeScript
debugging](design-typescript-debugging.md). Claims checked:
[Node](results-typescript-debugging-node.md),
[Tauri window](results-typescript-debugging-tauri.md) and the [user
guide](../../wiki/Debugging-and-LDI.md).

## How it was tested

- Arch host, WebKitGTK 2.54.5, Node 24.21.0 and 24.22.3, `lldb-dap`.
- The real application, debug build, SHA-256 `6e882620…`, on a private headless
  display. Base for comparison: `master` 9912884, SHA-256 `2dc3c563…`.
- My own programs and steps. The developer's tests were not rerun.
- A disposable copy of the developer's Tauri project on port 1461, with my own
  window and Rust code.
- [Scripts and logs](evidence/2026-12-24-verification/README.md).

## Failures

### F1. `lldb-dap` dies: the app stays running with its port open

Kill `lldb-dap` during a Tauri debug. Craidd shows the session as terminated.
The app keeps running on its own, and WebKit's port stays open, with no
password, for as long as the app lives. Its page list still answered. This
happened with the app running and with the window paused.

The app being left behind is not new: with `CRAIDD_DEBUG_WINDOW=0` it is left
running too, with no port. The open port is new. Stopping Craidd's adapter, the
app or Craidd itself left nothing behind.

The trigger is a crash of `lldb-dap`, so it should be rare. I did not see it
crash by itself.

[Log](evidence/2026-12-24-verification/logs/tauri-lldbdies.log),
[screenshot](evidence/2026-12-24-verification/screenshots/tauri-lldb-dap-killed-running.png).

### F2. A release build from the command opens the port

A Debug configuration with the command `cargo build --release` builds and starts
the release program. The toolbar's profile still reads `debug`, so Craidd sets
`WEBKIT_INSPECTOR_HTTP_SERVER`, listens, and debugs the window. The documents
say a release build opens no port.

With `release` chosen in the profile selector instead, nothing opened. A release
program started by hand opened nothing.

[Log](evidence/2026-12-24-verification/logs/tauri-release.log).

## Smaller findings

- **The window reloads while paused.** When Rust navigated the window, Craidd
  went on showing the old stop. Continue and Step answered "the window is not
  paused; choose a paused thread first". The next breakpoint hit, or Stop, put it
  right. ([screenshot](evidence/2026-12-24-verification/screenshots/tauri-reloaded-while-paused.png))
- **A file changed outside Craidd while debugging.** The window runs the new
  code, but the editor keeps the old text, so the highlighted line can be wrong,
  with no warning. After two lines were added, Craidd marked `return total`
  while the window was inside the loop.
  ([screenshot](evidence/2026-12-24-verification/screenshots/tauri-edit-outside.png))
  Typing and saving in Craidd worked: the breakpoint moved with its line.
- **Values while Rust is paused.** Watch says why they can't be read. The
  Variables section just disappears.
- **Thread names.** "Tauri window" and "Tauri window 2" do not say which of the
  app's windows they are. In one run the second window was the first thread.

## What passed

| Area | What was done | Result |
| --- | --- | --- |
| Plain Rust and C++ | Breakpoint, step in, over and out, values, Watch, hover, condition, Pause, Stop, start again; a `.ts` breakpoint in the same solution | Pass, the same as on the base. No port |
| Node `.ts`, two modules | Condition, stack, variables, Watch, hover, steps across `await`, output, exit code 3 | Pass |
| Node compiled with source maps | Stops in `.ts`; a source newer than its build is said | Pass |
| Node plain `.js`; a command naming `/usr/bin/node` | Values and steps; 24.22.3 used | Pass |
| Node crashes | Throw and rejected promise stop on the line. A top-level ES module error, a syntax error and a missing file end with Node's report | Pass, as documented |
| Node missing, 20.11.0, 22.1.0, not a Node (stand-ins) | Clear message each time | Pass |
| `.tsx` in Node; an `npm` command | Refused with a message | Pass |
| Worker and child process | Both ran; nothing left after Stop | Pass |
| `--inspect` and `--inspect-port` for all computers, in the command or in an `.env` file | Still `127.0.0.1` only; options in the command are reported as left out | Pass |
| Node's port | `127.0.0.1` only; a Chrome page refused; no secret address listed; closed after Stop, exit, program killed, adapter killed, IDE window closed, Craidd killed | Pass |
| Window and Rust | Page-load breakpoint, second file, condition, values, steps, a window step that calls Rust, both paused and continued in either order, stepping and adding a breakpoint while Rust is paused | Pass. Neither side stayed stuck |
| Stop | At once after a step, inside Rust from a window step, with both paused, and 0 to 5 seconds after Debug | Pass: no app, port, Vite or debugger left |
| WebKit's port | `127.0.0.1` only; other addresses of this machine refused; a Chrome page refused; foreign, `null` and disguised origins and hosts answered 403 | Pass |
| Another local program connects | Accepted, as documented, and Craidd says so | Pass |
| Ends of a Tauri session | Stop, app exit, app killed, Craidd's adapter killed, IDE window closed, Craidd killed | Pass. `lldb-dap` killed is F1 |
| Run, the release profile, `CRAIDD_DEBUG_WINDOW=0`, an old Node | No inspector port | Pass. The command form is F2 |
| App with two windows | Both stop, step on their own, one closed while paused | Pass |
| Two Craidd windows, Node and Tauri | Stop and breakpoints stay their own | Pass |

## Documents against what happened

| Statement | Found |
| --- | --- |
| "The port closes when the session ends" (guide); closed after "the adapter being killed" (results) | True for Craidd's adapter, not for `lldb-dap` (F1) |
| "a normal Run or a release build opens none" (guide) | Not for a release build made by the command (F2) |
| While Rust is paused the values can't be read, "and Craidd says why" (results) | Said in Watch only |
| "File edited while the app runs: breakpoints follow Vite's update" (results) | True for the program. The editor does not show an outside change |

The other limits I tried match the documents.

## Not tested

- **C#:** this machine has no `netcoredbg`.
- **Other distributions** (Ubuntu, Debian, Mint, Fedora) and their WebKitGTK
  versions: the job did not allow starting a VM. Only 2.54.5 was run.
- **Other Node versions** than 24.21.0 and 24.22.3; old ones were stand-ins.
- A window that offers no debugger or does not answer.
- Packaged builds of Craidd, the app's own developer tools, large projects, long
  sessions, linked Native windows.

## Recheck at 2fc5860

FAIL. F1 and F2 are fixed. A reload or close of the viewed window can now leave
another paused window stuck. See
[the recheck](evidence/2026-12-24-recheck/README.md).

## Last recheck at 82f37f2

PASS. A paused window is no longer left behind. See
[the last recheck](evidence/2026-12-24-final/README.md), which also notes a
separate stop on `SIGUSR1`.

---

*Last updated: Phase 3.y, 24 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
