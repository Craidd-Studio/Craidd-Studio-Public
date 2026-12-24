# sel.py read | own CLIPBOARD_TEXT PRIMARY_TEXT | empty   (real X11 selections, GTK 3)
import sys, gi
gi.require_version("Gtk", "3.0"); gi.require_version("Gdk", "3.0")
from gi.repository import Gtk, Gdk, GLib
c, p = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD), Gtk.Clipboard.get(Gdk.SELECTION_PRIMARY)
m = sys.argv[1]
if m == "read": print("CLIPBOARD=%r PRIMARY=%r" % (c.wait_for_text(), p.wait_for_text()))
elif m == "own":
    if sys.argv[2]: c.set_text(sys.argv[2], -1)
    p.set_text(sys.argv[3], -1); print("ready", flush=True); GLib.timeout_add_seconds(60, Gtk.main_quit); Gtk.main()
else:
    c.set_text("", -1); c.clear(); GLib.timeout_add(300, Gtk.main_quit); Gtk.main()
