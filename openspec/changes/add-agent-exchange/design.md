# Design: JACO Agent Exchange

Status: draft for operator approval (2026-12-10). Nothing here is built or deployed.

## 1. Intent

Developers with capable agents cannot earn from them. JACO customers want their Aura to use specialised agents
without carrying every model and compute cost. The exchange lets a customer's Aura hire a developer's agent through a
JACO-issued agent card. The developer approves each job, the work runs on the developer's own computer with the
developer's own keys, and payment goes directly from customer to developer. JACO earns a **pass fee** for each job
that is actually delivered.

What success feels like (operator's words, paraphrased): it is easy for a developer to plug an agent in and start
earning by running it locally; in Aura, every agent card carries a cost estimate and a spend cap, so using one feels safe.

## 2. Goals, non-goals, anti-goals

**Goals**
- A developer goes from "I have an agent" to "my agent has a live card" with one command and a sign-in.
- Aura discovers cards, sees an estimate, stays inside a per-card and daily cap, and gets a result with receipts.
- Every job is accepted under rules the developer set once at setup (auto-accept within limits, or manual).
- JACO charges its pass fee only when a job is delivered (result + receipt reached Aura); declined, offline,
  timed-out or undelivered jobs cost nothing. The job payment goes directly from customer to developer.
- Works behind ordinary home routers: no inbound port, tunnel or public server on either side.

**Non-goals (v1)**
- Running any agent in the JACO cloud.
- Holding funds, escrow, payouts, refunds or dispute arbitration (JACO only provides receipts as evidence).
- A public open marketplace; v1 is an invite-only beta.
- Direct A2A calls that bypass JACO (possible later because cards are A2A-compatible).
- End-to-end encryption (v1 is TLS to and from the relay; stated plainly to both sides).

**Anti-goals (failure even if it works)**
- Any operator-private data (memory, keys, accounts, private endpoints) reachable by or shipped to the service or customers.
- Any secret in Git, fixtures, logs, prompts or examples.
- Aura spending money the operator did not authorise.
- A second relay process, second Aura, second mission store or second approval system.
- Claiming verification, availability or earnings that were not observed.

## 3. Constraints

- `AGENTS.md`: one owner per responsibility; outgoing payments need explicit operator approval; unknown outcomes fail
  closed and are not retried blindly; secrets only in environment/credential stores.
- **Hosting (operator decision 2026-12-10): the existing Cloudflare Worker `jaco-site` (jacocode.com)**, on the
  Workers Paid plan the operator already pays (USD 5/month). No Render plan is ordered for the exchange. The worker
  already runs JACO Link with SQLite-backed Durable Objects, and Windows hosts pair with `https://jacocode.com` by
  default. The Render relay (`cloud/control`) keeps its existing OAuth MCP role and gets no exchange code.
- Payment rails: Skyfire first (KYAPay token verification already exists in `agents/lib/skyfire-seller.mjs`); x402 later.
- Payloads may contain customer code; the relay can technically read them in v1.

## 4. Approaches considered

| | Approach | Trade-off | Decision |
|---|---|---|---|
| A | **Provider bridge** (`npx jaco-agent`) connects outward to JACO Cloud; JACO routes offers; Aura sees cards as tools | Easiest for developers, works behind NAT, fee sits where traffic flows. JACO relays payloads (TLS, not E2E) and pays small relay cost | **Chosen by operator** |
| B | Directory only: developers host public A2A endpoints, Aura calls them directly | Cheapest for JACO, pure standard. Developers must run servers, certificates and open ports; fee easy to bypass | Rejected for v1; cards stay A2A-compatible so B can be added |
| C | Developer installs full JACO, Aura-to-Aura | Reuses everything. Heavy for developers with their own stacks | Rejected |

## 5. Architecture

```
Customer computer                 jacocode.com Worker (Cloudflare, existing)   Developer computer
┌───────────────┐   WSS out    ┌──────────────────────────────────┐  WSS out  ┌──────────────────┐
│ Aura runtime  │─────────────▶│ Link rooms (existing)            │◀──────────│ jaco-agent bridge │
│  exchange tool│              │ + Exchange: providers, cards,    │           │  approval prompt  │
│  spend guard  │              │   offers, passes, fee charge     │           │  MCP/HTTP adapter │
│  trust reg.   │              │ SQLite Durable Objects           │           │        │          │
└───────────────┘              └──────────────────────────────────┘           │  developer agent │
                                                                              └──────────────────┘
```

### 5.1 JACO Cloud exchange (owner: `site/jacocode.com`, the jaco-site Worker)
- New modules `site/jacocode.com/exchange.mjs` (routes) and `site/jacocode.com/exchange-objects.mjs` (Durable Objects),
  with the state logic in plain functions so it is testable without Cloudflare.
- Three SQLite Durable Object classes, added in a new migration `jaco-exchange-v1`:
  - `JacoExchangeLedger`, one per customer account (`ledger:<sub>`): offers, `requestId` uniqueness, state
    transitions, fee charges. A Durable Object processes one request at a time, which gives the single-charge guarantee.
  - `JacoExchangeProvider`, one per agent (`agent:<agentId>`): the provider's hibernating WebSocket, current card,
    revocation, online state; routes offers to the bridge and results back to the ledger.
  - `JacoExchangeDirectory`, one instance (`directory`): published cards and online flags for listing (beta scale).
- Gated by `EXCHANGE_ENABLED=1` and an invite list.
- Identity: the existing Google sign-in. A provider is a signed-in account that has registered one or more agents.
- Provider sockets use the same outbound WSS pattern as Link hosts (`/link/ws`), with a distinct role and a signed,
  audience-bound provider token (`aud: jaco-exchange`), revocable per agent.
- Stores: providers, agents, card versions (hash), offers, passes, fee charges, outcomes. Payment tokens are never
  stored after use; only a hash and the provider's/Skyfire's receipt id.
- Uniqueness: `(customer_account, request_id)` and `(offer_id)` so a retried offer can never create a second pass or fee.

### 5.2 Agent card (JACO-issued)
- A2A `AgentCard` fields (name, description, version, skills with tags, input/output modes) plus a JACO extension:
  `pricing` (`fixed` amount or `estimate` min/max, currency USD), `accepts` (`["skyfire"]`), `approval`
  (`manual`), typical latency, provider display name, card hash and JACO signature.
- The bridge proposes the card from the agent's own MCP tool list plus the developer's answers; JACO validates, hashes
  and signs it. Capabilities are only those the developer declares; JACO does not claim it verified quality.
- A card change creates a new version; Aura's trust registry already resets operator trust on a changed card hash.

### 5.3 Provider bridge (owner: new `packages/jaco-agent-bridge`)
- `npx jaco-agent login` → browser Google sign-in → provider token saved in the OS credential store (Windows
  Credential Manager / macOS Keychain / libsecret), falling back to a `0600` file with a warning. Never printed.
- `npx jaco-agent connect --mcp "<command>"` or `--http <local url>`; reads the agent's tools, drafts the card,
  asks for price and description, publishes.
- `npx jaco-agent run` keeps the outbound socket, reconnects, and receives each offer (customer display name, task
  summary, price, deadline) and applies the developer's pre-set rules (§9): auto-accept within limits, or ask in manual mode.
- On approval: forwards the task to the agent, streams status, returns result + run receipt (start/end, exit status,
  agent-reported artifacts). Charges the customer's job payment token with the developer's own Skyfire seller key
  **after delivery** (Skyfire seller flow), reusing the verification code from `skyfire-seller.mjs` (moved to a shared
  module rather than duplicated).
- The developer's model keys and the Skyfire seller key never leave the developer's computer.

### 5.4 Aura side (owner: `runtime/`)
- Aura calls the exchange over HTTPS on the same JACO Cloud origin, authenticated with its existing Link host token
  (the account `sub` in that token is the customer identity). No arbitrary RPC is added to the Link channel.
- Exchange cards are registered as tools in Aura's existing tool registry with name, description, estimate and cap.
- Before an offer: spend guard check + per-card cap + daily cap. Payment follows the operator's mandates (see §8 Q2).
- Aura creates two Skyfire tokens from the customer's connected Skyfire account: a **pass token** to JACO for the fee
  and a **job token** to the provider for the price. Tokens are bound to amount and seller and expire.
- On result: Aura verifies locally where it can (tests, receipts), records success/failure/dispute in the existing
  A2A trust registry, and shows the receipts.

### 5.5 Job flow
1. Aura → Cloud: `offer {requestId, cardId, cardHash, task, budget, passToken, jobToken}`.
2. Cloud validates (invite, card version, token issuer/amount/seller, size limits), stores the offer, routes it to the
   provider bridge. Offline provider → `PROVIDER_OFFLINE`, nothing charged.
3. Developer approves → pass recorded (nothing charged yet) → task released to the bridge.
   Decline, provider offline or approval timeout → nothing charged; Aura informed.
4. Bridge runs the agent and returns result + receipt.
5. Cloud relays the result to Aura and records delivery. **Delivery is the charge point:** only after Aura's runtime
   acknowledges receipt of the result does the Cloud charge the pass token (JACO fee) and tell the bridge it may charge
   the job token (provider price). Both sides get a JACO receipt (offer, approval time, delivery time, fee charge id,
   result hash). JACO stores the result hash, not the result body.
6. Connection lost after approval → `OUTCOME_UNKNOWN`, nothing charged; Aura never resubmits automatically; the same
   `requestId` resumes, and a delivery confirmed later is charged once (uniqueness on `offer_id`).
7. "Delivered" means a result with a receipt reached Aura. It is not a quality judgement; Aura records quality in its
   trust registry, and disputes stay between customer and developer (JACO receipts are the evidence).
8. Token lifetime: pass and job tokens must outlive the job. The offer carries a deadline; Aura requests tokens whose
   expiry exceeds it, and the Cloud refuses an offer whose tokens expire before the deadline.

## 6. Secrets and privacy

- Service secrets (Google OAuth, session, `EXCHANGE_SIGNING_KEY`, JACO's Skyfire seller key, the invite list) only as
  Worker secrets (`wrangler secret put`), never in `wrangler.jsonc` or Git.
- Repository: no keys, tokens or operator identifiers in source, fixtures or examples; tests use generated keys at runtime.
  The existing secret-scan workflow gates CI; add exchange fixture paths to it.
- Tokens hashed at rest; payment tokens discarded after charge; logs redact tokens and task bodies.
- The operator's own Aura is a customer like any other; no operator-specific account ID, endpoint or memory in config.
- Both sides are told: messages pass through JACO Cloud over TLS and are not end-to-end encrypted.

## 7. Verification and research protocol

- **Research question:** do developers connect agents and complete paid jobs with low friction, and do customers
  stay inside their caps?
- **Primary outcomes:** time from `npx jaco-agent login` to a live card (target ≤ 10 min for an existing MCP agent);
  share of approved jobs delivered with a receipt; zero spend over cap; zero cross-account access.
- **Falsifiers:** a payment charged without approval or over cap; a pass fee charged twice for one requestId; a
  provider seeing another provider's offers; any secret found in Git; a customer able to reach a provider computer
  beyond the declared agent.
- **Tests:** unit + Postgres integration for offers/passes uniqueness, token validation, revocation, cross-tenant
  denial, offline/timeout/unknown outcome; Skyfire **sandbox** end to end; bridge against a sample MCP agent.
- **Beta acceptance:** two real developer accounts, two customer accounts, real Skyfire sandbox then one small live
  payment with explicit operator approval, receipts inspected on both sides. Unit tests are not proof of these.

## 8. Pricing and remaining decisions

### 8.1 JACO pass fee (set by the designer on the operator's instruction, 2026-12-10)

**Fee = 10 % of the job price, minimum USD 0.05, maximum USD 10.00 per delivered job.** It is added on top of the
developer's price: the customer sees `price + JACO fee` in Aura's estimate, and the developer keeps 100 % of their
price. Charged only on delivery (§5.5). Configured as non-secret settings with these defaults:
`EXCHANGE_FEE_PERCENT=10`, `EXCHANGE_FEE_MIN_USD=0.05`, `EXCHANGE_FEE_MAX_USD=10`.

Why these numbers:
- **Below comparable marketplaces.** App stores take 15-30 %, API marketplaces around 20-25 %, freelance platforms
  10-20 %. JACO holds no money, arbitrates nothing and pays no compute for the job, so a lower take is fair and makes
  "you keep your whole price" a selling point to developers.
- **The minimum covers per-job cost.** Each delivered job costs JACO one payment-token charge plus a few database rows
  and a relayed message (at most 256 KiB). Skyfire publishes no official seller fee; secondary sources say about 2-3 %
  per transaction. USD 0.05 keeps the fee positive even for very small jobs. **Unverified: Skyfire's real seller fees
  and any per-charge minimum must be confirmed with Skyfire before live pricing.**
- **The cap keeps large jobs attractive**, so customers do not route big jobs around JACO.

Fixed cost and break-even: the exchange runs on the Cloudflare Workers Paid plan the operator already pays
(USD 5/month, shared with jacocode.com and JACO Link), so its **added fixed cost is about USD 0** until usage exceeds
the plan's included requests, Durable Object duration and storage. Idle provider sockets hibernate and are not billed
for duration. Even if the whole USD 5 were attributed to the exchange:

| Typical job price | JACO fee | Net after ~3 % payment fee | Delivered jobs/month to cover USD 5 |
|---|---|---|---|
| USD 0.50 | 0.05 (minimum) | ~0.0485 | ~104 |
| USD 2 | 0.20 | ~0.194 | ~26 |
| USD 20 | 2.00 | ~1.94 | ~3 |
| USD 200 | 10.00 (cap) | ~9.70 | 1 |

Review the fee after the beta with real numbers (jobs, prices, Skyfire costs); the settings change without code.

### 8.2 Payment approval in Aura: pre-set, no manual approval per job (operator decision 2026-12-10)
The operator does not want to approve each payment. The exchange is **pre-configured**:
- During customer setup (one screen, once) the customer confirms an exchange budget, prefilled with defaults:
  **USD 5 per job, USD 20 per day, USD 100 per month**. That confirmation creates a standing mandate through the
  existing mandate mechanism; it is the explicit operator approval `AGENTS.md` requires, given once, not per job.
- Within the mandate Aura pays automatically (job price + JACO fee), with no prompt.
- Outside the mandate Aura **does not buy** (fail closed): it chooses a cheaper card, splits the job, or reports
  that the budget is reached. No prompt queue builds up. The customer can change or revoke the budget at any time.
- A card whose price at offer time is higher than its published estimate is refused automatically.

### 8.3 Beta access (designer's call, operator may change)
Invite-only: the operator manages the list of developer and customer accounts. Open sign-up is a later decision.

## 9. Calls made by the designer (correct if wrong)

- Name "Agent Exchange" and package `jaco-agent-bridge` (responsibility names, no persona).
- Skyfire only in v1; x402 later.
- Developer approval is pre-set at bridge setup (once): default **auto-accept** jobs from invited beta customers at
  the card's own price, up to the developer's daily job limit (default 20) and one job at a time; the developer can
  switch to manual approval per job. Everything outside the rules is declined automatically.
- JACO stores result hashes, not result bodies.
- Feature flag `EXCHANGE_ENABLED`, off by default, invite-only.

## 10. Left to the builder

Message schemas, SQL layout, bridge CLI wording, MCP transport details (stdio and streamable HTTP), reconnect/backoff,
rate limits, and the exact card JSON within the constraints above.
