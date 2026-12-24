## ADDED Requirements
### Requirement: Manual review delivery
SEER SHALL verify only delivery for a single manual observation review with matching evidence.
#### Scenario: An agent delivers its report
- **WHEN** a team task is done and the same report is in a closed pass, goal memory and outgoing mail
- **THEN** record one delivery checkpoint and no Nova execution.
#### Scenario: Missing evidence
- **WHEN** any receipt is absent or ambiguous
- **THEN** leave the graph unchanged.
