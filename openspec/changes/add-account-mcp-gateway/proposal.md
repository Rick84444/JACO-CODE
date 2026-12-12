# Account MCP gateway on jacocode.com

## Why
The operator wants one sign-in to be enough: add JACO as a plugin in ChatGPT (or a connector in Claude, Claude Code or VS Code), sign in to JACO Cloud with Google, and reach your own JACO and the MCP connections your own account has.

Observed 2026-12-12:
- `https://jacocode.com/mcp` and the OAuth metadata answer 404. The OAuth and MCP parts merged in #532 are not wired into the Worker, and they are pinned to one Google subject and one client.
- The issuer has no refresh tokens, so a client would have to ask for consent again every 15 minutes.
- Two defects in the candidate consent page would stop a real browser: `Referrer-Policy: no-referrer` makes the form POST send `Origin: null`, which the page then rejects, and `form-action 'self'` blocks the redirect back to the client in Chromium.
- The live Worker runs `LINK_ENABLED=private` from hand-patched code. `main` only accepts `1`, so publishing `main` would switch the owner's Link off. #538 and #535 each fix half of that; this change contains both.

## What changes
- `/mcp`, `/oauth/*` and the two metadata documents are served by the `jaco-site` Worker, behind `MCP_ENABLED=1` and the existing `LINK_ENABLED` mode (`private` admits only the owner account, `1` admits every Google account).
- Each grant lives in the signed-in account's own Link room. Tokens are opaque and carry a sealed account reference, so one account can never address another account's room.
- Clients are identified by Client ID Metadata Documents from a fixed list of hosts: ChatGPT, Claude, Claude Code and VS Code.
- Tools: account and computers, runtime identity, Gameboard progress, shared MCP connections, reading through a shared connection, changing through a connection with full access, and submitting a goal to Aura.
- On the computer, the operator chooses per MCP connection whether account assistants get nothing, read or full access (operator decision 2026-12-12). Nothing is shared by default.
- The computer itself is one choice, "This computer" (operator decision 2026-12-12: an assistant must be able to do the work itself, like a remote commander, not only hand goals to Aura). With full access the assistant runs commands, keeps programs running and types into them, reads and changes files anywhere the user can, and uses JACO's browser, through 19 named tools. The choice is shown and ticked where the computer is connected, so one press is enough.
- An answer that needs more than 40 seconds becomes a job whose result is fetched later.
- Inside the operator's signed standing mandate, JACO's shell no longer refuses interpreters on its own.
- `/connect` shows the address to add, the steps per client, and the assistants that have access, with revoke.

## Not in this change
Opening Link to every Google account, payments through MCP connections (recognised payment tools are refused), changing JACO's own logins, keys and sharing choices from an assistant, dynamic client registration, hosted Aura, and end-to-end encryption.

## Acceptance
A client completes discovery, sign-in, consent, token, refresh and tool calls against the real Worker code in workerd, with a real local JACO runtime answering through the existing outbound socket.

## Falsifiers
Any of these: an account reads or drives another account's computer; a token works after revoke or after the account leaves private mode; a connection that is not shared is listed or called; a mutating MCP tool runs through a connection without full access or without the `jaco.write` permission; an assistant or a local agent changes what is shared; an assistant without full access to the computer runs a command or changes a file; the same `requestId` starts two goals or runs a change twice; a paired owner loses Link because `main` was published.
