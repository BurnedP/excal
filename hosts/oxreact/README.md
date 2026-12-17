# excal on Oxreact (primary host)

Runs the shared frontend in `app/` on Oxreact (V8 + wgpu/Vello, no WebView)
with a native Rust module, `excal`, built on `crates/excal-core`. One
process, many windows: each window is its own document. The feasibility
spike in `spike/` stays as reference; its findings are in
`docs/oxreact-findings.md`.

## Layout

```
oxreact.config.ts   name `excal`, .excalidraw association (single instance + argv), native module
package.json        build scripts; @oxreact/cli pinned to 0.6.1 exactly
native/             Rust crate `excal-oxreact-native`, module `excal`
  src/lib.rs        commands: open, save, watch, unwatch, pick_open, pick_save,
                    open_window, scratch_path, close_ready, watch_id
  src/windows.rs    open-or-focus, second launch, startup claim, close handshake
  src/registry.rs   per-window slot: handle, document held, its one Watcher
  src/paths.rs      document key, window label, page URL
  src/scratch.rs    scratch paths (XDG data dir, Application Support, %LOCALAPPDATA%)
bench/              test-control harness, live checks, measurements, headless compositor
evidence/           results of the live checks and measurements on athens
```

The page side is `app/src/host/oxreact.ts`. `app/src/host/index.ts` picks it
when `globalThis[Symbol.for("oxreact.native")]` exists and lists the `excal`
module.

## Build

Requirements on athens: Node 25, system cargo 1.99 (Oxreact asks rustup for
1.98.1; without rustup the system cargo builds it), clang, pkg-config,
fontconfig headers, a Vulkan driver, about 3 GB free for `target/`.

```sh
cd app && npm ci && cd ..                  # app/ owns React and Excalidraw
cd hosts/oxreact && npm ci
CARGO_BUILD_JOBS=8 npm run build           # web build + runtime + pack, then sync
./dist/excal -- /abs/path/drawing.excalidraw
```

Output: `dist/excal` (one ELF, about 106 MiB) and
`dist/installers/excal-0.1.0-alpha.1-x86_64.AppImage` (about 52 MB). The first build
compiles the runtime with LTO (4 min 40 s on athens). After a change to
`native/` it relinks in about 1 min 10 s; a web-only change packs in seconds.

`npm run build:web` runs app/'s own `npm run build` (fonts copied, same
vite config) with its output redirected to `hosts/oxreact/web/`.

Tests: `npm test` here (cargo test of the native crate), and in `app/`
`npm test`, which includes `src/host/oxreact.test.ts`.

### On our Oxreact fork

`npm run build` uses the runtime source that `@oxreact/cli` 0.6.1 verifies
and caches. `npm run build:forked` builds the same app on our fork of
Oxreact instead: branch `perf` of BurnedP/oxreact at the commit pinned in
`oxreact-fork.json`. Releases ship this build. The fork is upstream 0.6.1 plus fixes we need before
upstream ships them:

- a scaled full-canvas `clearRect`, and an opaque fill that covers the
  whole canvas, reset the canvas scene instead of loading the previous
  bitmap into Vello's image atlas (the outlines that vanish at display
  scale 2, docs/zenbook-intel.md);
- a GPU out-of-memory error no longer panics the process. Canvas textures
  have a budget: the runtime moves idle canvases to host memory and puts
  them back on next use (project-oxreact/oxreact#21,
  docs/upstream/issues/vram-oom.md). `OXREACT_CANVAS_GPU_BUDGET_MB` sets the
  budget (default 1024 on a discrete GPU, 512 on an integrated one);
- a resized canvas holds no GPU texture until something draws into it;
- wgpu sub-allocates from 4 MiB blocks (`OXREACT_GPU_MEMBLOCK_MB`, `auto`
  for wgpu's 8 to 64 MiB), because a few small live canvases pinned many
  64 MiB blocks;
- `OXREACT_PRESENT_MODE=mailbox` presents without the Fifo barrier (see
  the freeze in "Known limits").

```sh
CARGO_BUILD_JOBS=6 nice -n 19 npm run build:forked         # -> dist/excal-forked
CARGO_BUILD_JOBS=6 nice -n 19 npm run build:forked-bench   # -> dist/excal-bench-forked
CARGO_BUILD_JOBS=6 nice -n 19 npm run build:forked-release # -> dist/excal + dist/installers
./dist/excal-forked -- /abs/path/drawing.excalidraw
```

The script runs on Linux, macOS and Windows (`node forked-runtime.mjs
release` is what `.github/workflows/release.yml` runs on each). It calls
npm and the Oxreact CLI through Node, with no shell, and ends with `sync`
except on Windows.

`forked-runtime.mjs` does the work:

1. Clones the fork into `target/oxreact-fork-src` and checks out the pinned
   commit (detached, refusing a dirty tree). It fetches from a sibling
   checkout `../oxreact-fork` when there is one, else from the URL in
   `oxreact-fork.json`; `OXREACT_FORK_REPO` overrides both.
2. Installs the TypeScript compiler the runtime's build script needs for
   the DOM (`npm ci --workspace @oxreact/dom`, about 55 MB).
3. Runs `oxreact build` with `OXREACT_SOURCE_DIR` set to the clone. The
   default build is untouched: `oxreact build` always compiles the runtime in
   `target/oxreact-runtime`, so the script parks the stock build in
   `target/oxreact-runtime-stock` for the run and keeps the fork's build in
   `target/oxreact-runtime-fork` between runs. Neither build starts over
   when you switch. If a forked build is killed half way, run
   `node forked-runtime.mjs restore` before the next `npm run build`.

The first forked build compiles the runtime from scratch (about 3 GB more
in `target/`). To move to a newer fork commit, change `commit` in
`oxreact-fork.json` and build again.

## Launching

- The `--` is required: `excal -- file.excalidraw`. Without it the first
  operand is read as a pack to run. The AppImage's `.desktop` entry already
  says `Exec=AppRun -- %U` and declares `application/vnd.excalidraw+json`
  for `*.excalidraw`.
- The file association makes the app single instance. A second
  `excal -- b.excalidraw` hands its path to the running process (7 to 16 ms)
  and exits 0; the running process opens a window for `b`.
- If the file is already open in a window, that window gets a focus request
  instead of a duplicate window. Which window holds which file is tracked by
  what each window watches, not by window labels, so a window that did Save
  As no longer counts as holding its first file. Two launches of one file in
  a row open one window. Same for `open_window` from the page
  (Ctrl+O). The document key is the canonical path, so a relative path or a
  symlink of an open file also focuses.

## Windows

Windows x64 builds and passes its tests in CI
(`.github/workflows/windows.yml`, manual trigger). No person has run the
app on Windows yet: drawing, dialogs, the file association, the
single-instance handoff and GPU rendering on real hardware are not checked.

Prerequisites:

- Visual Studio 2022 Build Tools with the "Desktop development with C++"
  workload (MSVC and the Windows SDK).
- Rust through rustup, stable, `x86_64-pc-windows-msvc` (CI used 1.100.1).
- Node 25 (Oxreact needs 22.18 or newer).
- Git.
- NSIS 3.11 with `makensis` on PATH, for the setup .exe. Without it the
  build fails after the runtime compiles; pass `--no-installer` to skip
  the installer.
- The runtime build compiles `clang-sys` and `nasm-rs`. The CI runner has
  LLVM and its usual tools preinstalled. If a clean machine stops with an
  error about libclang or nasm, install them: `winget install LLVM.LLVM`
  and `winget install NASM.NASM`.
- The runtime build took 16 to 20 minutes on the GitHub-hosted runner.
  Its disk use on Windows was not measured (about 3 GB on Linux).

Build in PowerShell:

```powershell
choco install nsis --version=3.11.0 -y   # what CI runs; then add NSIS to PATH
git clone https://github.com/BurnedP/excal.git
cd excal\app
npm ci
cd ..\hosts\oxreact
npm ci
npx oxreact build    # not `npm run build`: it ends with the Unix `sync`
```

Tests, from the repository root:

```powershell
cargo test -p excal-core
cargo test --manifest-path hosts\oxreact\native\Cargo.toml
cd app; npm test
```

Output:

- `hosts\oxreact\dist\excal.exe`: the app, one self-contained executable
  (108.6 MB).
- `hosts\oxreact\dist\installers\excal-0.1.0-alpha.1-x86_64-setup.exe`: the NSIS
  installer (49.3 MB). Its metadata declares the `.excalidraw` extension
  ("Excalidraw drawing").

Launch with a file (the `--` is required, as on Linux):

```powershell
.\dist\excal.exe -- C:\Users\me\Documents\plan.excalidraw
```

Untitled drawings autosave to `%LOCALAPPDATA%\excal\scratch`. The build is
unsigned, so SmartScreen warns on first launch ("More info", then "Run
anyway").

Saving on Windows differs from Linux and macOS in three ways
(`crates/excal-core/src/save_windows.rs`):

- If another program holds the file open without delete sharing (some
  editors, a virus scanner), the save retries for up to 310 ms. Before
  each retry it checks the disk hash again, so a write that lands in that
  time is a conflict, not an overwrite. If the program keeps the file
  open, the save fails with an error and the file is not changed.
- Windows has no directory fsync. The temp file is flushed before the
  rename, and the renamed file is flushed again after it.
- The watcher compares file names without case, as Windows does.

## How the host works

- Each command runs with the `App` of the calling window. `watch` creates an
  `excal_core::Watcher` whose callback emits `excal:file-changed` to that
  window only (`Window::emit`). A window has at most one watcher: a new
  `watch` replaces it, `unwatch` with a stale id does nothing, and the page
  sends watch/unwatch in call order.
- Windows the host opens load `/?path=<file>` or `/?w=1` (empty). The
  primary window has no query and reads the launch argv.
- Close: the close button calls `on_close_requested`, which keeps the window
  open, emits `excal:close-requested` to that window, and starts a 3 s timer.
  The page runs the app's close handler (flush), then calls `close_ready`,
  which drops the window's watcher and closes it. The timer closes the window
  anyway if the page does not answer. Other windows are not touched; the
  process exits when the last window closes.
- Scratch files: `scratch_path` creates `$XDG_DATA_HOME/excal/scratch`
  (default `~/.local/share`), never the file, and adds `-2`, `-3`, ... on a
  collision on disk or within the process.
- Opening windows uses a live window's handle, so it keeps working after the
  primary window has closed.

## Workspace

`native/Cargo.toml` has its own empty `[workspace]` table instead of joining
the root workspace. `oxreact build` links the crate into a runtime workspace
it generates, with its own `--locked` lockfile; as a root member,
oxreact-native and its tree would enter the root `Cargo.lock` next to Tauri
for no benefit, and `cargo build -p excal-tauri` would have to resolve it.
With the table, `cargo test` here uses `native/Cargo.lock` and the root
workspace stays as it was.

## Live checks and measurements

The GNOME session on athens was locked, which withholds frame callbacks, so
everything ran in a headless nested mutter on the real GPU
(`bench/headless-mutter.sh`: own Wayland display, no X11, own D-Bus). No
input reached the desktop.

```sh
npm run build:bench   # app/ + bench shim, developer hooks -> dist/excal-bench
F=../../bench/fixtures/synthetic-663.excalidraw   # read only; scripts work on temp copies
bench/headless-mutter.sh node bench/drive.mjs dist/excal-bench $F /tmp/excal-evidence
bench/headless-mutter.sh node bench/measure.mjs startup dist/excal-bench $F 3
bench/headless-mutter.sh node bench/measure.mjs multi   dist/excal-bench $F 3
bench/headless-mutter.sh node bench/measure.mjs launch  dist/excal-bench $F
```

The bench build differs from `dist/excal` in one way: a Vite plugin
(`bench/vite.bench.config.ts`) swaps `@excalidraw/excalidraw` for
`bench/excalidraw-bench-shim.tsx`, which wraps `<Excalidraw>` to print
`EXCAL onchange-scene {ms, elements}` and expose the editor API to
test-control. `app/` has no bench code.

`drive.mjs` passed 14/14 on athens (`evidence/drive-results.json`):

- the primary window loads the argv file; an external atomic rewrite reloads it
- `open_window` opens B in a second window of the same process
- opening A or B again focuses its window, no duplicate
- each window owns its own watcher
- isolation: edit A with the R key and a drag, B stays clean; Ctrl+S saves
  A, B's file is untouched; rewrite B from outside, only B reloads
- copy in A, paste in B (see Clipboard)
- close with unsaved edits saves, then closes only that window (about 100 ms)
- an empty window autosaves its first shape to a scratch file
- after the primary window closes, another window still opens windows
- after Save As from C to D, opening C opens a new window and opening D
  focuses the window that holds it

`close-hung.mjs` (`evidence/close-hung-results.json`): a page busy for 8 s
cannot answer the close request; its window closes 3017 ms after the
request and the other window stays.

Numbers (`evidence/measurements.txt`, median of 3, synthetic-663):

| | app/ on Oxreact | spike frontend, same runtime, same day |
| --- | --- | --- |
| Launch to first onChange | 407 ms | 422 ms |
| RSS, 1 window (whole tree) | 411 to 417 MiB | 436 to 438 MiB |
| RSS, 3 windows, one process | 541 MiB | 589 MiB |

The spike reported 287 MiB and 445 MiB on its day. Its own frontend,
packed on this runtime and measured with the same script today, gives
436 to 438 MiB, so the gap is the environment of the run, not app/.
Compare RSS only within one session.

### Pan and zoom

Frame times while panning and zooming, Oxreact against Chromium, and the
per-stage split from Oxreact's frame timeline. Method, numbers and what to
change: `docs/perf-pan-zoom.md`.

```sh
bench/headless-mutter.sh node bench/panzoom.mjs oxreact  dist/excal-bench $F --runs 3 --out ox.json
bench/headless-mutter.sh node bench/panzoom.mjs chromium web-bench        $F --runs 3 --out cr.json
node bench/panzoom-report.mjs ox.json cr.json        # markdown tables
bench/headless-mutter.sh node bench/pan-artifacts.mjs oxreact dist/excal-bench $F /tmp/out --select one --delta 100
bench/headless-mutter.sh node bench/canvas-micro.mjs oxreact target/oxreact-runtime/target/dist/oxreact-app-runtime
npm run build:bench-prof   # unminified build for CPU profiles (panzoom.mjs --profile);
                           # reuses the runtime build:bench compiled (target/), never compiles one
```

### HiDPI and shape outlines

`bench/headless-mutter.sh` takes `MON=WxH@R` and `SCALE=N` for the
virtual monitor (mutter refuses scale 2 on 1280x800; use 2880x1800).
`draw-rects.mjs` draws rectangles on an empty board and checks every
outline in the screenshot and in the static canvas bitmap, after each
shape, after Escape and after a redraw. It also reports input-to-frame
latency from the frame timeline. Findings: `docs/zenbook-intel.md`.

```sh
MON=2880x1800@60 SCALE=2 bench/headless-mutter.sh \
  node bench/draw-rects.mjs oxreact dist/excal-bench /tmp/rects --count 35
# the same page in Chromium (device scale 2) or WebKitGTK (MiniBrowser):
MON=2880x1800@60 SCALE=2 bench/headless-mutter.sh \
  node bench/draw-rects.mjs chromium web-bench /tmp/rects-cr --scale 2
# another pack without rebuilding the runtime (oxreact build ... --oxpak-out):
... draw-rects.mjs oxreact dist/excal-bench /tmp/rects --pack other.oxpak
EXCAL_BENCH_PACK=other.oxpak ... node bench/panzoom.mjs oxreact dist/excal-bench $F
```

The Chromium runs use the system Chrome (`/usr/bin/google-chrome-stable`)
through `playwright-core`, headed under the same nested mutter, GPU on.

## Clipboard

A real Ctrl+C / Ctrl+V between two windows goes through the system
clipboard (arboard), which keeps only `text/plain`, `text/html` and
`image/png`. Excalidraw's copy puts its JSON in `text/plain` too, so the
paste works (checked through test-control with the clipboard reduced to
those types). Test-control's in-memory clipboard keeps every type, and
there the paste does nothing: Oxreact turns the custom
`application/vnd.excalidraw.clipboard+json` type into a File item. That is
an Oxreact bug, drafted in `docs/upstream/oxreact-clipboard-custom-types.md` (not filed). No
workaround on our side is needed while the system clipboard drops custom
types.

## Known limits

- A window can freeze in the headless mutter bench on NVIDIA, on the stock
  0.6.1 runtime and on the fork alike. It stops getting frame callbacks,
  so it draws nothing new, and input does not wake it. `WAYLAND_DEBUG=client`
  shows the last commit, made by the driver's Fifo presentation with
  explicit sync and wp_fifo_v1 barriers, getting no frame callback,
  presentation feedback or buffer release from the compositor. The rate
  varies by batch: 1 of 12 stock runs, 3 of 12 fork runs in the same
  alternating batch; 0 of 20 in one later fork batch (Fifo and Mailbox) and
  3 of 5 in the next. `__NV_DISABLE_EXPLICIT_SYNC=1` did not stop it (1 of
  12). It has not been seen in a real GNOME session, where nobody has
  measured it either. `OXREACT_PRESENT_MODE=mailbox` presents without the
  barrier; whether it prevents the freeze is not proven.
- At display scale 2 the fork still runs the GPU out of memory zooming
  synthetic-663 out, even with less than 400 MiB of canvases counted. It
  recovers, but canvases whose draw failed stay blank until Excalidraw
  redraws them (the next zoom change). The stock runtime exits instead.
- Focus on GNOME Wayland is not verified. Oxreact's `focus()` is winit's
  `focus_window`, which sends no activation token on Wayland, and GNOME may
  answer with an "excal is ready" notice instead of raising the window. In
  the nested compositor the focus request started a notification daemon,
  which points that way. The duplicate is avoided either way.
- One process holds every window: a crash closes all open drawings.
  Autosave runs 1.5 s after each change.
- `oxreact dev` with the native module was not tried (it builds a second,
  dev-profile runtime).
