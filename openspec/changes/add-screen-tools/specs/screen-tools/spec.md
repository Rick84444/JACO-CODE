## ADDED Requirements

### Requirement: Only the element that was seen
JACO SHALL act on an element only while the same element, its surrounding text, the window title, the process and, before typing, the field content are the ones the chat saw.

#### Scenario: The document changed
- **WHEN** another document is opened in the same window after the chat looked
- **THEN** nothing is pressed or typed and the answer is SCREEN_CHANGED

### Requirement: Secrets and payments stay with the user
JACO SHALL refuse to type in fields for secrets and to press controls that commit a payment, and SHALL NOT send a picture unless the whole window was read, is uncovered and holds no field for a secret.

#### Scenario: A password box below the depth that is read
- **WHEN** a window holds a password box anywhere
- **THEN** the elements are given without a picture and with the reason

### Requirement: No overstated outcome
JACO SHALL answer UNKNOWN when the window could not be read after an action or when typed text did not land as asked.

#### Scenario: The window closed
- **WHEN** the window is gone after the action
- **THEN** the outcome is UNKNOWN and the action is not repeated
