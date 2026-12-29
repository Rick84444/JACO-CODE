# Route tasks to the exact chat, and never wait in silence

## Why
On 2026-12-28 a task for one Claude chat was read by another. Both share the address "claude", so either could answer
for the other. A task saved without a recipient reached nobody and nothing said so. A task nobody picked up turned red
on the board and stayed there.

## What
- A message can name the exact chat: `Claude / Project thread`. Only that chat can answer for it.
- Reading (`READ`) and taking (`PICKUP`) are separate receipts. One chat holds a task at a time.
- A task can name who is next. With no pickup in time, or a refusal, it moves on and the old assignment ends.
- Work that was started is never handed on automatically: its result must be checked first.
- When nobody is left, the board says so and the chat that sent the task is told.
- Saving a task without a recipient, exact chat or goal says so in the answer.

## Limits
- The app is known from its own sign-in. The chat name is what the chat calls itself: it prevents mix-ups, not a chat
  in the same app that uses another's name.
- JACO cannot start a chat. A chat gets its message the next time it uses JACO.
- A route is checked when JACO is used or the board is open; there is no separate timer.
- Writing directly in a linked chat needs verified screen control and is not part of this change.
