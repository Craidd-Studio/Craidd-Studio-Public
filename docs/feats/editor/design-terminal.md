# Integrated terminal

**Phase 3.y · Linux MVP · operator review pending**

This is an optional Alpha feature. The [Linux release gate](../../roadmaps/Roadmap-v0.0.4A.md)
still requires editing, language services, build and debug evidence. The earlier
command box and external launcher proposals are separate from this feature.

## Using the terminal

Select **Terminal** in the bottom panel. **+ New** starts a shell
in the selected configuration's project directory, falling back to the default
project, workspace root or home when there is no selection. Choose **Solution root**
in the directory list before pressing **+ New** to start there instead. In File Discovery
or Solution Explorer choose **Open in Integrated Terminal** on a folder,
project or file. A file uses its parent. A missing directory produces a visible
failure so the shell never silently starts elsewhere.

Each tab has independent working directory, shell state and scrollback.
Hover its label to see the starting directory. Hiding the panel, viewing
Output, switching projects within the same solution or entering profiler
focus preserves existing sessions. A new configuration affects new tabs only.
The terminal belongs to the physical window even while viewing a linked peer.
Hiding a whole linked window would destroy its webview. Craidd therefore
refuses to park it while a session is registered. Exit its shells or hide just
the panel instead.

Use Ctrl+C for interrupt and Ctrl+Z for shell job control. Select text and use
Ctrl+Shift+C to copy and Ctrl+Shift+V to paste. If the clipboard holds no text,
or the desktop refuses to hand it over, a message says so. A middle click pastes
the selected text (the PRIMARY selection), as in other Linux terminals. If your
desktop has middle-click paste turned off, as GNOME does by default, it does
nothing. While a program such as Vim is tracking the mouse, the click goes to
that program; hold Shift to paste instead. A paste containing line breaks or control characters asks
first, and nothing reaches the shell until **Paste** is pressed. This applies
to every way of pasting. Paste at most 16,384 UTF-16 code units at a time.
While the terminal has focus, IDE shortcuts yield to terminal keys.

Closing a live tab asks first. In both questions Enter and Escape mean
Cancel. An exited tab retains its screen
and status until closed. Closing the workspace or destroying its window
ends its shells and their jobs. Cancelling the IDE exit dialog leaves them
running. Save work first. There is no reattachment across reloads or restarts.

## Appearance and controls

The style follows approved CJB Knowledge `96392948-5a1f-4230-bf9d-8058f96d748d`,
revision 1. The terminal follows the IDE palette, including light mode.
Change the terminal type size between 13, 14 (default) and 16 px in the
status strip. The selection applies to all tabs in that window. The bar cursor
respects reduced motion on startup. Green dots mark live tabs. The directory
label shows the launch location, not subsequent shell directory changes.

**Clear** clears xterm scrollback and keeps the current input line. Maximise
and Restore resize the active screen without restarting the shell. Use the
Restore button to leave full-screen terminal mode. Escape belongs to the TUI.

Bash receives an initial coloured prompt when neither PS1 nor NO_COLOR is
inherited. Green identifies the account, cyan the current directory and
blue the prompt symbol. Normal shell startup files can override this.
No dotfiles are changed. Craidd preserves command output and the ANSI codes
chosen by programs. It does not try to infer errors from uncoloured text.

## Process and data flow

The approved direction follows CJB Knowledge
`15c1dac1-64d6-4b58-9a82-b521549c7f6a`, revision 3 and the operator's
Linux MVP instructions. The PTY design draws on AgentIShip desktop at
`e6c458cf`. It uses the same portable-pty 0.9.0 API. No AgentIShip service,
command approval protocol, transcript reporting or container is involved.

1. [TerminalPanel](../../../src/components/panels/TerminalPanel.tsx) mounts
   one xterm.js instance per tab. The fit addon measures cells after layout.
   A ResizeObserver sends nonzero sizes to the PTY when the view becomes
   visible or changes size. The grid is capped at 400 columns and 200 rows.
2. [The Rust terminal module](../../../src-tauri/src/terminal.rs) takes the
   caller's Tauri window label and allocates a process-wide session ID.
   Input, resize, read, exit and close use that pair. Labels are allocated by
   the IDE. A peer cannot supply the owner's label as an argument. This uses
   the current one-webview-per-workspace model. Revisit the boundary before
   granting another webview access inside the same native window.
3. Craidd's process supervisor launches the current executable in private
   `--craidd-terminal-host` mode per session. No second installed binary
   is needed. The helper opens a native PTY, sets the working directory and
   launches an absolute executable from SHELL, then falls back to /bin/bash
   or /bin/sh. No shell command string is generated from the directory.
   TERM is xterm-256color. The shell runs with the user's privileges and
   normal environment. Only open trusted projects.
4. Control messages travel over private stdin in order. PTY output travels
   as bytes over stdout. The shell owns the controlling terminal. xterm.js
   handles UTF-8, VT sequences, cursor state, alternate screen and input.
   No second parser, grid serialization or line-oriented Output store is used.
5. The helper acts as a Linux child subreaper. After shell exit it cleans
   up adopted jobs and drains output. Closing drops the control pipe, with
   the supervisor's PID and birth-time checked tree cancellation as fallback.
   The IDE waits for the helper off the GTK thread. Reload and native
   destruction clean up by owner. Exited shells report their exit code or
   128 plus the Linux signal number.

### Confirmations

Craidd asks through [confirmAction](../../../src/lib/confirmAction.ts), not
`window.confirm`. The Tauri dialog plugin replaces `window.confirm` with a
function that returns a Promise and calls a command the plugin no longer has.
A plain `if (!confirm(...))` therefore never stopped the action and showed
nothing. Until 23 December 2026 this affected terminal paste and close, unsaved
configuration changes, LDI origin moves and reproductions, and the linked
action reset. `tests/confirmAction.test.mjs` rejects new uses.

### 24-bit colours and the page's style policy

xterm.js colours 24-bit text with an inline `style` attribute, so the embedded
page has to allow inline styles. Tauri would add a nonce to `style-src`, and
browsers then ignore `'unsafe-inline'`: that text fell back to the default
colour, while the 16 and 256-colour palettes, which use classes, still worked.
`tauri.conf.json` exempts `style-src`, and only that, from Tauri's change.
`tauri dev` sends no policy and cannot show the fault.

The trade-off is that HTML injected into the page could also style itself, for
example to cover a control with a misleading one. It still cannot run inline
scripts. Program output cannot use this: xterm.js draws it as text, never as
HTML. The options and the approval are in the
[bug record](../../bugs/29-11-2026/packaged-editor-csp.md).
`tests/ui/inline-styles.test.mjs` checks the terminal, the editor and that an
injected script stays blocked.

### Reading the clipboard

WebKitGTK refuses `execCommand("paste")` and `navigator.clipboard.readText()`,
so Ctrl+Shift+V asks the backend. `terminal_clipboard` in
[terminal.rs](../../../src-tauri/src/terminal.rs) requests the text through GTK,
which works on X11 and Wayland, without blocking the GTK thread. It gives up
after five seconds if the program that owns the text does not answer. The text
then goes through the same checks as any other paste.

Middle click needs the same route. WebKitGTK does react to it with a paste, but
the `paste` event it sends to the page is always filled from the clipboard
(`createDataTransferForClipboardEvent` in WebKit's `Editor.cpp`, read at
2.52.6). A page that handles `paste` itself, as Craidd must for its multi-line
question, can never see the PRIMARY selection. The terminal therefore cancels
that paste on `mouseup` and asks the backend for the selection.

This lets the IDE's own page read clipboard and selected text without a
browser prompt. Craidd reads them only when you paste. Code running in that page can already open
a shell, so this gives it no wider reach.

### Symbols through an input method

Many desktops send keys through IBus. WebKitGTK then reports a symbol such as
£ or € as a finished composition that never started. xterm.js 6 sent that text
twice, and AltGr could make it swallow the next Enter.
[terminalInput](../../../src/lib/terminalInput.ts) sends such text once, from
the browser's input event, and hides those events from xterm. A composition
that does start, as in Chinese or Japanese input, is still handled by xterm.
The UI harness uses a scratch home, which hides IBus, so its normal runs cannot
see this. Run `tests/ui/terminal-ibus.test.mjs` with `CRAIDD_TEST_IBUS=1` on an
X11 desktop with a UK keyboard, IBus and xdotool.

## Containment and limits

The terminal renderer shares the workspace webview. Only the PTY host and
shell have separate processes. A renderer fault can still affect the editor.
This replaces the earlier child-webview and backend-grid proposal. It avoids
a custom renderer but every byte must pass through xterm.js. No automatic
link launching, shell-controlled clipboard addon or transcript logging is
enabled. Window ownership does not sandbox a shell against the same OS user.

The frontend pulls at most 16 KiB at a time per tab. The next read waits for
the xterm.js write callback. A stalled consumer fills bounded pipes and
eventually blocks the producer. Interrupts and close use a separate control
path. Scrollback is 5,000 lines. There are up to eight tabs per window
and 32 registered sessions per IDE. These bounds do not establish a fixed
RSS ceiling. There is no memory watchdog in this MVP.

## Verification

Build from the repository root with `npm ci` and `npm run test:ui:build`.
With tauri-driver, WebKitWebDriver, Bash, Git, Vim, GDB and a Linux desktop
available, run `node --test tests/ui/terminal.test.mjs`. The harness uses
a scratch home. Inspect test-results/ui for screenshots and driver logs
on failure. To leave your own desktop, focus and clipboard alone, put
`tests/ui/headless-desktop.sh` in front of the command. It needs Mutter, and
`GDK_BACKEND=x11` selects X11 instead of Wayland. The clipboard checks in
`tests/ui/terminal-clipboard.test.mjs` run only there. Check the first failing step, remove only confirmed stale test
processes, then rerun the affected scenario.

Use foreground `yes flood` for a supervised stress test. Verify the editor
responds, hide and restore the panel, interrupt with Ctrl+C and check the
prompt returns. A detached Docker command would leave the producer outside
the terminal output path. Extended resource qualification, physical clipboard
checks across desktop environments and authenticated agent sessions remain
separate acceptance work. Windows, macOS, split panes, remote transports,
shell integration and persistent sessions are outside this scope.

---

*Last updated: Phase 3.y, 24 December 2026. Author(s): ShinkuKira21.*
*This document is a design.*
