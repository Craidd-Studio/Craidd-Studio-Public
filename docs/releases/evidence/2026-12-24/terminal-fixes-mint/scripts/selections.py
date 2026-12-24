"""Selections and a real mouse for the headless test desktop.

Each stdin line is JSON such as {"clipboard": "a", "primary": "b"}; null empties
a selection. {"move": [dx, dy]} moves the pointer and {"middle": true} clicks the
middle button, which WebKitWebDriver cannot: it reports the release as the left
button. Prints "ok" once done. Runs as an X11 client: Mutter shares X11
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
from gi.repository import Gdk, GLib, Gtk  # noqa: E402

# Lane copy for Mint: real X11 desktop, xdotool instead of Mutter.
import subprocess  # noqa: E402


selections = {"clipboard": Gdk.SELECTION_CLIPBOARD, "primary": Gdk.SELECTION_PRIMARY}


def on_line(source, _condition):
    line = source.readline()
    if not line:
        Gtk.main_quit()
        return False
    for name, text in json.loads(line).items():
        if name == "move":
            subprocess.run(["xdotool", "mousemove_relative", "--", *[str(round(v)) for v in text]], check=True)
            continue
        if name == "middle":
            subprocess.run(["xdotool", "click", "2"], check=True)
            continue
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
