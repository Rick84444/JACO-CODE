# Render JACO Cloud foundation

> **Superseded 2026-12-10** by `docs/architecture/LINK_CONTROL_PLANE.md`. Cloudflare (`jacocode.com`) is the production Link control plane; Render is not a Link path. Do not continue this change.

Reuse the existing Cloud handoff and PostgreSQL contract from PR #355 on current main, rather than merging its unrelated divergent runtime changes. Preserve the existing private Cloudflare control, JACO Link wire contract and sole Aura runtime. The first slice is a source transplant, not a hosted service.
