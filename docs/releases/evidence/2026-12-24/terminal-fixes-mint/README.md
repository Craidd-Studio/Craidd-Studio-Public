# Terminal fixes, package, shared folder and TypeScript on Linux Mint, 24 December 2026

**Status:** PASS. All four terminal fixes work on Linux Mint, in the debug build and in the installed package.

CJB job `f09bc2eb-d41a-4ade-98cd-119257da10b3`.

| Item | Value |
| --- | --- |
| Commit | `2f9cebdc3d8945388cfe505a783ec5918e3804be` |
| Debug app (A, C, D) | SHA-256 `023e351a952977eedc190c5998fc56aafa4a9c7df486fa6dfad383a5d4fe1575` |
| Package (B) | SHA-256 `b685a5b242b3dffa26c651e1ee6a806f1b3badb958df164911dd0b8e7499b9ed`; installed app `391d219f9f86c6b2133618e12795f7642ac76584f9d0e04f2b0e7eb1c90d36e8` |
| Guest | Linux Mint 22.3, Cinnamon, `XDG_SESSION_TYPE=x11`, 1280x800, kernel 7.0.0-43, WebKitGTK 2.52.6 |
| Builds | In the VM on ext4 (`/build`), offline. Nothing was downloaded |
| Snapshot | `before-terminal-fixes`, taken with the VM off, before any change |

## A. Terminal fixes: PASS

Real key presses and clicks from `xdotool`, text copied in xed, `/bin/sh` in the terminal. Marker files prove which commands ran.

| Check | Result |
| --- | --- |
| A1 Ctrl+Shift+V (`67382ec8`) | PASS. One line arrives once, with no box. Two lines ask first: Cancel sends nothing, Paste runs both. An empty clipboard gives a clear message |
| A2 Middle click (`171a0fe1`) | PASS. With `CLIP1` and `PRIM1` read back just before the click, `PRIM1` arrives once and `CLIP1` does not. Two lines ask first. Vim with `mouse=a` gets the click and Craidd pastes nothing |
| A3 24-bit colours (`0a72c18f`) | PASS. Computed styles are `rgb(255, 128, 0)` and `rgb(0, 80, 160)`, and both exact colours are in the screenshot. `inline-styles.test.mjs` passes |
| A4 `terminal.test.mjs`, unmodified (`88f19747`) | PASS. 4 of 4 from `/build/ts`, and 4 of 4 from a 119-character path with spaces. No `tauri-driver` was left |

| Two lines ask first | Middle click pastes the selection |
| --- | --- |
| ![Question](images/dbg-a1-two-question.png) | ![PRIM1](images/dbg-a2-primary.png) |

| Empty clipboard | 24-bit colours |
| --- | --- |
| ![Message](images/dbg-a1-empty.png) | ![Colours](images/dbg-a3-colours.png) |

## B. Installed package: PASS

The package starts from the Mint menu as `/usr/bin/craidd-studio`. All of A1, A2 and A3 pass on the installed app, and so does `inline-styles.test.mjs`.
Removing it takes away the menu entry, the program and the icons.

A package from `0d04535` was installed before the test. It was repacked from its installed files and put back; the program's SHA-256 is unchanged.

| In the menu | After removal |
| --- | --- |
| ![Menu](images/deb-menu.png) | ![Gone](images/deb-removed-menu.png) |

## C. Shared folder (`vboxsf`): PASS, with one known limit

| Check | Result |
| --- | --- |
| C1 Save twice | PASS. No alert, tab clean, text on disk |
| C2 File changed from the host (D-F3) | As known. With Craidd focused, the change was not shown within 20 seconds, although the guest could already read it. After switching away and back it showed at once, with no message |
| C3 UTF-8 mark `ef bb bf` | PASS. The bytes stay after typing and saving |

## D. TypeScript 7.1.2: PASS, with one small finding

| Check | Result |
| --- | --- |
| D1 Local disk | PASS. Completion, hover, one error in Problems, rename across 4 files, Revert |
| D2 The same on the share | PASS. Every file changes, Revert restores every byte, no `.craidd-save` file is left |
| D3 No `tsc` | PASS. The status bar says "language server unavailable · limited to open files", and its tooltip says how to install TypeScript |

The project's own rename test ("checked name, list first") also passes.

## Findings

| Finding | Why | On the Arch host? |
| --- | --- | --- |
| Test fault: `terminal-clipboard.test.mjs`, "middle click", fails at line 125 | It runs `read -rsn6` in `/bin/sh`. Mint's is dash, which has no `-s`, so mouse tracking ends before the click and pasting is then right. Corrected in `9912884` (branch `fix/clipboard-test-dash`), see below | No, `sh` is bash there. Expect it on Debian and Ubuntu |
| The same test needs Mutter for its mouse | `selections.py` calls GNOME's remote desktop service. A copy using `xdotool` was used here | No |
| F2 about 1 second after first opening a file says the language server "is still starting", while the status bar shows it ready | Craidd has no session bound to that file yet. It worked on the next try, about 2.2 seconds after opening, in 6 of 6 first openings | Not measured |

**The corrected clipboard test.** Running only the `read` in bash made the old test pass, but that did not prove the click: the test could match `echo tracked` in the command as typed. The proof for A2 is the Vim check.
The corrected `terminal-clipboard.test.mjs` from `9912884` passes on Mint, 2 of 2, with the same debug app and the `xdotool` helper.

**Observations for `9f917374`.** M5: the title bar is light while Craidd is dark. M7: a first Rust debug start worked, running after 3 seconds, and the program ended normally.

## Runs not counted

- The first hands-on run looked for marker files in the wrong folder, because of a quoting mistake in the script.
- Some C, D and B runs overlapped earlier ones that had timed out. Each was repeated alone.
- Two rename runs stopped at their time limit at the rename step. They had only a 4-second wait after opening the file and another test window was still open. The cause was not proved. Two later runs on a clean desktop passed.
- The first run of the corrected clipboard test timed out before Craidd had loaded, soon after a cold start on a busy host. No clipboard step ran. The repeat passed, though its first test took 45 seconds, against 5 seconds earlier.
- One `inline-styles` run on the package ended with "tauri-driver did not start". The repeat passed.

## State of the VM

Shut down, as it was found. The snapshot was kept and none was restored. The test copies `/build/ts`, `/build/Long path` and `/build/ts7` remain on the build disk.

## Not covered

- A Wayland session on Mint.
- The rename delay on other systems.

---

*Last updated: Phase 3.y, 24 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
