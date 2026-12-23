## ADDED Requirements

### Requirement: Input is visible and true
The full JACO on Windows SHALL show each key and click Aura sends to the computer, and SHALL show it only after Windows accepted it.

#### Scenario: Text is typed
- **WHEN** Aura types into an ordinary field
- **THEN** each key lights up on the glass keyboard as its character is sent

#### Scenario: Password field
- **WHEN** the focused field is a password field or cannot be read
- **THEN** no character is shown

#### Scenario: The program did it itself
- **WHEN** a step is carried out through UI Automation
- **THEN** the glass names the step and marks the place, and no key lights up

#### Scenario: A character without a key
- **WHEN** a character has to be sent as text
- **THEN** no key lights up for it

### Requirement: An agent knows the effect of its input
A raw input receipt SHALL name the clicked control and the field that has the keyboard, and SHALL call typed text proven only when it was read back in that field.

#### Scenario: Text did not arrive
- **WHEN** the typed text is not found in the field
- **THEN** the receipt says so and is not counted as proof

### Requirement: The glass stays out of the way
The glass SHALL let clicks through, never take the keyboard focus, be left out of screenshots, and never change an action or its receipt.

#### Scenario: Windows cannot guarantee it
- **WHEN** one of these properties is missing
- **THEN** the glass closes and the work continues without it

### Requirement: Output appears while it is printed
The work window SHALL show complete lines from a connected chat's or an approved command while it runs, with secrets removed.

#### Scenario: Private key in the output
- **WHEN** a program prints a private key over several lines
- **THEN** none of its lines is shown
