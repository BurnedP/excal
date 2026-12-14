# Draft upstream issue for Oxreact (not filed)

Agustin decides whether and when to file this. Version checked: `@oxreact/cli`
0.6.1. Found with `--forced-layout` and a V8 CPU profile through `--inspect`.

---

**Title:** `getComputedStyle(el).getPropertyValue("--custom")` forces a full layout, 3.7 ms per call in Excalidraw

**What happens**

Excalidraw (0.18.0-0d9da45) reads its selection color on every render of its
interactive canvas:

```js
const getSelectionColor = (el) =>
  (el && getComputedStyle(el).getPropertyValue("--color-selection").trim()) || "#6965db";
```

During a pan, React has just written inline styles, so on Oxreact this read
runs a synchronous layout. `--forced-layout` reports it:

```
Forced synchronous layout: a layout read made the engine lay out because the DOM changed after the last layout.
read: at getSelectionColor ... after this change: at setValueForStyle ...
```

CPU profile of 120 redraws (663-element drawing, 100 % zoom):

| | Oxreact 0.6.1 | Chromium 149 |
| --- | --- | --- |
| `getSelectionColor`, inclusive | 446 ms (3.7 ms per redraw) | 1.2 ms |
| Excalidraw's whole static canvas redraw | 166 ms | 143 ms |
| All JS on the main thread | 790 ms | 370 ms |

A custom property needs style resolution, not layout. Chromium only
recalculates style here, and with no style change affecting the element it
does nothing.

**Ask**

Answer `getComputedStyle` reads of properties that do not depend on layout
(custom properties, colors, most non-geometry properties) from resolved style
without running layout.
