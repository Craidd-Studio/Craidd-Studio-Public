#!/bin/bash
# Run a command on a private Xwayland display inside headless weston; stops only what it started.
S=craidd-rel-$$; D=$(mktemp -d /tmp/crh.XXXX)
weston --backend=headless --renderer=pixman --xwayland --width=1920 --height=1080 --socket=$S --idle-time=0 --log=$D/weston.log >/dev/null 2>&1 & W=$!
trap 'kill $W 2>/dev/null; wait $W 2>/dev/null' EXIT
for i in $(seq 50); do DISP=$(grep -oE 'listening on display :[0-9]+' $D/weston.log 2>/dev/null | grep -oE ':[0-9]+'); [ -n "$DISP" ] && break; sleep 0.1; done
[ -z "$DISP" ] && { cat $D/weston.log; exit 97; }
echo "display $DISP log $D/weston.log" >&2
env -u WAYLAND_DISPLAY DISPLAY=$DISP GDK_BACKEND=x11 "$@"
