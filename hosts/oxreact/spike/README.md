# Oxreact feasibility spike

A minimal app that runs upstream Excalidraw (`0.18.0-0d9da45`, the master
snapshot excalidraw.com runs; the first commit of this spike used `0.18.1`)
under Oxreact (V8 + wgpu/Vello, no
WebView), loads the `.excalidraw` file given on the command line, saves it
through a Rust native module, and reloads it when another program rewrites
it. Results are in `docs/oxreact-findings.md`. This is throwaway code that
answers questions. The real host goes in `hosts/oxreact/`.

## Layout

```
src/                 React app: App.tsx (editor + shortcuts), doc.ts (load/save), native.ts (bridge), probes.ts
native/              Native module crate `excal` (open, save, watch, dialogs, windows, argv, close hook)
core-stub/           Stand-in for crates/excal-core with the same API, linked by path
bench/               measure.mjs (startup, RSS), harness.mjs + drive.mjs + draw.mjs (test-control checks),
                     system-probes.sh (real clipboard and dialog), gen-synthetic.mjs (screenshot scene)
evidence/            Logs, results and a screenshot of a synthetic scene
oxreact.config.ts    Real config: native module + file association (turns on single instance and argv)
oxreact.dev-web.config.ts   `oxreact dev` without the native module, on the prebuilt runtime
```

## Requirements (athens)

- Node 25.5 works with `@oxreact/cli` 0.6.1 (it asks for >= 22.18).
- System cargo 1.99, no rustup. The CLI asks rustup for toolchain 1.98.1 through
  `RUSTUP_TOOLCHAIN`; without rustup the system cargo builds it fine.
- clang, pkg-config, fontconfig headers, a Vulkan driver.
- About 3 GB of disk for `target/oxreact-runtime` (dist profile) and 1.5 GB
  for the extracted runtime source in `~/.cache/oxreact/runtime-source/0.6.1`.

## Commands

```sh
cd hosts/oxreact/spike
npm ci

# Built app with the native module. The first run downloads the runtime
# source and compiles the engine (5 to 6 minutes on athens, 8 jobs).
CARGO_BUILD_JOBS=8 npx oxreact build
./dist/excal-spike -- /abs/path/drawing.excalidraw    # the `--` is required

# Live reload without the native module (no Rust build; files do not load).
node scripts/copy-fonts.mjs
npx oxreact dev --config oxreact.dev-web.config.ts --port 0

# Developer-hooks build for the test-control checks (reuses the runtime).
npx oxreact build --developer-hooks --skip-app-build --no-installer --out /tmp/excal-spike-hooks

# Checks and measurements
node bench/gen-synthetic.mjs /tmp/synthetic.excalidraw 60
cp /tmp/synthetic.excalidraw /tmp/scene.excalidraw
node bench/drive.mjs /tmp/excal-spike-hooks /tmp/scene.excalidraw /tmp/evidence
cp /tmp/synthetic.excalidraw /tmp/draw.excalidraw
node bench/draw.mjs /tmp/excal-spike-hooks /tmp/draw.excalidraw /tmp/evidence
bench/system-probes.sh ./dist/excal-spike /tmp/synthetic.excalidraw /tmp/evidence
F=/home/agustin/Projects/excal/bench/fixtures/synthetic-663.excalidraw
node bench/measure.mjs startup ./dist/excal-spike $F 3
node bench/measure.mjs multi   ./dist/excal-spike $F 3
```

`system-probes.sh` overwrites the system clipboard for a few seconds and puts
the previous text back at the end. It also opens a real file dialog for 6
seconds.

## Gotchas found here

- Without `--`, the first operand is taken as the pack to run, not as a file.
  The `.desktop` entry must be `Exec=excal -- %F`.
- argv reaches the page only when `shell.fileAssociations` (or
  `singleInstance`) is set. Otherwise any operand aborts the launch with
  "this app does not handle desktop launches". With it, the app is single
  instance: a second launch is forwarded to the running process, and
  `Module::on_second_launch` opens a window for it.
- Excalidraw needs `handleKeyboardGlobally`, or tool keys (T, R, ...) are
  ignored until the canvas has focus. This is the same in a browser.
- `frame.waitIdle` never returns while Excalidraw is on screen under
  test-control; the driver waits for `frame.nextPresented` instead.
- `0.18.0-0d9da45` renamed the `excalidrawAPI` prop to `onExcalidrawAPI`, and
  `scrollToContent` is gone from the imperative API.
- Oxreact turns any clipboard type that does not start with `text/` into a
  File item on paste. Excalidraw master copies its own
  `application/vnd.excalidraw.clipboard+json` type, so an in-memory round trip
  pastes nothing. The system clipboard keeps only text/plain, text/html and
  image/png, so a real Ctrl+C / Ctrl+V goes through text/plain and works.
- The repo root has a Cargo workspace for `crates/`. The native crate carries
  an empty `[workspace]` table so `cargo check` works on its own.
- Excalidraw's fonts must ship inside the pack (`scripts/copy-fonts.mjs`) and
  `window.EXCALIDRAW_ASSET_PATH = "/"` must be set before the package loads.
