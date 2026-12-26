# Turn on payment for Jaco (Stripe)

Code is already in main (billing.mjs). It stays OFF until all four worker values below exist.
Never paste keys in chat or Git.

## Needed
1. Stripe account (stripe.com). Product price is set by the code: 179 kr incl. VAT, 30 days, 3 computers (inline price, no product to create).
2. Webhook in Stripe: URL https://jacocode.com/link/v1/billing/webhook.
   Events: checkout.session.completed, checkout.session.async_payment_succeeded.
3. Worker values on jaco-site:
   - STRIPE_SECRET_KEY (sk_test_... first, sk_live_... later)
   - STRIPE_WEBHOOK_SECRET (whsec_...)
   - LINK_BILLING_MODE = test, later live
   - LINK_BILLING_ENABLED = 1

## Order
1. Test mode with a separate test customer (docs/LINK_BILLING.md, Rollout 1-2).
2. Check: payment extends 30 days once, replay does nothing, owner never sees checkout.
3. Switch to live keys + mode=live after your explicit ok.

## Still not decided
- Price (179 kr/30 days is in code; earlier idea was 150 kr/25 days).
- Terms are still a draft until a lawyer reviews them.
