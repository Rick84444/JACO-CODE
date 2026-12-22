## ADDED Requirements
### Requirement: Recover admission safely
A receipt check SHALL be read-only and show no execution claim.
#### Scenario: An accepted response is lost
- **WHEN** a caller checks its exact request ID
- **THEN** only matching verified admission evidence can identify the goal, and no new goal or planning request is emitted.

#### Scenario: Browser repeats a request after losing a socket
- **WHEN** a receipt-aware client repeats a recent request ID in the same runtime
- **THEN** the runtime directs it to check the receipt before any new admission or model change.

#### Scenario: Model selection has changed
- **WHEN** a goal is saved with a model blocker
- **THEN** the UI directs the operator to Desktop and warns against resending.
