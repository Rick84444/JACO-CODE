## ADDED Requirements

### Requirement: Model-written tools are promoted only after independent hidden review

The tool loop SHALL run every model-written candidate against the task's hidden review in a separate,
permission-restricted process and SHALL promote a tool only when every review case passes, recording the review
and promotion in the hash-chained journal.

#### Scenario: failing candidate gets feedback, not promotion
- **WHEN** a candidate fails review cases
- **THEN** the next prompt contains the failing case names and short errors but not the review source
- **AND** nothing is promoted until a later candidate passes every case

#### Scenario: candidate tries to escape the sandbox
- **WHEN** candidate code writes a file or starts a process during review
- **THEN** the operation is denied and the candidate is rejected

### Requirement: Lessons and tools stay bound to evidence

A lesson SHALL be offered to later tasks only when it belongs to a promoted tool backed by an accepted review in the
journal, and a promoted tool whose file no longer matches its recorded hash SHALL NOT be trusted.

#### Scenario: requirements change
- **WHEN** a promoted tool fails the task's current review
- **THEN** the loop starts from that tool's code and its failures, and promotes the repaired tool with `replaces`
  set to the previous code hash
