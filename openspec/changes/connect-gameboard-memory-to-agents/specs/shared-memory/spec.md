## ADDED Requirements

### Requirement: Running agents read the shared memory as advice

Aura missions and tool-workshop jobs SHALL receive a bounded selection of the shared memory for their Gameboard goal
(plus the newest decisions and facts), presented as untrusted notes that grant no permission and never override the
mission contract or the operator's comments.

#### Scenario: a chat recorded a decision on a goal
- **WHEN** a chat writes a decision with that goal's id and a mission for the goal plans its next step
- **THEN** the planner prompt contains the decision under a section marked as untrusted notes

#### Scenario: memory is large
- **WHEN** the shared memory holds many entries
- **THEN** at most 20 entries, each clipped to 500 characters, are given to an agent

### Requirement: The tool workshop reports what it learned to the shared memory

A finished tool-workshop job SHALL write its outcome to the shared memory, and SHALL write lessons only when the
tool was accepted and promoted, with source `tool-workshop` and the job's goal.

#### Scenario: an accepted job with lessons
- **WHEN** a job for a goal ends ACCEPTED with two recorded lessons
- **THEN** the shared memory gains one `result` entry and two `fact` entries for that goal

#### Scenario: a job that was not accepted
- **WHEN** a job ends NOT_ACCEPTED
- **THEN** only the `result` entry is written
