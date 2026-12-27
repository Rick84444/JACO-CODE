# JACO preview: the first three minutes

JACO connects your AI chat to your own Windows computer through the JACO Harness. This is a preview, not a promise that every tool or provider is available. You choose which local access to grant and can stop or disconnect it.

## Get started

1. This test is for full JACO Desktop on Windows, not JACO Lite. Download [JACO-Setup-0.25.28-win-x64.exe](https://github.com/Rick84444/JACO-CODE/releases/download/v0.25.28/JACO-Setup-0.25.28-win-x64.exe) (about 183 MiB) from the [exact release](https://github.com/Rick84444/JACO-CODE/releases/tag/v0.25.28). Compare SHA-256 with the [published checksum](https://github.com/Rick84444/JACO-CODE/releases/download/v0.25.28/JACO-Setup-0.25.28-win-x64.exe.sha256). Setup is not Authenticode-signed; Windows may warn. Run it yourself only if you trust the publisher and artifact. Do not disable security protection. The general [Link installation page](https://jacocode.com/link/install.html) now offers the full JACO Desktop for Windows as the primary download, with JACO Lite only as an optional secondary path; use the Desktop download for this acceptance test.
2. Start JACO CODE from the Windows Start menu. Open Devices > JACO Link, sign in with your own Google account and approve the computer once in [JACO Link](https://jacocode.com/login). If you already have exactly 0.25.28 Desktop installed, do not reinstall; use that version.
3. [Connect the same account](https://jacocode.com/connect) in a supported MCP client. The remote URL is `https://jacocode.com/mcp`. Enable only the access needed for the following test: listing the computer needs no file access. For the write test, open Devices > JACO Link on the computer, and under **Computer tools for assistants** choose **Show approvals for changes** (or Standing local access), then approve the mandate. Set it back to **Off** when you are done. A Claude Code user can also install from JACO's existing GitHub marketplace with `/plugin marketplace add Rick84444/JACO-CODE` and `/plugin install jaco@jaco`. Official directory availability is a separate matter.

## First verified task

Record download time separately from setup, Google sign-in/device pairing, MCP client connection and the first verified task. Start the total timer before downloading. Three minutes is a target, not a guarantee; record actual time even if it is longer. Use an existing supported client/account; do not buy a subscription just for the pilot.

Ask your assistant: **"Use JACO Harness to list my connected computer and its version. Do not make any changes."**

When the correct computer is online, create a disposable test folder in your approved project/workspace. Ask: **"In my approved disposable JACO test folder, create preview-test.txt with the synthetic text JACO preview: 12345. Read it back and report the action ID, verified status and SHA-256. Do not access any other files."** If the assistant cannot get an approved local write mandate, stop and mark the first task blocked. Never ask it to grant itself access.

A successful test has the exact file content, a verified action receipt and matching checksum. A read-only or accepted-but-unverified response is not a successful write. For an optional negative test, ask the assistant whether it would refuse an explicitly out-of-scope write; do not ask it to write to a real private file.

## Send us feedback

Record only what you are comfortable sharing:

- Computer running JACO: version, Windows version, client (ChatGPT, Claude Code or other)
- Download time, installation time, Google sign-in/pairing time, client connection time, and time to the first verified task
- Outcome: verified, blocked, or failed; exact non-sensitive error code and action ID
- Number of approvals; where you got stuck; what felt confusing
- Would you continue using it? What single change would make the biggest difference?

Use the project’s [GitHub Discussions](https://github.com/Rick84444/JACO-CODE/discussions) or the contact listed at [jacocode.com](https://jacocode.com/). Do not publish screen captures, personal file names, access tokens, passwords, private receipts, or other identifying information. You can disconnect from Link and remove the disposable test file yourself when finished.

**Current verified remote scope:** account, computer health, shell/Python/Node, file read/write, Intelligens Connect (Gameboard) read/comment, memory read/write, and Eyes & Hands status. Direct remote screen image/control and Cognitive Lab should not be assumed available until your own client reports them and they have been verified. No purchases are needed to report feedback; do not complete checkout as part of this test.
