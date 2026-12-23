# TypeScript debugging: investigation and proposed January slice

**Roadmap track:** Wider Linux IDE release gate.
**Status:** Proposal, revised 23 December 2026 after practical probes. Nothing is implemented or approved. js-debug has not been downloaded or run.

CJB job `4e727cdc-09ff-48d3-9228-4d78afb26447`. The language server is separate:
job `60da341a-ad9a-4d1f-a3f6-ec831c1dc227`.

## Verdict

| What the user debugs | January? | Why |
| --- | --- | --- |
| Node programs and scripts, `.ts` and `.js` | **Feasible** | Probed: breakpoint, variables and step work on the right `.ts` lines |
| Frontend inside a Tauri window on Linux | **Possible, but larger.** Decide after a prototype | Probed: breakpoint, variables and step work in a WebKitGTK window. No existing adapter was found, so Craidd would write one |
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

## Two ways to build it

| | A. Use js-debug | B. A small Craidd adapter |
| --- | --- | --- |
| Covers | Node, Chromium browsers | Node and the Tauri window; browsers later |
| Craidd's debug client | Needs sockets, adapter requests and child connections ([below](#what-craidd-lacks)); shared by every language | Unchanged: the adapter speaks the normal protocol over standard input and output |
| Source maps | Included, mature | Craidd must write or add this. Needed for compiled code and Vite |
| Extra for the user | Node and js-debug | Node only, or nothing for a Tauri window |
| Upkeep | Microsoft's | Craidd's |
| Risk | Regressions in Rust, C/C++ and C# debugging | A new component with less testing behind it |

**Recommendation: prototype B first**, Node only, then the Tauri window. It
leaves the working debuggers alone and is the only route that reaches Tauri.
If source maps or stability prove too costly, fall back to A for Node.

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
- **WebKitGTK** uses the port it is given, and in the probe it listed its pages
  without any password. Any program on the same computer could connect while
  debugging. Craidd would choose a free port, switch this on only for a debug
  run, and say so. This needs a security review before approval.

## Proposed January slice

- Start and debug one Node program from a TypeScript or JavaScript project.
- Breakpoints in `.ts` files, pause, continue, step, call stack, variables,
  output and Stop, including compiled code with source maps.
- A clear message when Node is missing or too old to run `.ts` files.
- The Tauri window's frontend **if the prototype supports it**.

Not in the slice, each a deferral for the operator to approve: browsers,
attaching to a running program, child processes, workers, and the Gold, LDI
and multi-thread features.

**Order.** After the language server, so two changes don't compete for review.

## Decisions for the operator

| # | Decision | Recommendation |
| --- | --- | --- |
| D-1 | Build Node debugging for January? | Yes |
| D-2 | Option A or B? | Prototype B in scratch, then decide on evidence |
| D-3 | The Tauri window's frontend | Don't defer yet. Include it in the prototype and decide from the result |
| D-4 | Browser debugging | Defer |
| D-5 | Download js-debug (1.27 MB) for comparison? | Only if B falls short |

## Not established

- A real Tauri app: the probe used a plain WebKitGTK window and a plain page.
- Breakpoints through Vite's source maps and hot reload.
- Other WebKitGTK versions. Ubuntu, Debian, Mint and Fedora ship different ones.
- Stopping on the page's first lines, workers, and long sessions.
- Debugging a Tauri app's Rust and frontend sides at once.

## Sources

- js-debug [README](https://github.com/microsoft/vscode-js-debug/blob/v1.151.0/README.md) and [server source](https://github.com/microsoft/vscode-js-debug/blob/v1.151.0/src/dapDebugServer.ts)
- Tauri: [debugging](https://v2.tauri.app/develop/debug/), [VS Code guide](https://v2.tauri.app/develop/debug/vscode/) (Rust side only), [webview versions](https://v2.tauri.app/reference/webview-versions/)
- Node: [running TypeScript](https://nodejs.org/api/typescript.html)
- WebKit: [remote inspector for GTK](https://trac.webkit.org/wiki/RemoteInspectorGTKandWPE)

---

*Last updated: Phase 3.y, 23 December 2026. Author(s): ShinkuKira21.*
*This document is a proposal.*
