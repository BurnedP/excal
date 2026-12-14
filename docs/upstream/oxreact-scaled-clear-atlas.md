# Draft upstream issue for Oxreact (not filed)

Agustin decides whether and when to file this. Version checked: `@oxreact/cli`
0.6.1 (runtime source `crates/oxreact-canvas/src/lib.rs`), Vello 0.12.0
(`vello_encoding/src/{image_cache,resolve}.rs`). Reproduced on Linux with
Intel Iris Xe (Mesa ANV, Vulkan) and NVIDIA RTX 3070 (Vulkan), GNOME
mutter 51 nested headless, virtual monitor 2880x1800 at scale 2.

---

**Title:** At a display scale of 2, `drawImage` of cached canvases draws nothing after a few frames: every scaled `clearRect` puts a window-sized image into Vello's atlas

**What happens**

In Excalidraw (`@excalidraw/excalidraw` 0.18.0-0d9da45, unmodified) on a
scale-2 display, draw 35 rectangles with the rectangle tool and press
Escape. Every rectangle disappears. The static canvas reads back
(`getImageData`) as plain background, although Excalidraw still calls
`drawImage` for each element's cached canvas. A 1 px scroll (a full
redraw) does not bring them back. At scale 1 the same steps work, also
with a 2880x1765 window (the same pixel count as the scale-2 window).
Chromium at device scale factor 2 on the same machine works.

| Steps (35 rectangles, then Escape) | rectangles missing |
| --- | --- |
| Oxreact, scale 2, 1440x865 CSS px (2880x1730 px), Intel | 35 of 35 (2 of 2 runs) |
| Oxreact, scale 2, same, NVIDIA | 35 of 35 |
| Oxreact, scale 2, `OXREACT_GPU_BACKEND=gles`, Intel | 35 of 35 (2 of 2 runs) |
| Oxreact, scale 2, small 800x560 CSS px window, Intel | 1 and 35 of 35 |
| Oxreact, scale 1, 2880x1765 CSS px, Intel | 0 (2 of 2 runs) |
| Oxreact, scale 1, 1440x865 CSS px, Intel and NVIDIA | 0 |
| Chromium 149, device scale factor 2, Intel | 0 |
| Oxreact, scale 2, page clears in the identity transform (below) | 0 |

**Why (from reading the source)**

1. `Playback::clear` resets the scene (no previous bitmap) only when the
   clear covers the bitmap **and the matrix is the identity**. Excalidraw's
   `bootstrapCanvas` does `setTransform(1,0,0,1,0,0); scale(dpr, dpr);
   clearRect(0, 0, width / dpr, height / dpr)`. At dpr 1 that is the
   identity. At dpr 2 it is not, so `clear` calls `begin_batch`, which
   registers the previous bitmap (`register_bitmap`) and erases it with a
   DestOut layer. The static canvas never clears (it fills an opaque
   background), so it takes `begin_batch` at every scale.
2. `register` builds a new `ImageData` with a new, empty `Blob` each time.
   Vello keys its atlas by blob id, so each submit of each window-sized
   canvas (static, interactive and new-element canvas) allocates a fresh
   2880x1730 slot in the shared atlas. The old slots stay resident until an
   allocation fails.
3. Vello's atlas is at most 8192x8192. `resolve_pending_images` evicts
   stale entries at most once per resolve and then, at the maximum size,
   gives up on an image (`xy = None`) and draws nothing for it, silently.
   The first image of a static-canvas submit is its previous bitmap, which
   takes the room the eviction freed. The element canvases after it do not
   fit and draw as transparent. The next redraw repeats the same order, so
   the drawing stays blank.

The 1 px hairline bug we reported earlier (`hairline::rasterize`, a fresh
blob image per 1 px stroke per frame) looks like the same atlas
exhaustion with a different feed.

**Cost even when nothing breaks**

Each registered bitmap is copied into the atlas (`write_image`) and sampled
across the whole canvas. At 2880x1730 that is 20 MB per canvas per frame.
On Intel Iris Xe, while drawing rectangles on an empty board, the render
thread spends 29.1 ms p50 per frame at scale 2. With the page clearing in
the identity transform and clearing before its background fill, it spends
9.2 ms, and pointer-move-to-frame latency drops from 108 to 67 ms p50. At
scale 1 the background fill alone costs the same way: 10 ms against
2.5 ms.

**Workaround we ship**

On Oxreact only, `clearRect` calls that cover the whole bitmap run in the
identity transform (`save; setTransform(1,0,0,1,0,0); clearRect(0, 0,
canvas.width, canvas.height); restore`), and on Excalidraw's static
canvas the opaque background `fillRect` that covers the whole bitmap is
preceded by such a clear (`app/src/host/oxreactClearWorkaround.ts`). The
pixels are the same.

**Suggested fixes**

- In `Playback::clear`, take the reset path for any transform under which
  the rectangle covers the bitmap (map the rectangle, or test the four
  corners), not only the identity. Do the same for an opaque source-over
  fill that covers the bitmap.
- Do not register the previous bitmap as a new image per submit. Keep one
  `ImageData` per canvas texture (as `cached_image` does for sources), or
  draw the previous bitmap without the atlas.
- Unregister override images that a submit no longer needs, so stale
  window-sized slots do not wait for an allocation failure.
- Report an image that does not fit (log once), instead of drawing nothing.

**Repro**

Our bench (`hosts/oxreact/bench/draw-rects.mjs` in the excal repo) drives
the runtime through `--test-control` inside a headless nested mutter whose
virtual monitor is set to scale 2 with `gdctl`:

```sh
MON=2880x1800@60 SCALE=2 bench/headless-mutter.sh \
  node bench/draw-rects.mjs oxreact dist/excal-bench /tmp/out --count 35
```

A plain page did not reproduce it: two 2000x1400 canvases cleared each
frame under `scale(2, 2)`, one of them blitting 30 cached 240x160 canvases,
kept every sprite for 120 frames at scale 2. Excalidraw has three
window-sized canvases (one with an opaque background fill), registers new
element canvases as shapes appear, and draws at irregular times, so the
atlas fills in a different order. The scale dependence, the identical
result on two GPU vendors and two backends, and the fix by clearing in the
identity transform are what tie it to the atlas.
