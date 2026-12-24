"""Own the CLIPBOARD and PRIMARY selections of the headless test desktop.

Each stdin line is JSON such as {"clipboard": "a", "primary": "b"}; null empties
a selection. Prints "ok" once it is set. Runs as an X11 client: Mutter shares X11
selections with Wayland clients, and X11 can set them without keyboard focus.
"""
import json
import os
import sys

if os.environ.get("CRAIDD_HEADLESS_DESKTOP") != "1":
    sys.exit("Run through tests/ui/headless-desktop.sh: this would replace your clipboard")
os.environ["GDK_BACKEND"] = "x11"
import gi  # noqa: E402

gi.require_version("Gdk", "3.0")
gi.require_version("Gtk", "3.0")
from gi.repository import Gdk, Gio, GLib, Gtk  # noqa: E402

# Wayland clients only get the clipboard while a seat with a keyboard focuses
# them. A headless desktop has no devices until something sends a key.
bus = Gio.bus_get_sync(Gio.BusType.SESSION)
MUTTER = "org.gnome.Mutter.RemoteDesktop"


def call(path, interface, method, args=None):
    return bus.call_sync(MUTTER, path, interface, method, args, None, 0, 5000, None)


session = call("/org/gnome/Mutter/RemoteDesktop", MUTTER, "CreateSession")[0]
call(session, MUTTER + ".Session", "Start")
for pressed in (True, False):
    call(session, MUTTER + ".Session", "NotifyKeyboardKeycode", GLib.Variant("(ub)", (42, pressed)))

selections = {"clipboard": Gdk.SELECTION_CLIPBOARD, "primary": Gdk.SELECTION_PRIMARY}


def on_line(source, _condition):
    line = source.readline()
    if not line:
        Gtk.main_quit()
        return False
    for name, text in json.loads(line).items():
        board = Gtk.Clipboard.get(selections[name])
        if text is None:
            board.set_text("", -1)
            board.clear()
        else:
            board.set_text(text, -1)
    Gdk.Display.get_default().sync()
    print("ok", flush=True)
    return True


GLib.io_add_watch(sys.stdin, GLib.IO_IN | GLib.IO_HUP, on_line)
print("ok", flush=True)
Gtk.main()
