## ADDED Requirements
### Requirement: Still frames over a moving backdrop
The workspace SHALL keep frame lines and their glow still while only the backdrop wave and the shadows under raised plates move, and SHALL stop all of that motion when reduced motion is requested.

#### Scenario: Normal motion
- **WHEN** the workspace is open without a reduced motion preference
- **THEN** the wave and the composer shadow change position over time
- **AND** the composer's position, frame line and glow do not change

#### Scenario: Reduced motion
- **WHEN** the system asks for reduced motion
- **THEN** the wave and the shadows stand still
