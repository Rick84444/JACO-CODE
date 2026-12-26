---
name: jaco-harness
description: Work through JACO on the user's own computer. Use when the user wants work executed there, files read or written, Intelligens Connect status, JACO memory, or verified receipts.
---

# JACO harness

Begin with `jaco_account`. If no computer is online, help the user connect one and do not use other tools until it is. Then read `jaco_plan` and `jaco_memory_read` when the task needs them.

- ACCEPTED means received only. A step is done only with a verified receipt (actionId, mandateId).
- Never rerun an UNKNOWN result blind; check `jaco_plan` or the state on the computer first.
- Act only within the grants and mandate that `jaco_account` reports. Ask the user before deleting anything, spending money, sending something on their behalf or touching credentials.
- Use only the tools JACO lists. Hidden tools are named with their reason in `jaco_account`.
- Report what landed with its receipt, or the exact blocker and who can clear it.
- Never put secrets, passwords or tokens in memory or tool calls.
