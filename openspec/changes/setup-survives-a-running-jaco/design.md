# Design

Setup renames `node.exe` to `node.exe.setup-hold` before it stops any process. Everything in JACO starts through that one path, also in versions already installed, so no new check is needed in the launcher, the guardian or connected chats. Windows allows a running program to be renamed, which closes the gap between stopping and copying.

`node.exe` is installed last. Until then JACO cannot start. After its hash is checked, the held file is removed.

- JACO is not running: the file is held. If a process is found right after, the name is given back and Setup refuses, because nobody agreed to stop it.
- JACO is running and the person agrees (or `/JACOQUIESCE=1`): the file is held, then this installation's processes are stopped.
- Setup ends before copying: the name is given back.
- Setup ends after copying began: the name is not given back. A mix of old and new files must not start. The launcher says that Setup did not finish and must be run again.

Rejected: a marker file that the launcher and guardian read. The versions already installed do not know it, and they are the ones being upgraded. Rejected: skipping an identical `node.exe`. It hides the lock but lets JACO run while its other files are replaced.

Known limits: a full disk or a locked file still stops an upgrade, and JACO then stays off until Setup has been run again. Setup does not restore the earlier version.
