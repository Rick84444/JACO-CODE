# Tasks — issue #426

## P0: control and delivery
- [ ] Review governance change and reconcile with AGENTS.md; approve scope.
- [ ] Review #425 and dependencies; document issuer/client, account mapping, actual MCP protocol compatibility and revocation.
- [ ] Verify authorized read-only plugin-to-host call, then harmless goal with real receipt after explicit authorization.

## P1: cloud IDE
- [ ] Inventory existing Lite/runtime scripts and deployment assumptions; baseline and compare isolation approaches.
- [ ] Build repeatable isolated validation workspace without new spend; test Android browser, auth, persistence, reconnect, rollback.
- [ ] Verify lifecycle state transitions, idempotency, tenant separation, quotas, budget enforcement, usage measurement and cleanup.
- [ ] Verify durable state backup/restore, export and deletion with test tenants.

## P2: commercial
- [ ] Verify current plugin distribution and payment rules; estimate costs and propose economics.
- [ ] Test Stripe subscription/webhooks/entitlements/cancellation with no live charges.
- [ ] Prepare reviewed public onboarding and documentation; obtain explicit release approval.

## P3: growth
- [ ] Prepare compliant landing page and campaign draft; verify conversion measurement and budget approval before spend.

## Every activation
Record plan before code, exact Git/CI evidence and next task after code. Tick only with observed proof. No public activation or spending implied by this checklist.
