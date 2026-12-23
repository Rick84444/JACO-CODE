## ADDED Requirements

### Requirement: One conversation view
JACO Link SHALL show the question, the answer and the message box in the same view, and SHALL render message text as text.

#### Scenario: Answer arrives
- **WHEN** Aura answers a message sent from Link
- **THEN** the answer appears below the question and the message box stays within reach

#### Scenario: Computer not connected
- **WHEN** the operator sends while the computer is not connected
- **THEN** nothing is sent, the reason is shown and the text stays in the box

### Requirement: Controls do what they say
JACO Link SHALL NOT show simulated work, and examples SHALL only fill the message box.

#### Scenario: Example chosen before sign-in
- **WHEN** a visitor chooses an example and signs in in the same tab
- **THEN** the example is in the message box and nothing has been sent
