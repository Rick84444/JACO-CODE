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

### Requirement: Development jobs from chats and the Gameboard are bounded and never repeated blindly

The runtime tool workshop SHALL run at most one development job at a time, SHALL start a job at most once per
requestId, SHALL mark a job that was running when JACO stopped as UNKNOWN without restarting it, and SHALL accept
link requests only when "Computer tools for assistants" allows them (read for status, act for test and start).

#### Scenario: a chat tests its own code
- **WHEN** a chat sends a module for a task with `jaco_develop_test`
- **THEN** the computer runs the task's hidden review in the sandbox and returns the failing case names and errors
- **AND** the review source is not returned and nothing is promoted

#### Scenario: a job started for a Gameboard goal finishes
- **WHEN** a job with a goalId reaches ACCEPTED, NOT_ACCEPTED or FAILED
- **THEN** the result is posted as a comment on that goal and recorded in the activity log

#### Scenario: the same request arrives twice
- **WHEN** a start request reuses a requestId that already has a job
- **THEN** no new job starts and the existing job is returned marked as a duplicate
