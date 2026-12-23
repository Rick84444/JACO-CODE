## ADDED Requirements
### Requirement: Explain the next action
The IDE SHALL present English and Swedish guidance and distinguish conversation from background work.
#### Scenario: New browser
- **WHEN** a saved operator language exists
- **THEN** read it without overwriting runtime preferences on mount.
#### Scenario: Operator enables routing
- **WHEN** the user sends an eligible multi-step request
- **THEN** show the route before submission and use the existing mission and approval flow.
