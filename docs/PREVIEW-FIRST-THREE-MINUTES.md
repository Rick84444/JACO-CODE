# JACO preview: the first three minutes

JACO connects your AI chat to your own Windows computer through the JACO Harness. This is a preview, not a promise that every tool or provider is available. You choose which local access to grant and can stop or disconnect it.

## Get started

1. Open [JACO Link installation](https://jacocode.com/link/install.html). Download the official Windows installer and run it yourself if you trust the publisher and artifact. The current 0.25.27 Setup is not Authenticode-signed; Windows may warn. Do not disable security protection. See the [release and SHA-256 information](https://github.com/Rick84444/JACO-CODE/releases/tag/v0.25.27).
2. Start JACO CODE and pair your computer using the installation instructions. Sign in to JACO Link with your own Google account.
3. [Connect the same account](https://jacocode.com/connect) in a supported MCP client. The remote URL is `https://jacocode.com/mcp`. Enable only the access needed for the following test. A Claude Code user can also install from JACO's existing GitHub marketplace with `/plugin marketplace add Rick84444/JACO-CODE` and `/plugin install jaco@jaco`. Official directory availability is a separate matter.

## First verified task

Start the timer when beginning installation. This is a target, not a guaranteed installation time.

Ask your assistant: **"Use JACO Harness to list my connected computer and its version. Do not make any changes."**

When the correct computer is online, create a disposable test folder in your approved project/workspace. Ask: **"In my approved disposable JACO test folder, create preview-test.txt with the synthetic text JACO preview: 12345. Read it back and report the action ID, verified status and SHA-256. Do not access any other files."** If the assistant cannot get an approved local write mandate, stop and mark the first task blocked. Never ask it to grant itself access.

A successful test has the exact file content, a verified action receipt and matching checksum. A read-only or accepted-but-unverified response is not a successful write. For an optional negative test, ask the assistant whether it would refuse an explicitly out-of-scope write; do not ask it to write to a real private file.

## Send us feedback

Record only what you are comfortable sharing:

- Computer running JACO: version, Windows version, client (ChatGPT, Claude Code or other)
- Time to correct online computer, and time to the first verified task
- Outcome: verified, blocked, or failed; exact non-sensitive error code and action ID
- Number of approvals; where you got stuck; what felt confusing
- Would you continue using it? What single change would make the biggest difference?

Use the project’s [GitHub Discussions](https://github.com/Rick84444/JACO-CODE/discussions) or the contact listed at [jacocode.com](https://jacocode.com/). Do not publish screen captures, personal file names, access tokens, passwords, private receipts, or other identifying information. You can disconnect from Link and remove the disposable test file yourself when finished.

**Current verified remote scope:** account, computer health, shell/Python/Node, file read/write, Gameboard read/comment, memory read/write, and Eyes & Hands status. Direct remote screen image/control and Cognitive Lab should not be assumed available until your own client reports them and they have been verified. No purchases are needed to report feedback; do not complete checkout as part of this test.
