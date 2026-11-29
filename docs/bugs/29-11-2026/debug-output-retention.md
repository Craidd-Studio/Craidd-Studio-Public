# Debug Output: the log vanishes at session end; `notStopped` repeats

**Roadmap track:** Phase 3.x debugger reliability.
**Status:** Both causes found. Fixes approved and implemented, 29 November
2026. Automated tests pass. Not checked by eye, so F11 and F12 are not
confirmed as fixed.
**Findings:** Fedora F11 and F12. **Baseline:** `18af390`.

## F11: the log is hidden, not deleted

Craidd keeps two logs, one for builds and one for debugging. When a debug
session starts, the build log is replaced with one line:
"cargo debug session starting…" (`buildStore.ts:414`).

The Output panel shows the debug log only in the states `building`,
`starting`, `running`, `paused` and `error` (`BottomPanel.tsx:68`). When a
session ends, the state becomes `terminated`, so the panel shows that one
line instead. The debug log is still in memory, with any reason it
recorded, including the watchdog's message.

**The same mistake is in a second place.** `linkedWindowsStore.ts:177`
chooses the log that other linked windows see. Fixing only the panel
would leave their view wrong.

### How it was confirmed

Both expressions were taken from the source and run with a debug log that
ends with the watchdog's message:

| State | Own panel | Seen by linked windows |
| --- | --- | --- |
| `starting`, `running`, `error` | debug log | debug log |
| **`terminated`** | **"cargo debug session starting…"** | **"cargo debug session starting…"** |

Fedora saw exactly this line. It belongs to the build log; the debug log
starts with "Building a debuggable…". Mint M7 saw the same line. This
explains why no reason was visible there, not why that session ended. M7
itself remains open.

### Approved fix

- Record which log is current. Starting or attaching a debugger makes it
  the debug log. A new build or run makes it the build log, as does any
  message that replaces or adds to the build log (a failed launch,
  project wizard output).
- Use one shared function to choose the log in **both places**. An active
  debug session always shows its debug log. Otherwise, the current log is
  shown, so an ended session's log stays until something newer starts.
- If a link in Output can't be opened, add that error to the log being
  shown, so it doesn't replace the debug log.
- Restoring a window keeps the log it restored. The existing length
  limits and the Language Server view don't change.

**Side effect:** the panel prefers the debug log after a debug *error*
too, so it would hide the output of a later Run. This was found in the
code, not reproduced. The shared function corrects it as well.

**Not proposed:** a new "session ended because…" line. `lldb-dap` already
reports "Process … exited with status = 3" before the session ends, and
the watchdog writes its own reason. After a Stop, the log may not give a
reason. Whether `netcoredbg` reports how a C# program ended was not
tested. If it doesn't, that needs its own decision.

## F12: `threads: notStopped` repeats

While a native program is starting, the watchdog asks for `threads` every
500 ms, until the session is ready. Because of F10
([record](linked-debug-readiness.md)), a program that never stops is
never ready. Each refusal reaches the general "request failed" code
(`debug.rs:1934–1936`), which writes it to Output. In the 40 s client
run, all 79 polling replies were `notStopped`.

`notStopped` is a standard Debug Adapter Protocol reply: the request can
be retried once the program stops. For `threads` on a program that is
running, it's a normal answer, not an error.

### Approved fix

1. The F10 fix ends this polling once the program is running.
2. Don't write a failed `threads` reply to Output when its message is
   exactly `notStopped` **and** Craidd has no record of the program being
   fully stopped. The thread list is still marked out of date.

**Still shown:**
- Any other `threads` error.
- `notStopped` for any other request, such as a step.
- `notStopped` for `threads` when Craidd believes the program is fully
  stopped, because the adapter and Craidd then disagree.
- Adapter output, launch errors and the watchdog's message.

Hiding every `threads` failure, or every `notStopped`, would hide real
errors, so neither is proposed.

## As implemented, 29 November 2026

- **Log choice:** `currentOutput` (`outputPresentation.ts`) chooses the log in
  both places. Each log records when it last became current, and the latest
  wins.
- **Debug log:** becomes current when a session starts or fails. This follows
  the session's state, not the Debug button, so it also covers LDI sessions
  started by the backend and restored windows. Ending a session changes
  nothing.
- **Build log:** becomes current whenever its text changes. Launch messages
  always make it current, because a repeated failure can have the same text.
  This includes new output from a program already running: after detaching
  from it, its next output replaces the debug log.
- **Placeholder:** the "debug session starting…" line is no longer written
  to the build log. Pressing Debug again during a session would have made
  the build log current.
- **F12:** `expected_threads_refusal` (`debug.rs`) hides only the reply
  described above.

`currentOutput.test.mjs` runs the real stores with the desktop calls replaced.
It covers the cases below, backend-started sessions, sessions set through
restored state, and repeated failure messages. Two existing tests needed their
stubs of `outputPresentation.ts` extended. Rust tests cover F12. The
[engine test](linked-debug-readiness.md#results-29-november-2026) also checks
that no `notStopped` line reaches Output; its result for the final code is
recorded there.

## Merged with the linked-session fixes, 29 November 2026

`skira21/lanes/bug-fixes` fixed the same F11 fault on its own
([breakpoint record](linked-session-breakpoint-isolation.md)). Its rule kept
the debug log while `build.action` was `"debug"`, in the Output panel and in
the linked snapshot. The two changes conflicted in `BottomPanel.tsx` and
`linkedWindowsStore.ts` when the branches were combined for the Ubuntu lane.

**DECISION:** `currentOutput` is used in both places, and the
`build.action === "debug"` rule is dropped. Both records ask for the same
behaviour: an ended session's log stays until something newer replaces it.
`currentOutput` gives that, and also covers what the other rule could not:

- After Debug, a Run's output replaces the debug log. `action` stays
  `"debug"` until the Run sets it, so it did the same, but it did not cover
  a failed launch that never changes `action`, or new output after
  detaching. Output turns cover both.
- The other rule worked around the "debug session starting…" line in the
  build log. That line is no longer written, so nothing needs hiding.
- Linked windows: each window publishes its own snapshot from its own
  stores, so the window being viewed shows its own session's log. The
  instance isolation work does not change which log a window publishes.

Nothing is lost from the breakpoint record's fix. Its by-eye check (run a
session to exit, then look at Output) still applies, and still needs doing.
`currentOutput.test.mjs` checks that both places call the shared function.

## Original plan after approval

- **Node tests for the choice of log:** kept after a session ends and
  after an error; replaced by a new build, run or failed launch; active
  debugging takes priority. Also check that both places use the shared
  function.
- **Rust tests for F12:** only the expected reply is hidden, and every
  case under "Still shown" is still reported.
- **By eye:** run to the end, then Stop: the full log stays. Then Run: the
  new output replaces it. Do the same from another linked window. Run a
  native program without a breakpoint: no repeated `notStopped` lines.

## Not tested

- Either fault or fix in Craidd's window on this host. F11 was confirmed by
  running its two expressions, and F12 from the adapter's replies and the
  code.
- C# sessions, and real hidden, restored or LDI partner windows.
- The packages. Each distro's package needs rebuilding from the fix
  commit and retesting in its own lane.

---

*Last updated: Phase 3.x, 29 November 2026. Author(s): ShinkuKira21.*
*This document is a record.*
