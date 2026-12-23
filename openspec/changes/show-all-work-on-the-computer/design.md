# Design

The window shows; it does not run. The existing executors, rules and receipts are unchanged. Mission steps are read from the durable mission events. Connected chats and approved actions pass one wrapper that writes the tool before it runs and its outcome after. Chat answers report through the step listener of the tool loop.

The runtime writes bounded, redacted lines to a private feed file, and a small PowerShell script prints them. Windows Script Host opens the window with style 4, which leaves the active window active. The script removes the feed when it closes. If its heartbeat stops without a goodbye, the person closed it, and it stays closed for fifteen minutes.

Rejected: running the commands inside the visible window. That would change how output, exit codes and time limits are captured, and a keypress could disturb the work.

Known limits: mission output appears when a step ends, not line by line. Model calls and JACO's own upkeep are not tools and are not shown. The window is part of the screen, so it can cover what Laser Vision looks at.
