# Debugging and LDI

## Ordinary debugging

Install the language's toolchain and a compatible external debugger adapter.
The included C# labs use .NET 10 and `netcoredbg`; native Rust/C++ workflows use
`lldb-dap`. Select the owning project and a Debug configuration, set a source
breakpoint and start White Debug. Inspect the selected frame's stack, locals and
Watch expressions. Source hover values require an appropriate stopped context.

Start with [the C#/Rust/C++ MT lab](https://github.com/Craidd-Studio/Craidd-Studio-Public/blob/master/workspaces/mt-lab/README.md).
Select a basic console case before adding GUI or linked-native complexity.

## Node programs in TypeScript and JavaScript

Add a Debug configuration with the method `node` and a command such as
`node src/main.ts`. If the project's `dev` or `start` script is a plain `node`
command, Craidd offers the configuration itself. Debugging needs Node 22.2 or
later, and 22.18 or later to run `.ts` files directly. For compiled TypeScript,
build with `"sourceMap": true` and run the compiled file: breakpoints and
stepping stay in the `.ts` files.

While a program is being debugged, Node opens a port that only this computer can
reach, at a random number and with a secret address. It closes when the session
ends. A program running as your user could find that address and run code in the
debugged program, so don't debug beside software you do not trust. A normal Run
opens no port.

Child processes and workers run but are not debugged. An error thrown at the top
level of an ES module ends the program without pausing first.

A command that names one particular Node, such as `/opt/other/node main.ts`, is
debugged with that one. Otherwise Craidd uses the Node chosen in Preferences.

## The window of a Tauri app

Debug on a Tauri project covers its Rust and its window in one session. Set
breakpoints in the `.ts` and `.tsx` files as well. The window appears in the
Threads list by its name, such as "Tauri window: main". Click it there while it
runs to pause it. Stop ends both. It needs Node 22.2 or later; without it, only
Rust is debugged and the output says why.

If there are breakpoints in the window's files when you start, Craidd reloads the
window once, so that code which runs as the page loads can stop. While Rust is
paused the window stands still too, and its values can't be read until Rust
continues.

While the app is being debugged, WebKitGTK opens a port that only this computer
can reach, at a random number. It has no password: any program on this computer,
including one run by another user, could connect to it and control the app's
window. Web pages can't. Don't debug on a computer you share with people or
software you do not trust. The port closes when the session ends, however it
ends, because the app ends with it. A normal Run opens none. Neither does
debugging a program that Cargo built without debug assertions, as `--release`
does: then only Rust is debugged. Craidd goes by what Cargo reports, and Cargo
does not report assertions turned off through `RUSTFLAGS`, so such a build still
opens the port. To debug Rust alone and open no port, set
`CRAIDD_DEBUG_WINDOW=0` in the build profile's environment.

WebKit pauses its threads with a signal when it collects garbage. So that LLDB does
not stop there, Debug on a Tauri project has WebKit use signal 63 in place of
`SIGUSR1`. If you attach to a running app, or debug another program that uses
WebKitGTK, it can still stop on `SIGUSR1`. Continue goes on. For a program you start,
`JSC_SIGNAL_FOR_GC=63` in the build profile's environment avoids it.
WebKit then prints "invalid option" for that setting, and follows it all the same.

## Threads

The Threads control selects an inspection/step target. It does not guarantee
that an adapter freezes every other thread. Ordinary step behavior depends on
the adapter and runtime, including waiting/blocked threads.

The separate [Step by Thread experiments](https://github.com/Craidd-Studio/Craidd-Studio-Public/blob/master/experiments/README.md)
record bounded native LLDB and patched-netcoredbg routes. The C# experiment
needs its explicitly selected experimental adapter; the ordinary installed
adapter did not establish the same control. Experimental binaries are not
selected automatically as the standard debugger.

## Live Driver Injection

In managed-to-native LDI, a blue call-site breakpoint in C# window A holds that
origin while a native driver reproduces a supported call under a debugger in
window B. A red C++ breakpoint can choose the native stop. After reproduction,
A makes its own original call: B's result is not substituted into A's program.

Use [the LDI GUI lab](https://github.com/Craidd-Studio/Craidd-Studio-Public/blob/master/workspaces/ldi-gui-lab/README.md) first.
The [interop playground](https://github.com/Craidd-Studio/Craidd-Studio-Public/blob/master/workspaces/ldi-interop-playground/README.md)
adds scalar/packet cases. Declared-origin handling supports duplicated managed
windows without guessing an origin from focus/order; review prompts before
moving an origin that owns blue breakpoints.

The [Rust/C++ route](https://github.com/Craidd-Studio/Craidd-Studio-Public/blob/master/workspaces/ldi-rust-native-playground/README.md)
inspects Rust's original process in one LLDB session. It does not create a second
managed-style driver process.

Pointer ownership, arbitrary calls and concurrent LDI origins are not generally
qualified. Unity managed attach is a separate experiment, not Unity LDI support.

---

*Last updated: 24 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
