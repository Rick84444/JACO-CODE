## ADDED Requirements
### Requirement: Observe public JACOcode service metadata
Connect MCP SHALL expose a read-only, argument-free tool for bounded public discovery at the canonical JACOcode origin. It SHALL distinguish observed metadata from execution and SHALL NOT return catalog services from an absent, invalid, truncated or redirected response.
#### Scenario: Valid catalog
- **WHEN** the canonical catalog responds with the supported schema
- **THEN** the tool returns bounded service identifiers, names, and quote-required state, with execution verification false.
#### Scenario: Missing or deceptive response
- **WHEN** the catalog is unavailable, has the wrong provider/schema, is truncated, or resolves to another URL
- **THEN** the tool returns no services and an explicit non-observed state.

### Requirement: Truthful guided chat onboarding
The existing public agent directory SHALL guide supported platform setup without acquiring credentials or presenting an unverified bridge as installable. The anonymous browser check SHALL use the canonical protected-resource and issuer metadata and unauthenticated resource challenge, with bounded reads, no credentials and no redirects. A matching read-only OAuth contract SHALL NOT establish account authorization, client interoperability or execution readiness.
#### Scenario: Existing OAuth protocol observed
- **WHEN** the resource and issuer metadata match the supported read-only contract and the resource returns the expected 401 challenge
- **THEN** the page reports protocol observation only, leaving customer installation disabled.
#### Scenario: Missing, malformed or deceptive bridge
- **WHEN** the bridge is absent, disabled, oversized, foreign, or permits anonymous access
- **THEN** the page reports unavailable or unverified and SHALL NOT enable installation or obtain credentials.
