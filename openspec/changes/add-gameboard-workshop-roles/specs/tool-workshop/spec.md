## ADDED Requirements

### Requirement: Development assignments move through separate roles

The tool workshop SHALL keep each assignment in one of TESTS, CODE, DEBUG, DONE or BLOCKED, SHALL accept tests only
when an empty module fails every case, and SHALL NOT let the author of an assignment's tests take its CODE role.

#### Scenario: tests that pass an empty module
- **WHEN** submitted tests let an empty module pass a case
- **THEN** they are refused and the assignment stays in TESTS

#### Scenario: a debugger blames a test
- **WHEN** the DEBUG verdict is that a test is wrong
- **THEN** the assignment returns to TESTS with the reason, and the tests are not changed by the debugger

### Requirement: Agents take the next open role

`next` SHALL hand out the oldest open role with a lease, at most one role per agent, and SHALL reopen a role whose
lease expired without a submission.

#### Scenario: two chats ask at the same time
- **WHEN** two agents call `next` while one role is open
- **THEN** one gets the role and the other gets nothing to do
