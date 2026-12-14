# Draft upstream issue for Oxreact (not filed)

Agustin decides whether and when to file this. Version checked: `@oxreact/cli`
0.6.1, Linux, NVIDIA RTX 3070 (8 GiB), driver 615.78.08, Vulkan.

---

**Title:** Canvas bitmaps are never evicted and a wgpu out-of-memory panics the whole process

**What happens**

Excalidraw keeps one cached canvas per element it has drawn, sized to the
element at the zoom it was drawn at. Zooming out on a large drawing makes it
draw (and cache) hundreds of them. On Oxreact each canvas is a GPU texture
of its full pixel size, and none of them is released while the page holds
the canvas. When the device runs out of memory, the render thread panics and
the process exits, closing every window:

```
thread 'oxreact' panicked at .../wgpu-30.0.2/src/backend/wgpu_core.rs:1637:26:
wgpu error: Out of Memory
oxreact-runtime: ThreadError: oxreact panicked
```

**Numbers** (5,000-element synthetic drawing, 1280x765 window, VRAM from
`nvidia-smi`, relative to before launch; about 4.5 GiB was free)

| Step | Oxreact 0.6.1 | Chromium 149, same page |
| --- | --- | --- |
| Loaded | +0.84 GiB | +0.50 GiB |
| Zoom 100 % (72 elements visible) | +1.27 GiB | +1.05 GiB |
| Zoom 50 % (162) | +2.58 GiB | +1.55 GiB |
| Zoom 30 % (360) | +3.72 GiB | +1.96 GiB |
| Zoom 20 % | process panics (wgpu OOM) | +2.23 GiB |
| Zoom 10 % | - | +0.50 GiB (evicted) |
| Back to 100 % after 30 % | +3.53 GiB (kept) | +1.15 GiB |

A 663-element drawing reaches +3.1 GiB at 20 % zoom. In a benchmark that pans
and zooms the 5,000-element file down to 15 %, both sessions ended in this
panic.

Per-canvas cost matches pixel size (50 canvases of 1000x1000 px add 192 MiB,
3.9 MiB each), so this is not a leak per canvas. The problem is that nothing
bounds the total: no eviction of textures not drawn recently, no spill to
host memory, and no V8 external-memory accounting. Forcing garbage
collection with JS allocation churn freed only 0.4 GiB of the 3.5.

**Asks**

1. Do not panic on a texture allocation failure. Fail the one canvas (blank
   it, report an error to the page) and keep the process alive.
2. Bound canvas texture memory: evict bitmaps of canvases not drawn for a
   while to host memory, and restore them on the next `drawImage`.
3. Report canvas texture bytes to V8 (`AdjustAmountOfExternalAllocatedMemory`)
   so unreachable canvases get collected under GPU memory pressure.

**Repro**

The excal repo's `hosts/oxreact/bench/panzoom.mjs` with
`bench/fixtures/synthetic-5000.excalidraw` and `--zooms 1,0.3,fit`, or any
page that creates a few hundred 1000x700 canvases, draws into each, and
blits them onto a visible canvas.

**Addendum (2026-12-14, Intel Iris Xe, scale 2):** on a laptop with
Intel Iris Xe (Mesa ANV, shared system memory, 15 GiB RAM) at display
scale 2, the 663-element file panics with `wgpu error: Out of Memory` as
soon as the view zooms out to show the whole drawing (10.3 %), in 3 of 3
sessions. Element canvases are 4 times larger at scale 2. On the RTX 3070
at scale 1 the same file survives at 20 %. Details: `docs/zenbook-intel.md`.
