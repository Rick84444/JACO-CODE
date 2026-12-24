## ADDED Requirements

### Requirement: The person can write to Aura over the glass
The glass SHALL have a small chat above the centred keyboard that can be moved, resized and folded, and SHALL remember its place.

#### Scenario: A mission runs
- **WHEN** the person writes a message
- **THEN** it steers the mission shown at that moment and is answered in words

#### Scenario: The mission has ended meanwhile
- **WHEN** another mission runs when the message arrives
- **THEN** that mission is not steered

### Requirement: Only a person can use the chat
The chat SHALL ignore clicks and keys sent by a program, and SHALL let Aura's own clicks through to what is under it.

#### Scenario: Aura clicks and types where the chat is
- **WHEN** the input bridge clicks and types there
- **THEN** nothing is written or sent

### Requirement: The person can talk
The microphone SHALL be on only after the person turned it on, and the words SHALL appear while they are spoken.

#### Scenario: Aura is speaking
- **WHEN** the person says something new
- **THEN** Aura stops speaking and listens

### Requirement: Desktop preparation and stage readiness
The stage SHALL reveal the existing keyboard when preparing an explicit desktop operation, including operations through UI Automation that emit no raw key event. It SHALL not invent a key event. Failure of the screenshot-exclusion, click-through or chat guard SHALL remain fail-closed and SHALL be distinguishable from ordinary idle shutdown in runtime diagnostics. These diagnostics contain only readiness metadata, not typed text, window contents or raw process output.
