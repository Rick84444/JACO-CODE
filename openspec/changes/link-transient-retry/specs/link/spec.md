## ADDED Requirements
### Requirement: Recovery after transient handshake failure
Link SHALL retry transient failures without replaying work.
#### Scenario: Gateway unavailable
- **WHEN** a handshake returns HTTP 502 without close
- **THEN** the host schedules a single retry and keeps its credential.
