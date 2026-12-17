# Draft upstream PR for Vello (not opened)

Agustin decides whether and when to open this. The patch is
`patch.diff` in this folder, against `linebender/vello` main at
`237b71a`. The text below the line is the PR body.

---

**Title:** Fall back to the low-distance ESPC form when the inverse misses the segment's ends

Fixes #ISSUE (strokes of nearly straight cubics spike past the
segment's end).

**Change**

In `flatten_euler`, the normal ESPC branch now checks its own inverse
before it uses it. It computes `s` for the two ends of the integral,
`(espc_int_inv_approx(int0) - b) / a` and the same for `int1`. These
must be 0 and 1. If either is off by more than 0.01
(`INVERSE_THRESH`), the segment takes the existing low-distance branch.
The shader and the CPU twin get the same change.

The check fails where the normal form breaks down. That is next to the
cusp of `espc_int` at -1, where nearly straight segments sit. There,
`2 * dist_scaled * k` is close to 0, and the low-distance form is
accurate: its density `sqrt(|k|)` differs from the parallel curve's
`sqrt(|k * (1 + dist_scaled * k)|)` by that small factor. The
low-distance form has no `pi/4` offset, so f32 keeps its precision.

A segment whose inverse passes the check keeps the same arithmetic as
before. Its output does not change. We checked this bit for bit on the
CPU twin for a quarter circle, an S curve, a tight loop and an ellipse
arc. The check costs two calls to `espc_int_inv_approx` per segment on
the normal branch.

We considered two other changes. A threshold on
`|dist_scaled * k|` also removes the spikes, but it moves ordinary
curves (most ellipse segments at small stroke widths) onto the other
branch and changes their antialiasing by a few levels. Clamping `s` to
[0, 1] hides the spike but keeps the bad point spacing. It also changes
well-conditioned segments, where rounding gives `s = 1.00001`.

**Tests**

`nearly_straight_cubic_stroke_gpu` and `nearly_straight_cubic_stroke_cpu`
in `vello_research_tests/tests/regression.rs` stroke the cubic from the
issue. They check that the renderer draws no pixel left of the stroke's start
cap, and that it draws the stroke itself. Both fail on main (a pixel at x = 526,
about 100 px before the start) and pass with the change.

Apart from the two new tests, the full `vello_research_tests` suite
gives the same results before and after the change, LFS snapshots
included, on an NVIDIA RTX 3070 (Vulkan, Linux).
`stroke_quad_on_top_edge` fails on this machine both with and without
the change (mean 0.0017 against a limit of 0.001).

On 400,000 random cubics shaped like hand-drawn lines, the number of
flattened points with `s` outside [-0.01, 1.01] goes from 77,404 to 0.
In a sweep of 4,500 cubics (hand-drawn lines, random cubics, arcs), the
number of emitted lines does not change for random cubics and arcs.
