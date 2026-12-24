# TypeScript debugging: investigation and proposed January slice

**Roadmap track:** Wider Linux IDE release gate.
**Status:** Approved for January by the operator on 23 December 2026, after a scratch prototype. Step 1, Node programs, is built: see the [results](results-typescript-debugging-node.md). Step 2, the Tauri window, is built: see its [results](results-typescript-debugging-tauri.md). Both await lead review. js-debug has not been downloaded or run.

CJB job `4e727cdc-09ff-48d3-9228-4d78afb26447`. The language server is separate:
job `60da341a-ad9a-4d1f-a3f6-ec831c1dc227`. Prototype: job
`23caf29a-e461-4231-b23c-060d1fe424f4`.

## Verdict

| What the user debugs | January? | Why |
| --- | --- | --- |
| Node programs and scripts, `.ts` and `.js` | **Feasible** | Probed: breakpoint, variables and step work on the right `.ts` lines |
| Frontend inside a Tauri window on Linux | **Feasible on this machine.** Other distributions untested | Prototyped in a real Tauri app served by Vite. No existing adapter was found, so Craidd would write one |
| Web frontend in a Chromium browser | Propose for later | Craidd would also have to manage a dev server, a browser and a profile |

**Correction.** The first version of this document called the Tauri window "not
feasible", from documentation alone. A probe showed the engine allows it.

## What the probes showed

Run on the Arch host with Node 24.21 and WebKitGTK 2.54.5. Scripts are in
[evidence](evidence/2026-12-23-typescript/).

| Probe | Result |
| --- | --- |
| Node runs `app.ts` directly; breakpoint on line 7 (`cdp.mjs`) | Stops at `app.ts:7` in `add`, with `item` and `sum` readable; step goes to line 6. No source map is needed, because Node removes types without moving code |
| Same program compiled with `tsc --sourceMap` | Stops in `app.js`. Craidd must read the source map to show the `.ts` line |
| `enum` and parameter properties | Node refuses them by default. `--experimental-transform-types` runs them and adds an inline source map |
| `.tsx` in Node | Not supported by Node itself |
| WebKitGTK window with `WEBKIT_INSPECTOR_HTTP_SERVER` (`win.py`, `page.html`, `wk.mjs`) | Opens a local WebSocket. Breakpoint hit in `tick`, `n` and `doubled` readable, step to the next line, resume |

Node and WebKit speak nearly the same language here: JSON over a WebSocket,
with a `Debugger` part using the same message names. WebKit wraps each message
in a `Target` envelope.

## What the prototype showed

One small adapter (`jsdap.mjs`) speaks the normal debug protocol over standard
input and output, and drives both Node and WebKitGTK. It was tested with a
script client, **not inside Craidd**, against the project wizard's Tauri
template with a changed `main.tsx`. Arch host, Node 24.21, WebKitGTK 2.54.5,
Vite 7.3.8. Scripts are in [prototype](evidence/2026-12-23-typescript/prototype/).

| Check | Result |
| --- | --- |
| Node, `.ts` run directly: breakpoint, variables, evaluate, step over, step out, exit | Pass |
| Node, conditional breakpoint | Pass |
| Node, compiled `.js` with a source map: stops shown in the `.ts` file | Pass |
| Tauri window, breakpoint in `main.tsx` through Vite's source map, with step and evaluate | Pass |
| Tauri window, conditional breakpoint | Pass |
| Breakpoint on code that runs once as the page loads | Pass, after the adapter learned to set it before the page runs. It reloads the page once at the start |
| Edit the file while debugging, then break on the moved line | Pass, after a fix to rebind breakpoints |
| Rust and frontend debugged at once (`lldb-dap` plus the prototype) | Pass: stopped in Rust, then `main.tsx`, then Rust again |
| Two copies of the app debugged at once; one closed | Pass: the other kept stepping |

**Limits seen**

- While Rust is stopped, the window's inspector does not answer. The frontend
  debugger must wait instead of reporting an error.
- The combined test first failed with LLDB's online symbol lookup on. It passed
  with lookup off and the frontend attached after the first Rust stop. The two
  changes were not tested apart.

## Security of the WebKit port

| Connection attempt | Result |
| --- | --- |
| From another computer | Not offered: it listens on `127.0.0.1` only |
| From a web page on another site, or one using a disguised host name | Refused (403) |
| From the app's own Vite address | Refused (403) |
| From a program on the same computer that sends no origin | **Accepted, no password** |

So websites are kept out, but any local program, including another user's on a
shared computer, could connect and run code in the window while it is being
debugged. That code could call the app's Tauri commands. The app also opened a
second local port, which was not examined.

Proposed rule: a random free port, only for a debug run the user starts, never
for a normal run, with a note in the documentation. The refusals were seen on
2.54.5 only, so older WebKitGTK versions need the same check.

## Two ways to build it

| | A. Use js-debug | B. A small Craidd adapter |
| --- | --- | --- |
| Covers | Node, Chromium browsers | Node and the Tauri window; browsers later |
| Craidd's debug client | Needs sockets, adapter requests and child connections ([below](#what-craidd-lacks)); shared by every language | Unchanged: the adapter speaks the normal protocol over standard input and output |
| Source maps | Included, mature | Craidd must write or add this. Needed for compiled code and Vite |
| Extra for the user | Node and js-debug | Node only, or nothing for a Tauri window |
| Upkeep | Microsoft's | Craidd's |
| Risk | Regressions in Rust, C/C++ and C# debugging | A new component with less testing behind it |

**Recommendation: B.** The prototype met every check without js-debug or changes
to the shared debug client, and source maps proved manageable.

**Size, an estimate.** The prototype adapter is 14 KB of dense script. A product
version is likely 1,000 to 1,500 lines including tests, plus the start path,
discovery and interface work in Craidd. It would run on the user's own Node
(22 or later, for its built-in WebSocket), which a Vite project already needs.

## Option A in detail: js-debug

[js-debug](https://github.com/microsoft/vscode-js-debug) is the only candidate
found that covers Node and Chromium browsers.

| Point | Finding (v1.151.0) |
| --- | --- |
| Licence | MIT |
| Size | `js-debug-dap-v1.151.0.tar.gz` is 1.27 MB, before unpacking |
| Runtime | Node. Craidd already detects it for TypeScript projects |
| Connection | A socket only: a TCP port **or a Unix socket path**. No standard input and output |
| Sessions | The first connection launches the program. The adapter then sends a `startDebugging` request, and the client must open a second connection carrying `__pendingTargetId` for the real program |
| Targets | Node, Chrome, Edge and WebView2 among others. Not WebKitGTK |

## What Craidd lacks

Items 1 to 3 apply to option A only; 4 and 5 apply to both.

From `src-tauri/src/commands/debug.rs` at `27cb959`:

1. **Sockets.** It talks to an adapter only through standard input and output.
2. **Requests from the adapter.** The reader handles events and responses only,
   so `startDebugging` would be ignored and the program would never run.
3. **More than one connection per session.** Stop, breakpoints, threads and
   stepping all assume one adapter connection.
4. **A TypeScript start path.** Builds and launches exist for Cargo, CMake and
   .NET. TypeScript needs a rule for what to run, and source maps for compiled
   code.
5. **Discovery.** The toolchain has no TypeScript debugger entry.

Conditions, variables, stepping and output use standard requests and should
carry over. That needs testing.

## Isolation between linked windows

One adapter process per debug session, inside that session's process tree, so
Stop ends the adapter and the program and nothing else.

Both engines listen on a local TCP port:

- **Node** picks a free port and puts a random identifier in its address.
- **WebKitGTK** uses the port it is given, with no password. See
  [Security of the WebKit port](#security-of-the-webkit-port).

## Proposed January slice

- Start and debug one Node program from a TypeScript or JavaScript project.
- Breakpoints in `.ts` files, pause, continue, step, call stack, variables,
  output and Stop, including compiled code with source maps.
- A clear message when Node is missing or too old to run `.ts` files.
- The Tauri window's frontend, in development runs served by Vite.

Not in the slice, each a deferral for the operator to approve: browsers,
attaching to a running program, child processes, workers, and the Gold, LDI
and multi-thread features.

**Order.** After the language server, so two changes don't compete for review.

## Decisions

All settled by the operator on 23 December 2026, as recommended.

| # | Decision | Outcome |
| --- | --- | --- |
| D-1 | Build Node debugging for January? | Yes |
| D-2 | Option A or B? | B |
| D-3 | The Tauri window's frontend | Include it, as the second step after Node, and test it on each supported distribution |
| D-4 | Browser debugging | Defer |
| D-5 | Download js-debug (1.27 MB) for comparison? | No longer needed |
| D-6 | Accept that local programs can reach the window while it is debugged? | Yes, for debug runs only, and documented |

## Not established

- Anything inside Craidd itself: the prototype was driven by a script.
- Other WebKitGTK versions. Ubuntu, Debian, Mint and Fedora ship different ones.
- The React plugin's in-place refresh. The wizard template doesn't use it, so
  the edit test reloaded the page.
- Production builds, workers, several windows in one app, exceptions, pause,
  large projects and long sessions.
- Craidd running a Rust and a frontend session for one app at the same time.

## Sources

- js-debug [README](https://github.com/microsoft/vscode-js-debug/blob/v1.151.0/README.md) and [server source](https://github.com/microsoft/vscode-js-debug/blob/v1.151.0/src/dapDebugServer.ts)
- Tauri: [debugging](https://v2.tauri.app/develop/debug/), [VS Code guide](https://v2.tauri.app/develop/debug/vscode/) (Rust side only), [webview versions](https://v2.tauri.app/reference/webview-versions/)
- Node: [running TypeScript](https://nodejs.org/api/typescript.html)
- WebKit: [remote inspector for GTK](https://trac.webkit.org/wiki/RemoteInspectorGTKandWPE)

---

*Last updated: Phase 3.y, 24 December 2026. Author(s): ShinkuKira21.*
*This document is a design.*
