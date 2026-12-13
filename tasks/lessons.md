# Lessons

## 2026-12-13: resuming an agy-worktree run nests a worktree inside the worktree
Pattern: SendMessage to a finished `agy-bridge:agy-worktree` agent with `--cwd <its worktree>` made agy-run create `.agy-wt/.agy-wt/<new>`; the write permission profile did not cover that path, so every write was denied and the run produced nothing. `agy-run --clean` then failed on the nested path (manual `git worktree remove` + `git branch -D` needed).
Rule: for review follow-ups on an agy worktree branch, spawn `agy-bridge:agy-write` with `--cwd <existing worktree> --resume <conversation id>`. Never resume in worktree mode.
