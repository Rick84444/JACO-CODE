# Add cloud commercial governance

## Why
Issue #426 establishes plugin-led JACO Cloud Lite onboarding, Android access, lifecycle and commercial readiness. Hourly development must preserve continuity and evidence without expanding operator authority.

## What changes
- Introduce a workstream-specific development policy subordinate to AGENTS.md and the existing runtime mandate.
- Require GitHub planning, bounded incremental delivery, exact-revision CI, durable handoff and independent release review.
- Specify cloud provisioning, account isolation, OAuth, lifecycle, cost control, test billing and public distribution acceptance gates.

## Scope
No runtime behavior, production settings, spending authority or public launch changes in this proposal. Reuse existing Lite/runtime, JACO Link and cloud control; PR #425 is a single-owner review candidate, not a released SaaS.

## Acceptance and falsifier
A new authorized user can start from ChatGPT, authenticate, provision an isolated Cloud Lite environment, open Android IDE, run a harmless real mission, see the receipt, reconnect, cancel and delete/export owned data. Any cross-account access, unauthorized spend, lost durable state, unsupported success claim or inability to resume from the recorded Git revision fails acceptance.

## Dependencies
#426, #425, #424, #421, #420. Existing AGENTS.md and openspec/project.md remain authoritative. Changes to protected runtime policies require explicit owner approval.
