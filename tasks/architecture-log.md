# Architecture log: Neon workers, Opus for risk, Apollo orchestrates

Experiment started 2026-12-13. One row per delegated task. "Rework" = what Apollo had to fix or re-send.

| Task | Worker | Wall time | Tests | Rework | Verdict |
|------|--------|-----------|-------|--------|---------|
| B. excal-core (round 1) | Neon | 4 min | 26 pass, 5/5 stable, clippy+fmt clean | 2 bugs found in review: new files 0600, symlink replaced by file | Spec followed exactly. Missed edge cases the spec did not name |
| B. excal-core (round 2) | Neon | 2 min (+ a lost run: agy-run resume nested the worktree, writes denied) | 29 pass, failing-first tests as asked | none | Took review cleanly. Merged |
| C. app frontend | Neon | 13 min | 29 pass, 100% on src/state, tsc strict clean, headless Chromium check of reload + conflict bar, 0 network requests | none blocking. Gaps were in Apollo's spec (close-window data loss), plus a deprecated API Apollo's brief suggested | Strong. Handled the own-write-during-save race unprompted. Pinned Vite 6 to dodge an npm ci peer bug and explained why |
| F. synthetic fixtures | Neon | 6 min | validator + 8 negative cases, deterministic per seed | none | Went past the brief: found that real files use excalidraw.com's newer binding format (mode/fixedPoint), which changed the version pin for the whole project |
