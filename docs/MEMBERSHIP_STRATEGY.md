# Path to self-sustaining membership (JACO Chat Harness)

Status: strategy draft, 2026-12-26. Numbers marked (A) are assumptions, not measurements.

## Current state (from repo)
- Billing code exists (`site/jacocode.com/billing.mjs`, `docs/LINK_BILLING.md`) but is OFF in production: 10 000 free calls per Google account, then 179 kr incl. VAT for 30 days, 3 computers, **no automatic renewal**.
- Referral ("5 000 calls to both") is **not built** (no code found). Claude directory pack is draft PR 622. Installer is unsigned (SmartScreen warning). Terms are a draft awaiting a lawyer (PR 846).

## Unit economics
| Item | Value |
|---|---|
| Price | 179 kr incl. 25% VAT = 143.2 kr ex VAT |
| Stripe, EEA card | 1.5% + 1.80 kr = about 4.5 kr ([Stripe SE pricing](https://stripe.com/en-se/payments/pricing)); non-EEA 3.15% + 1.80 |
| Net per member-month | about 138.7 kr |
| Fixed monthly cost (A) | Cloudflare Workers Paid $5 (~50 kr) + domain (~15 kr) + code signing (~100 kr, unverified for a Swedish sole trader) = about 165 kr |
| Variable cost | Durable Objects: 1M requests/month included, then $0.15/M ([Cloudflare](https://developers.cloudflare.com/durable-objects/platform/pricing/)); project estimate 1-2 kr per 10 000 calls, so a free account costs about 1-2 kr once |

**Break-even**
- Infrastructure only: 2 paying members.
- 10 000 kr/month before tax: about 73 members. 20 000 kr: about 146.
- With no auto-renewal and an assumed average paid life of 3 months (A), holding 100 active members needs about 33 new payers a month, about 1 650 activated free users a month at 2% free-to-paid (A).
- Acquisition cost in infrastructure is small: 5 000 exhausted free accounts is about 5-10k kr one-off.

## Market evidence (honest)
- Desktop Commander, the closest comparable, lists as free and open source ([toolradar](https://toolradar.com/tools/desktop-commander-mcp/pricing)). So people will not pay for "an MCP file tool". They pay for the hosted bridge: works from ChatGPT/Claude web and phone with no setup, one account, approvals, health. Position on that, not on tools.
- Indie MCP builders report thousands of free installs and almost no paid conversion without a nudge or a clear pro tier ([example](https://dev.to/profiterole/day-11-report-2100-users-3-revenue-9-days-to-the-verdict-44go)). Cold channels convert under 1-2% ([dev.to](https://dev.to/whoffagents/how-to-actually-get-sales-for-your-developer-tool-channels-that-work-in-2026-32ml)). No reliable public benchmark exists for this exact product, so the 2% is a guess to be replaced by our own funnel numbers.

## Highest-leverage moves, in order
1. **Switch payment on (test, then live) and make it recurring.** Nothing else earns money until this is done. Keep 179 kr/30 days (same per-day price as 150 kr/25 days, simpler to explain). Add opt-in auto-renew via Stripe subscription (adds ~0.5-0.7% Billing fee, to verify): manual renewal is the biggest churn risk for a "self-sustaining" goal. Also add an annual option (for example 1 790 kr) later.
2. **Remove install trust friction before any promotion.** Code-signing certificate so SmartScreen stops warning, plus a first-run path of account, pair, first successful call in under 5 minutes.
3. **Instrument the funnel.** Count signup, paired, first call, 1 000 calls, quota hit, paid. Every later decision (price, free quota, referral reward) needs these five numbers. Also finish "too old" removal and the demo account checklist already planned.
4. **Distribution where MCP users already look.** Claude directory (PR 622), Smithery and Glama listings, one 60-90 second demo film (ChatGPT on phone editing a file on the PC), then Show HN and Reddit with a build story. Expect weeks, not days.
5. **Referral last, after the funnel is measured.** "5 000 calls to both after the friend's first real call, cap 10 friends" costs well under 1 kr per reward. It only pays if invited users reach the quota, so it comes after 1-4.

## Only Rick can do
- Create the Stripe account and worker secrets, give the live-mode go-ahead (never in chat or Git).
- Decide price and renewal model; confirm VAT registration/OSS and who invoices (sole trader or company).
- Buy or onboard the code-signing option; submit to the Claude directory; post to HN/Reddit/Product Hunt (agent IPs are blocked there).
- Get a lawyer to review the terms; run the manual "Configure jacocode.com MCP" workflow.

## Honest uncertainty
Free-to-paid rate, churn, and signing-cert availability for a Swedish individual are unknown. Revisit this doc once 200 accounts have passed the funnel.
