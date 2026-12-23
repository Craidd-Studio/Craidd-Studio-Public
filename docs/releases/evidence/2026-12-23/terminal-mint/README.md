# Integrated terminal on Linux Mint 22.3 (native X11), 23 December 2026

**Roadmap track:** Linux MVP, optional integrated terminal.
**Status:** FAIL. The terminal core is solid, but six defects were found (T1–T6). Nothing was repaired. No release sign-off.

CJB job `6fbac764-ebb5-44e8-8402-86c9a39a985c`. The feature is described in
[design-terminal.md](../../../../feats/editor/design-terminal.md). The Fedora
companion job (`5d22fec2-2946-4d83-a214-a40a6cb5a2d7`) had not started, so
the comparison is left to whoever finishes it.

## What was tested

| Item | Value |
| --- | --- |
| Source | `0d04535fe91c90eceab0e416382fcea0193306bd` (local master and `feat/integrated-console`) |
| Debug build | `npm run test:ui:build`, SHA-256 `20728d10…0445` |
| Package | `Craidd Studio_0.1.0_amd64.deb`, 9,882,654 bytes, SHA-256 `67d02b1f…b207`, installed with `dpkg -i`; `/usr/bin/craidd-studio` compared byte for byte with the package |
| Guest | VirtualBox, 4 vCPU, 8 GB, 3D off, 1280×800; Mint 22.3, kernel 7.0.0-43, Cinnamon 6.6.4, WebKitGTK 2.52.6, UK keyboard, IBus running (Mint's default) |
| Base | Snapshot `harness-ready`, plus `git` 2.43.0 and `vim` 9.1 installed with the operator's OK |

**Proof of native X11.** `XDG_SESSION_TYPE=x11`, `loginctl` reports
`Type=x11`, `Xorg :0` is running and there is no Xwayland process. `xprop`
gives `WM_CLASS "craidd-studio"` with Craidd's PID, and `xlsclients` lists it.

## Results

"Debug" and ".deb" are the two builds above, both from `0d04535`.

| Check | Debug | .deb | Notes |
| --- | --- | --- | --- |
| `terminal.test.mjs`, unmodified | FAIL, 2 of 4 | not applicable | See [Automated tests](#automated-tests). Both failures are assumptions in the test |
| Open from the panel | PASS | PASS | |
| Open from File Discovery | PASS (harness) | PASS | Shell folder read from `/proc` |
| Open from Solution Explorer | FAIL | FAIL | [T2](#t2) |
| Prompt | PASS | PASS | Mint's own coloured prompt, not Craidd's ([O1](#observations)) |
| 16 and 256 colours, bold, italic, underline, strike, inverse | PASS | PASS (red and one 256-colour value only) | |
| 24-bit colour | FAIL | FAIL | [T4](#t4) |
| Font sizes, light and dark | PASS (harness) | NOT RUN | 14 to 16 px, dark and light palettes |
| UK symbols | FAIL | FAIL | [T3](#t3) |
| Ctrl+C, Ctrl+Z, `jobs`, `fg` | PASS | NOT RUN | Exit status 130; stopped job resumed and interrupted |
| Vim, GDB | PASS | NOT RUN | File saved from Vim; `print 6*7` gives 42 |
| Resize, maximise, restore | PASS | NOT RUN | `stty size` 7×74, then 33×148, then 7×74 |
| Hide and show the panel | PASS | NOT RUN | Shell and its variables survive (harness; toggled by hand too) |
| Several tabs | PASS | PASS | Independent shells |
| Close-tab confirmation | FAIL | NOT RUN | [T1](#t1) |
| Exit confirmation | PASS | PASS | File → Exit → This Application asks; Cancel keeps shells (harness). See [O2](#observations) for Alt+F4 |
| Copy out: Ctrl+Shift+C, and selection with middle click | PASS | NOT RUN | Received by xed |
| Paste in: Ctrl+Shift+V | FAIL | FAIL | [T5](#t5) |
| Paste in: Shift+Insert | PASS | NOT RUN | Text arrives; see T1 for the missing warning |
| Multi-line paste confirmation | FAIL | NOT RUN | [T1](#t1) |
| Middle click into the terminal | FAIL | NOT RUN | [T6](#t6) |
| Clipboard access refused | PASS (record) | PASS (record) | Refused every time; Craidd opens a "Paste terminal input" box |
| Flood, 60 s | PASS | NOT RUN | Below |
| Leftover processes | PASS | PASS | None after closing the window or killing the app |

**Flood.** `yes flood` in the foreground for 60 s, sampled every 10 s from
outside the terminal. The terminal helper stayed at 43 MB throughout, the
main process at 218 MB, and the WebKit process went from 513 to 599 MB and
levelled off. The File menu still opened during the flood. Ctrl+C ended
`yes` in 17 ms and the prompt accepted the next command.

| Flood, File menu open | After Ctrl+C | Vim | GDB, maximised |
| --- | --- | --- | --- |
| ![Flood](images/flood-menu.png) | ![After](images/flood-after.png) | ![Vim](images/vim.png) | ![GDB](images/gdb-maximised.png) |

| Colours | Dark | Light | Exit dialog |
| --- | --- | --- | --- |
| ![Colours](images/colours.png) | ![Dark](images/theme-dark.png) | ![Light](images/theme-light.png) | ![Exit](images/exit-dialog.png) |

## How it was run

Hand checks used real X11 input from `xdotool` on the live desktop, with
the normal home folder and `workspaces/mt-lab` from a clone of `0d04535` at
`/build/cs`. T3 was also repeated with VirtualBox keyboard scancodes, which
bypass `xdotool`. Each paste used commands that create marker files, so
"ran" and "did not run" were read from disk. The X11 selections were read
directly before each middle click.

### Automated tests

`node --test tests/ui/terminal.test.mjs`, Node 24.22.3, on the real display.

| Run | Interactive | Clean-up | Explorer, Unicode, job control | Theme and prompt |
| --- | --- | --- | --- | --- |
| Unmodified, from the shared worktree | FAIL at resize | PASS | PASS | FAIL at coloured prompt |
| Unmodified, from `/build/cs` | FAIL at Vim | FAIL, tauri-driver did not start | PASS | FAIL at coloured prompt |
| Lane copy with two waits changed | PASS | PASS 3 of 3 (unmodified) | not repeated | PASS |

- **Resize:** the worktree's long path fills the whole 4-row terminal, so the output being waited for scrolls away.
- **Vim:** Vim opened, but its welcome text does not fit in a 4-row terminal. The lane copy waits for Vim's `~` lines.
- **Coloured prompt:** Mint replaces Craidd's prompt ([O1](#observations)). The lane copy waits for the folder name.
- **Driver:** happened once and was not reproduced. The harness left that `tauri-driver` running, which kept the test process open.

## Defects

### T1

**Confirmations never appear, so multi-line pastes and live tabs are not protected.** High.

- **Seen:** a two-line paste with Shift+Insert, and one through the fallback box, went in with no warning. In `sh`, the first pasted command **ran immediately**. Bash held the lines only because of its own bracketed-paste protection. Closing a tab with a live shell did not ask either.
- **Why:** `TerminalPanel.tsx` lines 82 and 199 use `!confirm(...)`. `tauri-plugin-dialog` 2.7.3 replaces `window.confirm` with an `async` function, so the result is a Promise and never counts as "no". The command it calls, `plugin:dialog|confirm`, does not exist in that version, so no dialog is shown.
- **Host:** yes, expected: same code and plugin. Not run there.

| Two lines pasted, no warning | Ran in `sh` | Live tab closed, no question |
| --- | --- | --- |
| ![Paste](images/multiline-paste-no-warning.png) | ![sh](images/paste-ran-in-sh.png) | ![Close](images/close-tab-no-prompt.png) |

### T2

**Solution Explorer acts on the wrong project when two names differ only in punctuation.** High, and not limited to the terminal.

- **Seen:** in mt-lab, "Open in Integrated Terminal" on **C++ MT Console** opens `CSharpConsole`. **Delete Project** on the C++ project opens "Delete project — C# MT Console". That was not confirmed; nothing was deleted. File Discovery opens the right folder.
- **Why:** project IDs are the name with punctuation removed (`src-tauri/src/commands/solution.rs:400`), so "C# MT Console" and "C++ MT Console" are both `CMTConsole`, and lookups by ID return the first. Other actions in that menu use the same lookup.
- **Host:** yes, expected: the ID does not depend on the system. Not run there.

| Menu on the C++ project | Terminal opens in C# | Delete targets C# |
| --- | --- | --- |
| ![Menu](images/explorer-cpp-menu.png) | ![Terminal](images/explorer-opens-csharp.png) | ![Delete](images/delete-targets-csharp.png) |

### T3

**With IBus, symbols such as £, € and ¬ are repeated, and Enter can be lost.** High for UK and European users.

- **Seen:** typing `££` gives `£££` and `€€` gives `€€€`. Enter straight after `€` was dropped in several runs. It happens at human typing speed and with VirtualBox scancodes. Mint's own terminal received the same keys correctly.
- **Why:** it needs IBus, which Mint runs by default. With `GTK_IM_MODULE=gtk-im-context-simple` the same keys arrive exactly. The repeats look like xterm.js resending text still in its hidden input box when keys come through an input method; that part was not traced.
- **Host:** not checked. Likely if GNOME there uses IBus. Quick test: type `££` in Craidd's terminal.

![Repeated symbols](images/uk-symbols-repeat.png)

### T4

**24-bit colours are lost.** Medium. This is the Debian lane's F1 reaching the terminal.

- **Seen:** text in 24-bit colour, foreground or background, shows in the default colour. The 16 and 256-colour palettes are fine.
- **Why:** xterm.js sets these with an inline `style` attribute. The page's policy carries a nonce, which makes browsers ignore `'unsafe-inline'`. The browser reported `style-src-attr` violations, and the element kept `color:#ff8000` while showing `rgb(228, 233, 241)`.
- **Host:** yes, expected in any embedded build. `tauri dev` sends no policy, so it would look correct there.

![Truecolour lost](images/truecolour-lost.png)

### T5

**Ctrl+Shift+V does not paste.** Medium.

- **Seen:** every press opens a small "Paste terminal input" box titled "JavaScript - tauri://localhost". Pasting into that box and pressing OK works.
- **Why:** WebKitGTK refuses both `execCommand("paste")` and `navigator.clipboard.readText()`, so the code always uses its fallback. The design warns access may be restricted; here it always is.
- **Host:** not checked.

![Fallback box](images/paste-fallback-box.png)

### T6

**Middle click pastes the clipboard, not the selected text.** Medium.

- **Seen:** with the selection holding `#PRIM1` and the clipboard holding `clip1`, a middle click typed `clip1`. X11 users expect the selection. It would also skip the multi-line warning, because of T1.
- **Why:** not traced.
- **Host:** not checked.

![Middle click](images/middle-click-pastes-clipboard.png)

## Observations

- **O1. Craidd's coloured prompt never shows on Mint.** Mint's `/etc/bash.bashrc` always sets its own prompt, while Arch's replaces only Bash's built-in default. The design allows this. With a normal home folder Mint's prompt is coloured anyway; without a `~/.bashrc` it is plain ([screenshot](images/harness-uncoloured-prompt.png)).
- **O2. Alt+F4 closes a window with live shells without asking.** The shells are ended cleanly. The design says closing a window ends its shells, but not whether it should ask. The File → Exit dialog asks, but does not mention running terminals.
- **O3.** Escape does not close the Delete Project dialog.

---

*Last updated: Phase 3.y, 23 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
