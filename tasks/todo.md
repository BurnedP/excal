# excal plan

Goal: native window per `.excalidraw` file, upstream editor, save in place, live reload on external writes. Pick the runtime (Oxreact vs Tauri) by measurement on athens.

Team: Apollo orchestrates and merges. Neon (Gemini 4 Neon High via agy) takes routine coding. Opus takes the risky parts. Every result is logged in `architecture-log.md`.

## Wave 1 (parallel)
- [x] A. Oxreact feasibility on athens (NVIDIA, Wayland): upstream Excalidraw 0.18.1 under `oxreact dev` and `oxreact build`; map native modules, argv, events to JS, multi-window, title. **Opus** (new runtime, 17 days old, unknown failure modes)
- [x] B. `crates/excal-core`: open, atomic save, conflict, watcher + tests. **Neon**
- [x] C. `app/`: frontend, web host, state modules + vitest. **Neon**

## Wave 2
- [x] D. `hosts/tauri`: Tauri 2 shell on excal-core. **Neon**
- [x] E. `hosts/oxreact`: Oxreact shell on excal-core. **Opus**
- [x] F. `bench/gen-fixture` synthetic large diagram + bench scripts. **Neon**

## Wave 3
- [x] G. Bake-off on athens: cold start, RSS for 1 and 5 windows, pan smoothness, typing lag, NVIDIA render. Pick the runtime.
- [x] H. `desktop/`: .desktop, MIME, install. **Neon**
- [x] I. Review of the whole repo. **Opus**
- [ ] J. End-to-end check by Apollo: Nautilus double-click, Claude rewrites file, window reloads.

- [x] Zoom-settle freeze (12-17): fixed on fork perf 6ae828c4 (deferred, merged and batched canvas rasters; largest-first atlas). Real file, scale 1: settle stall 483-576 ms to 116-219 ms (median 121). Installed 12-17, docs/perf-render-thread.md "Zoom settle". Next: page side (journal sink 48 ms of the ~105 ms settle task).

## Bugs
- [x] Rounded-rect corner stubs: straight rough strokes poke out past the left corners (seen 12-16 on the avenues map "MY PICK" box). Pre-existing on stock 0.6.1; Chromium clean. Cause: Vello stroke flattening spikes on nearly straight cubics. Fixed in fork perf bbf33b42, installed 12-17 (docs/perf-render-thread.md). See docs/canvas-corner-stubs.md.

## Later (UX)
- [ ] Fork trial build: process stayed alive (epoll wait, idle) after the last window was closed (2026-12-15, scribe map, ~56 min uptime). Exited cleanly on TERM. Find why the last-window close did not quit.
- [ ] Close on a moved/deleted file saves edits to scratch and closes silently. Tell the user where they went (notification or a "recovered drawings" entry on next launch).

## macOS (2026-12-13)
- [x] on_open for Finder opens while running, dedupe by activation id (also fixes double-fire on Linux second launch)
- [x] Scratch dir ~/Library/Application Support/excal/scratch; dir fsync guard; app icon; Info.plist keys
- [x] CI `macos.yml` (manual): first run green in 5 min. core 40/40 incl. FSEvents watcher + APFS dir fsync, native 35/35, app tests, excal.app ad-hoc signed, artifact 91 MiB
- [ ] Run excal.app on a real Mac: render, Finder double-click, Open With, Cmd+S/Cmd+Q, close-saves
- [ ] Distribution to others: Apple Developer ID ($99/yr) + notarization (Oxreact supports signing.macOS.identity / notaryProfile)

## Renderer optimization (2026-12-15, Agustin's go; map: docs/diagrams/render-optimization-avenues.excalidraw)
Order: A0 first, then the B avenues by expected impact, each measured before/after against the same baseline. Pareto: stop when the next avenue costs more than it returns. Opus does the work (Neon weekly quota at 4%). Work in a `perf` branch off the fork's `excal`; excal side in `~/Projects/excal-fork-runtime`.
- [x] A0. Split render-thread time per stage (drain, Vello encode, raster, composite), per canvas, release build. Baseline at scale 1 and 2.
- [x] A0 result (docs/perf-render-thread.md): 10.5 of 12.9 ms is Vello re-allocating its image atlas every frame (empty scenes shrink it to 1x1). New order: B0 keep atlas -> B1 pacing -> C1 -> B3 -> B9 reuse textures -> B7. B2/B4/B5 < 1-2 ms after B0, B6 ~0.
- [x] B0 keep Vello's atlas: render thread 13-19 -> 2-6 ms, fewer dropped images (fork perf b11651f8). Headless Fifo freezes = nested mutter bug (vkcube freezes too); real-session check on Agustin's list.
- [x] B1 pacing: latch on commit (fork bb48eebe). Real file scale 1 Fifo 30 -> 60 fps, wheel-to-submit 41 -> 18.6 ms. Headless Fifo freezes = nested compositor bug; real GNOME session: vkcube + 6/6 bench sessions at 59-60 fps, no freeze (e1d0585). Fifo stays default.
- [x] B7 measured (85f9b52): zoom-settle hitch 0.4-1.2 s = Excalidraw regenerating every element bitmap (page 280-590 ms) + render thread replaying 770-1630 canvases at ~0.38 ms fixed Vello cost each. No small fix. Options for Agustin: eviction counting pending frees (~15%), batch small canvas rasters into one Vello call (biggest), texture pool, upstream progressive regeneration.
- [x] Shipped to athens (de37f51): pin perf bb48eebe, drive 14/14, vitest 164/164, sha256 4c3d3986..., rollback excal-fork-trial-6831c3a + excal-stock-0.6.1. perf pushed to BurnedP/oxreact as backup.
- [x] C1 selection colour cache (df1b5a3): insurance, not a frame-rate gain with throttling on.
- [ ] Rank B1..B7 (+ C1, cheap) by measured share; then implement in that order with a before/after number each.
- [ ] Stop rule: 60 Hz pan/zoom on the large fixture at scale 1, or two avenues in a row under 10% gain.
