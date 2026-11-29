# ADDED Requirements

### Requirement: Least-privilege MCP discovery
The resource server SHALL advertise only the read scope in the initial authentication challenge and SHALL preserve existing token validation and host authorization.
#### Scenario: An unauthenticated client discovers MCP with goal capability enabled
- **WHEN** an MCP client sends a request without a valid access token
- **THEN** the authentication challenge SHALL request `jaco.read` only and no host operation SHALL be dispatched.
