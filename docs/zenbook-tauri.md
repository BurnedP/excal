# excal on zenbook: the Tauri host against Oxreact

Date: 2026-12-14. Machine: zenbook, Intel Iris Xe (Mesa ANV), 2880x1800
panel at scale 2, EndeavourOS, GNOME 51 Wayland, WebKitGTK 2.54.2.
Tauri host from `main` at 945e91e plus the two fixes below. Oxreact
numbers come from `docs/zenbook-intel.md` (Oxreact 0.6.1 with the clear
workaround) and from the same bench build (`dist/excal-bench`, built on
athens at 13:41) run again in this session.

## Summary

- **Make Tauri the default on zenbook.** At scale 2 it draws every outline,
  pans the 663-element drawing 3 times faster than Oxreact in the same
  session (31 against about 10 fps), answers the pointer about 3 times
  faster, and survives zoom-to-fit on 663 and 5,000 elements, where
  Oxreact crashes with `wgpu error: Out of Memory`. It costs about twice
  the memory per window, and every window is its own process tree.
- **The host needed two fixes, both committed with tests.** The window's
  Wayland app_id was the executable's name (`excal`), not `dev.excal.app`,
  so the dock would show a generic icon. And the host turned WebKit's
  DMA-BUF renderer off on every GPU, which on Iris Xe makes pointer to
  frame about 6 times slower (16 against 99 ms p50). It now does that on
  NVIDIA only.
- **On battery with the power-saver profile, WebKit caps the page at
  30 Hz.** WebKitGTK reads the power profile (low power mode) and runs
  `requestAnimationFrame` every 32 ms. With the profile hidden from the
  process, the same build pans at 59 fps. All runs here were on battery in
  power-saver (8 % down to 4 %), the laptop's state at the time, and that
  includes the same-session Oxreact runs. The laptop shut down at 4 %
  before the scale-1 and memory rows for Oxreact were done (see
  [What I did not check](#what-i-did-not-check)).
- `excal -- file.excalidraw`, the form the `.desktop` Exec line uses,
  opens the file. That needed no change; a test now pins the Exec
  line.

## Results, scale 2 (2880x1800)

Oxreact is the shipped bench build with the clear workaround. "Tauri" is
the new default (DMA-BUF on, Intel). Frame rates are Excalidraw static
redraws per 2 s burst, divided by 2, the measure `docs/zenbook-intel.md`
used for Oxreact.

| | Oxreact (zenbook-intel.md) | Oxreact, this session (power-saver) | Tauri, this session (power-saver) | Tauri, power profile hidden |
| --- | --- | --- | --- | --- |
| Outlines missing after Escape, 35 rectangles | 0, 0, 0 | not run (see below) | 0 of 35, 0 shots with a gap | 0 of 12 |
| Empty board, frame cadence while drawing | render thread 7.8 to 9.2 ms p50 | - | rAF 32 ms p50 / 35 p95 (30 Hz cap) | rAF 16 ms p50 / 21 p95 |
| Pointer move to frame, p50 / p95 | 64 to 67 / 119 to 132 ms (to submit) | - | 16 / 40 ms to the next frame, 22 / 62 ms to the frame that drew it | 12 / 42, 17 / 52 ms |
| Key (R) to frame, p50 | 35 to 36 ms | - | 20 ms | 15 ms |
| Pan, synthetic-663 at 100 % | 24 redraws, about 11 fps | 19 redraws (18 to 19), about 9.5 fps | 62 (61 to 63), about 31 fps | 118 (105 to 118), about 59 fps |
| Zoom gesture, synthetic-663 at 100 % | 23 redraws, about 12 fps | 20 (20 to 21), about 10 fps | 64, about 32 fps | 117, about 58 fps |
| Zoom to fit, synthetic-663 (11.6 %, all 663 on screen) | **crash** (3 of 3 sessions) | - | no crash (3 of 3); pan 36 redraws, about 18 fps | no crash (2 of 2); pan 42, about 21 fps |
| synthetic-5000 at 100 % | not measured at scale 2 | - | pan 63 redraws, about 31 fps | - |
| synthetic-5000 at 10 % (1,287 on screen) | not measured (663 already crashes) | - | no crash (2 of 2); pan 26, zoom 46 redraws | - |
| Memory per window, synthetic-663 loaded | 287 MiB RSS (athens, oxreact-findings.md) | not measured | 505 to 595 MiB RSS, 300 to 400 MiB PSS | 543 to 594 MiB RSS |
| Memory per window, synthetic-5000 | - | - | 620 to 740 MiB RSS, 415 to 535 MiB PSS | - |
| Processes per window | 1 process, many windows | - | 1 process tree per window | - |
| Binary | 106 MiB | - | 27 MiB (28,258,512 bytes) | - |

The old Tauri default (DMA-BUF off) on the same empty-board run, for the
record: rAF 32 ms p50 / 101 p95, pointer move 99 / 189 ms to the next
frame and 128 / 232 ms to the drawn frame, key 97 ms, 0 outlines missing.
MiniBrowser (WebKitGTK alone) matches the Tauri host within noise in both
modes (pointer 17 / 39 ms with DMA-BUF, 87 / 173 ms without), so the host
adds no cost of its own.

Reading it:

- **Oxreact is slower in power-saver too**, about 9.5 fps against the
  11 fps measured earlier, so the comparison holds in the same conditions:
  Tauri pans 3 times faster capped and 5 to 6 times faster uncapped.
- **Excalidraw's own work is small in WebKit.** A static redraw of the
  76 elements in view takes 2 ms p50, and 8 to 10 ms with all 663 on
  screen. WebKit's 2D canvas on Iris Xe is not the bottleneck at 100 %
  zoom; the 30 Hz cap is.
- **The latency columns are not the same measure.** Oxreact's is input
  received to frame submitted, from its frame timeline. WebKit has no such
  timeline, so I measured Tauri's in the page, from the event's timestamp
  to the end of the rendering update that follows, which leaves out
  WebKit's compositor thread and mutter. It is a lower bound. The Event
  Timing API (WebKit's own input-to-next-paint, 8 ms steps) gives 24 ms
  p50 for pointer down, in line with it.
- **Memory.** VmRSS summed over the tree counts shared libraries once per
  process, so PSS is the fairer sum for WebKit's several processes. Either
  way, a Tauri window costs about twice an Oxreact window, and a second
  Oxreact window adds about 79 MiB where a second Tauri window adds a whole
  tree.

## Fixes (branch `zenbook-tauri`)

| Commit | What |
| --- | --- |
| `fix(tauri): set the Wayland app_id to dev.excal.app` | `hosts/tauri/src/app_id.rs`. Sets the GLib program name to the bundle identifier before GTK starts. 3 tests: identifier equals the `.desktop` `StartupWMClass`, the Exec line passes files after `--`, the program name is set. |
| `perf(tauri): keep the WebKit DMA-BUF renderer on non-NVIDIA GPUs` | `hosts/tauri/src/webkit_env.rs`. Sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` only when `/proc/driver/nvidia/version` or `/sys/module/nvidia` exists, and never over an explicit value. 4 tests. athens (NVIDIA) keeps the old behaviour. |
| `test(bench): drive the Tauri host through WebKitWebDriver` | `tauri` runtime in `draw-rects.mjs` and `panzoom.mjs`, `webkit-webdriver.mjs`, `page-latency.mjs`, `synthetic-wheel.mjs` |

### The app_id

With `WAYLAND_DEBUG=client` in the nested mutter, the shipped build sent
`set_app_id("excal-tauri")`, and `set_app_id("excal")` when started as
`excal`, the name `desktop/install.sh` gives it. GTK takes the app_id from
the GLib program name, which defaults to the executable's name. Tauri's
`app.enableGTKAppId` would set it, but it also registers the app on the
session bus as a single GApplication, so a second launch would hand over
to the first process and break one process per file. After the fix, both
names send `set_app_id("dev.excal.app")`, and `excal -- file` sets the
title `synthetic-663.excalidraw · excal`. The final binary's environment
has no `WEBKIT_DISABLE_DMABUF_RENDERER` on zenbook.

### DMA-BUF on Intel

| Empty board, scale 2, Tauri | rAF p50 / p95 | Pointer to next frame p50 / p95 | Pointer to drawn frame p50 / p95 | Key p50 | Outlines missing |
| --- | --- | --- | --- | --- | --- |
| DMA-BUF off (old default) | 32 / 101 ms | 99 / 189 ms | 128 / 232 ms | 97 ms | 0 |
| DMA-BUF on (new default on Intel) | 32 / 35 ms | 16 / 40 ms | 22 / 62 ms | 20 ms | 0 |

DMA-BUF on draws correctly at scale 2 on Iris Xe. The workaround is for
NVIDIA's driver, and zenbook has no reason to pay for it.

## Method

Same as `docs/zenbook-intel.md`: zenbook's GPU, a headless nested mutter
with its own D-Bus and `XDG_CONFIG_HOME` (`bench/headless-mutter.sh`,
`MON=2880x1800@60 SCALE=2`), nothing on the live session. The Tauri app
ran with its XDG data and cache in a temp dir.

- Source went to zenbook with `git archive HEAD` (tracked files only, so
  no `bench/fixtures/private`). Built there: `npm ci` 6 s, `vite build`
  10.5 s, `cargo build --release -p excal-tauri` from scratch 2 min 44 s
  at `nice 10` (20 threads), 32 to 40 s incremental. `target/` is 1.3 GB
  after the release build, 4.2 GB after debug tests and clippy.
  `tauri-plugin-dialog` 2.9.0 needs rustc 1.94; zenbook's default
  toolchain is pinned at 1.93.1, so the build used `cargo +stable` (rustup
  updated `stable` to 1.100.1; the default was left alone).
- The bench binary embeds `web-bench` (the page with `window.__excalBench`)
  through `TAURI_CONFIG`; see `hosts/tauri/README.md`, "Bench build".
- WebKitWebDriver starts the Tauri binary itself, with
  `TAURI_WEBVIEW_AUTOMATION=true` (what `tauri-driver` sets), and attaches
  to its webview, so `tauri-driver` is not needed.
- Outlines: `draw-rects.mjs tauri`, 35 rectangles, 1440x863 CSS px
  window (2880x1726 canvas), the same check as before. Cadence:
  `--raf`. Latency: `page-latency.mjs`, see the reading notes above.
- Pan and zoom: `panzoom.mjs tauri`, the same 120 events in 2 s at 100 %
  and at fit, 3 fresh launches for 663 (2 for 5000), median. WebKitGTK
  2.54's WebDriver wheel actions are unusable (10 sequential scroll actions
  gave 1 DOM wheel event, and WebKit dropped Ctrl), so Tauri gets its wheel
  events dispatched by the page on the same 16.7 ms schedule
  (`synthetic-wheel.mjs`). Oxreact with the same page-side input gave 18
  pan redraws against 19 with its native input, so the input method does
  not explain the gap.
- Memory: VmRSS and PSS summed over the Tauri process and its children
  (`/proc`), sampled after each burst.
- Power: zenbook was on battery in the power-saver profile for every run.
  "Power profile hidden" runs set `DBUS_SYSTEM_BUS_ADDRESS` to a missing
  socket for the app only, so WebKit cannot see the profile; CPU and GPU
  clocks stay in power-saver.

## Installing it on zenbook

- Binary: `~/.cache/excal-tauri-src/target/release/excal-tauri` on zenbook,
  27 MiB, sha256
  `83040e3529dc67a2b0b751a7ddc0c8a85c434531afe0cf3fe6a5657dcb33ac4f`. It
  has both fixes and embeds the normal `app/dist`. It links the system
  `webkit2gtk-4.1`, `gtk3` and `libsoup3`, which zenbook has.
- `desktop/install.sh --binary ~/.cache/excal-tauri-src/target/release/excal-tauri`
  works as is: it copies the file to `~/.local/bin/excal`, and the
  installed `dev.excal.app.desktop` (`Exec=excal -- %F`,
  `StartupWMClass=dev.excal.app`) matches the Tauri window now. Add
  `--force` only if the current `~/.local/bin/excal` is not in the install
  manifest.
- The Exec line needs no environment. Do not install a build older than
  `a5b2348`: it forces DMA-BUF off and needs
  `Exec=env WEBKIT_DISABLE_DMABUF_RENDERER=0 excal -- %F` on Intel, and
  older than `7273dfd` it shows a generic dock icon.
- What changes for the user: every file opens its own process (about
  0.5 GiB each), and opening a second file starts a second process instead
  of handing the path to the first. WebKit keeps its caches in
  `~/.cache/dev.excal.app` and `~/.local/share/dev.excal.app`. Scratch
  files stay in `~/.local/share/excal/scratch`.
- Rollback: run `desktop/install.sh --binary` again with the Oxreact
  binary.

## What I did not check

- **The laptop shut down at 4 % battery** in the middle of the session, so
  these rows are missing: the Tauri scale-1 reference, Oxreact's memory on
  zenbook and Oxreact's 35-rectangle run in the same power state (that run
  took 12 s per rectangle in power-saver, and I stopped it). Oxreact's empty
  board numbers above come from `docs/zenbook-intel.md`.
- Mains power and the balanced profile. The "power profile hidden" column
  removes WebKit's 30 Hz cap but not the CPU and GPU clock limits, so on
  mains both runtimes should do better than here.
- The dock icon in the real GNOME session. I checked the app_id on the
  wire, not by eye.
- Saving, external reload and close in the Tauri host on zenbook. I tested
  only opening a file.
- Launch time on zenbook (athens: 806 to 886 ms for Tauri, 457 ms for
  Oxreact).

## Reproduce

On zenbook, from a `git archive` of this branch:

```sh
(cd app && npm ci && npm run build)
(cd hosts/oxreact && node bench/build-bench-web.mjs)
TAURI_CONFIG='{"build":{"frontendDist":"../oxreact/web-bench"}}' cargo +stable build --release -p excal-tauri
cp target/release/excal-tauri /tmp/excal-tauri-bench
cargo +stable build --release -p excal-tauri
cd hosts/oxreact
MON=2880x1800@60 SCALE=2 bench/headless-mutter.sh \
  node bench/draw-rects.mjs tauri /tmp/excal-tauri-bench /tmp/rects-tauri --count 35 --raf
MON=2880x1800@60 SCALE=2 bench/headless-mutter.sh \
  node bench/panzoom.mjs tauri /tmp/excal-tauri-bench ../../bench/fixtures/synthetic-663.excalidraw --zooms 1,fit
# A/B DMA-BUF: prefix WEBKIT_DISABLE_DMABUF_RENDERER=1 (old default) or =0.
# Without WebKit's power-saver cap: prefix DBUS_SYSTEM_BUS_ADDRESS=unix:path=/nonexistent.
```
