## ADDED Requirements
### Requirement: Active graph visibility
The board SHALL prioritize active graphs before limiting its history.
#### Scenario: History fills the window
- **WHEN** ten verified graphs and an active graph have equal timestamps
- **THEN** the active graph remains visible and reading it preserves its activity timestamp.
