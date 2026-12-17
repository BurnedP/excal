# Draft upstream issue for Vello (not filed)

Agustin decides whether and when to file this. Checked against
`linebender/vello` main at `237b71a` (2026-12-17) and the 0.12.0 release.
The text below the line is the issue body.

---

**Title:** Strokes of nearly straight cubics spike far past the segment's end (`flatten_euler`, ESPC normal branch)

**What happens**

A stroke of a cubic that is close to a straight line can draw a thin
spike that runs hundreds of units past the start or end of the segment,
along the line's direction. The smallest case we have is one cubic,
stroked with width 4 and an identity transform:

```rust
let mut path = BezPath::new();
path.move_to((32., 0.));
path.curve_to((673.9, -4.78), (1315.2, -4.77), (1718., 0.));
scene.stroke(&Stroke::new(4.0), Affine::IDENTITY, color, None, &path);
```

Expected: the outline stays within the stroke width of the curve, so
the stroke draws nothing left of x = 30. Observed: both offset curves contain a
point near x = -532, about 560 units before the segment starts. The GPU
shaders and the CPU shaders give the same result.

We found this in an Excalidraw-based desktop app that renders through
Vello. Excalidraw's hand-drawn style (a roughjs port) draws every edge of
a rectangle, diamond, line or arrow as a long cubic with a slight bow.
The app draws each element into its own small canvas, which clips the
spike to a short stub that sticks out past the shape's corner. In that app's
shapes, 8 to 20 of every 1,000 edge cubics spiked. In 400,000 random
cubics of that kind, 77,404 flattened points had an arc-length parameter
`s` outside [-0.01, 1.01].

**Cause**

In `flatten_euler`
(`research/vello_shaders/shader/flatten.wgsl` line 328, CPU twin
`research/vello_shaders/src/cpu/flatten.rs` line 203), the normal ESPC
branch (`flatten.wgsl` lines 432 to 440) sets

```
a = -2 * dist_scaled * k1
b = -1 - 2 * dist_scaled * k0
```

and places each point at `s = (espc_int_inv_approx(u) - b) / a`
(line 460). On a nearly straight segment, `k0` and `k1` are small, so
`b` is close to -1 and `a` is tiny. At -1, `espc_int_approx` has a cusp:
its value is `FRAC_PI_4` plus `sqrt(8) / 3 * (y - 1)^1.5` (line 256).
In f32 that second term disappears next to pi/4, and
`espc_int_inv_approx` returns it through a 2/3 power (lines 270 to 272),
which multiplies the rounding error. Dividing by the tiny `a` then gives
any value.

For the first half of the cubic above (t in [0, 0.5], offset +2), the
values are `k0 = -6.74e-3`, `k1 = -1.42e-3`, `dist_scaled = 2.14e-3`,
`a = 6.1e-6`, `b = -0.99997` and `integral = 5.96e-8` (one f32 ulp at
pi/4). The three flattened points get `s = -0.605, 0.673, 0.673`. The
first point is the spike. The third should be 1.

The tests `abs(k1) < K1_THRESH` and `abs(dist_scaled) < DIST_THRESH`
(both 1e-3) pick the branch. Here both values are just above their
thresholds, so neither fallback branch catches the case.

**Related**

- #1139 reports artifacts on stroked straight lines with large
  coordinates. It could have the same cause. We have not checked.
- #581 is a different `flatten_euler` problem (near-cusp cubic, Metal
  fast math).
- #521 introduced the fallback branches that this case falls between.

A fix and a regression test follow in a PR.
