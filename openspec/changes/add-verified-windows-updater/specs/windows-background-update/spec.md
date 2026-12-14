## ADDED Requirements

### Requirement: Bounded local release discovery
Installed Windows JACO SHALL optionally discover published releases while its guardian is online. Discovery SHALL NOT install or claim activation.
#### Scenario: Opted-in guardian
- **WHEN** installed Windows JACO is opted in and the local guardian runs with network access
- **THEN** it checks its canonical release source on a bounded cadence and stores a local observation without opening the GUI.
#### Scenario: Offline or not opted in
- **WHEN** discovery is not opted in or the network is unavailable
- **THEN** the current runtime keeps running without a release switch or a fabricated status.

### Requirement: Signed payload preparation
The updater MUST reject unsigned, incorrectly signed, stale or mismatched payloads before any activation.
#### Scenario: Invalid artifact
- **WHEN** a signed version is missing, expired, a downgrade, or the payload bytes do not match
- **THEN** verification fails before code execution.

### Requirement: Exclusive idle activation and rollback
The stable updater MUST NOT switch a runtime before securing its exclusive idle lease and MUST independently verify a successful activation or rollback.
#### Scenario: Work is active
- **WHEN** the installed runtime has work in progress or an idle lease cannot be established
- **THEN** it remains active and a staged upgrade is deferred.
#### Scenario: Candidate cannot start
- **WHEN** a candidate fails probation after a switch
- **THEN** the stable updater restores the previous version and records rollback only after verifying its health.
