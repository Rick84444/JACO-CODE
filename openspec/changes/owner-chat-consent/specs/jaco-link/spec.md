## ADDED Requirements
### Requirement: Repeat consent check
The host SHALL reject stale consent and mismatched targets.

#### Scenario: Another conversation
- **WHEN** a signed consent is presented for a different device, client or window
- **THEN** the gate denies reuse.
