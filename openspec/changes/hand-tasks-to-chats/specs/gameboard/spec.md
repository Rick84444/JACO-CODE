## ADDED Requirements

### Requirement: A message addressed to an app is handed to it

JACO SHALL add a waiting message to the next tool answer for the addressed app, identified by its own sign-in, and
SHALL NOT show it to another app. A task SHALL come back until it is answered, a limited number of times.

#### Scenario: the addressed app uses JACO
- **WHEN** a chat of the addressed app calls any JACO tool that reaches the computer
- **THEN** its answer is unchanged and the message follows with it

#### Scenario: handing over fails
- **WHEN** the message cannot be fetched
- **THEN** the tool answer is returned without it and the message keeps waiting

### Requirement: The board shows what became of a message

The board SHALL show whether a message waits, was handed over, was taken, was declined or is reported done. It SHALL
NOT present a hand-over as read or a report as verified.

#### Scenario: another app claims to have answered
- **WHEN** a reply names the message but comes from an app it was not addressed to
- **THEN** the state is unchanged
