## ADDED Requirements

### Requirement: Only publisher-signed updates are installed by themselves
JACO SHALL install an update without being asked only when its manifest verifies against a pinned publisher key.

#### Scenario: Unsigned or altered manifest
- **WHEN** the signature is missing or does not match the manifest bytes
- **THEN** nothing is downloaded for activation and the installed version keeps running

### Requirement: Updates do not interrupt work
The installed Windows product SHALL restart into a new version only when it is idle, and Lite SHALL NOT restart a running session.

#### Scenario: A mission is running
- **WHEN** an update is available while a mission ticket is claimed or running
- **THEN** the install waits

### Requirement: A failed update is recovered and not repeated
JACO SHALL restore the previous version when an activated update does not start, and SHALL NOT try that version again automatically.

#### Scenario: The new version does not answer
- **WHEN** the new version does not report its identity after activation
- **THEN** the previous version is restored and that version is not tried again automatically

### Requirement: The operator can turn automatic updates off
JACO SHALL NOT install updates automatically when the operator has turned automatic updates off.

#### Scenario: Opt out
- **WHEN** `JACO_AUTO_UPDATE=0` is set
- **THEN** no update is installed automatically
