## ADDED Requirements
### Requirement: Verified consolidation
The lab SHALL rank only passing candidates against a passing baseline and recheck a replacement before promotion.
#### Scenario: Regression
- **WHEN** a smaller proposal fails a required case
- **THEN** it receives no score and cannot displace the control.
