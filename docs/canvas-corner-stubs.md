# Stubs at rough rectangle corners (Vello stroke spikes)

Status 2026-12-17: fixed on the Oxreact fork, branch
`fix/canvas-corner-stubs` (`bbf33b42` on top of `perf` `bb48eebe`). Not
shipped, not pushed. The runtime pin in `hosts/oxreact/oxreact-fork.json`
still points at `perf`.

## What it looked like

On the avenues map (`docs/diagrams/render-optimization-avenues.excalidraw`)
the "MY PICK" box `rec-f05f0b01` (1750 x 224, roughness 1, strokeWidth 4,
roundness type 3) had two thin orange lines at its top-left,
bottom-left and bottom-right corners. Each line ran along the edge and
about 20 px past the corner. Chromium draws clean corners. Stock
Oxreact 0.6.1 has the same stubs.

## Cause

Vello 0.12.0 strokes on the GPU. `flatten_euler` in
`vello_shaders/shader/flatten.wgsl` (CPU twin `src/cpu/flatten.rs`)
places the points of each offset curve by inverting `espc_int`. That
function has a cusp at -1, where its f32 value is pi/4 plus a 3/2-power
term that rounding removes. A nearly straight cubic sits right on that
cusp. For the box's top edge, the second roughjs pass
(`M 32 0 C 673.9 -4.78, 1315.2 -4.77, 1718 0`), the inverse gives
`s = -0.6`, so the offset curve runs to x = -532. The element's cached
canvas has about 20 px of padding, which clips the spike to the stub.

Excalidraw (`@excalidraw/sloppy`, a roughjs port) draws every edge of a
rectangle, diamond, line or arrow as such a cubic when roughness is 1 or
2. Roughness 0 and ellipses are not affected. In Excalidraw's own
shapes, 8 to 20 of every 1,000 edge cubics spike. The clear and hairline
workarounds in `app/src/host/` play no part.

## Fix

`vendor/vello_shaders` in the fork (vendored like `vello_encoding`, see
its `PATCHES.md`). The shader and the CPU twin get the same change. The
normal branch now checks that its inverse gives back `s = 0` and `s = 1`
at the segment's ends to within 0.01. A segment that fails the check
takes the existing low-distance branch, which has no cusp offset. A
segment that passes keeps upstream's output bit for bit.

A first version (`e96e259d`, replaced) picked the branch from
`|dist_scaled * k| < 0.05`. It also removed the stubs, but it changed the
flattening of ordinary curves such as ellipses by a level or two of
antialiasing. The round-trip check does not.

## Evidence

- Unit tests `cpu::flatten::tests` in `vendor/vello_shaders` cover the
  CPU twin. The MY PICK edges and 3,000 random roughjs-like lines fail
  before the fix (562 units of overshoot, 69 lines spike) and pass after.
  A third test pins four well-conditioned curves (quarter circle, S
  curve, tight loop, ellipse arc) to the fingerprints of the unpatched
  output. No unit test reaches the shader without a GPU. The renders
  below test it.
- 400,000 random line cubics: 77,404 points with `s` outside
  [-0.01, 1.01] before, 0 after.
- Bench build (`dev.excal.app.bench`, headless mutter, RTX 3070) against
  Chrome on the same page, at zoom 1. Stub pixels beside the box: 318
  before, 0 after, 0 in Chrome. Pixels that differ from Chrome on the
  box: 13,088 before, 6,878 after.
- Curve-heavy synthetic scene (ellipses at roughness 0, 1 and 2, curved
  arrows and lines, freedraw spirals, roughness-0 rectangles and
  diamonds; 8 tiles and an overview): 0 scene pixels change. Only the
  zen-mode label changes, from pointer hover.
- Whole map (8 tiles and an overview): every changed scene pixel lies on
  the outline of a rough rectangle whose cubics take the new branch (28
  of 29), on two arrows (6 px), or inside the MY PICK corner where the
  old spike ran. Text and the other tiles do not change. Of the changed
  pixels, 34,954 differed from Chrome before and 9,366 after.

Upstream `linebender/vello` main (`research/vello_shaders`) has the same
code as of 2026-12-16.
