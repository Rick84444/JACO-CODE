# JACO Link payment

The plan: every Google account gets 10 000 free calls. After that, 179 kr including VAT gives unlimited calls for 30
days on up to 3 computers. There is no automatic renewal: paying again adds 30 days on top of any days left. A computer is never disconnected by the plan: when
the calls or the days run out, each call is refused with a message until the owner pays.

Code: `site/jacocode.com/billing.mjs`, routes in `site/jacocode.com/link.mjs`, tests in
`tests/nova/jaco-link-billing.test.mjs`.

## Owner and customer plans

- The verified Link owner gets the full Link plan at zero cost. No Stripe customer,
  subscription, card, or checkout is needed. The owner's linked chats inherit the
  account exemption and calls do not spend the free quota. Existing OAuth scopes
  and local mandates still apply. After the owner fix is deployed, sign in once on
  Link to attach the exemption to older assistant connections.
- Customer calls during a paid period do not consume remaining free calls. One
  successful payment extends the current period exactly once.

## Rollout

1. Keep production billing off. Use an isolated staging worker/account storage, with
   `LINK_BILLING_ENABLED=1`, `LINK_BILLING_MODE=test`, a Stripe test secret key and
   the signing secret for that staging webhook. Configure
   `checkout.session.completed` and `checkout.session.async_payment_succeeded`.
   Never put either secret in Git or chat.
2. Use a separate staging customer to verify a genuine Stripe test payment, webhook,
   replay, account separation, expiry, and restart. Check the owner sees full Link
   access and that checkout is unavailable for that account.
3. After separate production approval, use `LINK_BILLING_MODE=live` with matching
   live credentials and webhook on the production worker. Without the matching
   mode and credentials payment stays off. The Stripe Checkout session uses an
   inline price (17900 öre, SEK, tax inclusive).

## What is not covered
Refunds do not shorten the paid period; handle them by hand. There is no automatic renewal.
