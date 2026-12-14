#!/usr/bin/env bash
# Runs a command inside a headless nested mutter on the real GPU, for when the
# GNOME session is locked (a locked session withholds frame callbacks, so
# Excalidraw never paints). Nothing reaches the live desktop: the nested
# compositor has its own Wayland display, no X11 and its own D-Bus session.
#   bench/headless-mutter.sh <command> [args...]
# Environment:
#   MON=WxH@R   virtual monitor (default 1280x800@60)
#   SCALE=N     logical monitor scale, set through gdctl (default 1). The
#               nested mutter gets its own XDG_CONFIG_HOME, so neither the
#               scale nor anything else it writes reaches the real session.
#               Mutter refuses a scale that leaves too small a logical size
#               (1280x800 at 2 fails; 2560x1600 and 2880x1800 work).
set -euo pipefail
export MON="${MON:-1280x800@60}" SCALE="${SCALE:-1}"
CONFIG_DIR="$(mktemp -d "${TMPDIR:-/tmp}/excal-bench-config-XXXXXX")"
trap 'rm -rf "${CONFIG_DIR:?}"' EXIT
export XDG_CONFIG_HOME="$CONFIG_DIR"
dbus-run-session -- bash -c '
  DISPLAY_NAME="excal-bench-$$"
  GIO_USE_VFS=local GVFS_DISABLE_FUSE=1 mutter --headless --wayland --no-x11 --wayland-display "$DISPLAY_NAME" \
    --virtual-monitor "$MON" >"${TMPDIR:-/tmp}/$DISPLAY_NAME-mutter.log" 2>&1 &
  MUTTER=$!
  trap "kill $MUTTER 2>/dev/null; wait $MUTTER 2>/dev/null" EXIT
  for _ in $(seq 100); do [ -S "$XDG_RUNTIME_DIR/$DISPLAY_NAME" ] && break; sleep 0.1; done
  [ -S "$XDG_RUNTIME_DIR/$DISPLAY_NAME" ] || { echo "nested mutter did not start" >&2; exit 1; }
  if [ "$SCALE" != "1" ]; then
    # gdctl is Python with GObject bindings; call the system interpreter in
    # case another python3 comes first on PATH.
    sleep 0.5
    /usr/bin/python3 /usr/bin/gdctl set --logical-monitor --primary --monitor Meta-0 --scale "$SCALE" >&2 ||
      { echo "mutter refused scale $SCALE for $MON (too small a logical size?)" >&2; exit 1; }
  fi
  unset DISPLAY
  WAYLAND_DISPLAY="$DISPLAY_NAME" "$@"
' bash "$@"
