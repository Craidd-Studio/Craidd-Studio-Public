# LLDB 18 and 19 ignored the environment of a debugged program

**Roadmap track:** Wider Linux IDE release gate.
**Status:** Found in the release candidate `13def46` on Linux Mint 22.3, fixed
and tested on the Arch host with LLDB 23. Not yet tried in the VMs.

`lldb-dap` takes a program's environment as an object or as a list of
`NAME=value`. LLDB 18, the version in Mint 22.3, and LLDB 19, in Debian 13,
ignore the object without a message. Craidd sent the object, so with these:

- a breakpoint in a Tauri app's TypeScript never stopped, because the address
  of the window's inspector did not arrive
- variables set for a debugged Rust or C++ program did not arrive
- neither did the setting that keeps LLDB from stopping on the signals of
  WebKit's garbage collector.

Rust and C++ breakpoints worked. The worker found this by driving the
`lldb-dap` of Mint, Debian and Fedora directly. TypeScript breakpoints were
tried on Mint and Fedora only.

Craidd now always sends the list, which LLDB 18, 19 and 23 all accept. The Tauri
debug adapter adds its inspector address to that list, and drops an address
that the project set itself, as before.

---

*Last updated: 25 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
