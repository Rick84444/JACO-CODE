# JACO first-customer acquisition plan

Internal plan for the first 5–10 invited testers and the first paid
179 SEK (incl. VAT) 30-day pass. This document authorizes no external
post, outreach, listing claim, or checkout. Every external step needs
the owner's explicit approval of the exact wording first. Companion:
`docs/PREVIEW-REVIEWER-RUNBOOK.md` (run procedure) and
`docs/PREVIEW-FIRST-THREE-MINUTES.md` (tester path).

## Conversion funnel and current evidence

Re-verify each line live before inviting anyone; observed 2026-12-26.

| Step | Evidence | State |
| --- | --- | --- |
| Install | Desktop 0.25.27, install page live, unsigned + SHA-256 shown | Ready, SmartScreen friction remains |
| Google sign-in | Owner account works | Non-owner unproven |
| Terms acceptance | Terms version exists, owner approval pending | Blocked on owner |
| Pairing | Owner computer paired and online | Non-owner unproven |
| MCP OAuth | Metadata live, unauthenticated MCP returns 401, ten verified tools | Non-owner consent unproven |
| First verified task | Synthetic write/read/hash receipt proven on owner computer (action-1798303535435-fd8ddce2), out-of-workspace write refused | Owner-only proof |
| Error guidance | Missing-file read still points at a hidden tool on the live site; fix merged, joint deploy pending | Blocked on deploy |
| Clear offer | No 179 SEK price on install/assistants/connect pages; checkout off, Stripe reconnect pending | Blocked on owner + billing |

Ranked conversion blockers, one owner each:

1. Joint site deploy (Aura): merged error-guidance fix is not live.
   Unlock proof: missing-file read names only a verified tool.
2. Terms + pilot approval (owner): unlocks the first non-owner
   consent → pairing → OAuth → receipt run. Nothing external before.
3. Visible offer + checkout (owner approval, Aura billing): a tester
   who succeeds must see the 179 SEK 30-day pass and be able to pay.
   No recurring charge, fee only on the pass, owner account free.
4. Host disk headroom (owner/operator): reviewer runs on a nearly
   full disk fail for reasons unrelated to the product.

## Two channels, zero-cost first

Channel A — directories where MCP users already look (no ad spend):
official MCP Registry (listing live), Glama (claim pending owner
GitHub identity), Claude plugin directory pack (prepared, submission
pending owner). Each listing links the install page and states the
ten verified tools and the three-minute first task. Cost: 0 SEK;
only owner identity steps and review queues.

Channel B — owned build log + invited pilot (no ad spend): TechTrend
AI build-log posts with real receipts (verified action IDs, hashes,
honest blockers), then one pilot invitation post with owner-approved
wording once blockers 1–2 clear. Show HN and broad forums only after
a stranger can complete the chain unassisted. Cost: 0 SEK; time is
the budget, capped at one post per landed, verified bit.

Paid acquisition is out of scope until activation (below) is proven
with invited testers; any spend needs a separate owner decision with
a per-tester cost cap.

## Tester waves (5–10)

- Wave 0 (1 person, owner-approved): clean non-owner Windows user,
  no coaching, timed. Pass = first verified receipt within 3 minutes
  of install start, or an exact blocker with owner. Fix, then re-run.
- Wave 1 (4 people): invited from channel A/B replies, staggered one
  per day so each failure is fixed before the next invite.
- Wave 2 (5 people): only if wave 1 activation ≥ 3/4. These testers
  get the paid-pass offer at day 7; conversion is the metric, not
  compliments.

Every tester gets: install link, the three-minute path, one synthetic
task, and a single feedback question ("where did you stop?"). No
private files, no payment before the offer step, no fake testimonials.

## Metrics (record per tester, no vanity numbers)

- Time to first receipt: install start → verified write/read action
  ID. Target ≤ 3 min median in wave 1.
- Activation: paired + OAuth consented + first verified task done.
  Target ≥ 3/4 in wave 1 before wave 2.
- Return: second verified task within 7 days without prompting.
- Paid conversion: 179 SEK pass bought / activated testers in wave 2.
- Cost per completed task: external spend (target 0 SEK in waves
  0–1) divided by verified tasks; model/API spend stays inside
  existing subscriptions until the owner approves a budget.
- Failure ledger: exact step, error text, owner, fix receipt. A
  repeated failure at the same step pauses invites until fixed.

## Stop rules

- Any step that names a hidden tool, leaks a secret, or writes
  outside the mandate stops the wave immediately.
- "Wait", "run nothing", or "only review" from the owner is never
  converted into execution.
- Merged is not deployed, accepted is not verified, and a directory
  listing is not a customer. Report only receipts.
