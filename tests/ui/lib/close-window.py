"""Ask an X11 window to close, as its title bar's X and Alt+F4 do: close-window.py TITLE-PART"""
import ctypes
import sys

x = ctypes.CDLL("libX11.so.6")
Window, Atom, P = ctypes.c_ulong, ctypes.c_ulong, ctypes.c_void_p
x.XOpenDisplay.restype = P
x.XDefaultRootWindow.argtypes, x.XDefaultRootWindow.restype = [P], Window
x.XInternAtom.argtypes, x.XInternAtom.restype = [P, ctypes.c_char_p, ctypes.c_int], Atom
x.XQueryTree.argtypes = [P, Window] + [P] * 4
x.XFetchName.argtypes = [P, Window, P]
x.XGetWMProtocols.argtypes = [P, Window, P, P]
x.XSendEvent.argtypes = [P, Window, ctypes.c_int, ctypes.c_long, P]
x.XCloseDisplay.argtypes = [P]


class ClientMessage(ctypes.Structure):
    _fields_ = [("type", ctypes.c_int), ("serial", ctypes.c_ulong), ("send_event", ctypes.c_int), ("display", P),
                ("window", Window), ("message_type", Atom), ("format", ctypes.c_int), ("data", ctypes.c_long * 5)]


class Event(ctypes.Union):
    _fields_ = [("client", ClientMessage), ("pad", ctypes.c_long * 24)]


display = x.XOpenDisplay(None) or sys.exit("no X11 display")


def tree(window):
    yield window
    root, parent, children, count = Window(), Window(), ctypes.POINTER(Window)(), ctypes.c_uint()
    if x.XQueryTree(display, window, *map(ctypes.byref, (root, parent, children, count))):
        for index in range(count.value):
            yield from tree(children[index])


def matches(window):
    name, protocols, count = ctypes.c_char_p(), ctypes.POINTER(Atom)(), ctypes.c_int()
    return (x.XFetchName(display, window, ctypes.byref(name)) and sys.argv[1].encode() in (name.value or b"")
            and x.XGetWMProtocols(display, window, ctypes.byref(protocols), ctypes.byref(count)))


found = [window for window in tree(x.XDefaultRootWindow(display)) if matches(window)]
if len(found) != 1:
    names = []
    for window in tree(x.XDefaultRootWindow(display)):
        name = ctypes.c_char_p()
        if x.XFetchName(display, window, ctypes.byref(name)):
            names.append(name.value.decode(errors="replace"))
    sys.exit(f"{len(found)} windows match {sys.argv[1]!r}: {names}")
event = Event()
event.client = ClientMessage(33, 0, 1, display, found[0], x.XInternAtom(display, b"WM_PROTOCOLS", 0), 32,
                             (ctypes.c_long * 5)(x.XInternAtom(display, b"WM_DELETE_WINDOW", 0), 0, 0, 0, 0))
x.XSendEvent(display, found[0], 0, 0, ctypes.byref(event))
x.XCloseDisplay(display)
