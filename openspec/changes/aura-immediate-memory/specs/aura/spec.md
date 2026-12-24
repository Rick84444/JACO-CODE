## ADDED Requirements
### Requirement: Immediate context
Aura SHALL resolve recent operator references without granting authority.
#### Scenario: Cold start
- **WHEN** a follow-up arrives during session restoration
- **THEN** wait for the bounded read before inference and keep the original message.
