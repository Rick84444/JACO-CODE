# Prune finished mission worktrees

## Why
`ensure()` creates a Git worktree per project mission and nothing in production removed it. On one computer 64 of
them had accumulated (3.6 GB).

## What changes
The local execution agent removes idle mission worktrees daily, only when nothing can be lost. `jaco/<id>` branches
are kept. `JACO_WORKTREE_PRUNE_DAYS` sets the window (default 14); 0 disables it.

## Acceptance and falsifier
- Accepted: an old, idle, clean, fully pushed worktree is removed and `ensure()` can recreate it from its branch.
- Falsified: any worktree with uncommitted or ignored files, commits no remote has, or use inside the window is removed.
