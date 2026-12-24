# Design

The input bridge reports each input after `SendInput` accepted it, on the pipe that carries its receipts. The transport passes these lines on and never lets them settle a request. The agent process turns them into rows for `agents/computer-stage.ps1`, a WPF window that lets clicks through, never takes focus and is excluded from capture. It reports those three properties when it opens and closes itself if one is missing.

Before typing, and after each tab or new line, the bridge asks UI Automation whether the focused field is a password field. No answer within 700 ms counts as yes, and dots are shown instead of characters.

Characters are typed with the real keys that make them on the target window's own layout. Windows is asked first which keys those are, and the answer must give back exactly that character. Each stroke goes down and up in one block, so a modifier cannot be left down. Other scripts, dead keys, new lines, consoles, and characters typed while the person holds a modifier are still sent as text, and then the glass lights no key. The glass is told which keys were pressed and never works them out itself.

After an action the receipt says what an agent needs to know: which control was clicked, which field has the keyboard, and whether the text was read back in that field. `PRESENT` needs one more occurrence than before in the same field and is the only answer that sets `postconditionVerified`. The field's content stays in the bridge process.

Typing a long text could pass the transport's 10 s limit and be cut off halfway with an unknown outcome. The limit now follows the length of the text, and the first request has time to compile.

Steps carried out through UI Automation press no key. They show a caption and a mark on the control, and no key lights up.

The pointer aim takes 380 ms. If the person moves the mouse during it, nothing is sent and the action yields to them. If they move it while a text is typed, typing stops at that character and the outcome is unknown. Short texts are typed at up to 45 ms per character, so that the eye can follow; long texts keep 12 ms.

Rejected: a keyboard hook in the glass. It would also see what the person types.

Found while building: the bridge accepted `Activate` but its action function had no such parameter, so a window behind another was never brought forward in the persistent worker. The parameter is added and every accepted field is now tested to reach the action.

Known limits: connected chats reach mouse and keyboard only by giving Aura a goal; a direct tool would widen their access and is not part of this change. The glass is on the main screen. It needs Windows 10 version 2004 or later. It is missing from screen recordings too. Input in Aura's own browser window keeps its existing pointer and lights no keys. A mission's own shell step still prints when it ends.
