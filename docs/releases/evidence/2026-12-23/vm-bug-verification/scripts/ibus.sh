#!/bin/bash
# private D-Bus session and ibus-daemon; nothing touches the desktop's own IBus
[ -n "$GB" ] || exec node "$1"
export HOME=$(mktemp -d /tmp/craidd-ibus.XXXX) CARGO_HOME=$HOME/.cargo RUSTUP_HOME=$HOME/.rustup XDG_CONFIG_HOME= 
export XDG_CONFIG_HOME=$HOME/.config
exec dbus-run-session -- bash -c 'ibus-daemon -x -r >/dev/null 2>&1 & sleep 2; export IBUS_ADDRESS=$(ibus address); echo "ibus $IBUS_ADDRESS engine $(ibus engine 2>&1)"; node "$0"; ibus exit' "$1"
