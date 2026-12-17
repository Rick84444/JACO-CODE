## ADDED Requirements

### Requirement: Chat frame evidence
The runtime SHALL suppress uncertain frames and describe valid scaled capture geometry to permitted chat providers.

#### Scenario: Unknown outcome
- **WHEN** a screenshot or later receipt has unknown outcome
- **THEN** withhold the image until a fresh verified screenshot

#### Scenario: Scaled capture
- **WHEN** the capture spans a larger rectangle than its output
- **THEN** include both axis scales and the signed origin for the permitted provider
