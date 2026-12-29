## ADDED Requirements

### Requirement: Ready goals are not stopped by hidden limits
The runtime SHALL start ready goals regardless of how many other steps are parked, and SHALL NOT offer a setting that silently switches the board agent off.

#### Scenario: Three parked steps
- **WHEN** three steps wait for planning recovery and a fourth goal is ready
- **THEN** the fourth goal starts and the parked steps keep their own retry times

#### Scenario: Tick setting is zero
- **WHEN** `JACO_NOVA_BOARD_TICK_MS` is 0 or unreadable
- **THEN** the board agent runs at the default pace

### Requirement: Payment is judged by the order and the action
Automatic resume and completion SHALL be withheld when a goal orders a payment, and SHALL NOT be withheld because a goal mentions one.

#### Scenario: Goal about paying customers
- **WHEN** a goal says that people should become paying members
- **THEN** a recoverable failure is resumed automatically

#### Scenario: Goal that orders a payment
- **WHEN** a goal says "pay the invoice"
- **THEN** the decision is left to the operator
