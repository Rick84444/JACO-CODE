# Proposal: add-agent-exchange

## Why
Developers have capable agents but no simple way to earn from them. JACO customers want Aura to use specialised
agents without paying for all the model and compute cost themselves. An exchange where a customer's Aura can hire an
external developer's agent, and the work runs on the developer's own computer, serves both and gives JACO a
commercial model: a fee per delivered job.

## What changes
- **jacocode.com Worker** (`site/jacocode.com`, existing Cloudflare Worker on the Workers Paid plan already paid) gains the exchange responsibility: provider
  registration, JACO-issued agent cards, offer routing, pass approval, and the JACO pass fee charged when a
  job is delivered.
- **Provider bridge**: a small package (`packages/jaco-agent-bridge`, run as `npx jaco-agent`) that a developer starts
  next to their own agent. It connects outward to JACO Cloud, publishes the card, asks the developer to approve each
  offer, and forwards approved work to the agent over MCP or HTTP.
- **Aura (customer runtime)**: exchange cards appear as tools with a cost estimate, a per-card spend cap and the
  existing spend guard; payment follows the operator's mandates.

## What does not change
No customer or provider execution in the cloud. JACO never holds the customer's or provider's money and does not
arbitrate disputes. The operator's private computer, memory, keys and accounts are not part of the service.
No secret is committed to Git.

## Impact
- New: `packages/jaco-agent-bridge/`, exchange routes and Durable Objects in `site/jacocode.com/`, exchange client in
  `runtime/`. No Render plan or `cloud/control` change.
- Reused: JACO Link Durable Object pattern (`site/jacocode.com/link.mjs`), Google sign-in
  (`site/jacocode.com/auth.mjs`), Skyfire verification (`agents/lib/skyfire-seller.mjs`), spend guard
  (`runtime/src/server/connected/spendGuard.mjs`), A2A trust registry
  (`runtime/src/server/continuum/a2aTrustRegistry.mjs`), agent card schema (`gateway/src/workplace/agent-card.schema.json`).
- Off by default behind `EXCHANGE_ENABLED`; invite-only beta first.

See `design.md`.
