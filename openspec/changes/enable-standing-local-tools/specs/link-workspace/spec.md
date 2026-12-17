## ADDED Requirements
### Requirement: Standing local workspace access
An operator-configured standing-access setting together with local act access SHALL allow supported workspace actions without a separate mandate and SHALL persist across restart. Existing installations retain their previous policy until configured.
#### Scenario: Operator enables action access
- **WHEN** an authorized assistant invokes a supported action within the active workspace
- **THEN** the runtime executes it under the existing access switch and records the result without requiring a mandate.
#### Scenario: Access disabled
- **WHEN** the local access switch is off
- **THEN** the runtime SHALL refuse the action.
