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
- [ ] G. Bake-off on athens: cold start, RSS for 1 and 5 windows, pan smoothness, typing lag, NVIDIA render. Pick the runtime.
- [x] H. `desktop/`: .desktop, MIME, install. **Neon**
- [ ] I. Review of the whole repo. **Opus**
- [ ] J. End-to-end check by Apollo: Nautilus double-click, Claude rewrites file, window reloads.

## Later (UX)
- [ ] Close on a moved/deleted file saves edits to scratch and closes silently. Tell the user where they went (notification or a "recovered drawings" entry on next launch).
