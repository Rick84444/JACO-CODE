## ADDED Requirements

### Requirement: Components start when used
The local runtime SHALL NOT keep a tool server, browser or bridge process running when no call has used it for the configured idle time, and SHALL start it again on the next call that needs it.

#### Scenario: Idle tool server
- GIVEN a built-in tool server with no call in flight and none for the idle time
- WHEN the idle check runs
- THEN its process SHALL stop
- AND its verified tools SHALL remain listed with status IDLE
- AND the next call to one of its tools SHALL start it and return the tool's result

#### Scenario: Background loops
- GIVEN a component stopped for being idle
- WHEN a connection or health loop runs
- THEN it SHALL NOT start the component

### Requirement: Planning and execution inside the runtime
SEER planning and the Nova executor SHALL run inside the runtime process, or in one worker it owns, and SHALL be reachable by chats through the harness tools. No separate planner or executor server SHALL be required.

#### Scenario: Planning without a planner port
- GIVEN a runtime with no process listening on the SEER port
- WHEN a chat reads the plan or submits a goal through the harness
- THEN the runtime SHALL answer from the same durable mission graph as before

### Requirement: One start path
Lite and full JACO SHALL start the same set of processes for the same settings, from one launcher.
