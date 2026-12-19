## ADDED Requirements
### Requirement: Execution authority
The planner SHALL NOT cancel Nova solely because a graph changes state. Explicit operator cancellation SHALL remain effective.

#### Scenario: Planner graph stops
- **WHEN** the planner graph is stopped by the system during dispatch
- **THEN** the Nova mission is not cancelled.

### Requirement: Blueprint snapshot
A dispatched graph step SHALL carry its goal, role, dependency status and evidence in a bounded mission snapshot. It SHALL be identified as a dispatch-time snapshot and SHALL NOT grant authority.

#### Scenario: Dispatch is repeated concurrently
- **WHEN** the same ready step is dispatched concurrently
- **THEN** the existing idempotent dispatch creates one mission.

#### Scenario: Runtime state is reopened
- **WHEN** persisted mission and graph state are reopened
- **THEN** the mission retains its blueprint and graph binding.
