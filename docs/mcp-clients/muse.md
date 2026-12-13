# Connecting JACO to Meta Muse

Status: **unconfirmed.** Everything below comes from third-party pages (Parallel, AnythingMCP, CData, AI Agents Library, read 2026-12-13). No Meta documentation was found. They also disagree with each other, so treat every line as a lead to test.

## What the sources say

- The consumer Muse app has no MCP settings page. Custom connectors are created from a request in chat or under Settings, Connectors, and Meta does not review them. US only, adults, iOS, Android, web, WhatsApp.
- The connector runs from Meta's cloud, so the server must be public HTTPS. `https://jacocode.com/mcp` qualifies.
- Auth in the app: sources name "none" or a bearer token. OAuth inside the app is **not documented**; one source says its author did not test it.
- Muse Code (terminal agent) reportedly supports `streamable_http` with OAuth 2.1 via `muse mcp login <server>`.
- Meta AI Connectors accept an MCP server only in a limited developer preview.

## What stops JACO

- Bearer tokens: JACO has no personal access tokens, so the "bearer" path has nothing to use.
- OAuth: Muse's client id and redirect address are unknown, DCR is missing, and `knownClient()` does not list Muse.

## Next step

Rick tries adding `https://jacocode.com/mcp` in Muse (Settings, Connectors). The 401 challenge and the failed authorize request will show exactly what Muse sends (client id, redirect address, whether it uses DCR). Only then should a client be pinned or a token mode designed.

## Token route (needs PR 551 merged and deployed)

Muse builds its own client from a chat message and asks two things: is the server reachable over HTTP at a URL, and does it need auth (API key or header). Answer: HTTP, `https://jacocode.com/mcp`, header `Authorization: Bearer <token>`. Enter the token only in Muse's secure credential prompt, never in the chat text.

The token comes from `/link/assistants.html` ("Assistants without sign-in"): sign in with Google, accept the terms, tick scopes, create. It is shown once and lasts 90 days. Live requirements: the PR 551 code deployed to the `jaco-site` Worker, `MCP_ENABLED=1`, `LINK_ENABLED` set (private admits only the owner account), and `LINK_SIGNING_KEY` (32+ characters) present. A paired computer is only needed for tools that reach it; `jaco_account` works without one.

Not verified: whether Muse adds the `Bearer ` prefix itself or sends the value as typed. Test with `jaco_account`; a 401 `invalid_token` in the Worker log means the prefix is wrong.
