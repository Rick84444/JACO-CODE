## ADDED Requirements

### Requirement: Conversation view of Aura

Operator Stage SHALL frame Aura closer during a conversation and show her whole figure when she is idle or walking.

#### Scenario: A conversation ends
- **WHEN** Aura has not been thinking, speaking or listening for several seconds
- **THEN** the camera returns to the whole figure

#### Scenario: Aura turns away
- **WHEN** her head turns away from the viewer while photographic hair is available
- **THEN** the photographic hair fades out and the model's own hair is shown

### Requirement: Readable chat and activity

Operator Stage SHALL format model and tool text without parsing it as HTML and SHALL timestamp activity lines.

#### Scenario: Repeated activity
- **WHEN** the same activity line arrives several times in a row
- **THEN** one row shows the latest time and the repeat count
