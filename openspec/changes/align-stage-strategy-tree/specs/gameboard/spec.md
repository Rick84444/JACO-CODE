## ADDED Requirements

### Requirement: Desktop strategy tree
The desktop SHALL show the intuition above its prerequisite graph and distinguish proposals from evidence.

#### Scenario: Shared work
- **WHEN** two branches require the same step
- **THEN** show that prerequisite once with both links

#### Scenario: Missing dependencies
- **WHEN** a graph cannot be laid out
- **THEN** retain the step list and flag the missing graph
