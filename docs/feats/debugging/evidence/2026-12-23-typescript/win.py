import gi, os, sys
gi.require_version('Gtk','3.0'); gi.require_version('WebKit2','4.1')
from gi.repository import Gtk, WebKit2, GLib
w=Gtk.Window(); v=WebKit2.WebView(); v.get_settings().set_enable_developer_extras(True)
w.add(v); w.show_all(); v.load_uri('file://'+os.path.abspath('page.html'))
GLib.timeout_add_seconds(int(sys.argv[1]), Gtk.main_quit); Gtk.main()
