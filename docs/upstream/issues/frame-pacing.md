Title: Canvas-heavy pages cap at 30 fps or freeze up to 0.5 s: render-thread cost and frame starvation

### What happened?

In an Excalidraw-based desktop app built on Oxreact 0.6.1, panning and zooming a canvas-heavy drawing either freezes for up to half a second or caps at 30 Hz. Excalidraw redraws a full-window canvas from per-element cached canvases on every viewport change.

On a 1280x765 page at 60 Hz (NVIDIA RTX 3070), we sent a 2 s burst of 120 wheel events (one every 16.7 ms). Chromium 149 running the same web bundle holds 60 Hz, with 0 to 1 dropped frames per 120. Inspecting Oxreact with `OXREACT_FRAME_TIMELINE` and reading the 0.6.1 runtime source (`crates/oxreact-host/src/{window,pipeline,timeline}.rs`, `crates/oxreact-compositor/src/lib.rs`) shows two distinct bottlenecks.

**1. Frame starvation when canvas updates outpace frames**

With Excalidraw's render throttling off (its default), the page redraws the canvas once per wheel event inside a React scheduler task rather than in `requestAnimationFrame`. In a 2 s, 120-event pan or zoom burst, the render thread ran 81 to 102 ticks but showed only 10 to 40 new frames. The longest gap between shown frames ran from 171 to 559 ms.

In 32 to 60 ticks per burst, the render thread spent 10 to 25 ms draining canvas submits (`drain_resources`), then adopted no frame because the pending frame committed after the deadline or referenced resources newer than the drain.

`Compositor::adopt_before` pulls `mailbox.take_latest()` into `pending`, which replaces an older adoptable frame (committed before the deadline, resources applied) with a newer frame that misses the deadline. While the page keeps committing late, the compositor never adopts a frame. Keeping the newest adoptable frame instead of the newest frame would show progress during the stream.

Oxreact also rasterizes every canvas version submitted between two ticks in full, including versions that a later submit in the same drain replaces.

**2. Render-thread cost of 11 to 15 ms per canvas frame puts 60 Hz out of reach**

Enabling Excalidraw's render throttling (`EXCALIDRAW_THROTTLE_RENDER = true`, one canvas redraw per `requestAnimationFrame`) removes most starvation and lifts shown frames to 45 to 61 per 2 s burst (worst gap 39 to 99 ms), yet frame cadence locks at 33.3 ms.

Latch to end of encode (`encodeEndNs - latchNs`) has a p50 of 11 to 15 ms (11.1 to 14.3 ms across tested zoom levels; p95 up to 24.4 ms). It barely changes with the number of `drawImage` blits (13.4 ms p50 for 61 blits at 100 % zoom, 11.1 ms p50 for 660 blits at 10.3 % zoom) or with all of Excalidraw's DOM UI hidden (12.7 ms). Because Oxreact clamps the commit deadline lead to half an interval (8.3 ms at 60 Hz), a 13 ms encode after an 8 ms deadline misses every other vsync.

On a laptop with Intel Iris Xe (Mesa ANV) panning the same 663-element file at 100 % zoom, the render thread takes 23 to 26 ms p50 per frame at both scale 1 and scale 2. Panning caps at about 20 fps at scale 1 and 7 to 11 fps at scale 2. Chromium holds 60 fps at both scales.

We could not split those 11 to 15 ms further because `puffin` scopes exist only in debug builds and we did not have enough free disk space to rebuild the runtime. A plain page that blits 60 small cached canvases (`130x90`) costs only 1.3 ms per frame on the render thread. The cost therefore tracks a property of Excalidraw's canvases (larger canvases up to window size, or more distinct sources). Timing around `drain_resources`, `Renderer::submit` (per canvas and per batch), and `gpu.render(frame)` in a release build would show where that time goes.

**Re-measured with a separate canvas issue ruled out**

A separate bug makes a full-bitmap `clearRect` under a non-identity transform register the previous bitmap in Vello's image atlas every frame (a PR for that follows). To rule it out here, we re-ran the same bursts on 2026-12-15 with an app-level workaround for it active (full-canvas clears in the identity transform). At scale 1 on the RTX 3070, panning the 663-element drawing at 100 % zoom still costs 13.0 ms p50 on the render thread (20.7 ms p95), and Ctrl+wheel zoom 12.3 ms p50, with frame spacing still at 33.3 ms. So that bug does not explain this cost.

**Smaller observation**

In the nested headless mutter compositor, a page whose only per-frame work draws to a canvas (no DOM change, no input) often stops receiving frames. A `requestAnimationFrame` loop that draws to a canvas stopped after about 25 callbacks in 5 of 5 runs at 800x600 and finished in only 2 of 11 runs as a standalone 1280x800 app. A `setInterval` loop drawing to a canvas presented 0 frames in 2 of 2 runs. The same pages without canvas drawing tick at 60 Hz. We did not see this in Excalidraw (where React also touches the DOM), and we did not test it on a live GNOME session.

### Steps to reproduce

We measured this with an Excalidraw-based app (`@excalidraw/excalidraw` 0.18.0-0d9da45) rather than a bare Oxreact template.

1. Build an Oxreact 0.6.1 app mounting `<Excalidraw />` (`0.18.0-0d9da45`) and load a synthetic 663-element or 5,000-element `.excalidraw` drawing in a 1280x765 window at 60 Hz.
2. Run with `OXREACT_FRAME_TIMELINE` enabled and send a 2 s burst of 120 pixel wheel events (one every 16.7 ms) to pan or Ctrl+wheel zoom.
3. With default Excalidraw settings (render throttling off), inspect the frame timeline: expect 10 to 40 shown frames out of 120, 32 to 60 stale ticks that drain canvas submits without adopting a frame, and 171 to 559 ms gaps between shown frames.
4. Set `window.EXCALIDRAW_THROTTLE_RENDER = true` and repeat: starvation drops, but `encodeEndNs - latchNs` stays at 11 to 15 ms p50 and frame spacing locks at 33.3 ms (30 Hz).
5. Compare against Chromium running the same built bundle under the same 60 Hz display: Chromium holds 16.7 ms p50 with 0 to 1 dropped frames per 120.

### Oxreact version

0.6.1 (`@oxreact/cli` 0.6.1)

### Operating system

Linux (Wayland)

### GPU, Node.js, and React versions

NVIDIA GeForce RTX 3070 (driver 615.78.08, Vulkan) at 1280x765 60 Hz in nested headless mutter; Intel Iris Xe (Mesa ANV, Vulkan) at scale 1 and 2; Arch Linux, GNOME 51 Wayland; Node 25.x; React 19; @excalidraw/excalidraw 0.18.0-0d9da45

### Console output or screenshots

```
Summary from OXREACT_FRAME_TIMELINE (RTX 3070, 1280x765 @ 60 Hz, 120 wheel events in 2 s, median of 3 runs):

Synthetic 663-element drawing:
- pan 100 %  (61 blits):  throttle off -> 40 shown, max gap 219.2 ms
                          throttle on  -> 61 shown, p50 gap 33.3 ms, render thread 13.4 ms p50 / 14.9 ms p95
- zoom 30 %  (455 blits): throttle off -> 10 shown, max gap 559.2 ms
                          throttle on  -> 54 shown, p50 gap 34.8 ms, render thread 11.4 ms p50 / 24.4 ms p95
- pan 10.3 % (660 blits): throttle off -> 18 shown, max gap 350.5 ms
                          throttle on  -> 45 shown, p50 gap 35.5 ms, render thread 11.1 ms p50 / 21.7 ms p95

Synthetic 5,000-element drawing:
- pan 100 %  (66 blits):  throttle off -> 36 shown, max gap 257.2 ms
                          throttle on  -> 58 shown, p50 gap 33.3 ms, render thread 11.1 ms p50 / 16.2 ms p95
- zoom 100 % (80 blits):  throttle off -> 25 shown, max gap 508.1 ms
                          throttle on  -> 61 shown, p50 gap 33.2 ms, render thread 13.4 ms p50 / 15.0 ms p95

Chromium 149 (same page, same bursts): 16.7 ms p50 gap, 0 dropped frames (1 dropped on 663 zoom 10.3 %).
```
