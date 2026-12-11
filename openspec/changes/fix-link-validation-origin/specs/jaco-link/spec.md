# ADDED Requirements

### Requirement: Canonical validation relay origin
The host SHALL accept the exact approved validation relay origin and SHALL reject unknown origins and pairing credentials issued for a different origin.
#### Scenario: Explicit validation relay selection
- **WHEN** an operator selects the verified validation relay using an isolated pairing state
- **THEN** the host SHALL accept the canonical exact HTTPS origin without accepting obsolete or lookalike domains, and SHALL NOT reuse a credential bound to a different origin.
