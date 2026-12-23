# TypeScript debugging: investigation and proposed January slice

**Roadmap track:** Wider Linux IDE release gate.
**Status:** Proposal, 23 December 2026. Nothing is implemented or approved. Based on source code and documentation; no debugger was downloaded or run.

CJB job `4e727cdc-09ff-48d3-9228-4d78afb26447`. The language server is separate:
job `60da341a-ad9a-4d1f-a3f6-ec831c1dc227`.

## Verdict

| What the user debugs | January? | Why |
| --- | --- | --- |
| Node programs and scripts, `.ts` and `.js` | **Feasible** | Microsoft's js-debug adapter supports it. Craidd's debug client needs the work [below](#what-craidd-lacks) |
| Web frontend in a Chromium browser | Feasible with limits; propose for later | The same adapter supports it, but Craidd would also have to manage a dev server, a browser and a profile |
| Frontend inside a Tauri window on Linux | **Not feasible for January** | Tauri uses WebKitGTK on Linux. js-debug doesn't support it, and no other adapter was found |

A Tauri app's Rust side can already be debugged with LLDB. For its frontend,
Tauri debug builds include WebKit's own inspector, which has a script debugger.
That is a workaround outside Craidd, not Craidd support.

Opening a Tauri frontend in a browser isn't a full substitute either: calls to
the Rust side don't work there.

## The adapter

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

One adapter process per debug session, on a Unix socket inside a private
folder that only the user can read. No TCP port, so windows can't collide or
connect to each other's debugger. The adapter and the program belong to the
session's process tree, so Stop ends both and nothing else.

## Proposed January slice

- Start and debug one Node program from a TypeScript or JavaScript project.
- Breakpoints in `.ts` files, pause, continue, step, call stack, variables,
  output and Stop.
- One process: `autoAttachChildProcesses` off.
- Clear message when Node or js-debug is missing.

Left out, each needing the operator's approval as a deferral: browser
debugging, Tauri webview debugging, attaching to a running program, child
processes, workers, and the Gold, LDI and multi-thread features.

**Cost.** Medium. Items 1 to 3 change the shared debug client used by Rust,
C/C++ and C#, which is the main risk. Keeping them in a separate transport
layer, so existing debuggers take the same path as today, limits it. It needs
its own regression run for all three languages.

**Order.** After the language server, so two changes don't compete for review.

## Decisions for the operator

| # | Decision | Recommendation |
| --- | --- | --- |
| D-1 | Build the Node slice for January? | Yes. It is the smallest slice that gives TypeScript debugging |
| D-2 | Defer the browser? | Yes, until the Node slice is stable |
| D-3 | Defer the Tauri window's frontend? | Yes, and say so plainly in the README. It would mean writing a new adapter for WebKit's inspector |
| D-4 | Allow js-debug to be downloaded for a test? | Yes: 1.27 MB from Microsoft's GitHub releases, into a scratch folder |
| D-5 | Ship js-debug inside Craidd? | Decide after the test, with the licence and notices work (`6e419b4c`) |

## Not established

- Whether js-debug works with Craidd: no trial has been run.
- How well breakpoints hold up through source maps in Vite, `tsc` and Node's
  own TypeScript support.
- Whether Tauri will offer a Chromium-based window on Linux. If it does, D-3
  should be looked at again.

## Sources

- js-debug [README](https://github.com/microsoft/vscode-js-debug/blob/v1.151.0/README.md) and [server source](https://github.com/microsoft/vscode-js-debug/blob/v1.151.0/src/dapDebugServer.ts)
- Tauri: [debugging](https://v2.tauri.app/develop/debug/), [VS Code guide](https://v2.tauri.app/develop/debug/vscode/) (Rust side only), [webview versions](https://v2.tauri.app/reference/webview-versions/)
- WebKit: [remote inspector for GTK](https://trac.webkit.org/wiki/RemoteInspectorGTKandWPE)

---

*Last updated: Phase 3.y, 23 December 2026. Author(s): ShinkuKira21.*
*This document is a proposal.*
