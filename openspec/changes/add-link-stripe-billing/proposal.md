# Add JACO Link payment with Stripe

## Why
JACO Link gives each Google account 10 000 free calls (PR 550). After that a call is refused with a message, and there was no way to pay. The owner decided the plan: 150 kr through Stripe gives unlimited calls for 25 days on up to 3 computers, and the 10 000 free calls stay.

## What changes
- `site/jacocode.com/billing.mjs` holds the plan, the Stripe signature check, the Checkout request and the plan state.
- `POST /link/v1/billing/checkout` (signed in, same origin) creates a Stripe Checkout Session for 150 SEK with the account in metadata and returns its URL.
- `POST /link/v1/billing/webhook` takes Stripe events. Only a signature that verifies against `STRIPE_WEBHOOK_SECRET`, for a paid 150 SEK session, adds 25 days. Each Checkout Session is applied once, so Stripe's retries add nothing.
- The account room stores `paidUntil` with the call counter. While paid, calls are unlimited. When the free calls or the paid days run out, the call is refused with a message and the computer stays connected.
- A fourth computer is refused at pairing with a message. Computers already paired are never removed.
- JACO Remote shows a plan panel and a pay button when the free calls are almost used, when they are used, when 3 or fewer paid days are left, and after returning from Stripe.

## Out of scope
Recurring subscriptions, refunds that take time back, and Swish. A refund in Stripe does not shorten the period.

## Acceptance and falsifier
A forged or replayed webhook, a client request, or a payment of another amount must not add paid time. A paid account must reach its computer beyond the free calls; an account whose period ended must get the refusal message without being disconnected. Any of these failing falsifies the change.
