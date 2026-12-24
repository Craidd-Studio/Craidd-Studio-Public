#!/bin/sh
# Run a command on a private headless Mutter desktop (Wayland and Xwayland), with
# its own D-Bus, clipboard and focus, so UI tests leave the real desktop alone.
#   tests/ui/headless-desktop.sh node --test tests/ui/terminal.test.mjs
# Set GDK_BACKEND=x11 to run the app as an X11 client. The default is Wayland.
[ $# -gt 0 ] || { echo "usage: $0 COMMAND [ARGUMENT…]" >&2; exit 2; }
runtime=$(mktemp -d "${TMPDIR:-/tmp}/craidd-ui.XXXXXX") || exit 1
trap 'rm -rf "$runtime"' EXIT
env -u DISPLAY -u WAYLAND_DISPLAY -u XAUTHORITY -u DBUS_SESSION_BUS_ADDRESS \
  XDG_RUNTIME_DIR="$runtime" XDG_SESSION_TYPE=wayland GDK_BACKEND="${GDK_BACKEND:-wayland}" \
  GSETTINGS_BACKEND=memory GVFS_DISABLE_FUSE=1 GIO_USE_VFS=local CRAIDD_HEADLESS_DESKTOP=1 \
  dbus-run-session -- mutter --headless --virtual-monitor "${CRAIDD_DESKTOP_SIZE:-1280x800}" \
  --wayland-display craidd-ui -- "$@"
