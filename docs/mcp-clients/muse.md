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
