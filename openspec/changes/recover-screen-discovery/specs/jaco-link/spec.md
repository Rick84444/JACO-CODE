## ADDED Requirements
### Requirement: Bounded discovery
The host SHALL discard late responses and retain the original authorization deadline.

#### Scenario: Discovery stalls
- **WHEN** a provider hangs and the request remains valid
- **THEN** a later discovery can return choices without granting any access.
