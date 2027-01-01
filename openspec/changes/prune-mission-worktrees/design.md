# Design

Owner: `agents/lib/mission-worktree.mjs`. Removal goes only through the existing `remove()` guards.

The agent gets no mission-completion signal, so "active" means used within the retention window in this process.
After a restart, age (directory time, last commit) is the only activity signal; because the tree is clean, pushed and
the branch kept, a returning mission recreates it without loss.
