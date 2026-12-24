## ADDED Requirements

### Requirement: JACO cannot start while Setup replaces it
Setup SHALL make this installation's Node impossible to start from before the first file is replaced until the last one is in place.

#### Scenario: Something keeps starting JACO
- **WHEN** a guardian, sign-in start or connected chat tries to start JACO during an upgrade
- **THEN** the upgrade succeeds and every file is in place

#### Scenario: No consent
- **WHEN** JACO is running and nobody has agreed to stop it
- **THEN** Setup refuses, stops nothing and JACO can still start

### Requirement: An unfinished upgrade does not start
Setup SHALL leave JACO unable to start when it gives up after copying began, and SHALL repair the installation when it is run again.

#### Scenario: A file is locked halfway
- **WHEN** Setup cannot replace a file after others have been replaced
- **THEN** JACO does not start, says that Setup must be run again, and the next Setup completes the installation
