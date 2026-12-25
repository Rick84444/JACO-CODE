# Show all tool use in a window on the computer

## Current state
Every command JACO starts on Windows is started hidden. The operator sees the answer but not the work, and has to open receipts to check it.

## Target and acceptance
When Aura, a mission or a connected chat uses a tool, a real PowerShell window on the computer shows who runs what, what it printed and what the receipt proves. It opens when work starts and closes when nothing runs. It does not take the keyboard from another program.

## Falsifier
The change fails if a mission step, a chat tool or a connected chat's tool runs without appearing, if the window can run or change anything, if a failure in the window affects the work or its result, if a key is shown, or if a window the person closed comes straight back.
