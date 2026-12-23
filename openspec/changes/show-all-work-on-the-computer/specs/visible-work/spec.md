## ADDED Requirements

### Requirement: Tool use is visible on the computer
The full JACO on Windows SHALL show each tool used by missions, chat answers and connected chats in a window on the computer, with the outcome its receipt reports.

#### Scenario: Connected chat runs a command
- **WHEN** a connected chat runs a command
- **THEN** the window shows the chat and the command before it runs, and its output and outcome afterwards

#### Scenario: Not proven
- **WHEN** a step ends without proof or with an unknown outcome
- **THEN** the window says so and never calls it proven

### Requirement: Showing never changes the work
The window SHALL be read-only, and a failure to open or write to it SHALL NOT change any result.

#### Scenario: Window closed by the person
- **WHEN** the person closes the window while work runs
- **THEN** the work continues and the window stays closed for a while
