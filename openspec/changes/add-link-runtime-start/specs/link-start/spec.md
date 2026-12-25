### Requirement: Disconnected Link offers one primary connection action

Link SHALL show one prominent connection action and a readable status when the runtime is not verified. On Windows, the action SHALL request the installed `jaco://start` handler. On other devices, it SHALL retry account connection without claiming a remote start.

#### Scenario: Paired computer offline
- **WHEN** a signed-in operator opens Link with a paired computer reported offline
- **THEN** Link shows the disconnected state, the primary action and setup guidance without showing Connected

#### Scenario: Launch requested but unverified
- **WHEN** the operator invokes the Windows start action
- **THEN** Link reports a start request and, after timeout, a concrete unverified status until a selected runtime identity reply succeeds

#### Scenario: Identity check fails
- **WHEN** a selected computer fails its runtime identity check
- **THEN** Link keeps the connection action visible and displays the failure across account polling
