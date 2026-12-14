# Draft: Oxreact issue, mouse wheel arrives as 1 line per notch

Target: https://github.com/project-oxreact/oxreact/issues. Status: NOT FILED. Agustin decides.

---

**Title:** Mouse wheel notches reach the page as `deltaMode = 1`, `deltaY = 1`; browsers send ~100 px, so most web apps scroll 1 px per notch

**What happens**

`crates/oxreact-host/src/input.rs` maps winit `MouseScrollDelta::LineDelta(x, y)` to a WheelEvent with `deltaMode = DOM_DELTA_LINE` and the raw notch count as the delta (one notch = `deltaY` ±1). That is valid per the spec, but browsers do not do it for mouse wheels in practice: Chromium reports `deltaMode = 0` with about 100 px per notch, and Firefox converts line deltas to pixels for pages that read `deltaY` before `deltaMode`. Web code is written against that: many apps never read `deltaMode`.

Example: Excalidraw (0.18 and master) pans by `deltaY / zoom` and zooms by `deltaY` without checking `deltaMode`. On Oxreact one notch pans 1 px and Ctrl+wheel zooms about 1% instead of about 10%. Trackpads are fine, since `PixelDelta` already maps to `deltaMode = 0`.

**Suggestion**

Match browser behaviour for `LineDelta`: deliver `deltaMode = 0` with `lines × N` px (Chromium uses 100 px per notch), or make the factor configurable. Keep `DOM_DELTA_LINE` available behind an option for apps that want raw lines.

**Workaround we use**

A `window` capture-phase `wheel` listener that redefines `deltaX/deltaY/deltaZ/deltaMode` on the event instance (they are configurable class fields in `@oxreact/dom`) before the app's own listeners run.

**Environment:** Oxreact 0.6.1, winit 0.30.13, Arch Linux, GNOME 51 Wayland, standard USB mouse.
