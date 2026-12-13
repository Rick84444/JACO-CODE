# Connecting JACO to Meta Muse

Status: **built, not yet tested against a live Muse account.** Third-party integrations (DeepSearch, a worldmonitor issue) report that Muse registers itself with OAuth 2.1: RFC 7591 dynamic client registration, public client, PKCE S256, scope `mcp`, redirect `https://agent.meta.ai/api/hatch/oauth/callback`. No Meta documentation was found.

## What JACO does

- `/oauth/register` accepts that redirect address and answers with a public client named "Muse". `resource` may be left out by registered clients (a wrong one is refused). Client id is created at registration, there is no secret.
- The user adds `https://jacocode.com/mcp` as a custom connector and signs in with Google. No token.

## If it fails

- Muse's error or the refused address: `/oauth/register` names the refused redirect address in `error_description`; add it to `registrable()` in `oauth-issuer.mjs`.
- Muse's own chat flow ("connect an API") only offers none/bearer in some reports. The personal token on `/link/assistants.html` still works with `Authorization: Bearer <token>`; whether Muse adds the `Bearer ` prefix itself is not verified.
