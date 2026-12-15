Title: Canvas GPU textures never evict and wgpu out-of-memory panics the whole process

### What happened?

In an Excalidraw-based desktop app built on Oxreact 0.6.1, zooming out on a large drawing exhausts GPU memory and panics the render thread. The panic exits the process and closes every open window.

Excalidraw keeps one cached offscreen canvas per element it draws, sized to the element at the current zoom. Zooming out on a large drawing makes Excalidraw draw and cache hundreds of element canvases. On Oxreact, each canvas allocates a GPU texture at its full pixel size, and the runtime never releases those textures while the page holds the canvas.

Measured on a synthetic 5,000-element Excalidraw drawing in a 1280x765 window at scale 1 (VRAM from `nvidia-smi` relative to before launch, with about 4.5 GiB free on an 8 GiB NVIDIA RTX 3070):

| Step | Oxreact 0.6.1 | Chromium 149 (same page) |
| --- | --- | --- |
| Loaded | +0.84 GiB | +0.50 GiB |
| Zoom 100 % (72 elements visible) | +1.27 GiB | +1.05 GiB |
| Zoom 50 % (162) | +2.58 GiB | +1.55 GiB |
| Zoom 30 % (360) | +3.72 GiB | +1.96 GiB |
| Zoom 20 % | process panics (wgpu OOM) | +2.23 GiB |
| Zoom 10 % | - | +0.50 GiB (evicted) |
| Back to 100 % after 30 % | +3.53 GiB (kept) | +1.15 GiB |

A synthetic 663-element drawing reaches +3.1 GiB at 20 % zoom on the RTX 3070 at scale 1 and survives. In a benchmark that pans and zooms the 5,000-element file down to 15 %, both sessions ended in this panic.

Per-canvas cost matches pixel size (50 canvases of 1000x1000 px add 192 MiB, or 3.9 MiB each), so this is not a per-canvas leak. Nothing bounds total texture memory: Oxreact does not evict idle canvas textures, does not spill them to host memory, and does not report their size to V8. Forcing garbage collection through JS allocation churn freed only 0.4 GiB of the 3.5 GiB.

At display scale 2 on a laptop with Intel Iris Xe (Mesa ANV, shared system memory, 15 GiB RAM, 2880x1800 panel), the problem hits much sooner. Element canvases hold 4 times as many pixels at scale 2, and the synthetic 663-element drawing panics with `wgpu error: Out of Memory` as soon as the view zooms out to show the whole drawing (10.3 %), in 3 of 3 sessions.

Expected behavior:

1. Do not panic on a texture allocation failure. Fail that single canvas (leave it blank, report an error to the page) and keep the process alive.
2. Bound canvas texture memory. Evict bitmaps of canvases that have not drawn recently to host memory, and restore them on the next `drawImage`.
3. Report canvas texture bytes to V8 (`AdjustAmountOfExternalAllocatedMemory`) so V8 collects unreachable canvases under GPU memory pressure.

### Steps to reproduce

We measured this with an Excalidraw-based app (`@excalidraw/excalidraw` 0.18.0-0d9da45) rather than a bare Oxreact template. Either path reproduces the unbounded growth:

1. Minimal canvas path. Create an Oxreact 0.6.1 app with a visible `<canvas>` and a script that allocates several hundred offscreen `1000x700` (or `1000x1000`) `<canvas>` elements. Draw into each one, keep references in an array, and blit them onto the visible canvas with `drawImage`. VRAM climbs linearly (~192 MiB per 50 `1000x1000` canvases) until wgpu panics.
2. Excalidraw path. Build an Oxreact 0.6.1 app mounting `<Excalidraw />` (`0.18.0-0d9da45`), load a synthetic 5,000-element `.excalidraw` file, and zoom out to 20 %. On a shared-memory Intel Iris Xe laptop at display scale 2, load a synthetic 663-element file and zoom out to fit (10.3 %).
3. Watch VRAM climb in `nvidia-smi`. Zooming back to 100 % does not free it, and once GPU memory runs out the whole process exits with `wgpu error: Out of Memory`.

### Oxreact version

0.6.1 (`@oxreact/cli` 0.6.1)

### Operating system

Linux (Wayland)

### GPU, Node.js, and React versions

NVIDIA GeForce RTX 3070 (8 GiB, driver 615.78.08, Vulkan) at scale 1; Intel Iris Xe (Mesa ANV, Vulkan, 15 GiB shared RAM) at scale 2; Arch Linux, GNOME 51 Wayland; Node 25.x; React 19; @excalidraw/excalidraw 0.18.0-0d9da45

### Console output or screenshots

```
thread 'oxreact' panicked at .../wgpu-30.0.2/src/backend/wgpu_core.rs:1637:26:
wgpu error: Out of Memory
oxreact-runtime: ThreadError: oxreact panicked
```
