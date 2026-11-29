## ADDED Requirements

### Requirement: Lightweight separate work windows

Operator Stage SHALL expose separate read-only views for named terminal transcripts and the current CDP frame. It SHALL offer the existing remote desktop launcher.

#### Scenario: Operator opens a detached view
- **WHEN** a terminal receipt or CDP view is opened in a separate window
- **THEN** the separate view uses the existing runtime APIs and does not initialize the avatar renderer

#### Scenario: Operator uses a work panel alongside Aura
- **WHEN** the work launcher, CDP viewer or a detached work window is active
- **THEN** the stage uses a reduced rendering budget

### Requirement: Grounded studio performance and live activity

Operator Stage SHALL retain visible geometric hair through side turns, preserve planted feet during travel, and present idle posture motion with reduced-motion support.

#### Scenario: Workbench activity arrives
- **WHEN** an observed event arrives from the workbench activity stream
- **THEN** the live terminal shows the event and Aura may orient toward the panel

#### Scenario: Terminal becomes idle
- **WHEN** Aura stops using a terminal and the operator has not focused it
- **THEN** the panel is hidden and remains available through the Windows menu
