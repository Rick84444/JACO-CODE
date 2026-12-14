# Synthetic Git fixture status

`jaco_git_fixture_status` is **not** a general Git status or command tool.
It reports CLEAN, MODIFIED, or MISSING for a single fixed `fixture.txt`
relative to a strict v2 SHA-1 Git index in a locally designated synthetic
workspace. It compares raw bytes, not Git attributes/filters or executable bits.
It does not inspect HEAD, stage state, untracked files, branches, remotes, or config.

The operator, not the chat, designates a dedicated non-root local directory
using `JACO_NATIVE_GIT_FIXTURE_ROOT`. No default, symlink/junction, linked
worktree, multi-file index, unsupported index extensions, or file over 16 KiB
is accepted. A synthetic workspace with a newly staged single fixture and an
ordinary v2 index is sufficient; a history/commit is not required.
Do not point this tool at a user project or confidential directory.

Off by default: candidate testing requires both Worker switches
`MCP_NATIVE_READ_ENABLED=1` and `MCP_NATIVE_GIT_FIXTURE_ENABLED=1`, plus
the host’s `JACO_NATIVE_READ_ENABLED=1` and explicit fixture root.
Only the authenticated account’s explicitly selected online device is eligible.
No command is invoked. Failed or ambiguous results do not leak paths or
output and the same request ID is not dispatched again.
