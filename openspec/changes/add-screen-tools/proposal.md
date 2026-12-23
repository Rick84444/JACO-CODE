# Screen tools for connected chats

## Why
A connected chat can run code and files on the computer but cannot see or use a program. `jaco_see` and `jaco_act` give any chat, with or without vision, numbered elements of one window and one action at a time.

## What changes
- `jaco_see`, `jaco_act`: one window, one element, one action, taken in turns by several chats.
- The existing desktop client, grant, Capabilities switches and UI Automation bridge stay the only path to the desktop.
- The bridge compares whole names, checks title, process and field content in the same moment as it acts, and gives classic Windows controls their role and password mark.
- The tools stay outside `VERIFIED_TOOLS`, so no chat is offered them until they have been seen working on a user's computer.

## Acceptance
Each finding from the reviews of 2026-12-22 and 2026-12-23 has a test in `tests/nova/screen-review.test.mjs`. `tests/nova/uia-bridge-live.test.mjs` runs the bridge on a real window on Windows, with a negative control.

## Falsifier
A wrong control is pressed, a secret is shown or typed, or a payment is committed in any test or observed run.

## Limits
- Secrets and payments are recognised by wording and by the password mark. A wording nobody thought of gets through.
- A window that cannot be read completely, such as most browser pages, gives elements but no picture.
- Between the last check in the bridge and the action there are still a few milliseconds.
