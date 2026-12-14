# excal Tauri 2 host

Desktop shell for `excal` built on Tauri 2 and the system WebKitGTK (`webkit2gtk-4.1`). File IO, atomic saves, conflict checks, and directory watching run through `crates/excal-core`.

Each window runs in its own OS process. Opening another file or a new window spawns a detached copy of the current executable with the target path on the command line, so a WebKit crash in one diagram does not affect any other open window.

## Prerequisites (Linux / Arch)

System libraries required by Tauri 2 on Linux:

- `webkit2gtk-4.1`
- `gtk3`
- `librsvg`
- `libsoup3`
- Rust toolchain (Cargo 1.99+, Edition 2021) and Node.js / npm for `app/`

## Build

1. Build the frontend bundle first so `app/dist/` exists:

```bash
cd app
npm install
npm run build
```

2. Build the Tauri host from the repository root:

```bash
# Release binary (embeds app/dist via the default `custom-protocol` feature)
cargo build --release -p excal-tauri

# Debug binary (also embeds app/dist)
cargo build -p excal-tauri
```

If you have `cargo-tauri` installed, `cargo tauri build --no-bundle` from `hosts/tauri/` also works.

## Run

```bash
# Open a specific file (relative paths resolve against the current working directory)
./target/release/excal-tauri path/to/diagram.excalidraw

# Open an empty untitled window
./target/release/excal-tauri

# Print timing and watch/close diagnostics to stderr
EXCAL_DEBUG=1 ./target/release/excal-tauri path/to/diagram.excalidraw
```

## Development with Vite

Disable the `custom-protocol` feature so Tauri attaches to the Vite dev server at `http://localhost:5173`:

```bash
# Terminal 1
cd app && npm run dev

# Terminal 2
cargo run -p excal-tauri --no-default-features -- path/to/diagram.excalidraw
```

## NVIDIA + Wayland note

WebKitGTK's DMA-BUF renderer often draws a blank window on NVIDIA proprietary drivers under Wayland. On Linux, `hosts/tauri/src/main.rs` sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` before Tauri starts when the NVIDIA kernel driver is loaded (`/proc/driver/nvidia/version` or `/sys/module/nvidia` exists) and the variable is not already set (`src/webkit_env.rs`). Other GPUs keep the DMA-BUF renderer: on Intel Iris Xe at scale 2 turning it off makes pointer-to-frame about 6 times slower (`docs/zenbook-tauri.md`). An explicit `WEBKIT_DISABLE_DMABUF_RENDERER=0` or `=1` in the environment always wins.

## Window app_id (dock icon)

GNOME pairs a window with its launcher by the Wayland app_id, which must equal `dev.excal.app` (the `.desktop` file ID and its `StartupWMClass`). GTK takes the app_id from the GLib program name, which defaults to the executable's file name (`excal`, `excal-tauri`). `main.rs` sets the program name to the bundle identifier from `tauri.conf.json` before GTK starts (`src/app_id.rs`). Tauri's own `app.enableGTKAppId` would do the same but also registers the app on D-Bus as a single instance, which breaks one process per file.

## Offline CSP

`tauri.conf.json` sets a Content Security Policy restricted to `'self'` (plus `data:` and `blob:` for Excalidraw's local image/clipboard handling and `'unsafe-inline'` for React inline styles). Remote network origins are blocked by construction.

## Bench build

The bench scripts in `hosts/oxreact/bench/` (`draw-rects.mjs tauri`, `panzoom.mjs tauri`) need the page to expose `window.__excalBench`, which only the bench web build has. Embed that build instead of `app/dist` through `TAURI_CONFIG`, and copy the binary aside before the next normal build overwrites it:

```bash
(cd hosts/oxreact && node bench/build-bench-web.mjs)      # -> hosts/oxreact/web-bench
TAURI_CONFIG='{"build":{"frontendDist":"../oxreact/web-bench"}}' cargo build --release -p excal-tauri
cp target/release/excal-tauri /tmp/excal-tauri-bench
cargo build --release -p excal-tauri                      # back to app/dist
```

WebKitWebDriver starts the binary itself and attaches to its webview (`TAURI_WEBVIEW_AUTOMATION=true`, set by the scripts). Run them inside `hosts/oxreact/bench/headless-mutter.sh`. Method and results: `docs/zenbook-tauri.md`.

## Tests and checks

```bash
cargo test -p excal-core -p excal-tauri
cargo clippy --all-targets -- -D warnings
cd app && npx vitest run src/host/tauri.test.ts
```
