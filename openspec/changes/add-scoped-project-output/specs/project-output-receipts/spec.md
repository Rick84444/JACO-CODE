## ADDED Requirements

### Requirement: Owner-authorized project text outputs
JACO SHALL only create a new text artifact without a per-file approval after an authenticated existing operator grant for that account, device and project. The tool SHALL NOT accept a destination path or overwrite, delete or execute files.
#### Scenario: Authorized request
- **WHEN** an in-scope unexpired grant and a new valid request are present
- **THEN** JACO records the action before creating the file and reports VERIFIED only after independent byte readback.
#### Scenario: Retried or interrupted request
- **WHEN** a request is duplicated or its recorded execution did not finish
- **THEN** JACO returns its existing receipt or UNKNOWN without a second write.
