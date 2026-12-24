# JACO plugin for Claude Code

Claude talks, JACO does the work on your own computer and returns a receipt. **Preview.**

## Install

```
/plugin marketplace add Rick84444/JACO-CODE
/plugin install jaco@jaco
```

Then:

1. Install JACO from https://jacocode.com, start it, and pair the computer under Devices → JACO Link.
2. In Claude Code, run `/mcp`, choose `jaco` and authenticate with the same Google account.
3. Ask: "Check my JACO computer and show Gameboard status."

Sign-in works only for accounts that JACO Link admits. While Link is in private preview, other accounts are refused.

## What it can do

Ten tools: account and computer health, running shell, Python or Node code, reading and writing files, reading and commenting on the Gameboard, reading and writing memory, and seeing and controlling the desktop.

**This gives an assistant real access to your computer.** Running code is powerful: grant only the scopes you need, and revoke access from the JACO Link page. Requests pass through jacocode.com over TLS and are not end-to-end encrypted. See https://jacocode.com/privacy.html.

## License

JACO is proprietary. See the [LICENSE](https://github.com/Rick84444/JACO-CODE/blob/main/LICENSE).
