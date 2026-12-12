# JACO Link control plane: Cloudflare is production

Decision: 2026-12-10. This replaces the 2026-11-21 ADR
`RENDER_CLOUD_PRIVATE_CLOUDFLARE_BOUNDARY.md`, which named Render as the
customer cloud target. That target was never put into production. The
Cloudflare Worker on `jacocode.com` is the one that runs JACO Link today,
and installed hosts pair with it by default.

## Decision

- **Production control plane: the Cloudflare Worker `jaco-site` on
  `https://jacocode.com`.** It is the authority for account sign-in
  (Google), device registration, pairing, revocation and the per-account
  rooms that carry signed requests between a browser or phone and the
  user's own computer.
- **Execution stays local.** The one Aura Runtime on the user's computer
  decides every action and keeps conversation content, memory and project
  files. The cloud transports bounded requests and receipts; it does not run
  Aura and does not store conversation content or project files.
- **Render is retired as a Link path.** The code in `cloud/control/` is
  legacy reference for the Link relay. The installed host no longer trusts a
  Render origin (`runtime/src/server/connected/jacoLinkHost.mjs` accepts
  only `https://jacocode.com`). Render keeps only the OAuth MCP validation
  endpoint documented in `cloud/control/OAUTH_MCP.md` until that role is
  migrated or removed; it must not be extended as a Link relay.
- **One relay owner per device.** There is no second customer relay and no
  migration path between origins to arbitrate.

## Implementation owners

- `site/jacocode.com/worker.mjs`: routing. `/login`, `/link` and `/cloud`
  redirect to `/link/remote.html`.
- `site/jacocode.com/link.mjs`, `link-protocol.mjs`: pairing Durable Object
  and account rooms (SQLite-backed Durable Objects), bounded RPC.
- `site/jacocode.com/wrangler.jsonc`: `keep_vars: true`. `LINK_ENABLED`
  is set in the Cloudflare dashboard and survives deploys. `private` (live
  since 2026-12-10) admits only `LINK_OWNER_EMAIL`, `1` admits every Google
  account, any other value makes the Link routes answer 503 (deliberate
  rollback, disconnects every paired computer).
- `site/jacocode.com/oauth-worker-adapter.mjs`: the account MCP gateway on
  `/mcp` with its OAuth issuer, for ChatGPT, Claude, Claude Code and VS Code.
  Off unless `MCP_ENABLED` is `1`; it follows the same `LINK_ENABLED` mode.
- `runtime/src/server/connected/linkConnections.mjs`: the MCP connections the
  operator shares from the computer, per connection as "read" or "full access". "This computer" is one of the choices: files, terminal, git and browser, used
  directly by the assistant through the tools in `site/jacocode.com/computer-tools.mjs`. Nothing is shared by default, only the
  computer's own interface can change it, and recognised payment tools are refused.
- `runtime/src/server/connected/jacoLinkHost.mjs`: outbound host client.
- `runtime/src/components/DevicesView.tsx`: the operator starts pairing,
  sees the one-time code and approval link, and disconnects.

## Properties the code enforces (source-inspected)

- Pairing: the host requests a one-time code valid for 10 minutes; the
  server keeps only a SHA-256 hash of the poll credential. The signed-in
  account approves the code at `/link/connect.html`.
- The host receives an HMAC-signed host ticket; the local status route never
  returns tokens or device secrets.
- Remote calls pass `validateRemoteCall` / `validateAuraCallRequest` with
  size limits on both ends.
- Transport is TLS. The relay is **not** end-to-end encrypted: the Worker
  can read request bodies in transit.

## Not established by this ADR

- No clean-machine install, two-account cross-tenant test or Android
  hardware acceptance is claimed here.
- The Render OAuth MCP endpoint is superseded by the gateway above and can be
  retired once ChatGPT has been verified against jacocode.com.
