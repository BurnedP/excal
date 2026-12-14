# Draft upstream issue for Oxreact (not filed)

Agustin decides whether and when to file this. Version checked: `@oxreact/cli`
0.6.1 (runtime source 0.6.1, `crates/oxreact-canvas/src/{lib,hairline}.rs`),
Linux, NVIDIA RTX 3070, driver 615.78.08, Vulkan, nested headless mutter.

---

**Title:** After a 1 px canvas stroke, later `drawImage` of other canvases draws nothing (Excalidraw: selecting anything blanks the drawing on the next pan)

**What happens**

In Excalidraw (`@excalidraw/excalidraw` 0.18.0-0d9da45, unmodified),
select any element and then move the view, even by 1 px. Every element
disappears. Only the selection box, which is on Excalidraw's second
("interactive") canvas, stays. The drawing stays blank after you deselect.
Chromium with the same build, fixture and input shows no difference.

Excalidraw keeps one cached canvas per element and redraws its full-window
static canvas from them with `drawImage` on every viewport change. Read back
after the redraw, the static canvas is plain background:

```js
const c = document.querySelector("canvas.excalidraw__canvas.static");
const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
// share of pixels that differ from the background:
// before selecting: 0.162   after select + 1 px scroll: 0.000
// Chromium, same steps: 0.162
```

In that redraw Excalidraw still calls `drawImage` once per visible element
(71 calls in the 5,000-element case). The element canvases are not redrawn
or resized. So the images are there in JS, but their pixels do not arrive.

**What triggers it**

With something selected, Excalidraw strokes a 1 device pixel outline per
selected element on the interactive canvas each frame:
`save; translate; rotate(0); lineWidth = 1 / zoom; strokeRect; restore`
under `scale(zoom)`. That is a solid, butt-capped, undashed stroke of
exactly 1 device px, so `hairline::rasterize` takes it: it rasterizes the
line on the CPU into a fresh `ImageData` blob and the canvas scene draws
that image.

- Patch the page so strokes on the interactive canvas do nothing: the bug is
  gone.
- Patch it so they are 5 % wider, or 1.001 device px wide (Vello's stroke
  path instead of `hairline::rasterize`): the bug is gone.
- Nothing selected: no outline strokes, no bug.

**Repro (Excalidraw)**

With our bench (`hosts/oxreact/bench/pan-artifacts.mjs` in the excal repo,
which drives the runtime through `--test-control` inside a headless nested
mutter):

```sh
bench/headless-mutter.sh node bench/pan-artifacts.mjs oxreact dist/excal-bench \
  bench/fixtures/synthetic-5000.excalidraw /tmp/out --select one --frames 0
```

It loads the drawing, selects the element nearest the view centre, nudges
`scrollX` by +1 px and back through `excalidrawAPI.updateScene`, and
screenshots. `after.png` matches `before.png`, but `reference.png` (after
the 1 px nudge) has no elements, and `getImageData` on the static canvas
returns only background.

Results on athens (pixels that differ, as a share of the window):

| Steps | Oxreact 0.6.1 | Chromium 149 |
| --- | --- | --- |
| 5,000 elements, select 1, 1 px nudge | 15.1 %, static canvas blank | 0 |
| 5,000 elements, select 1, pan 60 x 5 px | 15.1 %, blank | 0 |
| 663 elements, select all, pan 60 x 100 px | 13.7 %, blank | 0 |
| 663 elements, select all, pan 60 x 5 px | 16.6 %, blank | 0 |
| 663 elements, nothing selected, pan 60 x 300 px | 0.09 % (hint text) | 0 |
| Any of the above with 1.001 px outlines | below 0.05 % | 0 |

**Plain-canvas repros that did not trigger it**

A page with 60 cached 200x120 canvases (with and without text), blitted
each frame onto a full-window canvas, and a second canvas with 1 to 76
1 px `strokeRect` outlines (also with `save/translate/rotate(0)/restore`,
also with the redraw in a separate task) stayed correct for 120 frames. So
the hairline stroke is necessary but not sufficient on its own. Excalidraw
has more and larger element canvases (up to the window size for frames
and long arrows), registered over time as the view moves.

**A guess at the cause (not verified, we cannot rebuild the runtime here)**

`hairline::rasterize` hands Vello a new blob-backed `ImageData` each frame.
Element canvases go in as override images (`Renderer::register` /
`cached_image`), which `cached_image` treats as resident while the texture
is unchanged. If uploading the hairline blobs grows or replaces Vello's
shared image atlas, the override images lose their slot without being
marked dirty. The existing workaround in `Renderer::render` re-marks
overrides only after a patchless scene (`resources.patches.is_empty()`).
That would explain why the element images draw as transparent from then on,
until something calls `forget` for them (a new bitmap version). Re-marking
every cached override dirty whenever the atlas changes size, or after any
render that adds blob images, would test the theory.

**Workaround we ship**

On Oxreact only, `stroke` and `strokeRect` on Excalidraw's interactive
canvas run with `lineWidth` widened to 1.001 device px
(`app/src/host/oxreactCanvasWorkaround.ts`). The outlines look the same and
the drawing no longer disappears.
