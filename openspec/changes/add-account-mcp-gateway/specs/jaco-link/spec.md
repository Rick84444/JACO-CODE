## ADDED Requirements

### Requirement: Account-bound MCP access
The gateway SHALL serve MCP only for a grant that the signed-in account approved, and SHALL route every call to that account's room.

#### Scenario: Another account
- **WHEN** a token from one account is used
- **THEN** only that account's computers can be listed or called

#### Scenario: Revoked or no longer admitted
- **WHEN** the grant is revoked, expired, or the account is not the owner in private mode
- **THEN** the gateway answers 401 and dispatches nothing

### Requirement: Release gate
The gateway SHALL stay unavailable unless `MCP_ENABLED` is `1` and Link is enabled, and ordinary site releases MUST NOT change either setting.

#### Scenario: Default release
- **WHEN** the site is published without `MCP_ENABLED`
- **THEN** `/mcp` answers 503 and Link works as before

### Requirement: Explicitly shared connections
The computer SHALL expose an MCP connection to account assistants only after the operator shares it locally, and only for tools that read.

#### Scenario: Not shared
- **WHEN** an assistant names a connection that is not shared
- **THEN** the computer refuses before the server is started

#### Scenario: Mutating tool
- **WHEN** an assistant calls a tool that is not read-only
- **THEN** the call is refused and reported as not dispatched

### Requirement: Goals are admitted at most once
The gateway SHALL reserve a goal's `requestId` in the account room before dispatch and MUST NOT dispatch the same `requestId` again.

#### Scenario: Retry after an unknown outcome
- **WHEN** the same `requestId` arrives again
- **THEN** no second goal is sent and the answer says the first outcome must be checked in JACO
