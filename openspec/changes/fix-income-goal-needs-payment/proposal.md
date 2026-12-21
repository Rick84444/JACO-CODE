# Proposal: an income goal is verified only by settled payment

## Why
A goal to earn a first income was reported VERIFIED (1/1) after two replans, with no payment. Both owners of a
root goal's status (the planner mission graph and the runtime Gameboard) derived VERIFIED from step states alone.

## What
- Income objectives (narrow sv/en classification, or `success_criteria.verified_paid_outcome`) need a settled
  external payment to become VERIFIED. Otherwise the goal stays ACTIVE with reason `INCOME_NOT_OBSERVED`.
- The Gameboard reads the revenue snapshot already fetched by the Revenue view. No new provider call.

## Acceptance and falsifier
Accepted when `gateway/test/seer-strategic-board-income.test.mjs` passes. Falsified if any step-only sequence turns
an income goal VERIFIED, or a goal about payment code or prices stops verifying.
