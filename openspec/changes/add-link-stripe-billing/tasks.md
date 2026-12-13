# Tasks

- [x] Plan, signature check, Checkout request and plan state in `billing.mjs` (tests/nova/jaco-link-billing.test.mjs).
- [x] Webhook and checkout routes in `link.mjs`; paid period stored in the account room and applied once per session.
- [x] Device limit of 3 at pairing; already paired computers kept.
- [x] Plan panel and pay button on JACO Remote; checked in Chromium against mocked API responses.
- [ ] Owner: set worker secrets `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, add the Stripe webhook endpoint (docs/LINK_BILLING.md).
- [ ] Deploy with the "JACO Lite download" workflow (`publish=true`), on the owner's request.
- [ ] Observe one real Stripe test-mode payment end to end on jacocode.com.
