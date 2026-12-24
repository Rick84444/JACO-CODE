## ADDED Requirements
### Requirement: The pairing survives refusals from others
Link SHALL delete the device credential only when the relay itself refuses the device.
#### Scenario: A proxy answers 403
- **WHEN** the handshake gets HTTP 403 without a device code from the relay
- **THEN** the credential is kept and a new attempt is planned.
#### Scenario: The device is revoked
- **WHEN** the relay answers 403 with DEVICE_REVOKED
- **THEN** the credential is deleted and no attempt is planned.

### Requirement: RECONNECTING means a planned attempt
Link SHALL plan an attempt whenever it reports RECONNECTING after a refused handshake.
#### Scenario: Too many requests
- **WHEN** the handshake gets HTTP 429
- **THEN** the exact reason is shown and one attempt is planned after 60 seconds.

### Requirement: A silent connection is replaced
Link SHALL end a connection that leaves two pings in a row unanswered, and connect again.
#### Scenario: The network changed
- **WHEN** no pong or message arrives after two pings
- **THEN** the connection is closed and a new attempt is planned.
