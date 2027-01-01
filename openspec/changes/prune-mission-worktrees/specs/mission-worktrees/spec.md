## ADDED Requirements
### Requirement: Idle mission worktrees are removed without losing work
The execution agent SHALL remove a mission worktree only when it has been idle for the retention window, is clean
including ignored files, and has no commit missing from every remote, and SHALL keep its `jaco/<id>` branch.

#### Scenario: Finished mission
- **WHEN** a clean, fully pushed worktree has been unused for the retention window
- **THEN** it is removed and its branch remains

#### Scenario: Work only on this computer
- **WHEN** a worktree has uncommitted files or commits no remote has
- **THEN** it is kept and the reason is reported
