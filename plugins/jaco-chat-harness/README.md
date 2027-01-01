# Jaco Chat Harness for Claude

Jaco Chat Harness connects Claude to JACO, a small app that runs on your own computer. Once connected, Claude can read and search files in your JACO workspace, propose file edits, check the health of the computer, and read or write shared plans and memory that all your chats can see.

## How it works

1. Install JACO from https://jacocode.com/link/install and pair it with your Google account (about two minutes).
2. Add this plugin. The first time Claude calls a Jaco tool, you sign in with the same Google account through OAuth. No API key or token is needed.
3. Ask Claude to start with the Jaco briefing. File changes are proposed to your computer and wait for your approval there.

## What data is sent

Only what a tool call needs: file paths and contents inside your JACO workspace, computer health numbers, and plan or memory notes you ask Claude to save. Secrets, .git folders and JACO's own state are refused. Each account has a quota of 10,000 calls.

## Links

- Privacy: https://jacocode.com/privacy.html
- Server: https://jacocode.com/mcp
- Per-client guide: docs/mcp-clients/claude.md in https://github.com/Rick84444/JACO-CODE
