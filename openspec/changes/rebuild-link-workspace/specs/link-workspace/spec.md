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

### Requirement: Work is visible while it happens
JACO Link SHALL show which tools the computer reports during a chat turn, and SHALL NOT show arguments, results or steps that were not reported.

#### Scenario: Turn in progress
- **WHEN** the computer reports a tool for a pending chat request
- **THEN** only the browser waiting for that request shows it, and the request stays pending

#### Scenario: Mission step
- **WHEN** a mission started on the page begins and finishes a step
- **THEN** Aura's own words, the tool and its target appear, and the terminal closes with proven, not proven, failed or unknown as the receipt says

### Requirement: Decisions show the change
JACO Link SHALL show a pending file change with removed and added lines beside its decision, and SHALL withhold text that can hold a password or key.

#### Scenario: Change contains a key
- **WHEN** a proposed change contains text that looks like a key
- **THEN** no text of the change is sent and the operator is told to check it on the computer
