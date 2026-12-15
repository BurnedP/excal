Title: getComputedStyle(el).getPropertyValue("--custom") forces a full layout (3.7 ms per call in Excalidraw)

### What happened?

In an Excalidraw-based desktop app built on Oxreact 0.6.1, reading a CSS custom property through `getComputedStyle` triggers a full synchronous layout whenever the DOM changed earlier in the turn.

Excalidraw (`0.18.0-0d9da45`) reads its selection color on every render of its interactive canvas:

```js
const getSelectionColor = (el) =>
  (el && getComputedStyle(el).getPropertyValue("--color-selection").trim()) || "#6965db";
```

During a pan, React writes inline styles right before that canvas redraw. On Oxreact, `getPropertyValue("--color-selection")` then forces a full layout. Running with `--forced-layout` flags this exact read.

V8 CPU profile over 120 redraws (synthetic 663-element Excalidraw drawing, 100 % zoom, unminified build, through `--inspect`):

| Metric | Oxreact 0.6.1 | Chromium 149 |
| --- | --- | --- |
| `getSelectionColor` (inclusive) | 446 ms (3.7 ms per redraw) | 1.2 ms |
| Excalidraw static canvas redraw | 166 ms | 143 ms |
| All JS on the main thread | 790 ms | 370 ms |

A custom property needs style resolution, not layout. Chromium only resolves style for `--color-selection`, and when no style change touches that element it returns almost immediately. On Oxreact, that single property read takes more than twice as long as Excalidraw's entire static canvas redraw, pushing frame commits past the deadline.

Expected behavior: answer `getComputedStyle` reads for properties that do not depend on layout (custom properties, colors, and other non-geometry properties) from resolved style without running layout.

### Steps to reproduce

We measured the 3.7 ms cost in an Excalidraw-based app (`@excalidraw/excalidraw` 0.18.0-0d9da45) rather than a bare Oxreact template.

1. Create an Oxreact 0.6.1 app with a non-trivial DOM tree (such as `@excalidraw/excalidraw` 0.18.0-0d9da45, or a React tree with a CSS custom property `--color-selection: #6965db` on an ancestor).
2. On each wheel event or frame, write an inline style to a DOM node (as React does via `setValueForStyle` during a pan), then call `getComputedStyle(el).getPropertyValue("--color-selection")`.
3. Launch the app with `--forced-layout` (and optionally capture a V8 CPU profile with `--inspect`).
4. Observe the forced synchronous layout report pointing to the `getComputedStyle` custom-property read right after `setValueForStyle`. In Excalidraw on a 663-element drawing at 100 % zoom, 120 redraws spend 446 ms in `getSelectionColor` on Oxreact versus 1.2 ms in Chromium 149.

### Oxreact version

0.6.1 (`@oxreact/cli` 0.6.1)

### Operating system

Linux (Wayland)

### GPU, Node.js, and React versions

NVIDIA GeForce RTX 3070 (driver 615.78.08, Vulkan), Arch Linux, GNOME 51 Wayland, Node 25.x, React 19, @excalidraw/excalidraw 0.18.0-0d9da45

### Console output or screenshots

```
Forced synchronous layout: a layout read made the engine lay out because the DOM changed after the last layout.
read: at getSelectionColor ... after this change: at setValueForStyle ...
```
