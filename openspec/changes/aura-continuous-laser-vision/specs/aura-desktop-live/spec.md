## ADDED Requirements

### Requirement: Continuous Laser Vision perception
The desktop executor SHALL run a read-only continuous screen perception loop whenever virtual input is allowed, unless `JACO_LASER_VISION_CONTINUOUS=0`.

#### Scenario: Visual consequence of a raw input
- **WHEN** a raw mouse or keyboard input is dispatched successfully while perception runs
- **THEN** the receipt includes `visualConsequence` with `observed`, changed regions in screen coordinates and `postconditionVerified: false`

#### Scenario: Change outside the target window
- **WHEN** the screen changes only outside the observed target window
- **THEN** `visualConsequence.observed` is false

#### Scenario: Unknown dispatch outcome
- **WHEN** the dispatch outcome is unknown or failed
- **THEN** no visual consequence is attached and nothing is retried

### Requirement: VirtualBox sandbox guest
Virtual input SHALL be allowed in mode `virtualbox-guest` only when Windows CIM reports manufacturer `innotek GmbH` and model `VirtualBox`, with the same interactive-session checks as Hyper-V.

### Requirement: Operator live view
The Windows Desktop panel SHALL show the newest continuous frame (hash-verified, at most 3 s old) when available, otherwise the latest mission screenshot.
