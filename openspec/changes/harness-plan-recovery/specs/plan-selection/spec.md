## ADDED Requirements
### Requirement: Explicit recovery
The session SHALL allow an operator to disable expired plan use without reauthorizing it.
#### Scenario: Restart after revocation
- **WHEN** an expired plan is explicitly disabled and reloaded
- **THEN** it stays expired with background consent off.
