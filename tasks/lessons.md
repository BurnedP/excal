# Lessons

## 2026-12-13: resuming an agy-worktree run nests a worktree inside the worktree
Pattern: SendMessage to a finished `agy-bridge:agy-worktree` agent with `--cwd <its worktree>` made agy-run create `.agy-wt/.agy-wt/<new>`; the write permission profile did not cover that path, so every write was denied and the run produced nothing. `agy-run --clean` then failed on the nested path (manual `git worktree remove` + `git branch -D` needed).
Rule: for review follow-ups on an agy worktree branch, spawn `agy-bridge:agy-write` with `--cwd <existing worktree> --resume <conversation id>`. Never resume in worktree mode.
Fixed 2026-12-13 in claude-sync `bin/agy-run`: worktree paths now derive from `git-common-dir` (the main checkout), so a run from inside a worktree makes a sibling. The "resume with agy-write" rule still holds as the cheaper path for review fixes: it edits the same branch instead of branching off it.

## 2026-12-13: a correction sent to an agy-worktree agent near its finish arrives after it ends
Pattern: SendMessage to a running agy-worktree agent was queued, the agent finished first, then the harness resumed it with the message. The resume used the brief's `--cwd` (main checkout) and created a fresh worktree off main, without the agent's own branch: wasted quota and a stray branch. The correction was not even needed (the agent had matched the names already).
Rule: do not message an agy-worktree agent with a correction. Wait for its report, diff the branch, then fix small things yourself or spawn agy-write with `--cwd <its worktree> --resume <conversation id>`. Contract names that two parallel agents must share go in the brief of BOTH, copied from the code that exists, before launch.

## 2026-12-13: `pkill -f` / `pgrep -f | kill` matches its own shell
Pattern: twice today, `pkill -f "<path>"` and `kill $(pgrep -f "<path>")` killed the Bash tool's own shell (exit 144), because the shell's command line contains the pattern.
Rule: select processes by name, then filter: `ps -C excal -o pid=,args= | grep <file> | awk '{print $1}' | xargs -r kill -TERM`. Never `-f` with a pattern that appears in the same command.

## 2026-12-13: test builds shared the installed app's ID and hijacked into the user's session
Pattern: `dist/excal-bench` had `identifier: dev.excal.app`, the same as the installed excal. Single instance is keyed by that ID, so measure.mjs launches were handed to Agustin's running excal (open on his Simulación map) and opened throwaway windows on his desktop. drive.mjs escaped only because `--test-control` skips single instance.
Rule: every non-production build gets its own identifier (`oxreact.bench.config.ts` -> `dev.excal.app.bench`). Before any live test, `ps -C excal` to know whether the user has the app open.

## 2026-12-14: `rm -rf $S/*` flagged on athens (subagent command)
Pattern: a subagent ran or proposed `rm -rf $S/*`. With S empty or unset that is `rm -rf /*`. Nothing was lost (system intact), but only a guard stood between the command and the root filesystem.
Rule: never `rm -rf` a variable-built path without `${VAR:?}` and a prefix check (`case "$S" in /tmp/claude-1000/*) ;; *) exit 1;; esac`). Delete the directory itself and recreate it, never `$VAR/*`. Put this line in every brief that involves temp directories.

## 2026-12-15: agy write mode can only write inside its --cwd
Pattern: an agy-write brief asked Neon to create and edit a worktree of a second repo outside its --cwd. agy-run's profile has no write_file allow rule, so headless agy denied the write and the run ended after 59 s with nothing done (the error even suggests --dangerously-skip-permissions; never take it).
Rule: when a Neon task spans two checkouts, set --cwd to a common parent that contains both (e.g. ~/Projects) and create any extra worktree inside it.

## 2026-12-15: GPU tests on athens while Agustin works crashed his excal
Pattern: a GPU pan/zoom benchmark ran on athens until 09:14; at 09:15 his real excal (scribe map, zoomed out) died with wgpu Out of Memory. The 8 GiB GPU is shared and New Dawn holds ~2.7 GiB permanently. Our run was a likely contributor. He said: "don't close stuff I'm using".
Rule: no GPU-using test (headless mutter, bench, OXREACT_GPU_TESTS, launching excal builds) on athens while he is at the machine or has excal open. Do GPU work on zenbook or when he says he is away. Heavy CPU builds run with `nice -n 19` and half the cores.

## 2026-12-15: agent builds filled the disk (25 GB -> 0.8 GB in ~30 min)
Pattern: the Opus agent built the whole Oxreact workspace (debug + tests) inside ~/Projects/oxreact-fork: target/ reached 24 GB. Day before: ~7.5 GB of Tauri, core and Oxreact runtime builds left behind. The disk also holds ~90 GB of permanent big items (Documents, ComfyUI, Videos, caches), so one big build fills it.
Rule: agent Rust builds use one shared CARGO_TARGET_DIR, build only the crates they change (never full workspace + tests unless asked), `cargo clean` when done, and stop below 15 GB free. Briefs state this explicitly.

## 2026-12-15: my map's pick (B2) aimed at the wrong cost
Pattern: the optimization map recommended B2 (image-only fast path) on the theory that Vello rasterizing was step 5. A0's per-stage timers showed 10.5 of 12.9 ms was Vello re-allocating its image atlas every frame after an empty scene shrank it to 1x1. A ~165-line vendored fix (B0) took 62-81% off; B2 would now save under 2 ms.
Rule: on a perf problem, the first deliverable is a per-stage split, not a ranked list of fixes. Put "measure first" in the plan, and hold every recommendation as conditional until the split is in.
