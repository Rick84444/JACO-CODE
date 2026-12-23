# Design

The input bridge reports each input after `SendInput` accepted it, on the pipe that carries its receipts. The transport passes these lines on and never lets them settle a request. The agent process turns them into rows for `agents/computer-stage.ps1`, a WPF window that lets clicks through, never takes focus and is excluded from capture. It reports those three properties when it opens and closes itself if one is missing.

Before typing, and after each tab or new line, the bridge asks UI Automation whether the focused field is a password field. No answer within 700 ms counts as yes, and dots are shown instead of characters.

Steps carried out through UI Automation press no key. They show a caption and a mark on the control, and no key lights up.

The pointer aim takes 380 ms. If the person moves the mouse during it, nothing is sent and the action yields to them. Short texts are typed at up to 45 ms per character, so that the eye can follow; long texts keep 12 ms.

Rejected: a keyboard hook in the glass. It would also see what the person types.

Found while building: the bridge accepted `Activate` but its action function had no such parameter, so a window behind another was never brought forward in the persistent worker. The parameter is added and every accepted field is now tested to reach the action.

Known limits: the glass is on the main screen. It needs Windows 10 version 2004 or later. It is missing from screen recordings too. Input in Aura's own browser window keeps its existing pointer and lights no keys. A mission's own shell step still prints when it ends.
