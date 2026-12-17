# Stubs at rough rectangle corners (Vello stroke spikes)

Status 2026-12-17: fixed on the Oxreact fork, branch
`fix/canvas-corner-stubs` (`e96e259d` on top of `perf` `bb48eebe`). Not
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
its `PATCHES.md`). When `|dist_scaled * k|` is below 0.05 at both ends
of a segment, the stroker uses its low-distance branch. Near the cusp
that branch is within 2.5 % and needs no offset term. `s` is also
clamped to [0, 1].

## Evidence

- Unit tests `cpu::flatten::tests` in `vendor/vello_shaders`: the two
  box edges and 3,000 random roughjs-like lines. Before the fix: 562
  units of overshoot and 69 of 3,000 lines spike. After: both pass.
- 400,000 random line cubics: 77,404 points with `s` outside [0, 1]
  before, 0 after, with the same number of lines.
- Bench build (`dev.excal.app.bench`, headless mutter, RTX 3070) against
  Chrome on the same page, at zoom 1. Stub pixels beside the box: 318
  before, 0 after, 0 in Chrome. Pixels that differ from Chrome on the
  box: 13,088 before, 6,875 after.
- Whole map (8 tiles at zoom 1 and one overview): 36,535 pixels change,
  all of them on rough rectangle edges. Of those, 35,156 differed from
  Chrome before and 9,399 after. The other 3 tiles show no change.

Upstream `linebender/vello` main (`research/vello_shaders`) has the same
code as of 2026-12-16.
