#!/usr/bin/env bash
set -euo pipefail

readonly APP_NAME="excal"
readonly DESKTOP_ID="dev.excal.app.desktop"
readonly MIME_TYPE="application/vnd.excalidraw+json"
readonly MIME_XML_NAME="excal-mime.xml"
readonly ICON_SIZES=(48 128 256 512)

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
readonly SCRIPT_DIR REPO_ROOT

BINARY_PATH=""
BINARY_EXPLICIT=0
UNINSTALL=0
DRY_RUN=0
FORCE=0

usage() {
  cat <<'EOF'
Usage: desktop/install.sh [--binary PATH] [--force] [--uninstall] [--dry-run] [--help]

Install or uninstall user-level desktop integration for excal under XDG dirs.

Options:
  --binary PATH  Path to the excal binary (default: hosts/oxreact/dist/excal)
  --force        Allow installing when ~/.local/bin/excal already exists outside our manifest
  --uninstall    Remove files recorded in the install manifest and restore MIME default
  --dry-run      Print every action without modifying files or desktop databases
  -h, --help     Show this help message
EOF
}

log() {
  printf '%s\n' "$*"
}

warn() {
  printf 'warning: %s\n' "$*" >&2
}

die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --binary)
        [[ $# -ge 2 ]] || die "--binary requires a path argument"
        BINARY_PATH="$2"
        BINARY_EXPLICIT=1
        shift 2
        ;;
      --binary=*)
        BINARY_PATH="${1#--binary=}"
        [[ -n "$BINARY_PATH" ]] || die "--binary requires a non-empty path"
        BINARY_EXPLICIT=1
        shift
        ;;
      --uninstall)
        UNINSTALL=1
        shift
        ;;
      --dry-run)
        DRY_RUN=1
        shift
        ;;
      --force)
        FORCE=1
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        die "unknown option: $1 (run with --help for usage)"
        ;;
    esac
  done

  if [[ -z "$BINARY_PATH" ]]; then
    BINARY_PATH="$REPO_ROOT/hosts/oxreact/dist/$APP_NAME"
  fi
}

init_paths() {
  [[ -n "${HOME:-}" ]] || die "HOME is not set"

  XDG_DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
  XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
  export XDG_DATA_HOME XDG_CONFIG_HOME

  BIN_DIR="$HOME/.local/bin"
  BIN_TARGET="$BIN_DIR/$APP_NAME"
  APPS_DIR="$XDG_DATA_HOME/applications"
  DESKTOP_TARGET="$APPS_DIR/$DESKTOP_ID"
  MIME_DIR="$XDG_DATA_HOME/mime"
  MIME_PACKAGES_DIR="$MIME_DIR/packages"
  MIME_PACKAGE_TARGET="$MIME_PACKAGES_DIR/$MIME_XML_NAME"
  ICONS_ROOT="$XDG_DATA_HOME/icons/hicolor"
  STATE_DIR="$XDG_DATA_HOME/$APP_NAME"
  MANIFEST_PATH="$STATE_DIR/install-manifest.txt"
  MIMEAPPS_FILE="$XDG_CONFIG_HOME/mimeapps.list"
}

run_cmd() {
  if [[ "$DRY_RUN" -eq 1 ]]; then
    printf '[dry-run]'
    printf ' %q' "$@"
    printf '\n'
  else
    "$@"
  fi
}

read_manifest_value() {
  local key="$1"
  local line=""
  [[ -f "$MANIFEST_PATH" ]] || return 1
  while IFS= read -r line; do
    if [[ "$line" == "${key}="* ]]; then
      printf '%s\n' "${line#*=}"
      return 0
    fi
  done < "$MANIFEST_PATH"
  return 1
}

manifest_has_file() {
  local target="$1"
  local line=""
  [[ -f "$MANIFEST_PATH" ]] || return 1
  while IFS= read -r line; do
    if [[ "$line" == "file=${target}" ]]; then
      return 0
    fi
  done < "$MANIFEST_PATH"
  return 1
}

determine_previous_default() {
  local recorded=""
  if recorded="$(read_manifest_value "previous_default" 2>/dev/null)"; then
    printf '%s\n' "$recorded"
    return 0
  fi

  local current=""
  if command -v xdg-mime >/dev/null 2>&1; then
    current="$(xdg-mime query default "$MIME_TYPE" 2>/dev/null || true)"
  fi

  if [[ "$current" == "$DESKTOP_ID" ]]; then
    current=""
  fi
  printf '%s\n' "$current"
}

determine_mimeapps_existed() {
  local recorded=""
  if recorded="$(read_manifest_value "mimeapps_existed" 2>/dev/null)"; then
    printf '%s\n' "$recorded"
    return 0
  fi

  if [[ -f "$MIMEAPPS_FILE" || -L "$MIMEAPPS_FILE" ]]; then
    printf 'true\n'
  else
    printf 'false\n'
  fi
}

refresh_desktop_caches() {
  if command -v update-desktop-database >/dev/null 2>&1 && [[ -d "$APPS_DIR" || "$DRY_RUN" -eq 1 ]]; then
    run_cmd update-desktop-database "$APPS_DIR"
  fi
  if command -v update-mime-database >/dev/null 2>&1 && [[ -d "$MIME_DIR" || "$DRY_RUN" -eq 1 ]]; then
    run_cmd update-mime-database "$MIME_DIR"
  fi
  if command -v gtk-update-icon-cache >/dev/null 2>&1 && [[ -d "$ICONS_ROOT" || "$DRY_RUN" -eq 1 ]]; then
    if [[ "$DRY_RUN" -eq 1 ]]; then
      run_cmd gtk-update-icon-cache -f -t "$ICONS_ROOT"
    else
      gtk-update-icon-cache -f -t "$ICONS_ROOT" 2>/dev/null || true
    fi
  fi
}

validate_install_sources() {
  [[ -f "$SCRIPT_DIR/$DESKTOP_ID" ]] || die "missing desktop file: $SCRIPT_DIR/$DESKTOP_ID"
  [[ -f "$SCRIPT_DIR/$MIME_XML_NAME" ]] || die "missing MIME package: $SCRIPT_DIR/$MIME_XML_NAME"
  command -v xdg-mime >/dev/null 2>&1 || die "xdg-mime is required but was not found in PATH"

  if [[ ! -f "$BINARY_PATH" ]]; then
    if [[ "$DRY_RUN" -eq 1 && "$BINARY_EXPLICIT" -eq 0 ]]; then
      warn "default binary not found at $BINARY_PATH (build hosts/oxreact or pass --binary PATH before running without --dry-run)"
    else
      die "excal binary not found at: $BINARY_PATH (build hosts/oxreact or pass --binary PATH)"
    fi
  fi
}

install_icons() {
  local -n installed_ref="$1"
  local svg_src="$SCRIPT_DIR/icons/${APP_NAME}.svg"
  local svg_dir="$ICONS_ROOT/scalable/apps"
  local svg_dst="$svg_dir/${APP_NAME}.svg"

  if [[ -f "$svg_src" ]]; then
    run_cmd mkdir -p "$svg_dir"
    run_cmd install -m 0644 "$svg_src" "$svg_dst"
    installed_ref+=("$svg_dst")
  fi

  local size="" png_src="" png_dir="" png_dst=""
  for size in "${ICON_SIZES[@]}"; do
    png_src="$SCRIPT_DIR/icons/${APP_NAME}-${size}.png"
    if [[ -f "$png_src" ]]; then
      png_dir="$ICONS_ROOT/${size}x${size}/apps"
      png_dst="$png_dir/${APP_NAME}.png"
      run_cmd mkdir -p "$png_dir"
      run_cmd install -m 0644 "$png_src" "$png_dst"
      installed_ref+=("$png_dst")
    fi
  done
}

write_manifest() {
  local prev_default="$1"
  local mimeapps_existed="$2"
  shift 2
  local installed_files=("$@")

  if [[ "$DRY_RUN" -eq 1 ]]; then
    log "[dry-run] write manifest: $MANIFEST_PATH"
    return 0
  fi

  mkdir -p "$STATE_DIR"
  local tmp_manifest=""
  tmp_manifest="$(mktemp "$STATE_DIR/install-manifest.XXXXXX")"

  {
    printf '# excal user desktop install manifest (v1)\n'
    printf 'mime_type=%s\n' "$MIME_TYPE"
    printf 'desktop_id=%s\n' "$DESKTOP_ID"
    printf 'previous_default=%s\n' "$prev_default"
    printf 'mimeapps_existed=%s\n' "$mimeapps_existed"
    printf 'mime_package=%s\n' "$MIME_PACKAGE_TARGET"
    local path=""
    for path in "${installed_files[@]}"; do
      printf 'file=%s\n' "$path"
    done
  } > "$tmp_manifest"

  mv -f "$tmp_manifest" "$MANIFEST_PATH"
}

check_bin_in_path() {
  case ":${PATH:-}:" in
    *":$BIN_DIR:"*) ;;
    *)
      warn "$BIN_DIR is not in PATH; add it so 'Exec=excal -- %F' resolves in your session"
      ;;
  esac
}

BIN_TMP=""

# Remove the temp copy that install_binary made, and only that exact path.
remove_bin_tmp() {
  if [[ -n "$BIN_TMP" && "$BIN_TMP" == "$BIN_DIR/.${APP_NAME}.new."* && -f "$BIN_TMP" ]]; then
    rm -f -- "$BIN_TMP"
  fi
  BIN_TMP=""
}

# Copy the binary to a temp file in BIN_DIR, check it, then rename it onto
# BIN_TARGET. The rename is atomic, so BIN_TARGET is always either the old
# binary or the complete new one, also while a process runs from it.
install_binary() {
  if [[ "$DRY_RUN" -eq 1 ]]; then
    log "[dry-run] copy $BINARY_PATH to a temp file in $BIN_DIR, chmod 0755, check sha256, rename onto $BIN_TARGET"
    return 0
  fi
  BIN_TMP="$(mktemp "$BIN_DIR/.${APP_NAME}.new.XXXXXX")"
  trap remove_bin_tmp EXIT
  cp -- "$BINARY_PATH" "$BIN_TMP"
  chmod 0755 "$BIN_TMP"
  sync -- "$BIN_TMP"
  local want="" got=""
  want="$(sha256sum < "$BINARY_PATH")"
  got="$(sha256sum < "$BIN_TMP")"
  [[ "$want" == "$got" ]] || die "the copy of $BINARY_PATH in $BIN_DIR does not match the source (sha256)"
  mv -f -- "$BIN_TMP" "$BIN_TARGET"
  BIN_TMP=""
  trap - EXIT
  log "installed $BIN_TARGET (sha256 ${got%% *})"
}

do_install() {
  validate_install_sources

  local bin_owned=0
  if manifest_has_file "$BIN_TARGET"; then
    bin_owned=1
  fi

  if [[ ( -e "$BIN_TARGET" || -L "$BIN_TARGET" ) && "$bin_owned" -eq 0 && "$FORCE" -eq 0 ]]; then
    die "$BIN_TARGET already exists and was not installed by $APP_NAME (pass --force to overwrite)"
  fi

  local prev_default="" mimeapps_existed=""
  prev_default="$(determine_previous_default)"
  mimeapps_existed="$(determine_mimeapps_existed)"

  local installed_files=()

  run_cmd mkdir -p "$BIN_DIR" "$APPS_DIR" "$MIME_PACKAGES_DIR" "$XDG_CONFIG_HOME"

  if [[ -e "$BIN_TARGET" && -e "$BINARY_PATH" && "$BINARY_PATH" -ef "$BIN_TARGET" ]]; then
    log "binary already in place at $BIN_TARGET"
    if [[ "$bin_owned" -eq 1 ]]; then
      installed_files+=("$BIN_TARGET")
    fi
  else
    install_binary
    installed_files+=("$BIN_TARGET")
  fi

  run_cmd install -m 0644 "$SCRIPT_DIR/$DESKTOP_ID" "$DESKTOP_TARGET"
  installed_files+=("$DESKTOP_TARGET")

  install_icons installed_files

  run_cmd xdg-mime install --mode user "$SCRIPT_DIR/$MIME_XML_NAME"

  refresh_desktop_caches

  run_cmd xdg-mime default "$DESKTOP_ID" "$MIME_TYPE"

  write_manifest "$prev_default" "$mimeapps_existed" "${installed_files[@]}"

  check_bin_in_path

  if [[ "$DRY_RUN" -eq 1 ]]; then
    log "Dry run complete. No files were modified."
  else
    log "Installed $APP_NAME desktop integration (manifest: $MANIFEST_PATH)."
  fi
}

remove_mimeapps_entry() {
  local target_file="$1"
  local mime_type="$2"
  local desktop_id="$3"
  local delete_if_empty="$4"

  [[ -f "$target_file" ]] || return 0

  if [[ "$DRY_RUN" -eq 1 ]]; then
    log "[dry-run] remove $mime_type=$desktop_id from $target_file"
    return 0
  fi

  local resolved_file=""
  resolved_file="$(readlink -f "$target_file")"
  local resolved_dir=""
  resolved_dir="$(dirname -- "$resolved_file")"

  local tmp_file=""
  tmp_file="$(mktemp "$resolved_dir/.mimeapps.XXXXXX")"

  if ! awk -v key="$mime_type" -v val="$desktop_id" '
    BEGIN { FS = "=" }
    $1 == key {
      rhs = substr($0, length(key) + 2)
      n = split(rhs, items, ";")
      out = ""
      for (i = 1; i <= n; i++) {
        if (items[i] != "" && items[i] != val) {
          out = (out == "" ? items[i] : out ";" items[i])
        }
      }
      if (out != "") {
        print key "=" out
      }
      next
    }
    { print }
  ' "$resolved_file" > "$tmp_file"; then
    rm -f "$tmp_file"
    return 1
  fi

  if [[ "$delete_if_empty" == "true" && ! -L "$target_file" ]] && ! grep -q '=' "$tmp_file"; then
    rm -f "$tmp_file" "$target_file"
  else
    if ! cat "$tmp_file" > "$resolved_file"; then
      rm -f "$tmp_file"
      return 1
    fi
    rm -f "$tmp_file"
  fi
}

cleanup_empty_dirs() {
  local dirs=(
    "$STATE_DIR"
    "$ICONS_ROOT/scalable/apps"
    "$ICONS_ROOT/scalable"
    "$ICONS_ROOT/48x48/apps"
    "$ICONS_ROOT/48x48"
    "$ICONS_ROOT/128x128/apps"
    "$ICONS_ROOT/128x128"
    "$ICONS_ROOT/256x256/apps"
    "$ICONS_ROOT/256x256"
    "$ICONS_ROOT/512x512/apps"
    "$ICONS_ROOT/512x512"
    "$ICONS_ROOT"
  )
  local dir=""
  for dir in "${dirs[@]}"; do
    if [[ -d "$dir" ]]; then
      if [[ "$DRY_RUN" -eq 1 ]]; then
        log "[dry-run] rmdir (if empty): $dir"
      else
        rmdir "$dir" 2>/dev/null || true
      fi
    fi
  done
}

restore_mime_default() {
  local mime_type="$1"
  local desktop_id="$2"
  local prev_default="$3"
  local mimeapps_existed="$4"

  if [[ -n "$prev_default" ]]; then
    if command -v xdg-mime >/dev/null 2>&1; then
      run_cmd xdg-mime default "$prev_default" "$mime_type"
    else
      warn "xdg-mime not found; cannot restore default handler $prev_default for $mime_type"
    fi
    return 0
  fi

  local delete_if_empty="false"
  if [[ "$mimeapps_existed" == "false" ]]; then
    delete_if_empty="true"
  fi
  remove_mimeapps_entry "$MIMEAPPS_FILE" "$mime_type" "$desktop_id" "$delete_if_empty"
  remove_mimeapps_entry "$APPS_DIR/mimeapps.list" "$mime_type" "$desktop_id" "false"
}

do_uninstall() {
  if [[ ! -f "$MANIFEST_PATH" ]]; then
    log "No install manifest found at $MANIFEST_PATH; nothing to uninstall."
    return 0
  fi

  local mime_type="$MIME_TYPE"
  local desktop_id="$DESKTOP_ID"
  local prev_default=""
  local mimeapps_existed="true"
  local mime_package=""
  local files_to_remove=()

  local line=""
  while IFS= read -r line; do
    [[ -z "$line" || "$line" == \#* ]] && continue
    case "$line" in
      mime_type=*) mime_type="${line#*=}" ;;
      desktop_id=*) desktop_id="${line#*=}" ;;
      previous_default=*) prev_default="${line#*=}" ;;
      mimeapps_existed=*) mimeapps_existed="${line#*=}" ;;
      mime_package=*) mime_package="${line#*=}" ;;
      file=*) files_to_remove+=("${line#*=}") ;;
    esac
  done < "$MANIFEST_PATH"

  local path=""
  for path in "${files_to_remove[@]}"; do
    if [[ -e "$path" || -L "$path" ]]; then
      run_cmd rm -f "$path"
    fi
  done

  if [[ -n "$mime_package" && -f "$mime_package" ]]; then
    if command -v xdg-mime >/dev/null 2>&1; then
      run_cmd xdg-mime uninstall --mode user "$mime_package"
    fi
    if [[ "$DRY_RUN" -eq 0 && -f "$mime_package" ]]; then
      rm -f "$mime_package"
    fi
  fi

  restore_mime_default "$mime_type" "$desktop_id" "$prev_default" "$mimeapps_existed"

  refresh_desktop_caches

  run_cmd rm -f "$MANIFEST_PATH"
  cleanup_empty_dirs

  if [[ "$DRY_RUN" -eq 1 ]]; then
    log "Dry run complete. No files were removed."
  else
    log "Uninstalled $APP_NAME desktop integration."
  fi
}

main() {
  parse_args "$@"
  init_paths

  if [[ "$UNINSTALL" -eq 1 ]]; then
    do_uninstall
  else
    do_install
  fi
}

main "$@"
