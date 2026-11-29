# Desktop launch: netcoredbg outside PATH is not found

**Roadmap track:** Phase 3.x debugger setup.
**Status:** Reproduced in Craidd's code. **A path set in Preferences already
solves it.** Discovery is unchanged. Both message changes were approved and
made on 29 November 2026, and have not been checked by eye.
**Finding:** Mint M8 (E5). **Baseline:** `18af390`.

## Cause

Automatic discovery looks in PATH and `~/.cargo/bin`
(`find_executable`, `toolchain.rs:109`). A desktop launch may not have the
PATH a terminal has. On Mint, the PATH Craidd got did not include
`~/.local/opt/netcoredbg`. If a wider PATH ever finds the debugger, its
path is saved. That is why Mint's desktop launch worked after one from a
terminal.

## How it was checked

A temporary test, since removed, called Craidd's real discovery,
Preferences and debugger-selection functions. It used a scratch `HOME`
and a minimal PATH of `/usr/local/bin:/usr/bin`. A copy of the repository's
experimental `netcoredbg` was in `~/.local/opt/netcoredbg`. The test only
looked for that file; it never ran a debug session.

| Step | Result |
| --- | --- |
| First use, minimal PATH | **not found (M8 reproduced)** |
| Rescan | still not found |
| Choose the path, using the function behind Preferences → Toolchain → C# → Debugger → **Choose Path…** | found at once |
| New process, same `HOME` and minimal PATH | still found |
| Rescan after choosing the path | path kept |
| Control: new `HOME`, with the debugger's folder on PATH | found |

In the app, Fedora and Debian (E3) both chose netcoredbg this way and then
debugged with it. Neither check was specifically a first desktop launch.

## Recommendation

**Don't change discovery.** Choosing a path in Preferences works and is
saved. Adding more folders to search would be hardcoding paths. Reading
the user's shell startup files would run their scripts unasked.

**Correct the advice (approved).** The error said to install the debugger
"then rescan", and **Learn more** gave the same advice. With the debugger
outside PATH, rescanning doesn't help, as shown above. The other missing-
tool message already says "Install it or choose a path in Preferences".
Only these two texts change (`adapter_path` in `debug.rs` and
**Learn more** in `AppShell.tsx`):

> Install the debugger, then rescan, or choose its path in
> File → Preferences → Toolchain.

This does not make discovery automatic. It shows where to set the path.

**Outside this list, left alone:**
- Other messages that show the internal name `csharp` (Fedora F3,
  Debian F5). The approved text doesn't include it, so this error no longer
  shows it.
- The "Debugger not detected" banner that stays until restart after a
  valid path is chosen (Fedora F6, Debian F9). The availability result is
  also cached for up to 5 s: right after choosing the path, the check
  still said "missing"; after 5.2 s it was correct. This doesn't stop the
  chosen debugger from being used.

## Tests

- **Automated:** `missing_debugger_messages_mention_choosing_a_path` checks
  both texts.
- **By eye, starting from the desktop:** set the path, press F5 on a C#
  project, restart Craidd from the desktop and press F5 again.

## Not tested

- A real desktop launch on Mint or on this host. The minimal PATH is a
  stand-in; it isn't Mint's recorded PATH or this host's desktop PATH.
- The Preferences window and its file picker.
- A C# debug session on this host.
- The Mint package, which needs rebuilding from the final commit and
  retesting in its own lane.

---

*Last updated: Phase 3.x, 29 November 2026. Author(s): ShinkuKira21.*
*This document is a record.*
