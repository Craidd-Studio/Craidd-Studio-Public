# TypeScript debugging, step 1: Node programs

**Status:** Built and tested on the Arch host on 24 December 2026. Awaiting lead review. Step 2 is [the Tauri window](results-typescript-debugging-tauri.md), which also covers three small points raised in the review of this step.

CJB job `8a634b6d-1c32-49c3-95ce-1f1f76d04a43`. Design:
[TypeScript debugging](design-typescript-debugging.md), option B.

## What it does

A Debug configuration with the method `node` and a command such as
`node src/main.ts` runs that program under Craidd's own adapter. If a project's
`dev` or `start` script is a plain `node …` command, Craidd offers the
configuration by itself.

It needs Node 22.2 or later, and 22.18 or later to run `.ts` files directly.
Nothing was downloaded and no dependency was added.

## Results

Arch host, Node 24.21.0. "IDE" means the real application on a private headless
desktop (`tests/ui/debug-node.test.mjs`); "adapter" means real programs without
the IDE (`tests/nodeDebugAdapter.test.mjs`).

| Check | Where | Result |
| --- | --- | --- |
| `.ts` run directly: breakpoint, values, Watch, hover, step over, into and out, call stack, output | IDE, adapter | Pass |
| Compiled `.js` with source maps, CommonJS and modules: stops and callers shown in `.ts` | IDE, adapter | Pass |
| Plain `.js`, from its first line | IDE, adapter | Pass |
| Conditions, and a condition that is not valid | adapter | Pass |
| Program ends: exit code and output shown | IDE, adapter | Pass |
| Program crashes: stops on the line, then Node's own report and code 1 | IDE, adapter | Pass, with [one exception](#limits) |
| Pause, Stop, start again, three times | IDE | Pass |
| Two windows at once: a breakpoint in one leaves the other running, and so does Stop | IDE | Pass |
| Gold Debug and gold Stop for both windows | IDE | Pass |
| No Node; Node 20 | IDE | Pass: a message says what is needed and where to choose it |
| Closing the window, or the adapter being killed, ends the program | IDE | Pass |
| 400 files loaded at start | adapter | 0.4 seconds |

Screenshots: [paused](evidence/2026-12-24-typescript-node/paused.png),
[two windows](evidence/2026-12-24-typescript-node/two-windows.png),
[crash](evidence/2026-12-24-typescript-node/crash.png),
[no Node](evidence/2026-12-24-typescript-node/no-node.png).

## The local port

While a program is debugged, Node listens on a random free port. The operator
accepted this for debug runs only. A normal Run opens no port.

| Check | Result |
| --- | --- |
| Address it listens on | `127.0.0.1` only. This machine's network address refuses the connection |
| After the program ends, Stop, the window closing or an adapter crash | Closed |
| Whether the port reveals its secret address to a program that asks | No. Node normally does; Craidd starts it with that switched off |

**Remaining risk.** A program run by the same user can still read the secret
address by other means, such as the memory or output pipes of these processes,
and could then run code in the debugged program.

## Rust, C/C++ and C#

The changes to the shared debugger are additions for Node, plus tests of "is this
C#?" that became "is this LLDB?" and give the same answer for the old languages.

| Check | Base `016b7d9` | This branch |
| --- | --- | --- |
| Rust test suite, 6 runs each, alternating | 413 pass, 1 fails | 418 pass, the same 1 fails |
| Real `lldb-dap` tests for Rust and C++, including two sessions at once | Not run | 9 of 9 pass |
| JavaScript tests outside the IDE | Not run | All pass |

- **The one failure** needs `netcoredbg`, which this machine does not have. For
  the same reason C# debugging was not run here. No C# code changed.
- **Two language-server tests** sometimes fail on timing. One did so on the base
  commit as well. The other,
  `a_forced_writer_overflow_desyncs_then_resyncs_to_the_model_text_exactly_once`,
  failed twice on this branch under load and in none of the 12 runs above. No
  language-server code changed.

## What differs from the prototype

- **Files loaded with `require`.** V8 has a stop meant for setting source-map
  breakpoints before a file runs, and it does not fire for these files.
  The adapter briefly holds each program file at its first statement instead.
- **Child processes and workers.** With the prototype's start option they waited
  forever for a debugger. They now run normally.
- **Speed.** Small network packets were each delayed by about 40 ms, which adds up to
  seconds in a large program. The adapter has its own small connection to avoid it.

## Limits

- Child processes and workers run, but are not debugged.
- An error thrown at the top level of an ES module does not pause. The program
  ends with Node's report and exit code. In functions called later, and in
  CommonJS files, it pauses.
- Pause takes effect when the program's own code next runs.
- Source maps inside `node_modules` are not read.
- `.tsx` and `.jsx` must be compiled first. Node does not run them.
- `npm`, `tsx`, `ts-node` and similar commands are not supported: the command
  has to start with `node`. Craidd does not compile TypeScript before debugging,
  but says so when a source is newer than its build.
- There is one thread, so the one-thread Step does not apply.

## Not established

- Node versions other than 24.21.0. The version check was tested with a
  stand-in that reports version 20.
- Other distributions, and packaged builds.
- Long sessions and very large real projects.

---

*Last updated: Phase 3.y, 24 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
