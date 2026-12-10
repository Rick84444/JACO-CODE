# agent-exchange

## ADDED Requirements

### Requirement: Provider agents connect outward and publish JACO-issued cards
A developer's agent SHALL connect to JACO Cloud only through an outbound WebSocket from the provider bridge, authenticated
by a signed, revocable provider token with audience `jaco-exchange`. JACO Cloud SHALL publish a card only after validating
it, and SHALL identify each card version by `sha256` of its canonical JSON.

#### Scenario: Provider behind NAT publishes a card
- **WHEN** an invited developer runs `npx jaco-agent login`, `connect` and `run` with no inbound port open
- **THEN** the card is listed to invited customers with its hash, price and provider display name

#### Scenario: Revoked provider token
- **WHEN** a provider token has been revoked
- **THEN** the provider socket is refused and the provider's cards are no longer offered

### Requirement: The JACO pass fee is charged exactly once, on delivery
JACO Cloud SHALL charge the pass fee `max(0.05, min(10.00, round2(price × 10 %)))` USD (settings
`EXCHANGE_FEE_PERCENT`, `EXCHANGE_FEE_MIN_USD`, `EXCHANGE_FEE_MAX_USD`) only after the customer runtime acknowledges
delivery of a result, and at most once per offer.

#### Scenario: Provider offline
- **WHEN** a customer offers a job to a card whose provider is offline
- **THEN** the offer ends `PROVIDER_OFFLINE` and no token is charged

#### Scenario: Duplicate delivery acknowledgement
- **WHEN** the customer runtime acknowledges delivery of the same offer twice
- **THEN** exactly one fee charge exists for that offer

#### Scenario: Lost connection after acceptance
- **WHEN** the connection drops after the provider accepted
- **THEN** the offer is `OUTCOME_UNKNOWN`, nothing is charged, and the customer runtime does not resubmit automatically

### Requirement: Customer spending is pre-set by an explicit exchange budget
The customer runtime SHALL pay for exchange jobs without per-job prompts only inside an exchange budget the operator
explicitly confirmed (defaults USD 5 per job, USD 20 per day, USD 100 per month), and SHALL refuse, not queue, any job
outside it. Every other FINANCIAL consequence SHALL remain `REVIEW`.

#### Scenario: Job over the per-job cap
- **WHEN** price plus fee exceeds the per-job cap
- **THEN** the job is not offered and Aura reports `EXCHANGE_BUDGET_EXCEEDED`

#### Scenario: Budget never confirmed
- **WHEN** no exchange budget has been confirmed
- **THEN** no exchange job is offered

#### Scenario: Other payments unchanged
- **WHEN** any non-exchange task has consequence FINANCIAL
- **THEN** the mandate decision is still `REVIEW`

### Requirement: Provider acceptance follows rules set once at setup
The provider bridge SHALL accept or decline each offer by rules the developer set at setup: by default auto-accept
offers from invited customers at exactly the card price, at most 20 per day and one at a time; anything else is declined
automatically. Manual mode SHALL ask the developer per offer.

#### Scenario: Price mismatch
- **WHEN** an offer's price differs from the card's published price
- **THEN** the bridge declines it with `PRICE_MISMATCH`

### Requirement: No secrets in the repository
Exchange code, tests and fixtures SHALL contain no credentials; tests SHALL generate keys at runtime, and the existing
secret-scan gate SHALL cover the new paths.

#### Scenario: Secret scan
- **WHEN** CI runs on a branch containing the exchange
- **THEN** the secret scan reports no findings in `packages/jaco-agent-bridge/`, `site/jacocode.com/` or exchange runtime files
