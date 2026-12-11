## ADDED Requirements

### Requirement: Desktop portrait motion
The desktop SHALL coordinate idle hand motion with hair deformation and preserve reduced motion.

#### Scenario: An idle gesture
- **WHEN** the portrait is ready and the user is not speaking or listening
- **THEN** the hand and hair follow a shared timeline and return to rest

#### Scenario: Motion reduction
- **WHEN** reduced motion is enabled
- **THEN** the renderer leaves the hand at rest

### Requirement: Local Swedish voice
Desktop SHALL honour saved engine selection and offer an installed local voice.

#### Scenario: Local speech
- **WHEN** a Swedish reply explicitly selects the available Piper engine
- **THEN** the existing worker returns local WAV audio without calling a hosted voice provider
