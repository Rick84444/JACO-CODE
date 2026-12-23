## ADDED Requirements

### Requirement: The computer's terminal can be watched in Link
Link SHALL show the same rows as the work window on the computer while the person has the terminal open, and SHALL NOT offer any way to run something there.

#### Scenario: Nobody is looking
- **WHEN** no page has asked for the terminal during the last 90 seconds
- **THEN** the computer sends no rows

#### Scenario: Reading earlier lines
- **WHEN** new rows arrive while the person has scrolled up
- **THEN** the view stays where it is and a button leads to the new lines

#### Scenario: Older JACO
- **WHEN** the computer does not know this read
- **THEN** the page says that JACO must be updated
