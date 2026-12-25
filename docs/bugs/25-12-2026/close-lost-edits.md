# Closing a window or renaming a folder lost unsaved work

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

A file deleted on disk but still open counts as unsaved here, because its tab may
hold the only copy. File, Exit and hiding a window missed it too. Saving puts the
file back.

Renaming a folder left its open files at the old path. Saving one then brought
the old folder back, and the edit was missing from the renamed one. Open files
now move with their folder.

Logging out did not mention unsaved files either. Craidd now objects to it while a
file is not saved. GNOME, Cinnamon and Xfce show that in their own dialog, where
the user can still log out. Cinnamon on Mint 22.3 asked and kept the edit, but could
not name Craidd, because GTK passed no application name. Craidd now asks the session
manager itself. The name has been checked with a stand-in session manager only.

Close in the window list did nothing for another window with unsaved files, because
the question was meant for that window and never shown. The window with the list now asks.

Saving over a read-only file replaced it without a word, because a save renames a
new file over the old one. It is now refused, for project-wide rename too, and a
failed save says why.

"Open parent solution" and choosing another folder after the project's folder
disappeared also closed the open files without asking. They now ask first.

`tests/ui/unsaved-close.test.mjs` sends the window the same request as the X.

Still open:

- Saving a file that belongs to another user but that you may write to makes you
  its owner.
- Nothing is kept if Craidd crashes, is killed, or the user logs out anyway.
- The [linked windows design](../../feats/linked-windows/design-linked-session-ux.md)
  also wants the X to offer closing all linked windows. It closes only its own;
  File, Exit offers the rest.

---

*Last updated: 25 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
