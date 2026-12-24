## ADDED Requirements
### Requirement: Same room on the web
The web Work view SHALL show the goal, team, waiting decisions, money in and the goal tree from the computer's own
sources, and SHALL say when a source could not be read instead of showing it as empty or zero.
#### Scenario: Pause from the phone
- **WHEN** the operator pauses a live mission in the Work view
- **THEN** the computer's mission controller pauses that mission and the view offers resume.
#### Scenario: Older computer
- **WHEN** the computer has no overview read
- **THEN** team and money are shown as unreadable and no pause button is offered.
