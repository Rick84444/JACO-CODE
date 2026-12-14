# ADDED Requirements

### Requirement: Paid period only from a verified Stripe payment
The Link worker SHALL extend an account's paid period by 30 days only for a `checkout.session.completed` or `checkout.session.async_payment_succeeded` event whose Stripe signature verifies, whose session is paid, and whose amount is 17900 öre in SEK.
#### Scenario: Forged webhook
- **WHEN** a webhook arrives with a signature made with another secret
- **THEN** the worker SHALL answer 400 and the account SHALL stay on its current plan.
#### Scenario: Stripe retries a delivery
- **WHEN** the same Checkout Session is delivered twice
- **THEN** the paid period SHALL be extended once.

### Requirement: Unlimited calls while paid, refusal without disconnection after
#### Scenario: Paid account past the free calls
- **WHEN** an account with a paid period that has not ended makes a call after its free calls are used
- **THEN** the call SHALL reach the computer.
#### Scenario: Paid period ended
- **WHEN** the paid period has ended and the free calls are used
- **THEN** the call SHALL be refused with status 402 and a message that the computer stays connected.

### Requirement: At most three computers per account
#### Scenario: Fourth computer
- **WHEN** an account with 3 paired computers approves a new pairing code
- **THEN** the claim SHALL be refused with `DEVICE_LIMIT` and a message, and no paired computer SHALL be removed.

### Requirement: Payment off until the owner enables it
#### Scenario: Secrets set, switch not set
- **WHEN** `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` exist but `LINK_BILLING_ENABLED` is not `1`
- **THEN** checkout and webhook SHALL answer `BILLING_NOT_CONFIGURED` and no paid time SHALL be granted.
