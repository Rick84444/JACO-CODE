# JACO Cloud Render validation (deprecated as a Link relay)

> **Deprecated 2026-12-10.** JACO Link runs in production on the Cloudflare Worker at `https://jacocode.com` (see `docs/architecture/LINK_CONTROL_PLANE.md`). Installed hosts no longer trust a Render origin. Do not build new Link features here. This directory is kept only as legacy reference and for the OAuth MCP validation endpoint (`OAUTH_MCP.md`) until that role is migrated or removed.

The service adapts the canonical JACO Link and remote PWA to HTTPS/WSS plus encrypted PostgreSQL storage. No second Aura runs on Render. The private operator Cloudflare channel is unchanged. The separate cloud handoff contract and mission store are included but not yet bound to a production OAuth MCP dispatcher.

## Canonical deployment and customer onboarding

- Existing validation relay: `jaco-cloud-relay-validation` on Render, branch `main`, region Frankfurt; existing database: `jaco-cloud-validation-db`. No second relay or database is required. The free PostgreSQL instance is temporary.
- `render.relay-validation.yaml` is the only explicit validation Blueprint template. The obsolete root `render.yaml` is retired. Do not start a new Blueprint from this repository for an existing installation. A Render adoption preview must identify the existing resources with no new service/database, no secret rotation and no unintended Link/OAuth changes before any apply. The validation template sets Link off: do not apply it to a live enabled relay.
- For the existing relay, deploy the reviewed commit to its existing service; keep stored environment values, OAuth identity, pairing and database untouched. Check the actual deployment and /health independently. Do not put credentials in the Blueprint or git.
- One local Aura Runtime per customer workspace on port 3000 owns execution and memory. JACO Link provides the outgoing connection; the cloud relay provides account-scoped routing; the native OAuth MCP client is JACO Aura Control. The private operator tunnel and independently authorized diagnostic tools are not alternative customer onboarding products.
- Target first-run flow: signed installer, browser account sign-in, one-time device verification, automatic reconnect, then one native plugin login. No customer Render/Cloudflare setup or manually copied tokens. Do not switch a paired host to another origin silently.
- Acceptance requires a clean-machine install, two independent customer accounts with cross-tenant access denied, online/offline and reconnect evidence, native authenticated MCP discovery, bounded reads, and a real authorized mission receipt. No new paid resource, public plugin release or write scope without the applicable review/authorization.

The validation Blueprint uses free plans, disables Link and automatic deployment, and restricts PostgreSQL to internal traffic. It binds DATABASE_URL through Render; secrets are never committed. The free DB is temporary, not a production ledger.

Acceptance: CI contract, real PostgreSQL concurrency/restart tests, deployed /health (database READY, Link DISABLED), then configure Google OAuth with exact public HTTPS callback /auth/google/callback, independently review tenant/session security, and enable Link in an isolated test. Render requires signed Google ID tokens. Do not import private operator secrets. A production rollout also needs customer OAuth/MCP, canonical evidence verification, migration fencing and real Windows/Android acceptance.

Hosts pair only with https://jacocode.com; the Render origins are no longer accepted by the host (`jacoLinkHost.mjs`).

An enabled service holds an exclusive DB advisory lock. Stop the previous owner before switching enabled deployments until a fenced handover protocol is implemented; automatic zero-downtime replacement cannot safely take the active lease. Disabled validation deployments do not hold it.

No user account sign-in or live host pairing is claimed by this source.
