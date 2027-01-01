## ADDED Requirements

### Requirement: Failed steps are replanned
The runtime SHALL replace a failed Gameboard step with new subgoals through the existing planner, within a fixed bound per mission, and SHALL preserve the operator's intuition, verified steps, scope and operator holds.

#### Scenario: A step cannot be done as planned
- **WHEN** a step fails with a known outcome
- **THEN** the step is superseded by the planner's new steps and its dependents depend on those.

#### Scenario: The outcome is unknown
- **WHEN** a step ends with an unknown outcome
- **THEN** the first replacement step may only read, and nothing is repeated before it is verified.

### Requirement: One stopped mission does not hold the board
The Nova board agent SHALL end a mission that cannot continue and SHALL park a mission that waits for the operator.

#### Scenario: The budget is used up
- **WHEN** Nova stops on an exhausted contract budget
- **THEN** the move fails with that reason and the next ready move starts.

#### Scenario: Parked steps and a newer request at the same time
- **WHEN** the lane is full of parked steps and the operator has asked for something newer
- **THEN** the parked steps are still looked at again, so they end or recover and the newer goal starts.

#### Scenario: A parked step whose creation cannot be confirmed
- **WHEN** a parked step cannot be tied to its original creation
- **THEN** it stays untouched for the operator and does not count towards the limit on parked steps.

### Requirement: The operator's newest request goes first
The board SHALL offer ready moves of the most recently requested operator goal before older work, and running older work SHALL yield between steps.

#### Scenario: A new goal arrives while an old one runs
- **WHEN** a newer operator goal has a ready move
- **THEN** the older mission is parked with its receipts and resumes when the newer goal has nothing ready.

#### Scenario: The planner answers in another order than the operator asked
- **WHEN** an older goal is planned after a newer one, also after a restart
- **THEN** the newer goal still goes first until the operator asks for the older one again.

### Requirement: Budgets measure work
The duration budget SHALL count working time, not time asleep, switched off or parked.

#### Scenario: The computer sleeps overnight
- **WHEN** a mission is claimed again after a long gap
- **THEN** the gap does not use the budget.

#### Scenario: A mission stands back for a newer goal
- **WHEN** a mission is parked for a newer operator goal
- **THEN** that time does not use the budget, and work after it resumes does.

### Requirement: Accepted goals are planned
The runtime SHALL retry a failed planning call with bounded backoff that survives a restart.

#### Scenario: The model is unavailable at admission
- **WHEN** the first planning call fails
- **THEN** the goal is planned at a later attempt without a new request.

### Requirement: Done means shown
A Gameboard step SHALL be confirmed automatically only when its answer cites verified receipts and an independent judge finds its objective met; without a reachable judge it SHALL wait for the operator, and an operator goal SHALL be VERIFIED only after a goal check.

#### Scenario: The answer cites nothing
- **WHEN** a step proposes completion without a cited verified receipt
- **THEN** it is returned for evidence, and after two returns it is replanned.

#### Scenario: All steps are done but the goal is not
- **WHEN** the goal check finds the goal unmet
- **THEN** the missing steps are added and the mission stays active.
