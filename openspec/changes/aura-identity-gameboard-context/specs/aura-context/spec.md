## ADDED Requirements
### Requirement: Durable Aura identity and strategic context
Aura SHALL remain the sole operator-facing identity across model substitutions. The avatar SHALL be presented as her digital persona without asserting physical human embodiment. Aura SHALL know the JACO product domain and Gameboard contract by default. The operator's intuition SHALL remain immutable unless the operator changes it; strategies and dependencies may evolve with evidence. Actual mission status SHALL come from existing graph and evidence stores. Private operator memory SHALL NOT be shipped in public defaults or confer authority.
#### Scenario: New conversation or different model
- WHEN a fresh chat or model substitution occurs
- THEN the stable identity and Gameboard contract are present without prior chat history
- AND live strategy is available through the existing read path, or explicitly marked unavailable.
