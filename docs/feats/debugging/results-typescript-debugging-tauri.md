# TypeScript debugging, step 2: the Tauri window

**Status:** Built and tested on the Arch host on 24 December 2026. Awaiting lead review.
An [independent check](verification-typescript-debugging.md) found two cases where the
port stayed or came open. Both are fixed: see [what it changed](#after-the-independent-check).
A [recheck](evidence/2026-12-24-recheck/README.md) confirmed that and found a paused window
left behind. That is fixed too: see [after the recheck](#after-the-recheck).

CJB job `8a634b6d-1c32-49c3-95ce-1f1f76d04a43`. Design:
[TypeScript debugging](design-typescript-debugging.md), option B. Step 1:
[Node programs](results-typescript-debugging-node.md).

## What it does

Debug on a Tauri project now covers both halves of the app in one session. Rust
is debugged as before. Each window of the app appears as one more thread, named
after itself ("Tauri window: main"), with breakpoints and stepping in its `.ts` and `.tsx` files.
There is nothing to configure.

Craidd's adapter stands between Craidd and `lldb-dap` for this kind of run only.
It passes everything about Rust through and adds the window through WebKitGTK's
own inspector. It needs Node 22.2 or later. Nothing was downloaded and no
dependency was added.

Setting `CRAIDD_DEBUG_WINDOW=0` in the build profile's environment debugs Rust
alone, by the same path as before.

## Results

Arch host, WebKitGTK 2.54.5, Node 24.21.0, Tauri 2 with the wizard's React and
Vite template. "IDE" means the real application on a private headless desktop
(`tests/ui/debug-tauri.test.mjs`). "Direct" means the adapter with the real app,
driven by a script outside the IDE. "Stand-in" means the adapter between a
pretend `lldb-dap` and a pretend inspector (`tests/tauriDebugAdapter.test.mjs`).

| Check | Where | Result |
| --- | --- | --- |
| Breakpoint in `.tsx`, call stack, variables, Watch, hover, step | IDE | Pass |
| Code that runs once as the page loads | IDE | Pass: the window is reloaded once at the start, and the output says so |
| Condition; a condition that is not valid | Direct | Pass: the second is explained in the output |
| Step over `await` | Direct | Pass |
| File edited while the app runs: the program and its breakpoints follow Vite's update | IDE, direct | Pass. If another program made the edit, the open editor keeps the old text, so the highlighted line can look wrong |
| Pause the window by itself, from the Threads list | IDE | Pass |
| Uncaught error in the window | Direct | Pass: stops on the line |
| Stop ends the app, while paused and while running | IDE | Pass |
| An app with two windows: each is a thread of its own, steps by itself, and Rust can stop between | Direct | Pass |
| Two windows are paused, and the viewed one reloads, closes or continues | IDE, stand-in | Pass, 25 times each: the other is shown and Continue works |
| One paused window reloads or closes, by itself and with Rust paused too | IDE | Pass |
| The app ends by itself | IDE | Pass: the session ends |
| Two Craidd windows at once: Stop in one leaves the other stepping | IDE | Pass |
| Node missing or too old | IDE (too old) | Pass: Rust is still debugged and the output gives the reason |

Screenshots: [window paused](evidence/2026-12-24-typescript-tauri/window-paused.png),
[Rust paused](evidence/2026-12-24-typescript-tauri/rust-paused.png),
[window paused by hand](evidence/2026-12-24-typescript-tauri/window-paused-by-hand.png),
[two Craidd windows](evidence/2026-12-24-typescript-tauri/two-windows.png).

## Rust and the window together

| Situation | What happens |
| --- | --- |
| The window is paused | Rust keeps running and can stop at its own breakpoints |
| Rust is paused | The window stands still too, because WebKit's inspector lives in the Rust process. Its last call stack can be read. Its values can't, and Variables and Watch say why |
| Both are paused, and Rust continues | Craidd shows the window's stop again |
| Both are paused, and the window continues | Rust stays paused and is shown. The window goes on when Rust does |
| A step in the window calls Rust, which stops | Continue Rust, and the window's step finishes |

Each row passed with the real app, so neither side can hold the other for good.

## The local port

WebKitGTK's inspector listens on a random free port, for debug runs only. The
operator accepted this as D-6 in the design.

| Check | Result |
| --- | --- |
| Addresses | `127.0.0.1` only. This machine's network address refuses the connection |
| The second port seen in the prototype | WebKit's own link between the app and its web process. It is opened with the first, on `127.0.0.1`, and closes with it |
| After Stop while paused, Stop while running, or the app, Craidd's adapter, `lldb-dap`, or both of those together being killed | Both closed |
| A web page in a browser on this machine | Refused. WebKit answers 403 to a foreign origin or host name, for the page list and the debugger alike. The same request without them was accepted |
| A normal Run (`npm run tauri dev`) | Opens nothing |
| A release build started by itself | Opens nothing |
| Debug of a build without debug assertions: the release profile, or `--release`, `-r` or `--profile release` in the command | Opens nothing. Rust is debugged and the output says why the window isn't |
| The same through `RUSTFLAGS="-C debug-assertions=off"` | **Opens.** Cargo still reports debug assertions as on, and Craidd goes by Cargo's report |
| Debug with `CRAIDD_DEBUG_WINDOW=0` | Opens nothing |

**Remaining risk, larger than Node's.** WebKit's port has no password. While you
debug, any program on this computer, including one run by another user, can
find the port and connect. It could then run code in the app's window and call
the Rust commands that the window may call. WebKit serves one debugger at a
time, so such a program disconnects Craidd, which reports it in the output. A
program that got in first and was then replaced by Craidd would not be reported.

**Release builds and the variable.** Craidd sets `WEBKIT_INSPECTOR_HTTP_SERVER`
only for a Debug of a program that Cargo reports it built with debug assertions,
never for a Run. `RUSTFLAGS` can turn the assertions off without Cargo
reporting it, and then the port opens. If someone sets the variable by hand, a
release build opens the port as well. That is WebKit's behaviour,
with or without Craidd.

## WebKitGTK versions

Only 2.54.5 was tested. Two cases were tested with the stand-in:

- **No debugger offered.** After 30 seconds the output says that breakpoints in
  TypeScript won't stop, and Rust debugging continues. If a window offers one
  later, it is picked up.
- **It connects but doesn't answer.** After 15 seconds the output says that this
  WebKitGTK may not fit, and Rust debugging continues.

A version that answers differently in some detail could still show wrong or
missing values. That has to be tried on each distribution.

## Rust, C/C++ and C#

A Rust program that is not a Tauri app, and every C++ and C# program, starts its
debugger exactly as before. One thing changed for all Rust and C++: if `lldb-dap`
dies, Craidd now ends the program it was debugging. Before, the program was left
running by itself. A process that Craidd attached to is still never ended. This
was tried in the IDE with Rust and with a C++ program built by CMake.

| Check | Result |
| --- | --- |
| Rust test suite | 425 pass and 1 fails. The failure needs `netcoredbg`, which this machine does not have |
| Real `lldb-dap` tests for Rust and C++ | 9 of 9 pass |
| JavaScript tests outside the IDE | 395 of 395 pass |
| Step 1's Node tests in the IDE | 9 of 9 pass, including a new one for a command that names a Node |

C# debugging was not run here, for the same missing `netcoredbg`. No C# code changed.

Two language-server tests sometimes fail on timing. In 20 runs each of this branch
and plain `master`, `f2_refresh_is_answered_null_once_each_and_moves_the_counter_only_with_pull`
failed once on both. `a_newer_pull_cancels_the_documents_in_flight_pull` failed
once on this branch and not on `master`, which is too few to compare. No
language-server code changed.

## The three points from step 1

- **A command that names a Node**, such as `/opt/other/node main.ts`, is now
  debugged with that Node. If it is not there, or too old, the message says so.
- **`--inspect-port 0.0.0.0:9229` in `NODE_OPTIONS`** is removed with its value.
- **A condition or Watch over about 60,000 characters** is refused with a message
  that says it is too long.

## After the independent check

| Finding | Now |
| --- | --- |
| `lldb-dap` dies and the app keeps running with its port open | Craidd ends the app, which it knows by process number and start time, before it shows the session as over. This also holds if Craidd's adapter dies at the same moment |
| `cargo build --release` in the command opens the port | Craidd goes by what Cargo reports about the program it built, not by the toolbar or the command's text |
| The old stop stayed on screen when the app reloaded a paused window | The window is shown as running, and breakpoints work in the reloaded page. Tried directly with the real app, reloaded by its Rust code |
| Variables disappeared without a reason while Rust was paused | It [gives the reason](evidence/2026-12-24-typescript-tauri/window-while-rust-paused.png) |
| Thread names did not say which window they are | They carry the window's Tauri label. A page that has none, such as another site, stays "Tauri window" with a number |

The tests for the first two failed on the code before the fix (`a890564`) and pass after it.

## After the recheck

With two windows paused, the one still paused could be left behind while the
session said it was running. It happened when the *viewed* window reloaded or
closed and the *other* window had stopped last.

The [recorded messages](evidence/2026-12-24-typescript-tauri/left-behind-reload.log)
([closing](evidence/2026-12-24-typescript-tauri/left-behind-close.log)) show why.
Craidd takes the whole session for running when it hears that one window goes on,
so the adapter has to announce the other window's stop again. It never did. It
remembered only which window stopped last, not which one was viewed, and so took
the other stop as still shown.

Now the adapter forgets what was shown each time it says that a window goes on,
and after a reload or close it announces the other window at once, without a
delay. Continue on the window that had stopped first had the same fault, which
the recheck did not report. It is fixed by the same change.

The tests for reload, close and Continue failed before the fix, in the IDE and
with the stand-in, and passed 25 times each in the IDE after it.

### A breakpoint that stayed after it was removed

Reading the code turned up a second fault. If you removed or changed a breakpoint
in the moment between Craidd asking WebKit to set it and WebKit answering, the
breakpoint stayed in the window. Craidd no longer listed it, yet it kept
stopping. This could happen while a window opened or loaded a new version of a
file.

Changes to a window's breakpoints now happen one after another, so a breakpoint
is removed only once WebKit has said that it is set, and before a new one goes to
the same place. Requests to a page that WebKit has replaced are also given up,
because Continue waits for breakpoints to be in place. Both were shown with the
stand-in, answering late: the tests failed before and pass after. Neither was
seen with the real app.

### One failure that is not explained

In the lead's runs of the test that closes a window, one round failed: Continue was
pressed on the window that was still paused, and 15 seconds later it was
still paused on the same line. That is once in about 110 rounds.

- It did not come back in 120 recorded rounds of the code as it was, nor in
  153 rounds of the code as it is now.
- The breakpoint that stayed is unlikely to be the cause. It can only affect a
  window that is loading, and this one had long been loaded. In the recorded
  rounds every request was answered and no breakpoint was left.
- A key press that never arrived could look the same. At one point the test turned the
  breakpoint off without checking that it was off. It now checks.

If it happens again, the test records what Craidd lists, which windows are
paused, and what further presses of Continue do.

If you choose a running window while Rust is paused, Continue now says that Rust
is what is paused, and names the thread to choose.

## Rust stopped on `SIGUSR1` after many reloads

The [last recheck](evidence/2026-12-24-final/README.md) found that Rust stopped with
"exception" after 16 or 17 reloads. LLDB called it `signal SIGUSR1`.

**Who sends it.** The app itself: WebKit's JavaScript garbage collector. It runs in
the Rust process too, for the answers that pages give to Rust, and holds the other
threads still with a signal while it looks through memory.
[The recording](evidence/2026-12-24-sigusr1/plain-lldb-sender.log) shows one of its
`HeapHelper` threads, inside WebKit's library, sending signal 10 to the main
thread. The first collection comes when enough has piled up, so it took many reloads.

**It is not new.** The recording is of LLDB by itself, with neither Craidd nor the window's
debugger. It stopped 408 times on a busy page. Debugging the Rust of a Tauri
app could stop there before the window was debugged as well.

**The fix.** WebKit lets the signal be chosen, with `JSC_SIGNAL_FOR_GC`. Debug on a
Tauri project now sets it to 63, a real-time signal that LLDB passes on without
stopping. LLDB's own signal settings are untouched, so a `SIGUSR1` meant for your
app still stops it. If you set the variable yourself, your choice is kept. Other
Rust programs and all C++ programs are started as before.

A stop on a signal now also says which one it was, for all Rust and C++ programs:
"exception · signal SIGUSR1" ([picture](evidence/2026-12-24-sigusr1/signal-named.png)).

| Check, in the IDE | Before | After |
| --- | --- | --- |
| 45 reloads while the collector runs often | Stopped at the first | No stop, and the app took every reload |
| Two paused windows, one reloads | Stopped at round 29 | 45 of 45 rounds |
| `SIGUSR1` sent to the Tauri app | | Stops, is named, and reaches the app on Continue |
| `SIGUSR1` sent to a plain Rust and a plain C++ program | Stopped, without a name | Stops, is named, and reaches the program on Continue |

WebKit follows the setting, but another part of it prints "invalid option:
JSC_SIGNAL_FOR_GC=63" as each page process starts. Craidd leaves that one line out
of the output.

What remains:

- Attach can't change a running app, so attaching to a Tauri app can still stop on
  the collector's signal.
- While debugging, WebKit no longer takes `SIGUSR1` for itself. In a normal Run it does,
  so an app that handles `SIGUSR1` itself may behave differently there.
- Programs that the app starts inherit the variable. Only WebKit reads it.
- C++ or Rust programs that use WebKitGTK without Tauri can still stop. Set
  `JSC_SIGNAL_FOR_GC=63` in their build profile's environment.

## The frontend server stayed after Craidd was killed

The server that Craidd starts from `build.beforeDevCommand` was once found
running, and holding its port, two hours after a test had killed Craidd.

**Cause.** Killing Craidd alone leaves nothing: a helper process, the supervisor,
notices and ends what Craidd started. But the helper is the same program, so
`killall -KILL craidd-studio` ends both, and so did that test. The debugged app
still ended, because its debugger did. Nothing ended the server.

**The fix.** A small shell now waits beside the server, in its process group. Its
input ends when Craidd does, however that happens. It then asks the group
to stop, and after one second kills what is left. Debug and Run Dev start
the server the same way, so both have it.

| Check, in the IDE | Before | After |
| --- | --- | --- |
| Craidd killed: while debugging, paused, the server starting | Nothing left | Nothing left |
| Craidd and its supervisor killed while debugging | npm, Vite and the port left | Nothing left |
| The same in Run Dev | Not run | No server and no port left |
| Normal exit while debugging | Not run | Nothing left |
| Two windows share a server | Not run | It stays until the last one stops |
| A server started by hand: Stop, then Craidd and its supervisor killed | Not run | Used, and still running |

If a server already answers at the project's address, Craidd uses it and never
stops it. That goes for one left by an older Craidd as well: debugging works,
but you have to end that server yourself.

What remains: when the supervisor is killed too, an app started with Run, not
Debug, keeps running, as any program that Run starts does.

In the full run of the IDE tests afterwards, "one paused window reloads or closes"
failed once: a click in the Threads list did not pause the window within its time.
It then passed 12 times out of 12. The cause is not known.

## A slow start of LLDB ended the session

The first debug session on a freshly built app once ended with "lldb-dap did not
respond to initialization within 15 seconds", while a build and other tests ran.

**What the 15 seconds cover.** Craidd's Node adapter starting, `lldb-dap`
starting, and its first answer. Symbols are read later, under a limit of 30
seconds.

**What is slow.** Waiting for the disk. The programs' own files, about 290 MB of
libraries for LLDB alone, may have to be read again, and this machine's
`/usr` and `/home` share one SATA SSD. Times until the first answer, with those
files dropped from memory first:

| While | Until the answer |
| --- | --- |
| Nothing else | 0.5 to 0.7 s |
| 128 busy loops on 32 threads | 1.3 s |
| One program writes to that disk | 6.8 and 13.6 s |
| Eight programs write to it | No answer after 120 s, three times out of three |

In the 13.6 s, Node took 8.0 s to load and `lldb-dap` the rest, with 0.3 s
of processor time. The adapter's own code is not what is slow. The failing run
itself was not measured, so that this was its cause is likely, not proven.

Later an ordinary C++ session, started just after a build had finished, took
11.4 s to connect without any of this being arranged.

**The fix.** For Rust and C++, Craidd now waits longer and says so. After 15
seconds without an answer the output says that the debugger is still
starting, that a busy disk can cause this, and that Stop ends it. Craidd gives up
after 2 minutes. Once connected, it says the same after 30 seconds, with a hint about
symbol downloads, and gives up after 3 minutes. A debugger that ends is
reported at once, as before. Node and C# keep their limits of 15 and 30 seconds.

| Check | Before | After |
| --- | --- | --- |
| An LLDB that answers after 20 s | Ended at 15.0 s | Runs, and the output explains the wait |
| One that never answers, Stop at once, after 2 s and after 17 s | Not run | Ends within 0.9 s, and nothing is left |
| One that never answers | Not run | Given up, with the time in the message |
| One that ends by itself | Not run | Reported at once |
| A program held while its libraries load | After 30 s at the earliest, by the existing test | Message at 30 s, then given up |

The tests of giving up use shorter limits, so the 2 and 3 minutes themselves were
not waited for. On a disk so busy that LLDB needs more than 2 minutes, the session
still ends.

## Limits

- The Pause button pauses the side that stopped last, and Rust at first. To pause
  the window, click it in the Threads list.
- Hovering in the window's files shows names and their members only. WebKit can't
  promise that a longer expression changes nothing. Watch accepts any expression.
- Pause takes effect when the window's own code next runs.
- A breakpoint shows as set at once, even on a line with no code.
- The window is debugged when its files come from Vite. In a build
  that Cargo reports as having no debug assertions only Rust is debugged, so that it never opens the port.
- Web workers, frames from other sites, and `.vue` or `.svelte` files are not covered.
- With a linked Native window (Live Driver Injection), only Rust is debugged.
- Browsers remain deferred.

## Not established

- WebKitGTK versions other than 2.54.5, other distributions, and packaged builds
  of Craidd.
- Opening the app's own developer tools while Craidd is debugging it.
- Large real projects and long sessions.

---

*Last updated: Phase 3.y, 24 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
