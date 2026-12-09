## ADDED Requirements

### Requirement: Persistent Operator Stage studio

Operator Stage SHALL position the full figure, photographic studio surfaces and wall logo in a shared 3D scene. Panels SHALL remain interactive and responsive.

#### Scenario: Aura stands still
- **WHEN** the full-figure Operator Stage is idle or reduced motion is active
- **THEN** the floor and wall remain visible and the stage incurs no planar reflection pass

#### Scenario: Aura changes position
- **WHEN** the existing stage motion advances or returns Aura
- **THEN** Aura moves over a stationary floor and the foot contact cues follow her feet

### Requirement: Compact Aura coding dock

Operator Stage SHALL provide a compact conversation dock alongside the existing IDE. Switching views SHALL preserve the conversation and suspend the stage render loop while the IDE is open.

#### Scenario: Operator asks Aura to code
- **WHEN** the operator submits an explicit coding or IDE-opening request from the stage
- **THEN** the IDE opens alongside Aura without granting new tool permissions

#### Scenario: Return to conversation
- **WHEN** the operator closes the embedded IDE
- **THEN** the full studio resumes and the existing conversation remains available

### Requirement: Stable studio presentation

Operator Stage SHALL reveal Aura after the available photographic materials have settled. The studio SHALL show one JACO logo with a soft moving surface highlight.

#### Scenario: Reduced motion
- **WHEN** the operator enables reduced motion
- **THEN** the logo is visible with a fixed pose and a static highlight
