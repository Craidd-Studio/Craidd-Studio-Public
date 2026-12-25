# Closing a window threw away unsaved files

**Roadmap track:** Wider Linux IDE release gate.
**Status:** Found in the release candidate `c4ca43f` on Linux Mint 22.3, and
older than it. Fixed and tested on the Arch host. Not yet tried in the VMs.

The title bar's X and Alt+F4 closed a window at once, without asking about its
unsaved files. File, Exit did ask. The code that asked for the X was still there,
but the backend no longer sent it the event.

A window with a project open now has to agree before the desktop may close it
(`src-tauri/src/commands/close_guard.rs`). Its page looks at its own files at that
moment, because the backend hears of typing only after a pause. Without unsaved
files it closes at once, as before. Otherwise it asks: Cancel, Don't Save, or Save.

If the page does not answer for 3 seconds, closing again closes the window, so a
page that hangs cannot keep it open. Unsaved work is lost then.

"Open parent solution" and choosing another folder after the project's folder
disappeared also closed the open files without asking. They now ask first.

`tests/ui/unsaved-close.test.mjs` sends the window the same request as the X.

Still open:

- Nothing is kept if Craidd crashes, is killed, or the desktop session ends.
- The [linked windows design](../../feats/linked-windows/design-linked-session-ux.md)
  also wants the X to offer closing all linked windows. It closes only its own;
  File, Exit offers the rest.

---

*Last updated: 25 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
