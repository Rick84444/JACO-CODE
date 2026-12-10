## ADDED Requirements
### Requirement: Observe public JACOcode service metadata
Connect MCP SHALL expose a read-only, argument-free tool for bounded public discovery at the canonical JACOcode origin. It SHALL distinguish observed metadata from execution and SHALL NOT return catalog services from an absent, invalid, truncated or redirected response.
#### Scenario: Valid catalog
- **WHEN** the canonical catalog responds with the supported schema
- **THEN** the tool returns bounded service identifiers, names, and quote-required state, with execution verification false.
#### Scenario: Missing or deceptive response
- **WHEN** the catalog is unavailable, has the wrong provider/schema, is truncated, or resolves to another URL
- **THEN** the tool returns no services and an explicit non-observed state.
