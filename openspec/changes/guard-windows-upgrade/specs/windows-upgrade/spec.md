## ADDED Requirements

### Requirement: Safe Windows upgrade
Setup SHALL preserve unrelated processes and user data and verify the running build on launch.

#### Scenario: Foreign listener
- **WHEN** another application owns port 3000
- **THEN** setup fails before copying files and leaves that application running

#### Scenario: Owned previous runtime
- **WHEN** the installed runtime and guardian are verified by process identity
- **THEN** setup stops them before replacement and the launcher checks the installed revision

