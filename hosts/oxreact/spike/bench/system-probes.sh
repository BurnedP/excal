#!/usr/bin/env bash
# Real system clipboard and file dialog checks for the built spike (no
# test-control, so the runtime uses arboard and the XDG portal, not fakes).
# Saves and restores the current text clipboard around the run. wl-copy
# forks a clipboard owner, so its output is detached from this script.
#   bench/system-probes.sh <binary> <scene.excalidraw> <out-dir>
set -u
BIN=${1:?binary}; SCENE=${2:?scene}; OUT=${3:?out-dir}
mkdir -p "$OUT"
LOG="$OUT/system-probes.log"; : > "$LOG"
SAVED=$(mktemp); wl-paste --no-newline > "$SAVED" 2>/dev/null || true

run_app() { # run_app <seconds> <extra operands...>
  local secs=$1; shift
  OXREACT_CONSOLE=1 timeout "$secs" "$BIN" -- "$SCENE" "$@" 2>&1 | grep -E "EXCAL (probe|ready)" | cut -c1-300 >> "$LOG"
}

echo "== page reads text that wl-copy put on the system clipboard" >> "$LOG"
wl-copy "excal-probe-from-wl-copy" >/dev/null 2>&1
run_app 6 --probe-clipboard-read

echo "== page writes text, wl-paste reads it" >> "$LOG"
wl-copy "before" >/dev/null 2>&1
run_app 6 --probe-clipboard-write=excal-probe-from-page
echo "wl-paste after page write: $(wl-paste --no-newline 2>&1)" >> "$LOG"

echo "== page reads an image that wl-copy put on the system clipboard" >> "$LOG"
printf '%s' "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAGUlEQVR4nGP4z8DwnxLMMGrAqAGjBgwXAwAwxP4QHCfkAAAAAABJRU5ErkJggg==" \
  | base64 -d | wl-copy --type image/png >/dev/null 2>&1
run_app 6 --probe-image-read

echo "== native open dialog goes through the XDG portal" >> "$LOG"
dbus-monitor --session "interface='org.freedesktop.portal.FileChooser'" > "$OUT/portal.txt" 2>&1 &
MON=$!
sleep 0.5
run_app 6 --probe-dialog-open
kill "$MON" 2>/dev/null
grep -E "member=OpenFile|string \"Open drawing\"|string \"Excalidraw\"" "$OUT/portal.txt" | sed 's/serial=[0-9]* //; s/sender=[^ ]* //' >> "$LOG"

wl-copy < "$SAVED" >/dev/null 2>&1; rm -f "$SAVED" "$OUT/portal.txt"
cat "$LOG"
