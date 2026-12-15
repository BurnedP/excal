Title: Mouse wheel notches arrive as deltaMode = 1, deltaY = 1; browsers send ~100 px, so web apps scroll 1 px per notch

### What happened?

`crates/oxreact-host/src/input.rs` maps winit's `MouseScrollDelta::LineDelta(x, y)` to a `WheelEvent` with `deltaMode = DOM_DELTA_LINE` (`1`) and the raw notch count as the delta (one mouse-wheel notch arrives as `deltaY = 1` or `-1`).

That matches the literal spec, but desktop browsers do not deliver mouse-wheel notches that way in practice. Chromium reports `deltaMode = 0` (`DOM_DELTA_PIXEL`) with about 100 px per notch, and Firefox converts line deltas to pixels for pages that read `deltaY` before `deltaMode`. Because web code targets those browsers, many apps read `deltaY` directly and never check `deltaMode`.

Concrete example from an Excalidraw-based desktop app built on Oxreact 0.6.1: Excalidraw (`0.18` and `0.18.0-0d9da45`) pans by `deltaY / zoom` and zooms by `deltaY` without checking `deltaMode`. On Oxreact, one mouse-wheel notch pans 1 px instead of ~100 px, and Ctrl+wheel zooms about 1 % instead of about 10 %. Trackpads work normally because winit sends `MouseScrollDelta::PixelDelta`, which Oxreact already maps to `deltaMode = 0`.

Our current workaround attaches a `window` capture-phase `wheel` listener that redefines `deltaX`, `deltaY`, `deltaZ`, and `deltaMode` on the event instance (they are configurable class fields in `@oxreact/dom`) before the app's own listeners run.

**Proposed fix**

Match Chromium for `MouseScrollDelta::LineDelta`. Deliver `deltaMode = 0` (`DOM_DELTA_PIXEL`) with `lines * N` px (Chromium uses 100 px per notch). Keep `DOM_DELTA_LINE` available behind an option for apps that want raw lines, and optionally make the pixel multiplier configurable.

Would you accept a PR that changes `LineDelta` delivery to pixel deltas matching Chromium, possibly with a config option for the multiplier or raw line mode?

### Steps to reproduce

1. Create an Oxreact 0.6.1 app and attach a `wheel` listener that logs `e.deltaMode`, `e.deltaX`, and `e.deltaY` (or mount `@excalidraw/excalidraw` 0.18.0-0d9da45).
2. Run with `OXREACT_CONSOLE=1` and scroll one notch on a standard USB mouse wheel.
3. Observe `deltaMode: 1, deltaY: 1` (or `-1`) on Oxreact, versus `deltaMode: 0, deltaY: 100` (or `-100`) in Chromium. In Excalidraw, panning moves 1 px per notch and Ctrl+wheel zooms ~1 % per notch.

### Oxreact version

0.6.1 (`@oxreact/cli` 0.6.1, winit 0.30.13)

### Operating system

Linux (Wayland)

### GPU, Node.js, and React versions

NVIDIA GeForce RTX 3070 (driver 615.78.08, Vulkan), Arch Linux, GNOME 51 Wayland, standard USB mouse, Node 25.x, React 19, @excalidraw/excalidraw 0.18.0-0d9da45

### Console output or screenshots

No runtime error logs. A `wheel` listener reports `deltaMode = 1` and `deltaY = 1` (or `-1`) per mouse-wheel notch on Oxreact 0.6.1, whereas Chromium reports `deltaMode = 0` and about 100 px per notch.
