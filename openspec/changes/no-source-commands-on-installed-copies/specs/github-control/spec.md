## ADDED Requirements
### Requirement: Installed copies have no default control repository
An installed JACO SHALL NOT read commands from any GitHub repository unless the operator has chosen one.

#### Scenario: No repository chosen
- **WHEN** an installed copy starts without `JACO_GITHUB_CONTROL_REPO`, even with a GitHub token present
- **THEN** the control inbox is off, states why, and makes no Git or network call

#### Scenario: Repository chosen
- **WHEN** `JACO_GITHUB_CONTROL_REPO` is set, also from `.env`
- **THEN** the inbox reads that repository only
