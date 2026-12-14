## ADDED Requirements
### Requirement: Read-only guest session observation
The adapter SHALL default off and accept only a parameterless session status read within an independently verified Windows guest, pinned release, and current scoped mandate.

#### Scenario: An unauthorized request attempts a read
- **WHEN** a caller supplies a different operation, release, guest or expired/wrong mandate
- **THEN** the adapter refuses without returning an observation or success receipt

#### Scenario: Scoped validated read
- **WHEN** the approved operation sees a new healthy interactive native session while the mandate remains current
- **THEN** the adapter returns a minimal observation and a receipt hash with no native handle or unrelated guest data