# Render thread split (A0)

Date: 2026-12-15. Machine: athens, NVIDIA RTX 3070 (8 GiB), Vulkan,
headless nested mutter (`bench/headless-mutter.sh`). Runtime: Oxreact fork,
branch `perf` (instrumentation on top of `excal` 6831c3a), release (`dist`)
profile, bench build `dist/excal-bench-forked` (app ID `dev.excal.app.bench`).
Fixtures: `bench/fixtures/synthetic-5000.excalidraw` (synthetic) and the
663-element private file in `bench/fixtures/private` (real; not in git).

## Summary

- **Vello's image atlas churn is the render thread.** At scale 1, 12.0 to
  14.0 ms of the 12.9 to 15.9 ms render thread (p50) is Vello's
  `render_to_texture` on the CPU. Almost none of it is drawing. Each frame,
  Excalidraw's empty interactive canvas (a scene with no image) makes
  Vello 0.12 throw away its 8192x8192 image atlas, and the static canvas
  (one `drawImage` per element) makes it allocate a new one and copy every
  element bitmap back in. The first empty raster of a frame costs 4.5 to
  4.7 ms, the second 0.28 ms; the static canvas costs 7.3 to 7.8 ms. The
  cost is flat from 0.4 to 190 megapixels of images and from 39 to 435
  `drawImage` calls, which is why earlier benches found it "flat from 61 to
  660 blits".
- **Keeping the atlas alive cuts the render thread by 62 to 81 %.** An
  experiment knob (`OXREACT_VELLO_KEEP_ATLAS=1`, one transparent 1x1 image
  in every scene that has none) takes the render thread from 12.9-15.9 ms
  to 2.4-4.5 ms at scale 1, and from 13.3-18.7 ms to 5.0-6.5 ms at
  scale 2. Vello CPU goes from 12.0-14.0 ms to 1.0-2.4 ms. With mailbox
  presentation, the real file pans at 57 fps at scale 1 (from 36) and
  42 to 45 fps at scale 2 (from 26 to 31).
- **Then pacing is the 30 Hz cap.** With a 2.4 ms render thread, Fifo
  frames still land every 33.3 ms. The clock latches at the commit
  deadline (vsync + 13.4 ms p50) although the document committed at
  vsync + 5.1 ms. Submit lands at vsync + 17.0 ms, past the 16.7 ms
  present target in 76 % of frames, so every frame slips one vsync. The deadline lead is the smoothed encode time; it leaves no
  room for present and the compositor. A fixed lead (6, 8, 15 ms) does not
  fix it: the page stops getting frames. B1 needs the real change.
- **The GPU is not the bottleneck.** Sync-mode GPU time per static-canvas
  raster is 6.2 to 6.5 ms at baseline (atlas allocation, clear and copies
  included) and 0.35 to 0.75 ms with the atlas kept. The window scene is
  0.55 ms (scale 1) and 1.8 ms (scale 2), the present blit 0.1 ms.
- **At scale 2, allocation is next.** With the atlas kept, each canvas
  raster still allocates a new full-window texture: 1.3 to 1.4 ms of
  allocation and 0.7 to 0.8 ms of retiring old versions per frame, out of
  5.0 to 6.5 ms. Two of the three canvases rasterized per frame are empty.

## B0 result (fix shipped on `perf`)

Fork `perf` `b11651f8`, on top of `863643c5`. The fix lives in a vendored `vello_encoding` 0.12.0
(`vendor/vello_encoding`, `PATCHES.md`, `[patch.crates-io]`):

- A scene with no images leaves the atlas as it is. The resolver reports
  the current atlas instead of 0x0, so Vello keeps the texture and its
  contents. The canvas renderer no longer marks every override dirty after
  such a scene.
- The atlas shrinks when the images used in the last two resolves would
  fill at most a quarter of an atlas half its size. Older images are
  evicted and the rest repacked. Upstream the atlas only grows (to 8192).
- At the maximum size, the atlas is repacked once per resolve before an
  image is dropped.

There are unit tests in the vendored crate (35 pass, 4 new) and one in
`oxreact-canvas` (an image-less scene keeps the atlas size and does not
re-upload). Before and after, interleaved, 3 sessions each. "Before" is
`863643c5`, the same code without the fix:

| Run | Render thread p50 / p95, before | after | fps before | after |
| --- | --- | --- | --- | --- |
| real, scale 1, Fifo, pan 100 % / fit | 13.2 / 14.1, 15.8 / 17.0 | 2.1 / 2.4, 3.5 / 3.8 | 30.0, 27.7 | 30.1, 30.2 |
| synthetic, scale 1, Fifo, pan 100 % / 50 % | 13.4 / 14.6, 14.5 / 16.3 | 2.8 / 3.2, 3.1 / 4.1 | 29.0, 28.6 | 30.1, 30.2 |
| real, scale 1, mailbox, pan 100 % / fit | 12.6 / 13.4, 15.8 / 17.0 | 1.8 / 2.2, 2.9 / 3.7 | 36.5, 27.5 | 40.4, 48.3 |
| synthetic, scale 1, mailbox, pan 100 % / 50 % | 12.8 / 22.2, 7.0 / 18.2 | 2.4 / 2.8, 2.5 / 3.5 | 27.6, 25.2 | 41.0, 44.7 |
| real, scale 2, mailbox, pan 100 % / fit | 17.8 / 18.7, 18.9 / 22.7 | 4.8 / 8.0, 6.0 / 8.1 | 31.0, 27.6 | 47.9, 43.5 |
| synthetic, scale 2, mailbox, pan 100 % | 13.2 / 28.2 | 6.0 / 7.2 | 27.1 | 41.0 |
| real, scale 2, Fifo, pan 100 % | 17.8 / 19.0 | not measured: 9 of 9 sessions froze | 30.0 | - |

Zoom gestures move the same way: 1.9 to 5.7 ms after against 11.4 to
18.0 before. Under Fifo, 30 fps does not change; that cap is B1.

**Dropped images** (images Vello leaves undrawn because the atlas is full,
counted by the vendored crate), per presented frame over all bursts:

| Run | Before | After |
| --- | --- | --- |
| synthetic, scale 1, Fifo | 13.3 | 11.0 |
| synthetic, scale 1, mailbox | 16.0 | 11.1 |
| synthetic, scale 2, mailbox | 13.0 | 10.0 |
| real, scale 2, mailbox | 0.96 | 0.26 |
| real, scale 1, both modes | 0 | 0 |

The fix drops fewer images in every run. Per session, synthetic under Fifo
drops 5,266 to 5,350 after against 5,622 to 5,821 before. Mailbox sessions
draw about 50 % more frames after the fix, so their per-session totals are
higher (7,233 to 7,492 against 6,251 to 6,703); per frame they are lower.
The synthetic file needs 138 to 192 megapixels of images per frame at
100 %, more than an 8192x8192 atlas holds, so some drops are unavoidable
there.

**Pixels.** Same views, separate launches, mailbox, before against after:
the real file at scale 1 is identical apart from 1 pixel at fit. In every
other pair that differs (0.1 to 2.7 % of pixels), the fix draws whole
elements that the baseline is missing: dashed arrows, rectangles, a dashed
divider. The differing pixels are ink in the fix and background in the
baseline (8,535 of 8,535 on the real file at scale 2). Two bugs could
explain the baseline's losses, and this run does not tell them apart.
One is the atlas overflow. The other is Oxreact's path atlas, a scene with
no images: it throws the atlas away after the canvases, and only an
image-less canvas raster re-marked the overrides.

**Freeze: the nested compositor, not our path.** Under Fifo in headless
mutter, sessions freeze more often after the fix: 12 of 18 attempts
against 1 of 10 before. No mailbox session (36) froze. Evidence:

- When frozen, the render thread is idle: futex wait, CPU time flat. The
  document thread still answers test-control. No OOM or GPU error on
  stderr.
- The `WAYLAND_DEBUG` trace of two frozen sessions ends with a normal
  NVIDIA Fifo commit. It carries `wp_fifo_v1.set_barrier` and
  `wait_barrier`, `wp_commit_timer_v1.set_timestamp` (always the last
  presentation + 16.167 ms) and syncobj acquire and release points. Mutter
  never answers it: no frame callback, no `presented`, no buffer release.
  Hundreds of commits of the same shape before it were answered.
- `vkcube --wsi wayland --present_mode 2` (FIFO), with no Oxreact
  involved, froze in 6 of 6 runs in the same nested mutter (scale 1 and 2,
  500x500 to 2560x1530 windows), after 0.4 to 16 s. In mailbox it ran the
  full 30 s.
- The rate grows with the commit rate. After the fix, commits often come
  one vsync apart (13 to 28 times per session before the freeze, against
  3 to 13 at baseline). vkcube commits every vsync and freezes within
  seconds.

So it is NVIDIA's Fifo (fifo-v1 plus commit-timing) in headless mutter
51, and faster frames only hit it sooner. Whether a real GNOME session
has it is unverified: the live desktop was off limits. A 60 Hz Vulkan
app freezing within seconds on NVIDIA would be hard to miss there. A
one-minute check on the real session settles it: `vkcube --wsi wayland`
should keep spinning, and so should `dist/excal-forked` panning a large
file. If either freezes, the fix is to default to mailbox where the
surface offers it, or to add a present watchdog (B1 territory).

## B1 result (frame pacing)

Fork `perf` `bb48eebe`. After the first present, the render thread
latched only at the commit deadline: present time minus the smoothed
encode time. That waited even when the document had committed 8 ms
earlier, and it left no room for present and the compositor. Now the
render thread also latches as soon as a commit arrives and the document
has answered the pending tick (`TickChannel::answered`: not busy, and the
last tick sent is this one). A late commit still latches at the deadline.
The change is 10 lines plus a unit test. It also removes the
`OXREACT_COMMIT_LEAD_MS` knob.

The knob's earlier freezes were not the knob. Under mailbox, lead 8 ms ran
at 59.5 fps (2 sessions, no freeze). Under Fifo it froze, like everything
that commits at 60 Hz in the nested mutter (see the B0 freeze section).

Before is B0 (`b11651f8`), after is B1. Medians of 3 sessions. Latency
runs from the runtime receiving a wheel event to the submit of the first
frame committed after it (p50):

| Run | fps before | fps after | Latency before (ms) | Latency after (ms) |
| --- | --- | --- | --- | --- |
| real, scale 1, Fifo: pan 100 % / zoom 100 % / pan fit | 30.1 / 30.2 / 30.2 | 60.1 / 60.0 / 59.0 | 41.0 / 36.2 / 36.4 | 18.6 / 24.5 / 27.0 |
| real, scale 1, mailbox: pan / zoom 100 %, pan / zoom fit | 40.9 / 48.7 / 50.1 / 40.2 | 60.3 / 60.2 / 60.1 / 59.2 | 30.4 / 27.2 / 27.2 / 29.8 | 11.5 / 20.6 / 26.8 / 15.8 |
| synthetic, scale 1, mailbox: pan / zoom 100 %, pan / zoom 50 % | 41.4 / 42.3 / 45.2 / 38.8 | 59.2 / 60.2 / 60.3 / 54.7 | 28.9 / 29.7 / 28.4 / 30.5 | 14.4 / 22.2 / 16.6 / 18.4 |
| real, scale 2, mailbox: pan / zoom 100 %, pan / zoom fit | 44.4 / 44.0 / 43.9 / 42.0 | 60.2 / 59.4 / 50.1 / 56.4 | 28.7 / 28.8 / 28.8 / 28.9 | 17.6 / 14.0 / 24.8 / 17.6 |

The render thread does not change (1.7 to 6.2 ms p50). Latency is lower
in every row.

**Freezes.** Mailbox: none in 18 sessions, before or after. Fifo in the
headless mutter: every B1 session froze (9 of 9 attempts on the real
file, 9 of 9 on the synthetic one). It always happened after the first
two or three 60 fps bursts, and the last burst (zoom at fit) never
completed. Before, on B0: 0 of 3 and 2 of 5 at scale 1, and 7 of 7 at
scale 2 (stopped there). This is the compositor bug from the B0 section,
which freezes vkcube at 60 Hz in 6 of 6 runs: B1 makes Oxreact commit
every vsync, like vkcube. The Fifo rate rises beyond what B0 raised it to,
and no change on our side can avoid that in the headless mutter. On a
real session this needs the check already on Agustin's list (vkcube,
then `excal-forked` panning). If the real session freezes too, the
answer is mailbox where the surface offers it.

## C1 result (selection colour cache)

excal `main` `4b408cb` and `df1b5a3`, `app/src/host/oxreactSelectionColorWorkaround.ts`,
installed from `main.tsx` on Oxreact only, with a vitest file (6 tests).
On Excalidraw's `.excalidraw` container and interactive canvas,
`getComputedStyle(...)` answers `--color-selection` from a cache keyed by
the container's class list (the theme is one of its classes). The real
call runs only when another property is read. It finds the container
with a `parentElement` walk and `classList`, because Oxreact's
`Element.closest` flushes styles (0.28 ms per call right after a style
write).

Measured in the page (`getComputedStyle` + `getPropertyValue`, 120 wheel
events, real file, scale 1, mailbox, 3 sessions):

| Case | Before (ms per read) | After |
| --- | --- | --- |
| Shipped settings (render throttling on), 100 % / fit | 0.02 to 0.03 / 0.03 to 0.04 | 0.02 / 0.01 |
| Throttling off, 100 % / fit | 0.08 to 0.10 / 0.65 to 0.81 | 0.02 / 0.02 |
| Read right after a style write (micro bench) | 2.59 | 0.023 |

Excalidraw's static redraw is unchanged: 0.73 to 0.84 ms at 100 %, 7.3 to
8.1 ms at fit. With throttling on, the 3.7 ms of
[perf-pan-zoom.md](perf-pan-zoom.md) no longer appears in a pan. The read
lands when no style is dirty, so the cache saves about 0.02 ms per
redraw there. It saves up to 0.8 ms per redraw with throttling off, and
2.6 ms in any frame where React has just written styles before the read.
It is cheap insurance, not a frame-rate change.

## Real session (Fifo is safe)

On 2026-12-15 at 21:40, on athens in Agustin's own GNOME Shell 51.1 Wayland session (wayland-0), with
him away. The screen was not locked (`GetActive` false) and the displays
were on (`PowerSaveMode` 0, checked before every session). Two 1920x1080
monitors at 60 Hz, scale 1. His excal was closed. Every test process was
ours, ended by `timeout` or by the harness. Nothing was left running.

- `vkcube --wsi wayland --present_mode 2` (FIFO, `wp_fifo_v1` in the
  protocol trace): 60 s, 3,556 presents, 59.7 fps, longest gap 75 ms. A
  control run after the excal sessions gave the same: 59.7 fps, longest
  gap 69 ms. In the headless mutter the same command froze within 0.4
  to 16 s, every time.
- The B1 bench build (`dev.excal.app.bench`, fork `bb48eebe` with C1),
  under Fifo, on the real file with the usual bursts: 6 of 6 sessions
  completed with no freeze. fps per session: pan 100 % 59.0 to 60.5,
  zoom 100 % 58.8 to 60.3, pan fit 51.1 to 59.2, zoom fit 55.3 to 58.0.
  Wheel-to-submit p50: 8.4 to 14.9 ms (pan 100 %), 22.7 to 27.3 ms (pan
  fit).

Verdict: Fifo is safe in a real GNOME 51 session with B1. The freeze
belongs to the headless nested mutter used by the bench. The default
present mode stays Fifo. Headless bench runs that need 60 Hz should use
`OXREACT_PRESENT_MODE=mailbox`.

## B7: long frames on zoom changes (fixed on `perf-zoom`, see "Zoom settle")

Tool: `bench/zoomout.mjs` (branch `forked-runtime`). One gesture zooms
out from 100 % to fit (60 Ctrl+wheel events at 60 Hz), the other zooms
back in. It reports frame gaps from the first wheel event to 1.5 s after
the last, and splits each gap over 50 ms into render-thread stages and
document time. Build: B1 + C1, mailbox, 3 sessions (2 for scale 2
synthetic).

| Run | Gesture | Max frame (ms) | Frames over 50 ms | Render thread in the longest gap (ms) | of which Vello / alloc / eviction / retire | Canvases replayed | Document, commit to commit (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| real, scale 1 | out | 579 to 719 | 7 to 8 | 498 to 617 | 293-382 / 39-56 / 77-82 / 34-42 | 774 to 1,023 | 279 to 378 |
| real, scale 1 | in | 382 to 390 | 2 | 85 to 90 | 74-76 / 2 / 0 / 0 | 82 | 298 to 303 |
| real, scale 2 | out | 167 to 663 | 4 to 6 | 147 to 628 | 111-225 / 16-56 / 0-276 / 11-43 | 87 to 344 | 64 to 184 |
| real, scale 2 | in | 425 to 452 | 2 to 5 | 121 to 137 | 87-100 / 17-19 / 0 / 10 | 82 | 300 to 315 |
| synthetic-663, scale 1 | out | 1,058 to 1,258 | 8 to 10 | 904 to 1,088 | 523-659 / 79-119 / 182-188 / 56-61 | 1,376 to 1,634 | 539 to 586 |
| synthetic-663, scale 1 | in | 319 to 470 | 1 to 3 | 2 to 20 | small | 0 to 8 | 301 to 487 |
| synthetic-5000, scale 1 and 2 | out | over the 12 s test-control timeout | - | - | - | - | - |

As the zoom settles, Excalidraw redraws every visible element's cached
canvas at the new zoom, all in one task. That costs two things:

1. **Document thread, 280 to 590 ms.** Excalidraw regenerates the element
   bitmaps, and each one goes through Oxreact's Canvas 2D recorder. Zooming
   in is almost all this (render thread 2 to 137 ms of a 320 to 450 ms
   gap). Not split further. A CPU profile would separate Excalidraw's own
   work from Oxreact's Canvas JS (`DOMMatrix` per transform, stream buffer
   growth, seen in perf-pan-zoom.md).
2. **Render thread, one tick of 0.5 to 1.1 s** that replays 770 to 1,630
   canvases:
   - Vello: one full `render_to_texture` per canvas, about 0.38 ms each,
     almost all fixed cost (buffers, bind groups, 15 dispatches) for tiny
     scenes.
   - Allocation: a new texture per canvas version.
   - Eviction: the new versions push the canvas GPU budget over 1 GiB
     before the old versions retire, so live canvases are read back to host
     memory.
   - Retire: dropping the old versions.

Of the candidate causes, the atlas is not it. The long gaps dropped 0
images on the real file at scale 1, 28 at scale 2 and 40 on synthetic-663,
against 770 to 1,630 canvases replayed. Memory-block allocation is part
of the allocation column (39 to 119 ms), not a separate spike. The GPU
budget eviction does show up: a budget of 2 GiB
(`OXREACT_CANVAS_GPU_BUDGET_MB=2048`, real file, scale 1) removes eviction
and most of retire. The worst frame goes from 579-719 ms to 517-535 ms.
That trades VRAM headroom for 15 %, not a fix.

No small, safe fix exists, so nothing was changed. Options, by gain per
effort:

| Option | Addresses | Effort | Risk |
| --- | --- | --- | --- |
| Eviction aware of pending retirement: when the overage is covered by versions the same drain already freed, do not read live canvases back | eviction 77 to 276 ms, part of retire | S to M (1 day) | Medium: VRAM peaks above the budget until retire (the OOM history) |
| Batch small canvas rasters: one Vello scene for many element canvases in an atlas, then copy each region into its bitmap | most of the Vello 290 to 660 ms (one call instead of 800 to 1,600) | L (3 to 5 days) | Medium: canvases that sample canvases, text coverage passes, filters must keep their order |
| Canvas bitmap texture pool (B9) | allocation 39 to 119 ms, part of retire | M | Low to medium |
| Time-slice the drain (replay at most about 8 ms per tick, present the old frame meanwhile) | keeps the cursor and UI moving; the zoomed picture arrives no sooner | M | Medium |
| Oxreact Canvas JS (`DOMMatrix` reuse, stream buffers) | part of the 280 to 590 ms document time, share unknown until profiled | M | Low |
| Excalidraw: regenerate element caches progressively after a zoom (upstream PR) | the document half and the replay burst together | M, upstream | Depends on the maintainers |

My pick, if one more avenue is worth it: the eviction rule first (cheap,
-15 % measured with the budget knob), then batching small canvas rasters.
That is the only option that attacks the largest single cost on our
side. A profile of the zoom-in gap should come before any JS-side work.

## Zoom settle: profile (2026-12-17)

B7 read the zoom freeze as two halves, the document's regeneration (280
to 590 ms) and the render thread's replay. A CPU profile of the gesture
(`bench/zoomout.mjs --profile`, split by `bench/profile-split.mjs`) and the
frame timeline say otherwise. Real file, scale 1, mailbox.

**The page is not the problem.** The longest document task of the zoom-out
is 104 ms on Oxreact and 123 ms in Chromium (system Chrome, same prod
bundle, `--runtime chromium`). Of Oxreact's 104 ms, Excalidraw's own code
is 11 ms; the rest is the Canvas 2D and DOM bindings: the journal sink
48 ms, `document.js` 16 ms, `canvas*.js` 18 ms, native canvas calls 6 ms.
Chromium spends its time in the same place (`drawImage` 47 ms inclusive,
native canvas calls 43 ms). B7's "document" column was commit-to-commit
time: mostly the document blocked behind the render thread's tick, plus
Excalidraw's 300 ms `shouldCacheIgnoreZoom` debounce after the last zoom
step, which draws nothing and asks for no frame.

**The render thread was the freeze, and most of it was one canvas.** In
the 528 ms tick, 318 of the 815 submits were the static canvas. The
document journal seals a canvas's command run whenever another canvas
records (`deferRecord` in `canvas.ts`), so every element Excalidraw
regenerates splits the static canvas's redraw into one more submit. Each
submit was a full 1280x765 Vello raster plus a new texture version:
254 ms of Vello, 1.2 GB of allocations (the 86 ms of `alloc`), and the
GPU-budget eviction they caused.

**The rest is per-raster fixed cost.** The median element canvas is 216
pixels, yet each Vello render costs 0.28 ms on the CPU (resolve, a dozen
buffer uploads and dispatches, a submit). Text pays it per line: every
`fillText` rasters its own glyph coverage mask before the canvas raster,
398 masks in the settle tick.

Ranked fixes, by gain per effort:

| Fix | Addresses | Effort |
| --- | --- | --- |
| Merge a canvas's submits within a drain and raster once | static canvas 254 ms Vello, 86 ms alloc, eviction | M |
| Raster small independent canvases together (one Vello render, cells of a scratch texture) | element canvases, about 115 ms | M |
| Defer and batch glyph masks with their canvases | about 130 ms of mask rasters | M |
| Journal: stop sealing a run on every owner switch | document side, part of the 48 ms sink | M, upstream semantics |

## Zoom settle: fix (2026-12-17, fork `perf-zoom`)

Fork branch `perf-zoom` on top of `perf` `bbf33b42`, bench build pinned by
`forked-runtime`. Eight commits; the first three carry most of the gain:

- `a67b6d29` defers canvas rasters to the end of a resource drain. A
  submit replays into a Vello scene; the canvas gets its version at once,
  with the texture the raster will fill, and the next submit to the same
  canvas extends the same scene. Rasters run when the drain ends, or
  before a message that follows a watermark read: the sender flags those
  (`ResourceMessage::boundary`), and only those prefixes can be named by a
  frame or a readback, so no frame shows a raster that has not run or a
  merge cut in half. A version something samples is sealed; finishing in
  the order of last submits rasters every texture before the rasters that
  read it. A failed allocation drops Vello and every pending scene, so
  each deferred version keeps its streams and their prefixes and replays.
- `a1c86d0a` rasters small independent deferred canvases in one Vello
  render: each scene in its own cell of a scratch texture (on Vello's
  16-pixel tile grid, clipped), then copied out.
- `ad4b4186`, `f18e575d` defer solid-colour glyph masks with their canvas:
  masks raster in shared cells, and one render pass per batch colours
  them, one scissored draw per cell.
- `a18622ce`, `d067f12d` keep a merge and a batch under half of Vello's
  8192x8192 image atlas, counting every image a stream adds, so the
  merged static canvas cannot overflow it (it did on synthetic-663).
- `3d8d334c` (vendored `vello_encoding`) repacks the atlas largest first,
  and before an image is dropped starts the atlas over once and places the
  resolve's images largest first. At scale 2, Vello dropped 7211x2326
  element canvases from an atlas that was 15 % full.

The settle tick on the real file, scale 1: render thread 528 ms to 45 to
65 ms, Vello 368 ms to 18 to 27 ms, 1,137 MiB allocated to 18 MiB, no
eviction (was 6 to 132 ms).

Before is `perf` `bbf33b42`, after `perf-zoom` `d067f12d`. `bench/zoomout.mjs`,
mailbox, 3 sessions each, ranges (median). "Gap" is the longest time
between presented frames; it includes Excalidraw's 300 ms wait after the
last zoom step, when nothing is drawn and no frame is wanted. "Stall" is
the gap minus that idle time: how long the window could not show a new
frame. With 40 to 60 frames per gesture, p99 equals the maximum. The
synthetic file's fit zoom is 10.3 %, the real file's 10 %, so "fit" and
"10 %" are the same gesture here.

| Run | Gesture | Gap before | Gap after | Stall before | Stall after | Gaps over 50 ms, before / after | Longest render tick, before / after |
| --- | --- | --- | --- | --- | --- | --- | --- |
| real, scale 1 | 100 % to fit | 504-607 | 368-400 | 483-576 (522) | 116-219 (121) | 6-8 / 2-5 | 439-533 / 45-65 |
| real, scale 1 | fit to 100 % | 355-411 | 308-488 | 91-144 (110) | 51-133 (53) | 1-3 / 1-3 | 59-105 / 11-16 |
| synthetic-663, scale 1 | 100 % to fit | 1,054-6,017 | 454-515 | 998-5,874 (1,577) | 140-165 (153) | 6-7 / 4-9 | 954-5,837 / 71-96 |
| synthetic-663, scale 1 | fit to 100 % | 319-477 | 306-476 | 58-77 (64) | 48-57 (53) | 2-4 / 1-4 | 2-17 / 3-15 |
| real, scale 2 | 100 % to fit | 142-8,485 | 357-415 | 142-8,444 (224) | 118-142 (134) | 5 / 6-7 | 108-8,400 / 50-73 |
| real, scale 2 | fit to 100 % | 431-473 | 361-485 | 177-208 (205) | 67-129 (105) | 2-4 / 3-5 | 144-151 / 22-46 |
| synthetic-663, scale 2 | 100 % to fit | 237-2,248 | 440-450 | 237-2,248 (322) | 143-193 (145) | 3-4 / 6-9 | 59-2,173 / 73-76 |
| synthetic-663, scale 2 | fit to 100 % | 330-454 | 448-450 | 75-84 (77) | 82 (82) | 2 / 4-5 | 2-22 / 3-5 |

Two sessions of the old build on synthetic-663 at scale 2 never finished:
one render tick ran 9.6 s and test-control timed out. The new build has
more gaps over 50 ms in some rows because it keeps presenting frames while
Excalidraw regenerates the elements that come into view; the old build
sat in one long gap instead. Those frames are now document time (50 to
140 ms of paint for the regenerated elements), not render thread. One
real-file session at scale 1 had a 219 ms stall in which the render thread
(47 ms) and the document's paint (7 ms) account for little; the cause is
open. Other work was loading the machine (load average 5 to 7) during
these runs.

**Pixels.** `bench/zoom-shots.mjs`, the settled view after each gesture,
one view per launch, old build against new, every channel difference
counted. Where neither build drops an image:

| View | Pixels that differ | Largest difference | Over 24 levels |
| --- | --- | --- | --- |
| real, scale 1, 100 % after a pan | 127 | 12 | 0 |
| real, scale 1, settled at fit | 5,027 (0.5 %) | 26 | 24 |
| real, scale 1, back at 100 % | 300 | 12 | 0 |
| real, scale 2, 100 % after a pan | 70 | 14 | 0 |

Every difference is at a glyph edge. A cell offset changes the f32
rounding of glyph outlines, which can move a mask pixel by one level (and,
under hinting, round a glyph's baseline the other way); the coverage
transfer amplifies that into up to 26 levels at the 1 to 2 pixel tall text
at fit. No element differs. The batching makes this vary between runs of
the new build too (up to 26 levels); the old build is bit-identical
between runs.

Elsewhere the old build drops images and the new one fewer. Real file at
scale 2: 28 dropped (fit) and 21 (back at 100 %) before, 0 and 1 after; the
differing pixels are elements the old build leaves out. Synthetic-663:
both drop (its images exceed the atlas), 28 to 126 per session before, 16
to 82 after, and the differences are the elements each one drops (the
dashed arrow missing in the old build at 100 %, for one).

Tests, all passing: oxreact-canvas 21 (4 new), oxreact-gpu lib 57 (7 new
GPU tests: merge, watermark boundary, sampled canvas, replay after Vello
goes, batched against alone, batched glyph masks, merge limit), oxreact-gpu
`static_scene` 41 and `debug_overlays` 7, vendored `vello_encoding` 37 (2
new). Three `static_scene` tests now read the watermark for the prefixes
they read back, as frames and readbacks do. `drive.mjs` passes 14 of 14 on
the bench build.

Reproduce, from `hosts/oxreact` on `forked-runtime`:

```sh
# zoom gestures with the render split; --profile DIR adds CPU profiles,
# --runtime chromium runs the same gesture in Chrome on a built web dir
OXREACT_RENDER_TIMING=1 OXREACT_PRESENT_MODE=mailbox bench/headless-mutter.sh \
  node bench/zoomout.mjs dist/excal-bench-forked $F --runs 3 --out z.json
node bench/profile-split.mjs DIR/1-out.cpuprofile
# pixel check: one view (z1, out, in) per launch, then compare
OXREACT_PRESENT_MODE=mailbox bench/headless-mutter.sh \
  node bench/zoom-shots.mjs dist/excal-bench-forked $F out a.png
node bench/zoom-shots.mjs --compare a.png b.png
```

**Next.** The settle is now page-bound: the document's settle task (100 to
120 ms, Chromium 123 ms on the same bundle) and then about 50 ms of
render thread. In the document, 48 ms is the journal sink; a runtime that
did not seal a canvas run on every owner switch would send about 300
fewer submits per settle. On the render thread, Vello's CPU work for the
glyph runs of a batch (18 to 27 ms) is the largest piece left.

## Installed (2026-12-17, athens, zoom settle)

`~/.local/bin/excal` is now the production build of branch
`forked-runtime` pinned at fork `perf` `6ae828c4` (the zoom-settle work,
"Zoom settle: fix" above; `perf` fast-forwarded from `perf-zoom` and
pushed to `origin`). Built with `npm run build:forked`, installed with
`desktop/install.sh` (rename).

- sha256 `a1747897f7ec2e52112d5f3d99e7bd5a4d960356024caf132f8f38dcb00aa136`
- Checks on the same source: `drive.mjs` 14 of 14 on the bench build
  (headless), app vitest 164 of 164.

Rollback to the previous build (`perf` `bbf33b42`, sha256
`b8985303...`). The older binaries below stay valid too:

```sh
~/Projects/excal/desktop/install.sh --binary ~/.local/share/excal/rollback/excal-perf-bbf33b42
```

## Installed (2026-12-17, athens)

`~/.local/bin/excal` is now the production build of branch
`forked-runtime` `c927134`. The pin is fork `perf` `bbf33b42`: the
2026-12-15 build plus the Vello stroke-spike fix (stubs at rough
rectangle corners, docs/canvas-corner-stubs.md). `perf` is pushed to
`origin` (BurnedP/oxreact) as a backup. Built with
`npm run build:forked`, installed with the fixed `desktop/install.sh`
(`851cc49`: temp file in `~/.local/bin`, sha256 check, rename), while
the running excal kept its old binary.

- sha256 `b8985303f41a8c2446206ade036cd9d7d31f60ded6c50770e738047db0e710bd`
- Checks on the same source: `drive.mjs` 14 of 14 on the bench build
  (headless), app vitest 164 of 164.

Rollback to the 2026-12-15 build (`perf` `bb48eebe`, sha256
`4c3d3986...`). The older binaries below stay valid too:

```sh
~/Projects/excal/desktop/install.sh --binary ~/.local/share/excal/rollback/excal-perf-bb48eebe
```

## Installed (2026-12-15, athens)

`~/.local/bin/excal` is now the production build (`dev.excal.app`) of
branch `forked-runtime` `ce06dd2`. The pin is fork `perf` `bb48eebe`:
B0 atlas, B1 pacing, and the render timing, off unless its variable is
set. The app has C1. Built with `npm run build:forked`, installed with
`desktop/install.sh --binary hosts/oxreact/dist/excal-forked`.

- sha256 `4c3d3986234dad060e869178b8792579bf89e7cc8a6bf4594a3f87110c237744`
- Checks on the same source: `drive.mjs` 14 of 14 on the bench build,
  app vitest 164 of 164. The installed binary presents its first frame on
  a fixture copy in the headless mutter. Edit, save and close cannot be
  driven without test-control, so they were checked on the bench build:
  saved, then the process exited 150 to 200 ms after its last window
  closed (exit code 0). The stock 0.6.1 bench build does the same.
- The `perf` branch exists only in `~/Projects/oxreact-fork`. The build
  clones from that sibling checkout, so nothing was pushed.

Rollback (both binaries stay in place; the script copies them):

```sh
# the earlier fork trial (6831c3a)
~/Projects/excal/desktop/install.sh --binary ~/.local/share/excal/rollback/excal-fork-trial-6831c3a
# stock Oxreact 0.6.1
~/Projects/excal/desktop/install.sh --binary ~/.local/share/excal/rollback/excal-stock-0.6.1
```

The process that stayed alive after its last window closed (tasks/todo.md)
did not reproduce. The host exits only when no window is open *and* no
window is still retiring (`window.rs`, the `retiring` set). A render or
document thread that never finishes after a close would leave the main
thread idle in epoll wait, which matches the report. The headless close
path cannot show this. To catch it next time, run
`cat /proc/$(pgrep -x excal)/task/*/comm` while it lingers.

## Method

### Instrumentation (fork, branch `perf`)

`OXREACT_RENDER_TIMING=1` with `OXREACT_FRAME_TIMELINE` adds a `split` to
each timeline frame. Off, each timing call returns after reading one cached
flag. Code: `crates/oxreact-canvas/src/timing.rs` (thread-local recorder,
spans), call sites in `oxreact-canvas` (decode, Vello, texture allocation,
counts), `oxreact-gpu` (drain, uploads, residency, retire, prepare, path
atlas, wait for the previous frame, acquire) and `oxreact-host` (latch,
encode, present, timeline output). Stages, all CPU clocks on the render
thread:

| Stage | What it holds |
| --- | --- |
| latch | `pipeline.adopt`: resource drain, frame adoption, retirement |
| drain | applying queued resource messages |
| canvas | replaying canvas command streams, everything included |
| decode | decoding command streams |
| vello | Vello `render_to_texture` on the CPU: resolve, buffer upload, recording, submit |
| alloc | `create_texture` for each new canvas bitmap |
| upload | image, glyph and gradient uploads |
| residency | canvas GPU budget: eviction and restore |
| retire | freeing resources no frame can show any more |
| encode | the window scene: `render_cached` on the window renderer |
| prepare | instances, paths and canvas residency of the display list (part of encode) |
| paths | Vello raster of the frame's vector paths into the path atlas (part of prepare) |
| windowWait | waiting for the previous window frame's GPU work |
| present | acquire, blit, present |

Counts per tick: canvases replayed, empty canvases, Vello rasters (and
empty ones), raster pixels, `drawImage` calls, image pixels sampled, hairline
strokes, stream bytes, upload bytes, allocated bytes. One record per
replayed canvas: id, size, stream bytes, images, rasters, total, Vello CPU,
GPU.

**GPU time.** `OXREACT_RENDER_TIMING=sync` waits for the GPU (empty queue)
before and after each canvas raster, path atlas raster, window submit and
present blit, and records the after-wait as GPU time. This is CPU-side
submit-and-poll timing, not timestamp queries: Vello records and submits its
own command buffer inside `render_to_texture`, so a timestamp written before
it would also count the time the GPU waits for the CPU to encode the scene.
Two caveats. Sync mode serializes CPU and GPU, so only its GPU columns mean
anything. And with the GPU idle between small submits the driver clocks
down: light work reads high (an empty raster read 2.15 ms of GPU with the
atlas kept, against 0.2 ms at baseline).

### Bench (`~/Projects/excal-fork-runtime`, branch `forked-runtime`)

`bench/panzoom.mjs` as in [perf-pan-zoom.md](perf-pan-zoom.md): per zoom, set
the view, one warm-up burst, one measured burst of 120 wheel events at
60 Hz (pan, then Ctrl+wheel zoom). New: with `OXREACT_RENDER_TIMING` in the
environment it adds `split` per burst (`renderSplitStats` in
`panzoom-stats.mjs`), `bench/render-split-report.mjs` prints the tables, and
`bench/panzoom-merge.mjs` merges single-session runs.

Every number is the median over sessions (3 per configuration, 2 for the
synthetic file in mailbox mode, 1 for sync runs) of the per-burst p50 or
p95 over presented frames. "fps" is presented frames per second over the
burst. Scale 1 is a 1280x800 virtual monitor (canvases 1280x765), scale 2 is
2560x1600 (canvases 2560x1530). Zooms: 100 % and 50 % for the synthetic
file (its 30 % zoom-out timed out on the stock runtime too), 100 % and fit
(10 %) for the real file.

Runs were one session per launch, retried when a burst drew nothing. That
is the known headless-mutter freeze (the window stops getting frame
callbacks; "Known limits" in `hosts/oxreact/README.md` on branch
`forked-runtime`). Its rate jumped with the experiment at scale 2: on the real
file, 7 of 8 sessions froze with Fifo and the atlas kept, 0 of 4 at
baseline. Scale-2
comparisons therefore use `OXREACT_PRESENT_MODE=mailbox` for both sides.

Three whisper jobs from another session held all 12 cores until 16:25. The
build waited; no measurement ran during them.

## Results

### Per-stage split, baseline (Fifo, CPU clocks, ms p50 / p95)

| File | Scale | Gesture | Zoom | fps | Render thread | Canvas replay | of which Vello CPU | Texture alloc | Retire | Window encode | Present |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| synthetic-5000 | 1 | pan | 100 % | 28.5 | 13.3 / 21.8 | 12.5 / 21.1 | 12.1 / 20.5 | 0 / 0.1 | 0 / 0 | 0.7 / 5.2 | 0.3 / 0.3 |
| synthetic-5000 | 1 | zoom | 100 % | 29.8 | 15.2 / 15.7 | 14.4 / 14.8 | 13.8 / 14.2 | 0.1 / 0.1 | 0 / 0 | 0.8 / 0.9 | 0.3 / 0.4 |
| synthetic-5000 | 1 | pan | 50 % | 29.5 | 14.2 / 14.7 | 13.4 / 13.9 | 12.6 / 13.1 | 0 / 0 | 0 / 0 | 0.8 / 0.8 | 0.3 / 0.3 |
| synthetic-5000 | 1 | zoom | 50 % | 24.5 | 14.2 / 16.9 | 13.4 / 16.0 | 12.6 / 14.4 | 0 / 0 | 0 / 0.1 | 0.8 / 5.2 | 0.3 / 0.4 |
| real 663 | 1 | pan | 100 % | 30.1 | 12.9 / 13.6 | 12.2 / 12.8 | 12.0 / 12.5 | 0 / 0.1 | 0 / 0 | 0.7 / 0.8 | 0.3 / 0.3 |
| real 663 | 1 | zoom | 100 % | 28.9 | 13.3 / 14.0 | 12.6 / 13.2 | 12.3 / 12.9 | 0 / 0.1 | 0 / 0 | 0.7 / 0.8 | 0.3 / 0.3 |
| real 663 | 1 | pan | 10 % | 27.2 | 15.9 / 17.7 | 15.1 / 17.2 | 14.0 / 15.7 | 0 / 0.1 | 0 / 0.1 | 0.8 / 0.9 | 0.3 / 0.4 |
| real 663 | 1 | zoom | 10 % | 29.7 | 15.0 / 16.4 | 14.2 / 15.5 | 13.4 / 14.5 | 0 / 0.1 | 0 / 0 | 0.8 / 0.9 | 0.3 / 0.4 |
| synthetic-5000 | 2 | pan | 100 % | 24.8 | 12.8 / 19.2 | 9.8 / 16.0 | 8.2 / 13.6 | 1.3 / 2.2 | 1.7 / 2.6 | 1.8 / 6.9 | 0.3 / 0.4 |
| synthetic-5000 | 2 | zoom | 100 % | 24.7 | 13.6 / 19.8 | 10.4 / 16.5 | 8.8 / 13.3 | 1.3 / 2.0 | 1.7 / 2.6 | 1.8 / 6.4 | 0.3 / 0.3 |
| synthetic-5000 | 2 | pan | 50 % | 9.5 | 7.7 / 127.2 | 0 / 125.4 | 0 / 20.7 | 0 / 1.9 | 1.6 / 2.9 | 4.5 / 9.2 | 0.3 / 0.6 |
| synthetic-5000 | 2 | zoom | 50 % | under 1 | 798 (1 frame) | 794 | 139 | 5.1 | 2.7 | 1.8 | 0.3 |
| real 663 | 2 | pan | 100 % | 30.0 | 17.7 / 18.2 | 14.2 / 14.6 | 12.2 / 12.7 | 1.8 / 1.9 | 1.7 / 1.8 | 1.8 / 1.9 | 0.3 / 0.3 |
| real 663 | 2 | zoom | 100 % | 30.0 | 18.0 / 18.9 | 14.4 / 15.2 | 12.4 / 13.0 | 1.8 / 2.1 | 1.7 / 1.8 | 1.8 / 1.9 | 0.3 / 0.3 |
| real 663 | 2 | pan | 10 % | 25.8 | 16.8 / 22.0 | 13.6 / 18.2 | 11.5 / 14.5 | 1.5 / 2.2 | 1.5 / 3.0 | 1.6 / 6.5 | 0.3 / 0.4 |
| real 663 | 2 | zoom | 10 % | 27.1 | 18.5 / 27.2 | 14.7 / 24.7 | 11.8 / 21.7 | 1.7 / 2.5 | 1.6 / 2.9 | 1.6 / 2.0 | 0.3 / 0.4 |

Stages not in the table stayed at or near 0 ms p50 in every row: decode
(0.06 to 0.09), uploads (0: no images or glyphs arrive while panning),
residency (0), wait for the previous frame (0 to 0.1), acquire (0 to 0.1).
Window encode is 0.5 to 0.6 ms of prepare (0.35 to 0.4 of it the path
atlas) plus tile encoding.

The synthetic file at 50 % and scale 2 is a different problem: zooming
makes Excalidraw rebuild hundreds of element canvases of up to 16.8
megapixels each, and single frames take 0.1 to 0.8 s of canvas replay and
residency work. That is B7 territory (memory), not the steady-state split.

### Where Vello's CPU time goes (baseline, per frame)

Per rendered frame with three canvas replays, in replay order, Vello CPU
p50 (p95), from the raw per-canvas records of all 14 baseline sessions
without sync:

| Raster | Scale 1 | Scale 2 |
| --- | --- | --- |
| 1st: interactive canvas, empty scene | 4.49 to 4.66 (5.0 to 5.8) | 4.23 to 4.62 (4.9 to 7.9) |
| 2nd: interactive canvas again, empty scene | 0.27 to 0.29 (0.33 to 0.41) | 0.25 to 0.28 (0.32 to 0.41) |
| 3rd: static canvas, background + one `drawImage` per element | 7.36 to 7.78 (8.2 to 9.4) | 6.37 to 7.38 (7.6 to 9.0) |
| path atlas (window prepare) | 0.36 to 0.38 | 0.31 to 0.37 |

The same empty scene costs 4.6 ms the first time in a frame and 0.28 ms the
second time. The static raster costs the same at scale 1 and 2 (4x the
pixels) and the same with 0.4 or 190 megapixels of images. The cause, read
in `vello_encoding` 0.12 `resolve.rs` and `vello` 0.12 `render.rs`:

1. A scene without image patches (a cleared canvas, solid strokes, the
   path atlas) takes `resolve_solid_paths_only` and returns
   `Images::default()`, an atlas of 0x0.
2. `render_encoding_full` sees a size that differs from the persistent
   atlas, records `free_image` on it and makes a 1x1 one.
3. The next scene with images resolves to the image cache's size, which
   never shrinks once it has grown (up to 8192x8192, 256 MiB; the
   synthetic file's 138 to 192 megapixels of images need the maximum). Vello creates that texture again, and Oxreact's
   workaround for step 2 (`mark_override_image_dirty` after a patchless
   scene, `oxreact-canvas/src/lib.rs`) makes it copy every element canvas
   back in.

So each frame frees and allocates the whole atlas (up to 256 MiB of GPU
memory) and copies every visible element bitmap. Excalidraw redraws the empty interactive canvas
twice per frame while panning, so this never stops.

Image pixels sampled per frame were 10 to 39 megapixels for the real file
at 100 % and 138 to 192 megapixels for the synthetic one. The latter does
not fit in an 8192x8192 atlas at all, so some elements are dropped
silently (see `docs/upstream/vello-atlas-silent-drop.md`); keeping the
atlas does not change that.

### GPU time (sync mode, ms p50 / p95 per raster or per frame)

| | Baseline, scale 1 | Baseline, scale 2 | Atlas kept, scale 1 | Atlas kept, scale 2 |
| --- | --- | --- | --- | --- |
| Static canvas raster | 6.20 to 6.24 / 7.5 to 7.9 | 6.50 to 6.55 / 8.0 to 24.2 | 0.35 / 4.6 | 0.75 / 5.1 |
| Empty canvas raster | 0.20 to 0.21 / 0.3 to 0.4 | 0.37 to 0.38 / 0.5 to 0.6 | 2.15 / 2.6 (clock-down) | 0.66 / 3.2 |
| Window scene | 0.55 / 0.6 to 0.8 | 1.82 to 1.84 / 1.9 to 6.0 | 3.04 / 4.5 (clock-down) | 2.92 / 6.4 |
| Path atlas | 0.04 to 0.06 / 0.06 to 0.3 | 0.04 / 0.05 to 0.3 | 0.98 / 1.5 (clock-down) | 0.53 / 0.9 |
| Present blit | 0.07 / 0.13 to 0.15 | 0.10 / 0.16 to 0.3 | 0.19 / 0.7 | 0.12 / 0.6 |

The baseline static raster is 6.2 ms of GPU for 1 to 4 megapixels of
output, almost all of it the new atlas (allocation, wgpu's zero-fill of
unwritten texels, the copies). With the atlas kept it falls to 0.35 to
0.75 ms. The atlas-kept columns for small work read high because the GPU
clocks down between sync waits; CPU mode shows the GPU keeping up
(wait for the previous frame 0 to 0.1 ms in every run).

### Experiment: keep Vello's atlas (`OXREACT_VELLO_KEEP_ATLAS=1`)

Scale 1 is Fifo; scale 2 is mailbox for both rows (see Method).

| File | Scale | Gesture | Zoom | Render thread, baseline | Render thread, atlas kept | Vello CPU, baseline / kept | fps, baseline / kept |
| --- | --- | --- | --- | --- | --- | --- | --- |
| real 663 | 1 | pan | 100 % | 12.9 / 13.6 | 2.4 / 2.7 | 12.0 / 1.5 | 30.1 / 30.1 |
| real 663 | 1 | zoom | 100 % | 13.3 / 14.0 | 2.4 / 2.7 | 12.3 / 1.4 | 28.9 / 30.1 |
| real 663 | 1 | pan | 10 % | 15.9 / 17.7 | 3.8 / 4.3 | 14.0 / 1.8 | 27.2 / 30.2 |
| real 663 | 1 | zoom | 10 % | 15.0 / 16.4 | 3.2 / 3.7 | 13.4 / 1.7 | 29.7 / 30.1 |
| synthetic-5000 | 1 | pan | 100 % | 13.3 / 21.8 | 2.8 / 3.8 | 12.1 / 1.6 | 28.5 / 29.8 |
| synthetic-5000 | 1 | zoom | 100 % | 15.2 / 15.7 | 3.0 / 3.6 | 13.8 / 1.7 | 29.8 / 29.5 |
| synthetic-5000 | 1 | pan | 50 % | 14.2 / 14.7 | 3.5 / 4.2 | 12.6 / 2.0 | 29.5 / 30.1 |
| synthetic-5000 | 1 | zoom | 50 % | 14.2 / 16.9 | 4.5 / 5.7 | 12.6 / 2.4 | 24.5 / 30.1 |
| real 663 | 2 | pan | 100 % | 17.7 / 18.2 | 5.0 / 6.4 | 12.2 / 1.0 | 31.4 / 44.5 |
| real 663 | 2 | zoom | 100 % | 13.3 / 20.8 | 5.1 / 6.5 | 8.8 / 1.1 | 25.8 / 41.9 |
| real 663 | 2 | pan | 10 % | 13.7 / 22.1 | 6.5 / 8.4 | 9.3 / 1.2 | 26.0 / 42.4 |
| real 663 | 2 | zoom | 10 % | 18.7 / 23.3 | 6.4 / 8.2 | 12.7 / 1.2 | 28.1 / 41.4 |
| synthetic-5000 | 2 | pan | 100 % | 15.6 / 32.7 | 5.8 / 8.5 | 10.6 / 1.4 | 26.7 / 41.7 |
| synthetic-5000 | 2 | zoom | 100 % | 12.8 / 25.9 | 5.6 / 7.4 | 8.5 / 1.3 | 25.1 / 40.7 |

At scale 2 with the atlas kept, the rest of the 5.0 to 6.5 ms is texture
allocation 1.3 to 1.4, window encode 1.7 to 1.9, retire 0.7 to 0.8, Vello
1.0 to 1.4, present 0.3.

With mailbox presentation at scale 1 (real file, 3 sessions each), the
render thread falls the same way and the frame rate moves:

| Gesture | Zoom | Render thread, baseline | Render thread, atlas kept | fps, baseline | fps, atlas kept |
| --- | --- | --- | --- | --- | --- |
| pan | 100 % | 12.9 / 13.7 | 1.8 / 2.2 | 35.7 | 57.0 |
| zoom | 100 % | 13.2 / 14.4 | 2.1 / 2.5 | 28.5 | 40.8 |
| pan | 10 % | 13.9 / 23.3 | 3.3 / 3.9 | 28.3 | 49.1 |
| zoom | 10 % | 13.1 / 28.9 | 3.1 / 3.7 | 30.0 | 41.5 |

Mailbox is not the shipped mode and does not fix pacing; it shows what the
render thread allows once Fifo's barrier is out of the way.

**Pixel check.** Same view, separate launches, baseline against atlas
kept (mailbox), after a short pan: the real file at scale 1 is identical
at 100 % and fit (0 pixels differ). The other pairs differ in 0.2 to
0.8 % of pixels, and every difference is a whole element that one side
draws and the other does not, in both directions: a dashed arrow missing
at baseline, a blue arrow missing with the atlas kept. That is Vello
dropping images from an over-full atlas (`vello-atlas-silent-drop.md`),
with a different eviction history in each run. No partial or shifted
pixels. The anchor itself changes nothing visible; it does not fix the
silent drops either.

### Experiment: commit lead (`OXREACT_COMMIT_LEAD_MS`)

The frame clock sets the commit deadline at `present_at - lead`, with
`lead` the smoothed encode time clamped to 1/8 to 1/2 of an interval. With
the atlas kept, at scale 1 (6 sessions, 2,894 frames), the timeline shows
the latch at vsync + 13.4 ms (p5 8.4, p95 14.5), encode end at
vsync + 16.7 and submit at vsync + 17.0 (p95 18.3). 76 % of frames reach
the compositor after the 16.7 ms present target and the rest too close to
it; all show one vsync later. The document committed at vsync + 5.1
(p95 10.3), so the render thread waited about 8 ms for a frame it already
had. The lead counts only the render thread's own time, not present
(0.3 ms) or the compositor's latch margin.

The knob replaces the lead with a fixed value. 15 ms (one frame behind):
every session froze or drew 8 to 42 frames in the first burst and none
after. 8 ms with the atlas kept: 4 of 4 sessions froze after one rAF (the
first overlapped the end of another bench run; the other three ran
alone). A
deadline earlier than the document's commit seems to trigger the
starvation already described in `docs/upstream/oxreact-canvas-frame-pacing.md`
(`adopt_before` keeps swapping in a newer late frame, nothing presents,
the compositor sends no frame callback, so no tick ever comes). B1 is not
a one-line change; it needs the latch to take the newest committed frame
as soon as it is ready, and a lead that counts present and the
compositor's margin.

## Avenues ranked

"Addresses" is the ms of the scale-1 render thread (p50, real file, pan
100 %, 12.9 ms baseline; scale 2 in brackets, 17.7 ms) that the avenue
removes or moves, from the numbers above.

| Avenue | Addresses (ms) | Expected gain | Effort | Risk | Measured? |
| --- | --- | --- | --- | --- | --- |
| **B0 (new): keep Vello's image atlas** across scenes without images | 10.5 of 12.9 (12.7 of 17.7) | render thread to 2.4 to 4.5 ms (5.0 to 6.5 at scale 2). Mailbox: 36 to 57 fps (scale 1 pan), 31 to 45 (scale 2). Fifo stays 30 until B1 | S: the experiment is 60 lines; a proper fix also drops the dirty re-mark workaround, or patches Vello to keep the atlas for patchless scenes | Low: one transparent pixel per scene; pixel check above. Watch the nested-mutter freeze rate at scale 2 | Yes |
| **B1: frame pacing** | after B0, the 0.4 to 1.4 ms by which frames miss the present target; before B0, none (13 to 16 ms render + 0.3 present does not fit 16.7) | 30 to 60 fps at scale 1 if the document commits in time (it does at 100 %: vsync + 3.5 to 10.6) | M | Medium: the naive knob froze the page | Knob tried, not viable |
| **C1: cache the selection colour** | 0 on the render thread; 3.7 ms of document JS per redraw at 100 % (perf-pan-zoom.md) | earlier commits, which B1 needs at 60 Hz | S | Low | Earlier, not re-measured |
| **B3: skip empty canvases** | 2 of 3 rasters per frame. After B0: 1.0 to 1.2 ms at scale 1 (0.6 to 0.8 + 0.4), about 2.5 ms at scale 2 (their alloc, retire and Vello). Before B0 it would not remove the churn: the path atlas is also patchless | 1 to 2.5 ms | S | Low | Per-raster records |
| **B9 (new): reuse canvas bitmap textures** instead of allocating one per raster | scale 1: 0.1; scale 2: 1.3 to 1.8 alloc + 0.7 to 1.7 retire | about 2 ms at scale 2 (less after B3) | S to M | Low to medium (a texture still read by an in-flight frame must not be reused) | Yes (stage times) |
| **B7: memory blocks / replay failed draws** | steady state 0; synthetic 50 % at scale 2: frames of 0.1 to 0.8 s and freezes | stability on large zoom-outs | S to M | Low | Indirect |
| **B4: composite canvases into the window pass** | canvases are already instances in the window raster; what is left is the tile copy and the present blit: about 0.1 to 0.5 of the 0.7 (1.8) ms window encode and 0.1 ms blit | under 0.5 ms | M | Medium | Yes (stage times) |
| **B2: image-only fast path** | after B0 the static raster is 0.35 to 0.8 ms CPU and 0.35 to 0.75 ms GPU | under 1 ms | M to L | Medium (clip, transform, alpha) | Yes |
| **B6: Vello AA / fine-raster knobs** | Oxreact already uses `AaConfig::Area`, Vello's cheapest mode; nothing cheaper to switch to | about 0 | S | - | By reading `vello_options` |
| **B5: damage tracking** | pans redraw everything (0); non-pan frames are bounded by the post-B0 render thread, 2.4 ms | under 2 ms, and only for selection and edits | L | Medium | No |

## Recommended order

1. **B0, keep the atlas.** 80 % of the render thread for a small change.
   It is also the likely root of two correctness bugs already drafted
   upstream: the path atlas is a patchless scene rendered after the
   canvases, so on a frame where the interactive canvas has images
   (hairline strokes become images), nothing re-marks the overrides and
   the static canvas samples an empty new atlas. That matches "select,
   then pan, and the drawing disappears" (`oxreact-hairline-blank-canvas.md`).
   Not verified; worth one test when B0 lands.
2. **B1, pacing.** After B0 it is the only thing between 30 and 60 fps at
   scale 1. Do it together with the `adopt_before` starvation fix.
3. **C1, selection colour.** Cheap, and it moves commits earlier, which
   B1 needs at 100 % zoom.
4. **B3, skip empty canvases**, then **B9, texture reuse.** Together about
   1 ms at scale 1 and 3 to 4 ms at scale 2, which matters on zenbook.
5. **B7** for stability on large zoom-outs.
6. Stop there and re-measure on zenbook (Iris Xe, scale 2) before B4, B2
   or B5. On athens none of them can address more than 1 ms after B0.

## Not measured

- GPU timestamps inside Vello's passes (see Method): GPU numbers are
  submit-and-poll times, inflated by clock-down for small work.
- B1 itself: the knob froze the page; the real change was out of scope.
- Zenbook, real GNOME session, Tauri: athens headless only.
- Scale 2 with Fifo and the atlas kept: 6 of 7 sessions froze in the
  nested compositor, so scale-2 comparisons use mailbox.
- The synthetic file below 50 % zoom: the 30 % zoom burst timed out
  waiting on the runtime's channel at baseline already.

## Reproduce

Fork: `perf` (`dda07faa` timing, `2588a0f1` commit-lead knob, `2d3322d1`
atlas knob). Build excal on it from `hosts/oxreact` of the
`forked-runtime` worktree: set `branch` to `perf` and `commit` to the
hash in `oxreact-fork.json`, then
`CARGO_BUILD_JOBS=6 nice -n 19 npm run build:forked-bench`.

```sh
F=../../bench/fixtures/synthetic-5000.excalidraw
OXREACT_RENDER_TIMING=1 bench/headless-mutter.sh node bench/panzoom.mjs \
  oxreact dist/excal-bench-forked $F --runs 1 --zooms 1,0.5 --out r1.json
node bench/panzoom-merge.mjs all.json r1.json r2.json r3.json
node bench/render-split-report.mjs all.json
# GPU times: OXREACT_RENDER_TIMING=sync. Atlas experiment:
# OXREACT_VELLO_KEEP_ATLAS=1. Scale 2: MON=2560x1600@60 SCALE=2, and
# OXREACT_PRESENT_MODE=mailbox to avoid the nested-mutter freeze.
```
