# Draft upstream issue for Oxreact (not filed)

Agustin decides whether and when to file this. Version checked: `@oxreact/cli`
0.6.1 (runtime source `crates/oxreact-host/src/{window,pipeline,timeline}.rs`,
`crates/oxreact-compositor/src/lib.rs`), Linux, NVIDIA RTX 3070, Vulkan,
1280x765 page in a nested headless mutter at 60 Hz.

---

**Title:** Canvas-heavy pages run at 30 fps or freeze for up to 0.5 s: render-thread cost per canvas frame and frame starvation

Excalidraw redraws a full-window canvas from per-element cached canvases on
every viewport change. Panning with one wheel event per frame, Chromium on the
same machine holds 60 Hz (0 to 1 dropped frames per 120). Oxreact, measured
with `OXREACT_FRAME_TIMELINE`:

**1. Frame starvation when canvas updates outpace frames**

Without Excalidraw's render throttling, the page redraws the canvas once per
wheel event (in a React scheduler task, not in rAF). In a 2 s, 120-event pan
the render thread ran 81 to 102 ticks but showed only 10 to 40 new frames.
The longest gap between shown frames was 171 to 559 ms. In 32 to 60 ticks per
burst the render thread spent 10 to 25 ms draining canvas submits
(`drain_resources`), then adopted no frame, because the pending one was
committed after the deadline or referenced resources newer than the drain.

`Compositor::adopt_before` takes `mailbox.take_latest()` into `pending`, which
replaces an older frame that was adoptable (committed before the deadline,
resources applied) with a newer one that is not. While the page keeps
committing late, no frame gets adopted. Keeping the newest adoptable frame
instead of the newest frame would show progress during the stream.

Also, every canvas version submitted between two ticks is rasterized in full,
including the ones a later version in the same drain replaces.

**2. The render thread costs 11 to 20 ms per canvas frame, so 60 Hz is out of reach**

With throttling on (one canvas redraw per rAF), starvation mostly goes away,
but the cadence locks at 33.3 ms. Latch to end of encode (`encodeEndNs -
latchNs`) has a p50 of 11 to 15 ms. It barely changes with the number of
blits (61 at 100 % zoom, 660 at 10 %) or with the page's DOM UI hidden
(12.7 ms). The commit deadline lead is clamped to half an interval, so a
13 ms encode after an 8 ms deadline cannot present in the same vsync.

We could not split those 13 ms further: `puffin` scopes exist only in debug
builds, and rebuilding the runtime needs disk we do not have. What we know is
that a plain page that blits 60 small cached canvases (130x90) costs 1.3 ms
per frame on the render thread. So the cost tracks something about
Excalidraw's canvases: they are larger (up to window-sized frames and
arrows) and there are more distinct sources. A release build with timing
around `drain_resources`, `Renderer::submit` (per canvas and per batch) and
`gpu.render(frame)` would show where it goes.

**Smaller observation**

A page whose only per-frame work is canvas drawing (no DOM change, no input)
often stops getting frames in the nested headless mutter. A rAF loop that
draws to a canvas stopped after about 25 callbacks in 5 of 5 runs as an
alternate pack (800x600 window), and finished in only 2 of 11 runs as its
own 1280x800 app. A `setInterval` that draws to a canvas presented no frames
at all (2 of 2 runs).
The same pages without canvas drawing tick at 60 Hz. We did not see this in
Excalidraw, where React also touches the DOM. We did not check it on a real
GNOME session.

**Repro**

`hosts/oxreact/bench/panzoom.mjs` in the excal repo (`--throttle off` and
`--throttle on`), which writes the per-tick split (frames shown, stale ticks,
render-thread time) through `panzoom-report.mjs`.
