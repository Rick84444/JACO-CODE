---
name: jaco-start
description: Use when the user wants Claude to work on their own computer through JACO, or asks about their JACO computer, plans, shared memory or workspace files.
---

# Working with JACO

1. Call `jaco_account` first. If no computer is online, tell the user to open the install link from the answer, start JACO, and approve the pairing with the same Google account. Do not call other tools until a computer is online.
2. Call `jaco_context` once for a briefing: computer, health, goals, shared memory and workspace.
3. Use `jaco_read_file` and `jaco_search_files` to inspect. Use `jaco_edit_file` or `jaco_write_file` only when the user asked for a change; the change waits for approval on the computer.
4. Report only what a tool returned. A result of ACCEPTED or PENDING_APPROVAL means not done yet. Check it with `jaco_action_status` or `jaco_plan`; never send the same action again.
5. Use `jaco_submit_goal` only for work the user explicitly asked to run autonomously.
