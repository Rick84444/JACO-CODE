## ADDED Requirements

### Requirement: Operator input pauses Aura on the host
In host-operator mode the executor SHALL NOT plan or dispatch input while operator keyboard or mouse input newer than Aura's last dispatch is less than `JACO_OPERATOR_RESUME_MS` old.

#### Scenario: Operator grabs the mouse mid-mission
- **WHEN** the operator moves the mouse while Aura is working
- **THEN** her next dispatch is refused with `OPERATOR_ACTIVE_AURA_YIELDED`, nothing is sent, and planning pauses until the operator has been idle for the resume period

#### Scenario: Aura's own input
- **WHEN** the most recent session input is Aura's own dispatch
- **THEN** Aura is not paused

#### Scenario: Input state unknown
- **WHEN** the input activity cannot be read
- **THEN** Aura does not dispatch input
