# ADDED Requirements
### Requirement: Evidence-led distribution decisions
The existing product-validation skill SHALL identify a bounded distribution experiment from current product evidence, dated demand, verified channel rules, timing signals and available authorized integrations.
#### Scenario: Missing prerequisites
- **WHEN** a channel lacks current rules, account readiness or suitable verified product evidence
- **THEN** the skill SHALL record the blocker and select an independent eligible read-only alternative or return a concrete verification experiment, not claim publication.
### Requirement: Local knowledge and unchanged authority
The skill SHALL use existing mission receipts and Continuum ingestion, preserve unknowns and separate hypotheses from verified outcomes. Its catalog SHALL retain its existing read-only task scope and shall not grant external write authority or alter the commercial clock.
#### Scenario: Marketing-language mission
- **WHEN** an authorized Swedish or English marketing mission is evaluated for relevant skills
- **THEN** product-validation SHALL be discoverable without adding any task permissions.
#### Scenario: No publishing authorization
- **WHEN** a product distribution decision needs external mutation
- **THEN** the skill SHALL return a bounded action for the existing approval path, not execute publication or spend.
