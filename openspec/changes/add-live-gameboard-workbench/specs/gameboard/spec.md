## ADDED Requirements
### Requirement: Live workbench
Gameboard SHALL show canonical blueprint, exact mission correlation, task evidence and separately labeled unattributed terminal activity.
#### Scenario: Missing correlation
- **WHEN** a terminal receipt has no mission ID or no graph-linked mission exists
- **THEN** the view shows the missing link and does not infer plan progress.
### Requirement: Evidence-driven strategy
Aura SHALL treat the blueprint as a dependency and acceptance contract, refresh strategy from observations, and use the existing replan mechanism for changes without replacing operator intuition.
#### Scenario: Failed prerequisite
- **WHEN** a known failure invalidates the current route
- **THEN** Aura diagnoses or requests an evidence-backed replan rather than silently marking completion.