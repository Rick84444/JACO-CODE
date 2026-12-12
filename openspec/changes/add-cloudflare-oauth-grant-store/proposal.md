# Cloudflare OAuth grant storage

Operator decision 2026-12-11 (#426, #513): Cloudflare is now the target customer control plane, superseding the Render hosting choice while preserving its account isolation and single-owner rules. Render remains available until data export and a verified migration. This increment replaces neither a running relay nor the existing OAuth protocol: it supplies a candidate durable grant-store adapter for the existing native OAuth interface, using an account room's transactional storage. No deployment, binding, credential, DNS, scope or paid-resource change.

Acceptance: matching tenant, unexpired consent and PKCE can redeem one code exactly once; concurrent redemption, wrong tenant/verifier, expired grants, revocation and restart cannot mint or restore authority. Expiry cleanup must be bounded and preserve live consent. Actual Workers integration and independent client acceptance remain separate gates.

## Superseded
`add-account-mcp-gateway` (2026-12-12) replaces this candidate: it was pinned to one account and one client, had no refresh tokens, and was never served by the Worker.
