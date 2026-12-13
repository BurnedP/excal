# Architecture log: Neon workers, Opus for risk, Apollo orchestrates

Experiment started 2026-12-13. One row per delegated task. "Rework" = what Apollo had to fix or re-send.

| Task | Worker | Wall time | Tests | Rework | Verdict |
|------|--------|-----------|-------|--------|---------|
| B. excal-core (round 1) | Neon | 4 min | 26 pass, 5/5 stable, clippy+fmt clean | 2 bugs found in review: new files 0600, symlink replaced by file | Spec followed exactly. Missed edge cases the spec did not name |
| B. excal-core (round 2) | Neon | 2 min (+ a lost run: agy-run resume nested the worktree, writes denied) | 29 pass, failing-first tests as asked | none | Took review cleanly. Merged |
| C. app frontend | Neon | 13 min | 29 pass, 100% on src/state, tsc strict clean, headless Chromium check of reload + conflict bar, 0 network requests | none blocking. Gaps were in Apollo's spec (close-window data loss), plus a deprecated API Apollo's brief suggested | Strong. Handled the own-write-during-save race unprompted. Pinned Vite 6 to dodge an npm ci peer bug and explained why |
| F. synthetic fixtures | Neon | 6 min | validator + 8 negative cases, deterministic per seed | none | Went past the brief: found that real files use excalidraw.com's newer binding format (mode/fixedPoint), which changed the version pin for the whole project |
| C2. app v2: snapshot, scratch, close, fidelity | Neon | 14 min | 51 pass, 100% src/state; fidelity audit over 132 real files / 35,220 elements read-only | none | Excellent. Traced every field change to the upstream function that makes it (restoreElementWithProperties, syncInvalidIndices). Caught 2 Claude-generated maps with 110 duplicate ids each |
| D. Tauri 2 host | Neon | 16.5 min | 9 Rust + 6 JS tests, clippy clean, live run on NVIDIA: render, atomic rewrite event, close handshake exit 0 | none | Strong. Worked around the parallel app branch without committing outside scope, and said so. Numbers: 27 MiB binary, 806-886 ms to first onChange on Wayland, 632-692 MiB RSS per window |
| A. Oxreact feasibility spike | Opus | ~26 min work across a power outage (384k tokens) | capability table with evidence for 0.18.1 and the master snapshot, both measured the way Tauri was | none | Right call to give it Opus: found the single-instance argv constraint, an Oxreact clipboard bug only the snapshot hits, the onExcalidrawAPI rename, and recovered cleanly from zeroed build output |
| H. desktop integration | Neon | 4.7 min | sandboxed-HOME install/uninstall, restore of a prior default handler, desktop-file-validate | none | Clean. Tested the dangerous path (mimeapps.list restore) without being asked twice. Original icon |
