## ADDED Requirements
### Requirement: Separate local and Link startup evidence
The local Desktop UI SHALL distinguish historical startup service evidence from the current JACO Link connection.
#### Scenario: Local UI up without Link
- **WHEN** the local GUI is reachable but authenticated Link is unavailable
- **THEN** the UI SHALL show the specific Link state without preventing local use or inventing readiness.
