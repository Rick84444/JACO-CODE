## ADDED Requirements

### Requirement: An unfinished setup is not an error
Aura SHALL explain a missing model as the last step of the setup, without error codes, and SHALL offer the action that finishes it.

#### Scenario: First question
- **WHEN** no model has been connected and a question is sent
- **THEN** the answer says that JACO is running, how to connect a model and that the question is saved

### Requirement: JACO's keys are not given to a chat
Code run for a connected chat SHALL NOT receive keys that JACO holds, and their values SHALL be removed from its output and receipt.

#### Scenario: The code prints its environment
- **WHEN** a chat's code prints all environment variables
- **THEN** the user's own variables are shown and no key that JACO holds is
