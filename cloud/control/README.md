# JACO Cloud control — retained modules

The Render validation relay that used to live here was removed on
2027-01-01: `server.mjs`, the `render-*` and `relay-lease` modules and
their tests, the `render.relay-validation.yaml` Blueprint and the
`jaco-cloud-render` CI workflow are gone, so the
`jaco-cloud-relay-validation` service can no longer be recreated from
this repository. JACO Link runs in production on the Cloudflare Worker
at `https://jacocode.com` (see `docs/architecture/LINK_CONTROL_PLANE.md`);
installed hosts do not trust a Render origin.

What remains in this directory, and why:

- `handoff.mjs` and `postgres-store.mjs` — the cloud handoff contract
  and its PostgreSQL persistence adapter. They are imported by
  `tests/nova/cloud-handoff.test.mjs`,
  `tests/nova/cloud-control-handoff.test.mjs` and
  `tests/nova/cloud-postgres-store.test.mjs` in the root test suite.
  `sql/001_missions.sql` is their schema.
- `oauth-mcp.mjs`, `native-oauth.mjs` and `OAUTH_MCP.md` — the OAuth MCP
  validation modules. Nothing in production imports them; they are kept
  until that validation role is formally migrated or removed.
  `sql/003_native_oauth.sql` is the native grant-store schema.
- `google-auth.test.mjs` — tests `verifyGoogleIdToken` in the live
  `site/jacocode.com/auth.mjs`.
