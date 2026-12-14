# Pan and zoom performance on large files

Date: 2026-12-14. Machine: athens, NVIDIA RTX 3070 (8 GiB), driver 615.78.08,
Vulkan. Oxreact 0.6.1 (`@oxreact/cli` pinned), Excalidraw 0.18.0-0d9da45,
Chrome 149.0.7827.102. Fixtures: `bench/fixtures/synthetic-663.excalidraw`
and `synthetic-5000.excalidraw`.

## Summary

- **Chromium holds 60 Hz** on both files at every zoom we tried: 0 dropped
  frames per 120-event burst. The one exception is 10 dropped while panning
  the 5,000-element file at 10 %, and that drops to 0 with render
  throttling on.
- **Oxreact holds 30 Hz at best.** With the shipped settings, a 2 s burst
  shows 45 to 61 frames, where 120 would be 60 Hz. Before this change it
  showed 10 to 40, with freezes of 171 to 559 ms.
- **The runtime dominates, not Excalidraw.** Excalidraw's static redraw
  costs 1.3 to 6.8 ms of JS on Oxreact against 1.2 to 5.0 ms in Chromium
  (up to 1.6x). Oxreact's render thread then spends 11 to 15 ms (p50) per
  canvas frame, nearly flat from 61 to 660 blits. With an 8 ms commit
  deadline, that cannot present at 60 Hz.
- **Large files crash when zoomed out.** Oxreact keeps every element canvas
  as a GPU texture. The 5,000-element file reached +3.7 GiB of VRAM at 30 %
  zoom. At 20 % the process panicked with `wgpu error: Out of Memory` and
  closed every window. Chromium peaked at +2.6 GiB and released memory.
- **Fixed on our side:** selecting anything and then panning blanked the
  whole drawing on Oxreact (Agustin's report). That is an Oxreact
  Canvas 2D bug. A small workaround in `app/` avoids it. See
  [Selection breaks rendering](#selection-breaks-rendering).

Changes made (branch `worktree-agent-ace072a9408a65e4e`):

| Commit | What |
| --- | --- |
| `fix(app): keep selection strokes out of Oxreact's hairline path` | `app/src/host/oxreactCanvasWorkaround.ts`, Oxreact only |
| `perf(app): turn on Excalidraw's render throttling` | `app/src/excalidrawFlags.ts`, all hosts |
| `test(bench): pan/zoom frame-time bench, ...` | `hosts/oxreact/bench/` |

## Method

Everything ran headless. The bench build (`dist/excal-bench`, app ID
`dev.excal.app.bench`) ran inside `bench/headless-mutter.sh` (1280x800 at
60 Hz, page 1280x765). Chrome ran headed under the same nested mutter,
through `playwright-core` with `--ozone-platform=wayland`. Its GPU status
was `2d_canvas: enabled`, `gpu_compositing: enabled`, `vulkan: enabled_on`.
Both loaded the same web build (`web-bench`), so the JS is byte-identical.

`bench/panzoom.mjs` does this per zoom level (100 %, 30 %, and "fit", which
is the zoom that shows the whole scene, capped at Excalidraw's 10 %
minimum):

1. Set the view through the editor API. At 100 % and 30 %, centre on the
   densest viewport-sized window. At fit, centre on the scene. Wait 1.5 s.
2. Run one unmeasured warm-up burst, then the measured burst: 120 wheel
   events, one per 16.7 ms, `deltaMode` 0 (pixels). Oxreact gets them
   through test-control `input.wheel`, Chromium through CDP
   `Input.dispatchMouseEvent`.
   - pan: 10 px per event, +30, -60, +30 (ends where it started)
   - zoom: Ctrl+wheel to half the zoom and back (at 10 %, to 2.5x and back)
3. Repeat 3 times with a fresh launch. Every number is the median of the 3.

The 5,000-element file runs Oxreact at 100 % and 50 % only, because lower
zoom crashes it (see [GPU memory](#gpu-memory-on-large-files)).

The bench measures:

- **Page probe** (`bench/panzoom-probe.mjs`, the same in both runtimes): a
  rAF loop for cadence, and the static-scene redraw timed from the
  `getContext` call at its start to its last `restore()`. `drawImage` calls
  on the static context count the elements blitted. `task` time runs from
  redraw start to the end of the task that ran it.
- **Oxreact frame timeline** (`OXREACT_FRAME_TIMELINE`): per tick the vsync,
  the document's paint start and commit, the render thread's latch, end of
  encode and present, and whether the tick showed new pixels. "Frames shown"
  counts ticks with new pixels. "Stale ticks" spent over 2 ms on the render
  thread and showed nothing new.
- **CPU profiles** (`--profile`, V8 inspector in both runtimes) on an
  unminified build (`npm run build:bench-prof`) for attribution.

On Oxreact the page's rAF cadence is not the frame rate. rAF kept firing
during stale ticks, so the Oxreact columns below come from the timeline.

## Results

Shipped settings (render throttling on), median of 3. Blits are
`drawImage` calls per static redraw (the elements Excalidraw draws). The
Chromium dropped column is "throttle on / off". The last column is the old
setting, before the throttling commit.

| File | Gesture | Zoom | Blits | Chromium frame gap p50 / p95 / max (ms) | Chromium dropped of 120 | Oxreact frames shown | Oxreact frame gap p50 / p95 / max (ms) | Oxreact, throttle off: shown, gaps |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 663 | pan | 100 % | 61 | 16.7 / 23.1 / 24.2 | 0 / 0 | 61 | 33.3 / 37.8 / 39.1 | 40; 37.2 / 88.9 / 219.2 |
| 663 | zoom | 100 % | 74 | 16.7 / 18.4 / 24.7 | 0 / 0 | 60 | 33.3 / 37.8 / 41.2 | 28; 37.6 / 296.4 / 317.7 |
| 663 | pan | 30 % | 281 | 16.7 / 16.8 / 19.3 | 0 / 0 | 56 | 33.4 / 59.8 / 79.9 | 22; 38.0 / 148.2 / 319.0 |
| 663 | zoom | 30 % | 444 | 16.7 / 20.0 / 24.0 | 0 / 0 | 54 | 34.8 / 64.7 / 92.5 | 10; 127.4 / 559.2 / 559.2 |
| 663 | pan | 10.3 % (all) | 660 | 16.7 / 16.9 / 20.9 | 0 / 0 | 45 | 35.5 / 73.9 / 91.1 | 18; 51.9 / 350.5 / 350.5 |
| 663 | zoom | 10.3 % | 269 | 16.7 / 16.9 / 27.1 | 1 / 1 | 52 | 34.0 / 62.3 / 99.3 | 27; 36.0 / 145.2 / 191.9 |
| 5000 | pan | 100 % | 66 | 16.7 / 22.2 / 24.5 | 0 / 0 | 58 | 33.3 / 51.8 / 69.8 | 36; 37.2 / 158.2 / 257.2 |
| 5000 | zoom | 100 % | 80 | 16.7 / 16.8 / 18.0 | 0 / 0 | 61 | 33.2 / 39.0 / 43.2 | 25; 37.7 / 255.8 / 508.1 |
| 5000 | pan | 50 % | 156 | not run | - | 60 | 33.4 / 38.2 / 39.3 | 30; 39.2 / 134.1 / 171.0 |
| 5000 | zoom | 50 % | 235 | not run | - | 56 | 33.9 / 57.2 / 77.8 | 14; 88.7 / 266.3 / 266.3 |
| 5000 | pan | 30 % | 344 | 16.7 / 16.9 / 18.5 | 0 / 0 | crashes lower | - | - |
| 5000 | zoom | 30 % | 542 | 16.7 / 20.4 / 24.2 | 0 / 0 | crashes | - | - |
| 5000 | pan | 10 % (1,046 visible) | 1046 | 16.7 / 21.6 / 24.5 | 0 / 10 | crashes | - | - |

The 5,000-element file never fits on screen: at Excalidraw's 10 % minimum,
1,046 elements are visible.

The raw results (every run, every burst) stay outside the repo. Rerun
with the commands in [Reproduce](#reproduce).

## Where the frame goes

Oxreact, shipped settings, median of 3. All times in ms, p50 unless noted.
"JS redraw" is Excalidraw's static-scene redraw. With throttling on it runs
inside rAF, and the task tail after it is under 0.1 ms.

| File | Gesture | Zoom | Blits | JS redraw, Oxreact | JS redraw, Chromium | Doc wait (vsync to paint) | Paint + commit | Render thread p50 / p95 | Stale ticks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 663 | pan | 100 % | 61 | 1.5 | 1.2 | 1.9 | 1.0 | 13.4 / 14.9 | 0 |
| 663 | zoom | 100 % | 74 | 1.6 | 1.3 | 6.3 | 1.0 | 13.4 / 14.9 | 4 |
| 663 | pan | 30 % | 287 | 5.1 | 3.1 | 5.8 | 1.1 | 14.1 / 19.6 | 14 |
| 663 | zoom | 30 % | 455 | 5.6 | 3.7 | 6.6 | 0.8 | 11.4 / 24.4 | 25 |
| 663 | pan | 10.3 % | 660 | 6.8 | 5.0 | 7.6 | 0.8 | 11.1 / 21.7 | 29 |
| 663 | zoom | 10.3 % | 289 | 3.8 | 2.4 | 4.9 | 0.9 | 12.4 / 18.2 | 23 |
| 5000 | pan | 100 % | 66 | 1.6 | 1.2 | 2.2 | 1.0 | 11.1 / 16.2 | 11 |
| 5000 | zoom | 100 % | 80 | 1.3 | 1.4 | 4.3 | 0.6 | 13.4 / 15.0 | 3 |
| 5000 | pan | 50 % | 156 | 3.0 | - | 3.6 | 1.0 | 14.3 / 16.4 | 3 |
| 5000 | zoom | 50 % | 235 | 3.5 | - | 5.7 | 0.7 | 12.8 / 16.5 | 14 |

How to read it:

- **The render thread is the 60 Hz ceiling.** Its time runs from latch to
  end of encode. It holds the canvas command replay (Vello raster of every
  canvas version submitted), the window scene encode and the GPU submit. It
  sits at 11 to 14 ms whether Excalidraw blits 61 elements or 660. Hiding
  all of Excalidraw's DOM UI left it at 12.7 ms. Oxreact puts the commit
  deadline half an interval (8.3 ms) before the present, so 8.3 ms plus
  13 ms misses every other vsync: a steady 33.3 ms.
- **Excalidraw's own cost is small and scales with blits.** About 1.5 ms at
  100 % and 6.8 ms with all 663 elements, in both runtimes (Oxreact up to
  1.6x slower; its Canvas 2D API is JS that serializes commands).
- **Stale ticks** are the second problem. When the document commits late,
  the render thread rasterizes canvas versions it never shows. That
  produced the 171 to 559 ms freezes with throttling off.

What I could not separate: the 11 to 14 ms render-thread time does not
split into canvas raster, window encode and GPU wait. The timeline stamps
latch and end of encode only. Oxreact's `puffin` scopes exist only in debug
builds, and rebuilding the runtime with timing needs about 3 GB of disk
that athens does not have free. A plain page that blits 60 small cached
canvases costs 1.3 ms there. So the cost tracks something particular to
Excalidraw's canvases (size, up to window-sized frames and arrows, or the
count of distinct sources), not blits as such. That micro bench
(`bench/canvas-micro.mjs`) is unreliable on Oxreact today: most runs of a
canvas-only page stop getting frames in the nested compositor (see the
upstream draft).

### JS split from CPU profiles

120 redraws with throttling off (one per wheel event), 663 elements,
unminified build (Excalidraw's development build, so absolute times are a
little higher than the table above):

| | 100 %, Oxreact | 100 %, Chromium | 10 %, Oxreact | 10 %, Chromium |
| --- | --- | --- | --- | --- |
| JS busy on the main thread | 790 ms | 370 ms | 1,205 ms | 838 ms |
| Static redraw (`_renderStaticScene`) | 166 ms | 143 ms | 714 ms | 596 ms |
| `getSelectionColor` (one `getComputedStyle` read) | 446 ms | 1 ms | 0 ms | 0 ms |
| Garbage collection | 18 ms | 2 ms | 48 ms | 13 ms |
| Native calls into the runtime | 459 ms | 1 ms | 372 ms | 0 ms |

At 100 %, Excalidraw's interactive canvas reads its selection color with
`getComputedStyle` on each render. React has just written styles, so
Oxreact runs a full forced layout: 3.7 ms per redraw. `--forced-layout`
names the site. At 10 % the extra native time is Oxreact's Canvas JS
(`DOMMatrix` allocation per transform, stream buffer growth, `canvas.width`
reads per `drawImage`).

With throttling on, the profiler saw no redraws on Oxreact. rAF-driven
renders did not run while the inspector profiled. The profile is
therefore taken with throttling off.

## GPU memory on large files

VRAM from `nvidia-smi`, relative to before launch, 5,000-element file,
view centred on the densest area. About 4.5 GiB was free.

| Step | Oxreact | Chromium |
| --- | --- | --- |
| Loaded | +0.84 GiB | +0.50 GiB |
| 100 % (72 visible) | +1.27 GiB | +1.05 GiB |
| 50 % (162) | +2.58 GiB | +1.55 GiB |
| 30 % (360) | +3.72 GiB | +1.96 GiB |
| 20 % | process panics, `wgpu error: Out of Memory` | +2.23 GiB |
| 15 % (1,320) | - | +2.50 GiB |
| 10 % | - | +0.50 GiB |
| Back to 100 % after 30 % | +3.53 GiB | +1.15 GiB |

The 663-element file reaches +3.1 GiB at 20 % and survives. Each Excalidraw
element keeps a cached canvas sized to it at the zoom it was drawn at. On
Oxreact every canvas is a GPU texture of its full size (50 canvases of
1000x1000 px add 192 MiB), and nothing is evicted. A forced garbage
collection freed 0.4 of 3.5 GiB. Chromium also grows, but it evicts. With
a few other GPU apps open, a real 5,000-element drawing zoomed out would
crash every open excal window. Autosave limits the loss to 1.5 s of edits.

## Selection breaks rendering

Agustin's report: with something selected, panning "breaks rendering";
with nothing selected it renders fine.

### What breaks

The whole drawing disappears. Shapes, arrows and text vanish; only what
Excalidraw draws on its interactive canvas stays (selection box, handles,
the hint line). It does not flicker and it does not recover when the pan
stops. Re-rendering the same view and deselecting do not bring it back
either. I did not test whether a zoom change, which rebuilds the element
caches, restores it.

`bench/pan-artifacts.mjs` reproduces it headless. It screenshots before and
after a pan, re-renders the same view, deselects, and reads the static canvas
back with `getImageData`. Pixel shares are of the 1280x765 window:

| Steps (zoom 100 %) | Oxreact, before | Oxreact + workaround | Chromium |
| --- | --- | --- | --- |
| 5,000 elements, select 1, no pan, scroll nudged 1 px | 15.1 % differ, static canvas blank | not run (same path as next row) | not run |
| 5,000 elements, select 1, pan 60 x 5 px | 15.1 %, blank | 0 %, intact | not run |
| 5,000 elements, select all, pan 60 x 100 px | 6.9 %, blank | 0.05 %, intact | not run |
| 663 elements, select all, pan 60 x 100 px | 13.7 %, blank | 0 %, intact | 0 % |
| 663 elements, select all, pan 60 x 5 px | 16.6 %, blank | 0 %, intact | 0 % |
| 663 elements, select 1, pan 60 x 100 px | 18.0 %, stale picture | 0.02 % | 0 % |
| 663 elements, select 1, pan 60 x 5 px | 0 % | not run | not run |
| 663 elements, select 1, zoomed out (10 %), pan 60 x 5 px | 0 % | not run | not run |
| 663 elements, nothing selected, pan 60 x 300 px (3 events of 100 px per frame) | 0.09 % (hint text only) | not run | not run |

"Blank" means `getImageData` on the static canvas returns only background.
The 0.02 to 0.05 % left with the workaround is the hint line under the
toolbar ("Double-click or press Enter to edit text"), which differs between
the selected and the reference shots.

### What it depends on

- **Selection: yes.** Nothing selected never broke, even at 300 px per frame.
- **Delta size and frame rate: no.** With one element selected in the
  5,000-element file, a 1 px scroll nudge without any wheel input is enough.
  Large deltas (the new wheel normalizer's ~100 px per notch) only make it
  show sooner in the 663 file, because more redraws happen.
- **Element count and zoom: partly.** The 5,000-element file breaks with
  one selected element at 5 px; the 663 file needs a bigger pan or a larger
  selection. At 10 % zoom (small element canvases) it did not break.

### Cause

Not our app and not Excalidraw. Three facts point at Oxreact's Canvas 2D:

1. After the break, Excalidraw still calls `drawImage` for every visible
   element on each static redraw (64 calls in the 663 case, 71 in the 5,000
   case, counted by the bench probe). The element canvases are not redrawn
   or resized. Yet the static canvas reads back as plain background. The
   images are issued, their pixels never land.
2. With something selected, Excalidraw strokes a 1 device pixel outline per
   selected element on the interactive canvas each frame (664
   `strokeRect` calls at `lineWidth` 1 for select-all, counted on the
   context). Oxreact sends any solid, butt-capped, undashed stroke of at
   most 1 device px through `hairline::rasterize`, which rasterizes it on
   the CPU into a new image for Vello.
3. Patching only those strokes in the page fixes it: making them no-ops, or
   making them 5 % wider (Vello's normal stroke path), gives 0 % difference
   in the same runs.

Plain-canvas pages with cached sprites plus 1 px outlines did not reproduce
it, so the hairline stroke is the trigger but not the whole story. My guess
(not verified; rebuilding the runtime with logging needs about 3 GB of disk
that athens does not have free) is that the hairline images make Vello's
shared image atlas grow or get replaced. The element canvases, which Oxreact
registers once as override images and treats as resident, then sample from
an empty slot. Oxreact already re-marks those overrides after one type of
atlas replacement (patchless scenes) but not this one.

This is not "unchanged frames reuse the encoded scene". The readback of the
canvas itself is empty, so the problem sits before compositing.

### Fix

`app/src/host/oxreactCanvasWorkaround.ts`, installed from `main.tsx` on
Oxreact only. It wraps `stroke` and `strokeRect`. On Excalidraw's interactive
canvas (`canvas.excalidraw__canvas.interactive`) only, it widens a stroke
of at most 1 device px to 1.001 device px for the length of the call. Then
it restores `lineWidth`. Drawing content (static and element canvases) is
untouched. The outlines look the same. Unit tests:
`app/src/host/oxreactCanvasWorkaround.test.ts`.

Upstream draft: `docs/upstream/oxreact-hairline-blank-canvas.md`.

## Recommendations

Ranked by expected gain per effort.

1. **Done: keep 1 px selection strokes out of Oxreact's hairline path**
   (`app/src/host/oxreactCanvasWorkaround.ts`). Without it, any selection
   plus any pan blanks the drawing. Effort: an hour, Oxreact only, tested.
2. **Done: `EXCALIDRAW_THROTTLE_RENDER = true`** (`app/src/excalidrawFlags.ts`).
   Frames shown per 2 s burst go from 10 to 40 to 45 to 61. The worst gap
   drops from 171 to 559 ms to 39 to 99 ms. Stale ticks drop from 32 to 60
   to 0 to 29 per burst. Chromium is unchanged at 60 Hz, and the one hitch
   on the 5,000-element pan at 10 % goes from 10 dropped frames to 0.
   Effort: one line.
3. **Upstream, Oxreact: GPU memory** (`docs/upstream/oxreact-canvas-vram-oom.md`).
   It is the only finding that loses work: a zoom-out on a large file
   crashes the process. Ask for no panic on texture allocation failure,
   eviction of canvas bitmaps not drawn recently, and V8 external-memory
   accounting. Nothing in the app can bound Excalidraw's element cache
   without patching Excalidraw (see item 7).
4. **Upstream, Oxreact: frame pacing** (`docs/upstream/oxreact-canvas-frame-pacing.md`).
   The render thread's 11 to 14 ms per canvas frame is what holds Oxreact
   at 30 Hz. Also, `adopt_before` swaps an adoptable pending frame for a
   newer late one, which starves the screen while a page keeps committing
   late. Effort for us: filing. Gain: 30 to 60 Hz, if they find the cost.
5. **Upstream, Oxreact: forced layout on `getComputedStyle`**
   (`docs/upstream/oxreact-computed-style-forced-layout.md`). 3.7 ms of
   JS per redraw at 100 %. It is not the bottleneck while the render thread
   caps at 30 Hz, but it pushes commits past the deadline and causes stale
   ticks.
6. **Upstream, Oxreact: the hairline bug**
   (`docs/upstream/oxreact-hairline-blank-canvas.md`). Once fixed, the
   workaround in item 1 can go.
7. **Excalidraw patches (not done; we keep Excalidraw unmodified):**
   - read the selection color once per theme change, not per render
     (removes the 3.7 ms in every runtime with slow style reads);
   - bound the element-canvas cache, or drop canvases of elements far
     outside the viewport (the VRAM crash);
   - on a pure pan, shift the previous static bitmap and redraw only the
     exposed strip instead of every visible element.
8. **Runtime options: none helped.** No Oxreact config or environment
   variable changes canvas or pacing behaviour. `OXREACT_FRAME_TIMELINE_HZ`
   only caps the cadence for timeline recordings. `OXREACT_GPU_BACKEND=gles`
   did not start in the nested compositor. Considered and not done: an
   app-side memo of `getComputedStyle` for the selection color. It needs
   cache invalidation on theme and class changes, and it gains little while
   the render thread caps at 30 Hz.

Not checked: a real GNOME session (the live desktop was off limits), HiDPI
(element canvases grow 4x at scale 2, which makes the memory problem worse),
and the Tauri host.

## Reproduce

From `hosts/oxreact` (bench build first: `npm run build:bench`):

```sh
F=../../bench/fixtures/synthetic-663.excalidraw
bench/headless-mutter.sh node bench/panzoom.mjs oxreact  dist/excal-bench $F --runs 3 --out ox.json
bench/headless-mutter.sh node bench/panzoom.mjs chromium web-bench        $F --runs 3 --out cr.json
node bench/panzoom-report.mjs ox.json cr.json
# A/B without rebuilding: --throttle off|on, --inject page-script.js
# 5,000 elements on Oxreact: add --zooms 1,0.5 (lower zoom crashes it)
bench/headless-mutter.sh node bench/pan-artifacts.mjs oxreact dist/excal-bench \
  ../../bench/fixtures/synthetic-5000.excalidraw /tmp/art --select one --delta 5
npm run build:bench-prof && bench/headless-mutter.sh node bench/panzoom.mjs \
  oxreact dist/excal-bench-prof $F --profile --throttle off --zooms 1,fit --out prof.json
```
