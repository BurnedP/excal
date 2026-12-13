#!/usr/bin/env bash
# Runs a command inside a headless nested mutter on the real GPU, for when the
# GNOME session is locked (a locked session withholds frame callbacks, so
# Excalidraw never paints). Nothing reaches the live desktop: the nested
# compositor has its own Wayland display, no X11 and its own D-Bus session.
#   bench/headless-mutter.sh <command> [args...]
set -euo pipefail
exec dbus-run-session -- bash -c '
  DISPLAY_NAME="excal-bench-$$"
  mutter --headless --wayland --no-x11 --wayland-display "$DISPLAY_NAME" \
    --virtual-monitor 1280x800@60 >"${TMPDIR:-/tmp}/$DISPLAY_NAME-mutter.log" 2>&1 &
  MUTTER=$!
  trap "kill $MUTTER 2>/dev/null; wait $MUTTER 2>/dev/null" EXIT
  for _ in $(seq 100); do [ -S "$XDG_RUNTIME_DIR/$DISPLAY_NAME" ] && break; sleep 0.1; done
  [ -S "$XDG_RUNTIME_DIR/$DISPLAY_NAME" ] || { echo "nested mutter did not start" >&2; exit 1; }
  unset DISPLAY
  WAYLAND_DISPLAY="$DISPLAY_NAME" "$@"
' bash "$@"
