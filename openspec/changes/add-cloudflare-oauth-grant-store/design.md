# Design

Keep the existing OAuth issuer and MCP authorization contract, the existing account-scoped Link room and the canonical local Aura Runtime. Implement its issue/redeem/verify/revoke storage interface with Durable Object storage transactions and separate oauth:v1 key prefixes. No raw bearer/code storage; caller supplies hashes. Indexes and grant transitions commit atomically. Tenant binding is mandatory. Expiry cleanup is explicit and bounded, not a new cron or a replacement for existing room alarms.

The candidate Worker adapter composes the existing issuer and resource server, requires an explicit Cloudflare OAuth enable flag, customer Link mode, verified-Google-ID-token configuration, and the existing owner-pinned native OAuth config. Private Link mode cannot activate these routes. The grant handler is internal-only, checks the exact account room ID, and uses the room's clock. The Link adapter opens a short-lived internal phone socket to the existing room, accepts only the identity GET, fences expiry and response ID, and never retries or sends a mutation. No second host connection or public grant route is needed. The existing MCP resource server still has a historical Render serverInfo name; reconcile that with its owner.

## Reproduction

Node 26.4.0, Windows, Miniflare 5.20261208.1, in an isolated test project with lifecycle scripts disabled. Copy the reviewed source and tests into that project; install the pinned Miniflare package as a test-only dependency. Do not change production package manifests.

    node --test cloud/control/native-oauth.test.mjs cloud/control/oauth-mcp.test.mjs tests/nova/cloudflare-oauth-grant-store.test.mjs tests/nova/cloudflare-native-oauth-integration.test.mjs
    node tests/cloudflare/oauth-grant-storage.workerd.mjs
    node tests/cloudflare/native-oauth.workerd.mjs
    node tests/cloudflare/oauth-link-runtime.workerd.mjs

The last command requires an authorized running JACO runtime on loopback port 3000, calls only GET /api/runtime/identity, and sends only bounded identity fields through an isolated fixture host. The fixtures are not deployable authentication services. They use synthetic consent and host pairing, no real Google accounts, and local SQLite DO emulation. The actual runtime response is self-report, not proof of mission execution.

## Remaining activation gates

Coordinate existing Worker/Link owners (#484, #355); wire the handler in the canonical Worker, internal grant handler in the existing room, preserve OAuth form CSP, enable nodejs_compat, enforce fresh verified Google identity before any grant and review previous session invalidation. Do not copy Render credentials or move a paired origin silently. Reauthorize clients at the new origin. Validate quota/revocation races, two real accounts, client handshake, device pairing, reconnect, rollback and cross-tenant denial. Export/verify durable records before any Render decommission; free database expires 2026-12-27. No new spend without approval.

Live site release is independently blocked: GitHub Actions run 48679014360 lacked its deployment secret. The live Worker is in private mode, but current main only accepts Link mode 1. Do not publish current main unchanged or flip private mode to bypass that mismatch.
