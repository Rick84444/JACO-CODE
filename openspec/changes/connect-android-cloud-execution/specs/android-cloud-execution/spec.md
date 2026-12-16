## ADDED Requirements

### Requirement: Explicit account-bound execution target

The existing JACO Harness SHALL route a named operation only to the selected enrolled execution target on the operator's account, and SHALL NOT silently substitute another device.

#### Scenario: Android is selected and has battery capability
- **WHEN** an authorized operator requests the battery observation on a selected enrolled Android device
- **THEN** the gateway uses that device's reported compatible capability and records the actual device and result under the original Gameboard mission ID.

#### Scenario: Target is unavailable
- **WHEN** the selected device is offline, lacks a capability, or its mandate has been revoked
- **THEN** the gateway reports that condition and does not run the operation on another device.

### Requirement: Scoped and verifiable mobile tools

JACO SHALL differentiate the local Termux execution environment from the native Android device API and HandsOff service, and verify operations at the destination before reporting completion.

#### Scenario: Authorized scratch-write proof
- **WHEN** a scoped shell operation writes a disposable artifact inside the selected workspace
- **THEN** its receipt includes target identity, exit status and the SHA-256 of bytes read back independently.

#### Scenario: HandsOff grant revoked or outcome unknown
- **WHEN** the app grant ends or transport loses the action result
- **THEN** further app actions are blocked or held as unknown as appropriate, and no uncertain action is automatically repeated.

### Requirement: Isolated cloud jobs

The Harness SHALL allow an explicitly selected and approved cloud worker to execute supported workspace jobs independent of the phone without inheriting Android permissions.

#### Scenario: Phone disconnects during a cloud job
- **WHEN** the operator disconnects during a cloud workspace job
- **THEN** the cloud worker retains the job and the same result and receipt can be read after reconnecting, without submitting it again.
