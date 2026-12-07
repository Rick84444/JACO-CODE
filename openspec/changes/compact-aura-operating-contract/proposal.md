# Compact Aura operating contract

Related to #501. Observed: repeated process inventory, no linked mission, dual chat prompts with redundant and conflicting guidance. Use one system instruction independent of model, retaining the existing compact tool-catalog/context budget for small models. Prefer durable mission admission for explicit multi-step work; report actual admission refusal and do not invent a mission ID. Single authorized actions remain possible in action mode. Keep signed mandate, runtime scope, provider consent, payment, secret, and tool enforcement unchanged. Remove unsolicited commercial agenda and duplicate dialogue coaching.

## Design and verification
- Retain canonical identity, live policy projection, action/manual/planning distinctions, actual tool protocols, source and secret handling, bounded repair, and receipt requirements.
- Compact and full mode share a single instruction body; only tool descriptions/context budgets differ.
- Test equivalence, byte reduction, action/manual distinction and rejection of mission admission. No prompt-only success claims. Run chat and mission tests, review diff, verify production behavior separately.

## Tasks
- [ ] Consolidate the system instructions and preserve the dispatch boundary.
- [ ] Exercise regression tests and prompt size measurements.
- [ ] Review and verify live mission admission before acceptance.

## Requirement delta
The operator-facing Aura chat MUST use one common behavioral instruction across models. Multi-step work MUST prefer the existing mission controller, and a rejected handoff MUST report the observed refusal. A model instruction MUST NOT change authority or imply verified work.