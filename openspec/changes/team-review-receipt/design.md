Use the existing SEER reconciliation loop for manual observation-only report delivery. Cross-check a closed pass, exact task, goal-scoped memory and matching handoff. Store references only. No execution, approvals, generated missions or new public routes.

## Scope
A team graph must declare source team, executor manual, autonomy false and external_spend false. Use one review step with observation_only true and delivery team-report/v1 for a report whose deliverable is the handoff itself. Put one bracketed task identifier in the objective. Existing numbered onboarding reviews require their original evidence format. Other evidence contracts are outside this path. Delivery does not attest to downstream actions or recipient acceptance.

## Reproduction
Run JACO_REVIEW_STRESS=100 node tests/nova/team-review-delivery.test.mjs on Node 24. One hundred concurrent reads of the same completed review must create one checkpoint, persist progress after restart and leave the Nova mission ID empty. This measures duplicate suppression for one task. It does not measure success across independent jobs.
