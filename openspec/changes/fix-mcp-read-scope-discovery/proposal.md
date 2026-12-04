# Request read-only scope during MCP discovery

## Why
The current 401 challenge omits scope. Clients may fall back to protected resource metadata, which lists goal scope when enabled. Initial Remote MCP onboarding should request only read authority.

## What changes
Explicitly advertise `jaco.read` on the default authentication challenge. Preserve existing token verification, explicit insufficient-scope challenges and dispatch policy. No runtime or deployment changes.
