# OAuth MCP gateway (review candidate)

This is a single-owner OAuth protected resource, not a token issuer or replacement Aura runtime. The existing JACO Link account room and local workbench remain the execution authority. No production settings are changed by this PR.

## Configuration (off by default)
- LINK_ENABLED=1 and existing Link deployment/pairing configuration must first be reviewed.
- MCP_OAUTH_ENABLED=1 opts in to the resource server.
- MCP_OAUTH_ISSUER, MCP_OAUTH_INTROSPECTION_URL: reviewed HTTPS authorization server and RFC 7662 endpoint.
- MCP_OAUTH_INTROSPECTION_ID and MCP_OAUTH_INTROSPECTION_SECRET: confidential resource server credentials stored only in Render secrets.
- MCP_OAUTH_CLIENT_ID: exact OAuth client registered for this integration.
- MCP_OAUTH_SUBJECT and MCP_OAUTH_GOOGLE_SUB: explicitly verified binding from issuer subject to the existing paired Google account; no email inference, caller-provided tenant or dynamic registration.
- MCP_OAUTH_ALLOW_GOALS=1 is a separate opt-in and additionally requires jaco.goal plus jaco.read. Leave disabled until review and live read-only validation.
- Register the exact resource https://<relay-host>/mcp at the issuer. Its introspection must return active, iss, client_id, sub, aud, exp and scope; nbf is enforced if present. No Google ID token is accepted as an MCP access token.

The gateway serves protected resource metadata at /.well-known/oauth-protected-resource/mcp and stateless JSON-RPC POST /mcp. It supports the listed 2025 protocol versions, not a complete certification of all newer MCP features. GET streaming is not supported. The configured external issuer must implement the client's authorization code + PKCE flow and redirect registration; no issuer or client has been provisioned here.

## Tools
- jaco_connection_status: online paired host count, not runtime health.
- jaco_identity: bounded host self-report, no raw response body.
- jaco_aura_submit_goal: explicit operator goal, stable caller-generated requestId, no arbitrary path, no permissions grant. Returns ACCEPTED only for a recognized admission receipt, never execution proof.

Existing Link device-level admission and a separate account-wide reservation in the same durable store prevent replay of a stable request ID after device replacement. Unknown outcomes must not be retried automatically, including with a new ID. Goal text is not stored by the gateway. Secret-pattern rejection is only defense in depth; do not send secrets as goals.

## Review and live acceptance
1. Inspect issuer/client configuration and account ownership mapping; validate token revocation, expired tokens, incorrect scopes, audience and subject with the actual issuer.
2. Run npm --prefix cloud/control test, and existing PostgreSQL integration tests on the exact candidate revision.
3. Review origin enforcement, HTTP protocol compatibility, account-wide reservations, concurrency limits, local operator policy and host response filtering.
4. Keep production Link and MCP disabled until independent review. Pair the intended host through the existing authenticated flow. Configure read-only first and validate real identity via a ChatGPT-compatible OAuth client.
5. The existing private Site plugin currently needs separate connection configuration and its goal signature differs (requestId is required here). Do not assume compatibility or put a long-lived token into source.
6. Only after verified read-only connectivity and explicit operator consent, test a harmless goal and inspect the real local mission receipt. No new public shell, file, approval or spending tools.

No live authorization, end-to-end mission, production deployment, or merge is claimed. The free PostgreSQL instance is temporary; it cannot be the sole durable record for production replay protection.

## Credential-free issuer discovery diagnostic
Run `node cloud/control/oauth-preflight.mjs` in the review checkout with the intended public `MCP_OAUTH_ISSUER`, `MCP_OAUTH_INTROSPECTION_URL` and `MCP_OAUTH_CLIENT_AUTH_METHOD` (`none`, `private_key_jwt`, `client_secret_basic` or `client_secret_post`, selected for the actual client registration). No token, client secret or user identity is required by this diagnostic. It performs only HTTPS GET discovery requests, with no redirects, fixed output codes and a bounded response. `METADATA_COMPATIBLE` means discovery metadata passed the selected checks, not that login, resource binding, token revocation or host dispatch works. `UNVERIFIED` means missing or unavailable evidence, and `BLOCKED` means a detected mismatch. Do not enable Link/MCP or goals based on this check alone.

RFC 8414 defaults omitted token endpoint authentication methods to `client_secret_basic`. Introspection authentication is checked separately: an explicitly advertised list must include `client_secret_basic` because the current gateway uses HTTP Basic. An omitted introspection authentication list does not prove live compatibility.
