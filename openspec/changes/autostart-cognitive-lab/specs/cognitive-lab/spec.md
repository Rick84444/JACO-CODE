## ADDED Requirements

### Requirement: The lab is active without a manual lease
The runtime SHALL start the remaining deterministic cycles when it starts, and SHALL NOT start them when paused, uninstalled, already complete or awaiting reconciliation.

#### Scenario: Fresh start
- **WHEN** the runtime starts with unfinished cycles
- **THEN** it runs them under a zero-cloud lease and records a receipt

#### Scenario: Unknown outcome
- **WHEN** an earlier lab operation has an unknown outcome
- **THEN** nothing is started
