# excal on zenbook: missing outlines and slow frames at scale 2

Date: 2026-12-14. Machine: zenbook, Intel Iris Xe (RPL-P, Mesa ANV,
Vulkan), 2880x1800 panel at scale 2, EndeavourOS, GNOME 51 Wayland.
Control: athens, NVIDIA RTX 3070, Vulkan. Oxreact 0.6.1, Excalidraw
0.18.0-0d9da45, the bench build of `main` at 8813f45.

## Summary

- **Outlines vanish because of the display scale, not because of Intel.**
  At scale 2, Oxreact puts a window-sized image into Vello's shared image
  atlas for each of Excalidraw's full-window canvases on every frame. The
  atlas (8192x8192 at most) fills up, and Vello silently skips the images
  that no longer fit. Those are the element bitmaps, so shapes draw
  nothing. After 35 rectangles and Escape, 35 of 35 are gone. Athens
  shows the same at scale 2. Athens at scale 1 never does.
- **Slowness has two parts.** On an empty board the render thread cost
  per frame grows with the window's pixel count, about 5.4 ms per
  megapixel on Iris Xe. A maximized window at scale 2 is 5 Mpx: 27 to
  34 ms per frame and about 100 ms from pointer move to frame. With a
  loaded drawing (663 elements) the render thread takes 23 to 26 ms per
  frame at either scale, and the frame rate while panning is 20 fps at
  scale 1 and 7 fps at scale 2. Chromium on the same laptop holds 60 fps
  at both scales.
- **One app-side fix addresses both.** Clearing the canvases in the
  identity transform (`app/src/host/oxreactClearWorkaround.ts`, branch
  `zenbook-intel`) stops the per-frame atlas images. Missing outlines go to
  0 of 35, the render thread drops from 27 to 29 ms to 8 to 9 ms per frame
  at scale 2 and from 10 to 2.5 ms at scale 1, and pointer latency drops
  from about 105 to 65 ms. Panning the 663-element file at scale 2 goes
  from 7 to 11 fps. The pixels are the same.
- **Zooming out on a 663-element drawing crashes excal at scale 2** (3 of
  3 sessions, `wgpu error: Out of Memory`, all windows close). The fix does
  not change that.
- **Oxreact stays slow on this laptop for large drawings** even with the
  fix: 11 fps panning at scale 2 against Chromium's 60. WebKitGTK, the
  Tauri host's engine, draws correctly at scale 2 and keeps a 60 Hz
  `requestAnimationFrame` cadence while drawing. The Tauri host is the
  realistic fallback for Intel at scale 2 if 11 fps pans are not good
  enough.
- **Not involved:** the 1 px hairline path (no stroke at scale 2 is 1
  device px or thinner), the GPU backend (GLES fails the same way), and
  XWayland (GNOME 51 scales XWayland natively, so the X11 window is also
  scale 2; Agustin checked by hand).

## Method

Everything ran on zenbook's GPU inside a headless nested mutter with its
own D-Bus and its own `XDG_CONFIG_HOME`, so nothing reached the live
session. The virtual monitor was 2880x1800 or 1440x900, and `gdctl` set
the logical monitor scale to 1 or 2 (`bench/headless-mutter.sh` now takes
`MON` and `SCALE`). The bench build (`dist/excal-bench`, app ID
`dev.excal.app.bench`) was copied from athens; the runtime was not rebuilt.
Variants of the page ran as other packs through the bench binary's
developer hook (`excal-bench <pack.oxpak>`), packed with
`oxreact build --runtime <prebuilt> --oxpak-out`.

`bench/draw-rects.mjs`:

1. Opens an empty board (dark theme in the nested session). The window is
   1440x865 CSS px unless noted, close to Agustin's maximized
   2880x1648 px window.
2. Draws 35 rectangles with the rectangle tool: R, pointer down, 12
   moves one frame apart, pointer up, in a grid right of the properties
   panel.
3. After each rectangle, takes a screenshot and reads the static canvas
   back with `getImageData`. For every rectangle drawn so far, it samples
   the middle 60 % of each edge and looks for a grey pixel that differs
   from the background within 6 CSS px. An outline counts as missing when
   any edge has ink at under half its samples. Violet selection lines do
   not count.
4. Presses Escape (deselect), checks again, then nudges the scroll 1 px
   and back (a full redraw) and checks again.
5. Reports input-to-frame latency from `OXREACT_FRAME_TIMELINE`: for each
   input, the time from when the runtime received it to the submit of the
   first rendered frame committed after the document handled it. It also
   reports the render thread time per rendered frame (latch to end of
   encode).

The same script drives Chromium (system Chrome 149 through
`playwright-core`, device scale factor 2) and WebKitGTK 2.54
(`MiniBrowser` through `WebKitWebDriver`), the engine behind the Tauri host
on Linux.

## Outlines

35 rectangles per run. "After Escape" counts rectangles whose outline is
missing in the screenshot / in the static canvas bitmap. "Shots with a
gap" counts the screenshots taken while drawing in which at least one
earlier rectangle was missing.

| Run (zenbook unless noted) | Window px | After Escape | Shots with a gap |
| --- | --- | --- | --- |
| scale 2, shipped build | 2880x1730 | 35/35, 35/35, 35/35 (3 runs) | 2, 0, 0 of 35 |
| scale 2, shipped build, `OXREACT_GPU_BACKEND=gles` | 2880x1730 | 35/35, 35/35 | 3, 6 of 35 |
| scale 2, small 800x560 CSS px window | 1600x1120 | 1/1, 35/35 | 0, 0 |
| scale 2, athens (NVIDIA) | 2880x1730 | 35/35 | 0 |
| scale 1, 2880x1765 CSS px window | 2880x1765 | 0, 0 | 0, 0 |
| scale 1, 1440x865 | 1440x865 | 0, 0 | 0, 0 |
| scale 1, athens | 1440x865 | 0 | 0 |
| scale 2, identity-clear (injected, clears only) | 2880x1730 | 0, 0 | 0, 0 |
| scale 2, the committed fix (packed build), 3 runs | 2880x1730 | 0, 0, 0 | 0, 0, 0 |
| Chromium 156, device scale 2 (2 runs) | 2880x1648 | 0, 0 | 0, 0 |
| WebKitGTK 2.54 (MiniBrowser), scale 2 | 2880x1732 | 0 | 0 |
| WebKitGTK 2.54, scale 1 | 1440x866 | 0 | 0 |

What it looks like: every shape draws while it is being drawn and right
after pointer up (it is on the new-element canvas, then fresh in the
atlas). Sometimes all earlier shapes blink out for a frame. After Escape,
or after any action that redraws the static canvas with all shapes, every
shape's outline is gone, and it stays gone across redraws. Selection boxes
and handles still show, because the interactive canvas draws them
directly. That matches "the outline is not rendered most of the time;
handles may show".

A loaded drawing breaks without any selection. `bench/pan-artifacts.mjs`
on `synthetic-663` at scale 2 (pan 60 x 5 px, then a full redraw): with
the shipped build the static canvas reads back as plain background and
17 % of the window differs from the reference; with the fix, 0 %.

The 2880x1765 window at scale 1 has the same pixel count as the failing
2880x1730 window at scale 2 and never fails. The 1600x1120 window at
scale 2 fails. So the trigger is the scale, not the size or the GPU.

## Why

From the Oxreact 0.6.1 and Vello 0.12 sources (`oxreact-canvas/src/lib.rs`,
`vello_encoding/src/{image_cache,resolve}.rs`):

1. Oxreact replays each canvas frame as a Vello scene. A `clearRect` that
   covers the bitmap resets that scene only when the canvas transform is
   the identity. Excalidraw clears its interactive and new-element
   canvases with `setTransform(1,0,0,1,0,0); scale(dpr, dpr);
   clearRect(0, 0, width, height)`. At dpr 1 that is the identity. At dpr
   2 it is not, so Oxreact draws the previous bitmap as an image and
   erases it with a DestOut layer. The static canvas never clears; it
   fills an opaque background, which takes the same path at every scale.
2. Each time, Oxreact registers that previous bitmap as a new Vello image
   with a new id. Vello keys its atlas by id, so every submit of every
   window-sized canvas allocates a fresh 2880x1730 slot in an atlas shared
   by the whole window. Old slots stay until an allocation fails.
3. When an allocation fails, Vello evicts stale slots once per scene, then
   gives up on the image and draws nothing for it. The static canvas
   places its previous bitmap first; it takes the freed room, and the
   element bitmaps after it no longer fit. The next redraw repeats the
   same order, so the drawing stays blank.

At scale 1 only the static canvas feeds the atlas, which leaves enough
room. The hairline bug found on athens
(`docs/upstream/oxreact-hairline-blank-canvas.md`) is most likely the same
exhaustion fed by a different source: a new image per 1 px stroke per
frame.

The atlas copies also cost time. Each registered bitmap is copied into the
atlas and sampled over the whole canvas: 20 MB per canvas per frame at
2880x1730.

## Speed

### Drawing on an empty board

Medians over each run's inputs. Latency is input received to first frame
submitted after it. "Render" is the render thread per rendered frame.

| Run (zenbook) | Window px | Pointer move p50 / p95 (ms) | Key (R) p50 (ms) | Render p50 / p95 (ms) |
| --- | --- | --- | --- | --- |
| scale 1, shipped | 1440x865 | 43 to 50 / 76 to 100 | 37 | 9.9 to 10.2 / 14.4 to 14.8 |
| scale 2, small window, shipped | 1600x1120 | 45 / 79 to 82 | 29 to 36 | 9.1 to 9.2 / 12.8 to 13.3 |
| scale 1, 2880x1765 window, shipped | 2880x1765 | 91 to 96 / 147 to 170 | 57 to 62 | 28 to 34 / 37 to 51 |
| scale 2, shipped | 2880x1730 | 99 to 108 / 160 to 195 | 52 to 57 | 27 to 29 / 33 to 47 |
| scale 2, shipped, GLES | 2880x1730 | 121 to 122 / 205 to 211 | 49 to 53 | 25 to 28 / 32 to 41 |
| scale 2, injected clears only | 2880x1730 | 90 to 91 / 144 to 148 | 57 | 28 to 29 / 34 to 36 |
| **scale 2, committed fix** (3 runs) | 2880x1730 | **64 to 67** / 119 to 132 | **35 to 36** | **7.8 to 9.2** / 13 to 16 |
| **scale 1, committed fix** | 1440x865 | **37** / 71 | **18** | **2.5** / 4.0 |
| scale 2, page told `devicePixelRatio = 1` | 1440x865 canvases | 105 / 178 | 52 | 27.7 / 37.6 |

Reading it:

- **Per pixel, not per frame.** The shipped build costs about 10 ms of
  render thread at 1.3 to 1.8 Mpx and 27 to 34 ms at 5 Mpx, whether the
  5 Mpx come from scale 2 or from a 2880 px wide window at scale 1. A
  straight line through those points gives about 5.4 ms per Mpx and a
  fixed part near 1.5 ms. The driver's present and Oxreact's pacing are
  not the bottleneck: submit after encode is 0.1 to 0.4 ms p50.
- **The background fill is most of it.** Clearing in the identity
  transform alone fixes the outlines but saves little time (28 to 29 ms).
  The committed fix also clears before the static canvas's opaque
  background fill, which keeps the static canvas's previous bitmap out of
  the atlas. That cuts the render thread to a third at both scales.
- **Latency floor.** Even at 2.5 ms of render, pointer-to-frame is 37 ms
  at scale 1. The rest is Oxreact's frame pipeline (commit deadline half a
  frame before present, plus document scheduling), the same 30 Hz ceiling
  as in `docs/perf-pan-zoom.md`.
- **Forcing `devicePixelRatio = 1`** shrinks Excalidraw's canvases to
  1440x865 but neither speeds frames nor fixes the outlines. I did not
  find out why. It is not a usable render-scale knob.

### Pan and zoom, synthetic-663

Same bench and settings as `docs/perf-pan-zoom.md` (120 wheel events in
2 s at 100 % zoom, centred on the densest area, render throttling on),
default window, 3 fresh launches per row, median and range. Oxreact's
timeline trims frames more than 100 ms apart, which hides most of the
scale-2 frames, so this table counts Excalidraw's static redraws per
burst and the page's `requestAnimationFrame` gap instead. Both track the
frames the user sees on Oxreact here.

| Run (zenbook) | Gesture | Redraws per 2 s | rAF gap p50 (ms) | Frame rate | Render thread p50 (ms) |
| --- | --- | --- | --- | --- | --- |
| Oxreact, scale 1, shipped | pan | 39 (33 to 40) | 52 (50 to 61) | about 20 fps | 23.7 |
| Oxreact, scale 1, shipped | zoom | 40 (39 to 41) | 50 (50 to 52) | about 20 fps | 23.8 |
| Oxreact, scale 1, fix | pan | 41 (23 to 41) | 50 (50 to 94) | about 20 fps | 23.0 |
| Oxreact, scale 1, fix | zoom | 38 (32 to 42) | 54 (49 to 63) | about 19 fps | 23.5 |
| Oxreact, scale 2, shipped | pan | 15 (15 to 18) | 146 (122 to 154) | about 7 fps | 24.5 |
| Oxreact, scale 2, shipped | zoom | 18 (14 to 18) | 128 (126 to 143) | about 8 fps | 22.8 |
| Oxreact, scale 2, fix | pan | 24 (23 to 25) | 90 (83 to 95) | about 11 fps | 25.3 |
| Oxreact, scale 2, fix | zoom | 23 (22 to 26) | 83 (81 to 84) | about 12 fps | 26.0 |
| Chromium 156, scale 1 | pan / zoom | 110 / 118 | 17.0 / 16.7 | 60 fps, 0 dropped | - |
| Chromium 156, device scale 2 | pan / zoom | 120 / 121 | 16.7 / 16.7 | 60 fps, 0 dropped | - |

Chromium also held 60 fps with all 663 elements on screen (10 % zoom) at
both scales. For comparison, athens (RTX 3070, scale 1) shows about 30 fps
in the same Oxreact bench with a 13 ms render thread.

Reading it:

- With a loaded drawing, the render thread costs 23 to 26 ms per frame
  whatever the scale. That is the per-frame canvas cost described in
  `docs/perf-pan-zoom.md`, about 1.8 times athens' 13 ms. It caps scale 1
  at 20 fps.
- Scale 2 roughly halves the rate again although the render thread time
  stays the same. Submit and present return at once, so the extra time is
  GPU work on four times the pixels, which the next frame waits for.
- The fix helps at scale 2 (7 to 11 fps), because it removes the
  window-sized atlas copies, and does nothing measurable at scale 1 with
  a loaded drawing.
- Zooming out to show the whole drawing (10.3 %, all 663 elements)
  **crashed the process at scale 2 in 3 of 3 sessions**, with and without
  the fix: `wgpu error: Out of Memory`, a panic on the `oxreact` thread,
  every window gone. This is the GPU memory problem from
  `docs/perf-pan-zoom.md` (each element keeps a texture-backed canvas,
  never evicted), arriving much sooner: element canvases are 4 times
  larger at scale 2, and Iris Xe takes its memory from the laptop's
  shared RAM. On athens the same file survived at 20 % and only the
  5,000-element file crashed. At scale 1 on zenbook the fit bursts
  completed in 3 of 4 sessions; the fourth stopped producing frames (no
  panic). Autosave limits the loss to the last 1.5 s of edits.

## Recommendations

Ranked by gain per effort.

1. **Merge the app-side fix** (branch `zenbook-intel`, commit
   `fix(app): clear Oxreact canvases in the identity transform at HiDPI`).
   It fixes the missing outlines at scale 2, cuts the render thread on an
   empty board by two thirds at scale 1 and 2, and lifts scale-2 pans from
   7 to 11 fps. It wraps `clearRect` and `fillRect` on Oxreact only, keeps
   every pixel the same, and has 14 unit tests. Effort: done; needs a
   release build and Agustin's eyes on zenbook.
2. **Measure the Tauri host on zenbook, then make it the Intel scale-2
   default if it holds up.** With the fix, Oxreact on zenbook is correct
   but still pans a 663-element drawing at 11 fps and crashes when zoomed
   out (item 3). WebKitGTK 2.54, the Tauri host's engine on Linux, drew
   all 35 outlines at scale 2 and kept the page's `requestAnimationFrame`
   at 16 ms p50 / 17 ms p95 while drawing (60 Hz; 14 gaps over 25 ms in
   about 30 s, most of them screenshots). That was MiniBrowser, not our
   host, and rAF cadence is not a measured frame rate. Next step: build
   `hosts/tauri` on zenbook and run pans on `synthetic-663` through
   WebKitWebDriver, including the zoom-out. The known cost is 632 to
   692 MiB per window against about 290 MiB, and one process per file.
   Effort: half a day to measure.
3. **File the out-of-memory report** (`docs/upstream/oxreact-canvas-vram-oom.md`,
   zenbook addendum added). It loses work and needs only a zoom-out on a
   mid-sized drawing at scale 2. Nothing app-side bounds Excalidraw's
   element-canvas cache without patching Excalidraw.
4. **File the atlas report** (`docs/upstream/oxreact-scaled-clear-atlas.md`):
   take the reset path for any transform that covers the bitmap, stop
   registering a new image per submit, and warn when an image does not
   fit. The Vello draft (`docs/upstream/vello-atlas-silent-drop.md`) covers
   the silent drop. Once Oxreact fixes this, both our canvas workarounds
   can go.
5. **Not worth it:**
   - `OXREACT_GPU_BACKEND=gles` loses the outlines the same way and is
     slower to the pointer (121 against 99 to 108 ms p50).
   - A render-scale control does not exist in Oxreact 0.6.1: `--dpr`
     applies to `--screenshot` only, and the window takes the
     compositor's scale. Telling the page `devicePixelRatio = 1` shrinks
     the canvases but neither speeds frames nor fixes the outlines.
   - XWayland at 1x is not reachable: GNOME 51 scales XWayland natively,
     so the X11 window is scale 2 as well (Agustin checked by hand).
   - A smaller window speeds frames in proportion to its pixels (9 ms
     render at 1600x1120 against 27 to 29 ms maximized) but does not fix
     the outlines.

## What I did not check

- A real GNOME session on zenbook (off limits while Agustin used it).
  The nested mutter has the same GPU, driver and scale; the real session
  adds the compositor's own load.
- Fractional scales (1.25, 1.5). The fix handles them in principle (the
  clear rectangle covers the truncated bitmap; a unit test checks 1.25).
- The 5,000-element file at scale 2 (the 663-element file already
  crashes when zoomed out).
- The runtime sometimes stops producing frames in the nested compositor
  (2 of about 45 sessions here, also seen on athens). Those runs were
  rerun.
- The first of the three "committed fix" drawing runs used a pack built
  before the fill rule was limited to the static canvas. For Excalidraw
  that is the same behaviour (only the static canvas paints an opaque
  whole-bitmap fill); the other two ran the committed code.

## Reproduce

From `hosts/oxreact` (bench build: `npm run build:bench`):

```sh
MON=2880x1800@60 SCALE=2 bench/headless-mutter.sh \
  node bench/draw-rects.mjs oxreact dist/excal-bench /tmp/rects --count 35
MON=2880x1800@60 SCALE=2 bench/headless-mutter.sh \
  node bench/draw-rects.mjs chromium web-bench /tmp/rects-cr --count 35 --scale 2
MON=2880x1800@60 SCALE=2 bench/headless-mutter.sh \
  node bench/draw-rects.mjs webkit web-bench /tmp/rects-wk --count 35 --raf
# A/B a page change without rebuilding the runtime:
oxreact build --config oxreact.bench.config.ts --skip-app-build --dist web-bench-x \
  --developer-hooks --no-installer --runtime target/oxreact-runtime/target/dist/oxreact-app-runtime \
  --out /tmp/excal-bench-x --oxpak-out /tmp/x.oxpak
... draw-rects.mjs oxreact dist/excal-bench /tmp/rects --pack /tmp/x.oxpak
EXCAL_BENCH_PACK=/tmp/x.oxpak MON=2880x1800@60 SCALE=2 bench/headless-mutter.sh \
  node bench/panzoom.mjs oxreact dist/excal-bench ../../bench/fixtures/synthetic-663.excalidraw --zooms 1
```
