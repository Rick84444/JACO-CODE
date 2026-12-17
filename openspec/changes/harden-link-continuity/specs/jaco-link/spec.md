## ADDED Requirements
### Requirement: Paired listener continuity
A paired host SHALL automatically resume when enabled and reconnect after transport loss without replaying calls.
#### Scenario: Lost heartbeat
- **WHEN** an open socket stops responding
- **THEN** the host replaces it once and ignores late replies from the previous session.
#### Scenario: Concurrent setup
- **WHEN** two local views start pairing
- **THEN** both receive the same pending code.
### Requirement: Clear connection navigation
Link SHALL distinguish setup, offline, selection and connected states.
#### Scenario: Offline PC
- **WHEN** a paired PC goes offline
- **THEN** the operator sees recovery guidance without another enrollment prompt.
### Requirement: Desktop owns local IDE navigation
Local IDE document visits SHALL open the IDE inside the existing Desktop on the same origin. Link SHALL expose known mission blockers without cancelling or retrying work.
#### Scenario: Direct navigation
- **WHEN** a local user opens /ide with a view
- **THEN** Desktop opens that view once and its iframe remains on the original runtime.

### Requirement: Nova execution authority
SEER SHALL NOT cancel Nova due to a graph state or uncertain outcome. Explicit operator cancellation remains effective.
