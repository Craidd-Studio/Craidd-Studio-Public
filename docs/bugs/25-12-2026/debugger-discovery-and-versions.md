# Debugger setup: finding LLDB, its version, the notice and one-thread Step

**Roadmap track:** Phase 3.x debugger setup.
**Status:** Four faults from the
[VM bug check](../../releases/evidence/2026-12-23/vm-bug-verification/README.md),
each reproduced on master `6aeedef` in the real IDE, fixed and tested on the
Arch host. Not run in the VMs.

| Fault | On master | Now |
| --- | --- | --- |
| U-F10: `lldb-dap-20` and newer are not found | With only `lldb-dap-9`, `-20` and `-21` on PATH, no debugger is found | `lldb-dap-21` is found and debugs Rust and C++ |
| U-F14, F-N1: one-thread Step only with LLDB 23.1.1 | The control is missing on 23.1.7 | It is there on 23.1.7 and moves only the selected thread |
| D-F9, F-F6: "Debugger not detected" stays | Still there after a valid path is chosen | Goes at once |
| F-F7: no version in the debugger line | `lldb-dap: LLVM (http://llvm.org/):` | `lldb version 23.1.7` |

## Which LLDB is used

A path chosen in Preferences always wins. Otherwise, for Rust, C++ and Tauri:

1. `lldb-dap`
2. the highest N of every `lldb-dap-N`, by number, so 20 comes before 9
3. `lldb-vscode`, the name before LLVM 18

Craidd looks in the folders on PATH and in `~/.cargo/bin`. There were two
separate lists of names, both ending at 19. Now one function knows the names,
and Preferences, Rescan and the start of a session all use it. The adapter for
Tauri windows is given the same LLDB.

**Changed with this:** with nothing chosen, an LLDB installed after the last
scan now takes its place in this order. Before, the one from the scan was kept.

An LLDB that is only in its own folder, such as `/usr/lib/llvm-20/bin`, is
still not found. Its path can be chosen.

## Which LLDB versions offer one-thread Step

**The rule:** a version offers it once every probe in
[the experiment](../../../experiments/lldb-native-thread-control/README.md)
has passed on it. It is not added because a neighbouring version works. Craidd
builds this Step from LLDB's scripting, for which LLDB announces no support, so
there is nothing else to go by.

| LLDB | One-thread Step |
| --- | --- |
| 23.1.1 | Yes, shown on 9 October |
| 23.1.7 | Yes, all ten probes passed on 25 December, and the control itself in Rust and C++ |
| Any other, including 23.1.2 to 23.1.6 and Ubuntu's 21.1.8 | No. **Not tried, so not known.** |

The ordinary Step stays on every version. The text LLDB reports must match
exactly, so a distribution that adds its own name to the version is not offered
the control either. The next LLDB update will hide it again until the probes
have been run on it. Craidd still does not say why it is missing: that is the
second option in the
[earlier note](../29-11-2026/one-thread-step-lldb-version.md), and it needs a
decision.

## The notice and the version

- The check for missing tools ran only when a solution opened. It now runs
  again whenever a tool is chosen or looked for. Every window is told, but only
  one window was tested. The answer "no debugger" was also kept for up to
  5 seconds, and is now dropped at once.
  Closing the notice still hides it until something else goes missing.
- LLDB prints its version below a heading. Craidd showed the heading. A scan
  stored by an earlier version is corrected when it is read; Rescan saves it.

## Tests

- `tests/ui/debugger-setup.test.mjs`, in the real IDE. Every part was seen to
  fail on master. Versions that are not installed are stand-ins, which report
  that version and then run the installed LLDB 23.1.7. So this shows that
  `lldb-dap-21` is found and started, not that LLDB 21 itself works.
- Unit tests: `every_numbered_lldb_is_found_and_the_newest_comes_first`,
  `an_lldb_is_listed_with_its_version_and_not_with_llvms_heading`, and
  `paired_sessions_expose_only_their_own_qualified_thread_step` for the rule.
- With `lldb-dap-21` as the only LLDB on PATH, six Tauri debugging tests pass.
  One test's own process search had to accept a numbered name.
- Unchanged: Node debugging 9 of 9, the real-LLDB engine test, JavaScript
  410 of 410, and Rust 428 with the one known failure that needs `netcoredbg`.

---

*Last updated: Phase 3.y, 25 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
