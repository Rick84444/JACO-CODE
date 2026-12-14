# JACO Link payment

The plan: every Google account gets 10 000 free calls. After that, 179 kr including VAT gives unlimited calls for 30
days on up to 3 computers. There is no automatic renewal: paying again adds 30 days on top of any days left. A computer is never disconnected by the plan: when
the calls or the days run out, each call is refused with a message until the owner pays.

Code: `site/jacocode.com/billing.mjs`, routes in `site/jacocode.com/link.mjs`, tests in
`tests/nova/jaco-link-billing.test.mjs`.

## Owner setup (once)

1. In Stripe (start in test mode): Developers → Webhooks → Add endpoint
   `https://jacocode.com/link/v1/billing/webhook` with the events `checkout.session.completed` and
   `checkout.session.async_payment_succeeded`. Copy the endpoint's signing secret.
2. Set the two worker secrets. Never put them in the repository or in chat:
   ```
   npx wrangler secret put STRIPE_SECRET_KEY --name jaco-site
   npx wrangler secret put STRIPE_WEBHOOK_SECRET --name jaco-site
   ```
3. Payment stays off until the owner also sets the variable `LINK_BILLING_ENABLED=1` on the worker, after a real Stripe
   test-mode payment has been verified. Deploy jacocode.com. Until the switch and both secrets exist, the pay button answers "Payment is not available yet" and the
   webhook answers 503; nothing is charged and nothing is granted.

No product or price has to be created in Stripe: each Checkout Session carries the price (17900 öre, SEK,
marked tax-inclusive).

## What is not covered
Refunds do not shorten the paid period; handle them by hand. There is no automatic renewal.
