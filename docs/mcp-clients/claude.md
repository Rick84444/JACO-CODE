# Connecting JACO to Claude

Status (source inspection of `site/jacocode.com/` on `main`, plus Claude's published connector authentication docs; **not** tested against a live Claude account): **protocol metadata verified; authenticated Claude use is not yet verified.** `/mcp` is already pinned to Claude's client metadata.

## What Claude requires, and what JACO has

| Claude requirement | JACO today |
| --- | --- |
| Remote MCP over Streamable HTTP | `POST /mcp`, JSON answers, stateless; `GET` answers 405 (allowed by the spec). Protocol versions 2025-11-25, 2025-06-18, 2025-03-26. |
| `401` with `WWW-Authenticate: Bearer resource_metadata=...` | Yes (`mcp-gateway.mjs`, `challenge`). |
| Protected resource metadata whose `resource` equals the MCP URL | Yes: `https://jacocode.com/mcp`. |
| RFC 8414 authorization server metadata | Yes: `/.well-known/oauth-authorization-server`. |
| Client registration by CIMD or DCR | The public authorization-server metadata advertises CIMD and the dynamic registration endpoint. Standard Claude metadata/callbacks are pinned; registration and token requests remain subject to issuer validation. |
| PKCE S256 | Required and enforced. |
| Callback `https://claude.ai/api/mcp/auth_callback` (web, Desktop, mobile) | Pinned for client id `https://claude.ai/oauth/mcp-oauth-client-metadata`. |
| Claude Code: loopback `http://localhost:<port>/callback` | Pinned for `https://claude.ai/oauth/claude-code-client-metadata`. |
| Refresh token rotation for public clients | Yes: every refresh mints a new refresh token. |
| Token endpoint accepts `application/x-www-form-urlencoded` | Yes (it accepts only that). |

## Steps (claude.ai, Claude Desktop, mobile)

1. Settings, Connectors, add a custom connector. URL: `https://jacocode.com/mcp`.
2. Claude discovers the metadata and opens `jacocode.com/oauth/authorize`. Sign in with Google and tick the scopes.
3. Check paired computers and online status. Test with a separate reviewer account and a synthetic project; a successful OAuth discovery is not proof of device execution.

### Sample prompts

- Which of my JACO computers are online?
- Read the synthetic orders.csv file in my test workspace and report its SHA-256.
- Write a summary in the approved test folder, then verify its content and checksum by reading it back.

Review every advertised tool using the dedicated test account; keep private files, credentials and chat-provider history out of the samples.

## Claude Code

```bash
claude mcp add --transport http jaco https://jacocode.com/mcp
# then /mcp inside Claude Code, choose jaco, Authenticate
```

## Limits to know

- The Worker only serves `/mcp` when `MCP_ENABLED=1`; with `LINK_ENABLED=private` only the owner account is admitted.
- Which Claude plans can add custom connectors was not confirmed in the pages read; check the Claude help center.
- The client ids and redirect addresses are a fixed list in `oauth-issuer.mjs` (`knownClient`). If Claude changes its metadata URL, JACO refuses it until the list is updated.

## Local route without any account: `jaco-lite connect`

For Claude Desktop and Claude Code on the same computer as JACO, no sign-in or token is needed. `jaco-lite connect` writes the local `jaco-editor` stdio entry (Claude Desktop: `claude_desktop_config.json`; Claude Code: `claude mcp add --scope user`), backs the file up first, leaves other servers alone and is safe to repeat. `--dry-run` shows what it would do. Restart the client and start JACO with `jaco-lite`. Web chats (claude.ai) cannot read local files and use the OAuth route above.
