# Dynamic client registration for the account MCP gateway

## Why
Observed 2026-12-13: adding JACO as a plugin in ChatGPT shows "MCP tools not available" and "authorization not verified"; the sign-in page never opens. `/.well-known/oauth-authorization-server` has no `registration_endpoint` and `POST /oauth/register` answers 405. ChatGPT's connector registers itself (RFC 7591) before it starts authorization, so it cannot proceed. The earlier change (`add-account-mcp-gateway`) listed dynamic client registration as out of scope; this change adds it in the narrowest form.

## What changes
- `POST /oauth/register` accepts a JSON client registration and returns 201 with a `client_id`, and the metadata advertises `registration_endpoint`.
- Stateless: the `client_id` is `dcr_` plus the registered redirect addresses sealed with the issuer secret (AES-GCM, kind `client`). Nothing is stored, so nothing needs cleanup, and a forged id fails to open.
- Only pinned return addresses can be registered: `https://chatgpt.com/connector_platform_oauth_redirect`, `https://chatgpt.com/connector/oauth/<id>`, `https://chat.openai.com/aip/<id>/oauth/callback` and `https://claude.ai/api/mcp/auth_callback`. All registered addresses must belong to one assistant.
- The client name shown on the consent page comes from the address (ChatGPT or Claude), never from the caller.
- Public clients only (`token_endpoint_auth_method: none`). PKCE S256, the `resource` check, consent per account, private mode, scopes, grants and revocation are unchanged.
- The existing Client ID Metadata Document clients keep working.

## Not in this change
Registering other assistants or loopback addresses, confidential clients, `client_secret`, registration management (RFC 7592), and opening Link to every Google account.

## Acceptance
Against the real Worker code in the existing account-gateway test: metadata lists `registration_endpoint`; a ChatGPT registration returns a `dcr_` client that completes authorize, consent, token and a tool call; registrations with other hosts, mixed hosts, http, query strings, an empty list, a non-JSON body or a non-`none` method return 400; a registered client cannot use an address it did not register; a tampered `client_id` is refused.

## Falsifiers
A code or token reaches an address that is not pinned; a caller picks the name shown on the consent page; registration widens any scope, grant or private-mode rule; a `client_id` from another issuer secret is accepted.
